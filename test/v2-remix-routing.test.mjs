import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn as nodeSpawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { TelaCoreV2 } from '../src/v2/core.js'
import { validateV2Config } from '../src/v2/config.js'

const fixture = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'fake-tela-engine.mjs',
)
const noopLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}
const AUTH = { Authorization: 'Bearer core-token' }

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

test('v2 remix follows the source runtime without a dedicated video.remix profile', async (t) => {
  const enginePort = await freePort()
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-remix-'))
  const config = validateV2Config({
    schemaVersion: 2,
    server: { host: '127.0.0.1', port: 0, token: 'core-token' },
    tela: {
      mode: 'managed',
      exe: process.execPath,
      host: '127.0.0.1',
      port: enginePort,
      startFree: true,
      startupArgs: ['--checkpoint', 'seed.safetensors'],
      startTimeoutMs: 5000,
    },
    core: { dataDir: root },
  })
  const launches = []
  const children = []
  const spawnImpl = (exe, args, options) => {
    launches.push({ args: [...args], env: { ...options.env } })
    const child = nodeSpawn(exe, [fixture, ...args], options)
    children.push(child)
    return child
  }
  const core = new TelaCoreV2({
    config,
    logger: noopLogger,
    spawnImpl,
    versionProbe: async () => 'sfumato tela 0.5.26 (abi v5)',
  })
  await core.start({ port: 0, host: '127.0.0.1' })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill()
    }
    await rm(root, { recursive: true, force: true })
  })

  async function api(pathname, { method = 'GET', body, headers = {} } = {}) {
    return fetch(`${core.url}${pathname}`, {
      method,
      headers: {
        ...AUTH,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  }

  const created = await api('/v1/core/profiles', {
    method: 'POST',
    body: {
      id: 'source-video',
      name: 'Source video',
      uses: ['video.text'],
      startupArgs: ['--checkpoint', 'source.safetensors'],
    },
  })
  assert.equal(created.status, 201)
  const fallback = await api('/v1/core/profiles', {
    method: 'POST',
    body: {
      id: 'default-video',
      name: 'Default video',
      uses: ['video.text'],
      startupArgs: ['--checkpoint', 'default.safetensors'],
    },
  })
  assert.equal(fallback.status, 201)
  const defaults = await api('/v1/core/defaults', {
    method: 'PUT',
    body: { defaults: { 'video.text': 'default-video' } },
  })
  assert.equal(defaults.status, 200)

  const source = await api('/v1/videos', {
    method: 'POST',
    headers: {
      'X-Tela-Core-Use': 'video.text',
      'X-Tela-Core-Profile': 'source-video',
    },
    body: { prompt: 'source' },
  })
  assert.equal(source.status, 202)
  assert.equal(launches.length, 1)
  assert.equal(core.engine.statusSnapshot().profile.id, 'source-video')

  const remix = await api('/v1/videos/vid_fake/remix', {
    method: 'POST',
    body: { prompt: 'remix without a dedicated profile' },
  })
  assert.equal(remix.status, 202)
  assert.equal(launches.length, 1, 'remix must stay on the source runtime')
  assert.equal(core.engine.statusSnapshot().profile.id, 'source-video')

  const stopped = await api('/v1/core/engine/stop', { method: 'POST', body: {} })
  assert.equal(stopped.status, 200)
  const coldRemix = await api('/v1/videos/vid_fake/remix', {
    method: 'POST',
    body: { prompt: 'remix without an active engine' },
  })
  assert.equal(coldRemix.status, 202)
  assert.equal(launches.length, 2)
  assert.ok(launches[1].args.includes('default.safetensors'))
})
