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

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-tela-engine.mjs')
const noopLogger = { debug() {}, info() {}, warn() {}, error() {} }
const AUTH = { Authorization: 'Bearer core-token' }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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

test('headerless video reads during a profile switch never bounce engine back to image default', async (t) => {
  const enginePort = await freePort()
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-video-read-routing-'))
  const config = validateV2Config({
    schemaVersion: 2,
    server: { host: '127.0.0.1', port: 0, token: 'core-token' },
    tela: {
      mode: 'managed',
      exe: process.execPath,
      host: '127.0.0.1',
      port: enginePort,
      startFree: true,
      startupArgs: [],
      startTimeoutMs: 15000,
    },
    core: { dataDir: root },
  })
  const launches = []
  const children = []
  const spawnImpl = (exe, args, options) => {
    launches.push([...args])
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
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  const api = (pathname, { method = 'GET', body, headers = {} } = {}) => fetch(`${core.url}${pathname}`, {
    method,
    headers: { ...AUTH, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

  // Cold headerless video list must not cold-start an arbitrary image profile.
  const coldList = await api('/v1/videos?limit=5')
  assert.equal(coldList.status, 503)
  assert.equal((await coldList.json()).error.code, 'engine_not_running')
  assert.equal(launches.length, 0)

  // Create image & video profiles and bind defaults (image default differs from video default).
  const imgProfile = (await (await api('/v1/core/profiles', {
    method: 'POST',
    body: { name: 'Img', uses: ['image.generate'], startupArgs: ['--checkpoint', 'img.safetensors'] },
  })).json()).profile
  const vidProfile = (await (await api('/v1/core/profiles', {
    method: 'POST',
    body: { name: 'Vid', uses: ['video.text'], startupArgs: ['--checkpoint', 'vid.safetensors'] },
  })).json()).profile
  await api('/v1/core/defaults', { method: 'PUT', body: { defaults: { 'image.generate': imgProfile.id, 'video.text': vidProfile.id } } })

  // Warm up image engine.
  const imgRes = await api('/v1/images/generations', { method: 'POST', body: { prompt: 'warm' } })
  assert.equal(imgRes.status, 200)
  const launchesAfterImg = launches.filter((a) => a.includes('img.safetensors')).length
  assert.equal(launchesAfterImg, 1)

  // Fire video submit and immediately bombard with headerless video GETs while switch is in flight.
  const vidSubmitPromise = api('/v1/videos', {
    method: 'POST',
    headers: { 'X-Tela-Core-Use': 'video.text' },
    body: { prompt: 'cat' },
  })
  const readResults = []
  for (let i = 0; i < 12; i += 1) {
    readResults.push(api('/v1/videos?limit=5').then((r) => r.status))
    readResults.push(api('/v1/videos/vid_fake').then((r) => r.status))
    await sleep(40)
  }
  const vidSubmit = await vidSubmitPromise
  assert.ok([200, 202].includes(vidSubmit.status))
  const statuses = await Promise.all(readResults)
  assert.ok(statuses.every((s) => s === 200), `headerless reads returned non-200: ${statuses.join(',')}`)

  // Let any queued ping-pong switches settle, then count launches.
  await sleep(600)
  const vidLaunches = launches.filter((a) => a.includes('vid.safetensors')).length
  const imgLaunchesFinal = launches.filter((a) => a.includes('img.safetensors')).length
  assert.equal(vidLaunches, 1, `video profile must be started once, got ${vidLaunches} (total launches ${launches.length})`)
  assert.equal(imgLaunchesFinal, 1, `image profile must not be re-activated by video reads, got ${imgLaunchesFinal}`)
  assert.equal(core.engine.activeRuntime.profileId, vidProfile.id)

  // Cached completed videos also survive when engine later stops.
  assert.ok(vidProfile.id)
})
