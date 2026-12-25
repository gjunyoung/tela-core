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
import { startFakeTela } from './helpers.mjs'

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-tela-engine.mjs')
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

function inlineRuntime(startupArgs) {
  return Buffer.from(JSON.stringify({ startupArgs }), 'utf8').toString('base64url')
}

test('v2 profile routes switch the managed engine between use, named and inline runtimes', async (t) => {
  const enginePort = await freePort()
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-profile-routing-'))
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
      headers: { ...AUTH, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  }

  async function generate(headers = {}) {
    return fetch(`${core.url}/v1/images/generations`, {
      method: 'POST',
      headers: { ...AUTH, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ prompt: 'test' }),
    })
  }

  const firstProfile = await api('/v1/core/profiles', {
    method: 'POST',
    body: {
      id: 'first',
      name: 'First profile',
      uses: ['image.generate', 'image.edit'],
      startupArgs: ['--checkpoint', 'seed.safetensors'],
    },
  })
  assert.equal(firstProfile.status, 201)

  const created = await api('/v1/core/profiles', {
    method: 'POST',
    body: {
      id: 'second',
      name: 'Second profile',
      uses: ['image.generate', 'image.edit'],
      startupArgs: ['--checkpoint', 'second.safetensors', '--image-vae', 'second-vae.safetensors'],
    },
  })
  assert.equal(created.status, 201)
  const defaults = await api('/v1/core/defaults', {
    method: 'PUT',
    body: { defaults: { 'image.generate': 'second' } },
  })
  assert.equal(defaults.status, 200)

  const first = await generate()
  assert.equal(first.status, 200)
  assert.equal(launches.length, 1)
  assert.ok(launches[0].args.includes('second.safetensors'))
  assert.ok(launches[0].args.includes('second-vae.safetensors'))
  assert.ok(!launches[0].args.includes('seed.safetensors'))
  assert.equal(core.engine.statusSnapshot().profile.id, 'second')

  const engineLogs = await api('/v1/core/engine/logs')
  assert.equal(engineLogs.status, 200)
  const engineLogPayload = await engineLogs.json()
  assert.ok(engineLogPayload.logs.some((line) => line.includes('starting Tela serve')))

  const named = await generate({ 'X-Tela-Core-Profile': 'first' })
  assert.equal(named.status, 200)
  assert.equal(launches.length, 2)
  assert.ok(launches[1].args.includes('seed.safetensors'))
  assert.equal(core.engine.statusSnapshot().profile.id, 'first')

  const inline = await generate({
    'X-Tela-Core-Runtime': inlineRuntime(['--checkpoint', 'inline.safetensors', '--quant', 'text=auto']),
  })
  assert.equal(inline.status, 200)
  assert.equal(launches.length, 3)
  assert.ok(launches[2].args.includes('inline.safetensors'))
  assert.ok(launches[2].args.includes('--quant'))
  assert.equal(core.engine.statusSnapshot().profile.inline, true)

  const free = await api('/free', { method: 'POST' })
  assert.equal(free.status, 200)
  assert.equal(launches.length, 3, 'a non-generation read keeps the active runtime')

  const bothHeaders = await generate({
    'X-Tela-Core-Profile': 'second',
    'X-Tela-Core-Runtime': inlineRuntime(['--checkpoint', 'other.safetensors']),
  })
  assert.equal(bothHeaders.status, 400)
  assert.equal((await bothHeaders.json()).error.code, 'invalid_runtime')
  assert.equal(launches.length, 3)

  const missingProfile = await generate({ 'X-Tela-Core-Profile': 'missing' })
  assert.equal(missingProfile.status, 404)
  assert.equal((await missingProfile.json()).error.code, 'profile_not_found')
  assert.equal(launches.length, 3)

  const badInline = await generate({ 'X-Tela-Core-Runtime': inlineRuntime(['--listen', '0.0.0.0:9999']) })
  assert.equal(badInline.status, 400)
  assert.equal((await badInline.json()).error.code, 'invalid_runtime')
  assert.equal(launches.length, 3)

  await api('/v1/core/defaults', { method: 'PUT', body: { defaults: {}, replace: true } })
  const unconfigured = await generate()
  assert.equal(unconfigured.status, 409)
  assert.equal((await unconfigured.json()).error.code, 'profile_not_configured')
  assert.equal(launches.length, 3)

  const video = (headers = {}, body = { prompt: 'video' }) => fetch(`${core.url}/v1/videos`, {
    method: 'POST',
    headers: { ...AUTH, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  const missingUse = await video()
  assert.equal(missingUse.status, 400)
  assert.equal((await missingUse.json()).error.code, 'use_required')
  assert.equal(launches.length, 3)

  for (const [id, use, checkpoint] of [
    ['video-key', 'video.keyframe', 'key.safetensors'],
    ['video-ref', 'video.reference', 'ref.safetensors'],
  ]) {
    const response = await api('/v1/core/profiles', {
      method: 'POST',
      body: {
        id,
        name: id,
        uses: [use],
        startupArgs: ['--checkpoint', checkpoint],
      },
    })
    assert.equal(response.status, 201)
  }
  const videoDefaults = await api('/v1/core/defaults', {
    method: 'PUT',
    body: {
      defaults: {
        'video.keyframe': 'video-key',
        'video.reference': 'video-ref',
      },
    },
  })
  assert.equal(videoDefaults.status, 200)

  const invalidUse = await video({ 'X-Tela-Core-Use': 'image.generate' })
  assert.equal(invalidUse.status, 400)
  assert.equal((await invalidUse.json()).error.code, 'invalid_use')
  assert.equal(launches.length, 3)

  const keyframed = await video({ 'X-Tela-Core-Use': 'video.keyframe' })
  assert.equal(keyframed.status, 202)
  assert.equal(launches.length, 4)
  assert.ok(launches[3].args.includes('key.safetensors'))
  assert.equal(core.engine.statusSnapshot().profile.id, 'video-key')

  const referenced = await video({ 'X-Tela-Core-Use': 'video.reference' })
  assert.equal(referenced.status, 202)
  assert.equal(launches.length, 5)
  assert.ok(launches[4].args.includes('ref.safetensors'))
  assert.equal(core.engine.statusSnapshot().profile.id, 'video-ref')
})

test('v2 managed engine starts without a current model profile', async (t) => {
  const enginePort = await freePort()
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-empty-profiles-'))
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

  const profiles = await fetch(`${core.url}/v1/core/profiles`, { headers: AUTH })
  assert.deepEqual(await profiles.json(), { profiles: [], defaults: {} })

  const started = await fetch(`${core.url}/v1/core/engine/start`, {
    method: 'POST',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(started.status, 200)
  assert.equal((await started.json()).engine.status, 'ready')
  assert.equal(launches.length, 1)
  assert.ok(launches[0].args.includes('--start-free'))
  assert.ok(!launches[0].args.includes('--checkpoint'))

  const status = await (await fetch(`${core.url}/v1/core/status`, { headers: AUTH })).json()
  assert.equal(status.engine.status, 'ready')
  assert.equal(status.profiles.count, 0)
  assert.deepEqual(status.profiles.defaults, {})

  const generated = await fetch(`${core.url}/v1/images/generations`, {
    method: 'POST',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'no profile yet' }),
  })
  assert.equal(generated.status, 409)
  assert.equal((await generated.json()).error.code, 'profile_not_configured')
  assert.equal(launches.length, 1)

  const stopped = await fetch(`${core.url}/v1/core/engine/stop`, {
    method: 'POST',
    headers: AUTH,
  })
  assert.equal(stopped.status, 200)
  const created = await fetch(`${core.url}/v1/core/profiles`, {
    method: 'POST',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'unselected',
      name: 'Unselected profile',
      uses: ['image.generate'],
      startupArgs: ['--checkpoint', 'unselected.safetensors'],
    }),
  })
  assert.equal(created.status, 201)

  const restarted = await fetch(`${core.url}/v1/core/engine/start`, {
    method: 'POST',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(restarted.status, 200)
  assert.equal(launches.length, 2)
  assert.ok(!launches[1].args.includes('unselected.safetensors'))
})

test('v2 Core strips Core runtime headers before forwarding to an external Tela', async (t) => {
  const fake = await startFakeTela()
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-profile-headers-'))
  const config = validateV2Config({
    schemaVersion: 2,
    server: { host: '127.0.0.1', port: 0, token: 'core-token' },
    tela: { mode: 'external', exe: process.execPath, baseUrl: fake.baseUrl, apiKey: 'tela-secret' },
    core: { dataDir: root },
  })
  const core = new TelaCoreV2({ config, logger: noopLogger })
  await core.start({ port: 0, host: '127.0.0.1' })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    await fake.close()
    await rm(root, { recursive: true, force: true })
  })
  const created = await fetch(`${core.url}/v1/core/profiles`, {
    method: 'POST',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'external-profile',
      name: 'External profile',
      uses: ['image.generate'],
      startupArgs: ['--checkpoint', 'external-only.safetensors'],
    }),
  })
  assert.equal(created.status, 201)
  const response = await fetch(`${core.url}/v1/images/generations`, {
    method: 'POST',
    headers: {
      ...AUTH,
      'Content-Type': 'application/json',
      'X-Tela-Core-Profile': 'external-profile',
      'X-Tela-Core-Runtime': inlineRuntime(['--checkpoint', 'ignored-for-external.safetensors']),
    },
    body: JSON.stringify({ prompt: 'test' }),
  })
  // The external engine owns its startup configuration; conflicting Core
  // selection headers still fail before anything reaches Tela.
  assert.equal(response.status, 400)
  assert.equal(fake.captures.length, 0)

  const accepted = await fetch(`${core.url}/v1/images/generations`, {
    method: 'POST',
    headers: {
      ...AUTH,
      'Content-Type': 'application/json',
      'X-Tela-Core-Profile': 'external-profile',
    },
    body: JSON.stringify({ prompt: 'test' }),
  })
  assert.equal(accepted.status, 200)
  const captured = fake.captures.find((item) => item.path === '/v1/images/generations')
  assert.ok(captured)
  assert.equal(captured.headers['x-tela-core-profile'], undefined)
  assert.equal(captured.headers['x-tela-core-runtime'], undefined)
})
