import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { TelaCoreV2 } from '../src/v2/core.js'
import { loadV2Config, saveV2Config, validateV2Config } from '../src/v2/config.js'
import { mergeConfigPatch, publicConfig } from '../src/v2/settings.js'
import { waitFor } from './helpers.mjs'

const noopLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}
const AUTH = { Authorization: 'Bearer core-token' }

function makeConfig(dataDir) {
  return validateV2Config({
    schemaVersion: 2,
    server: {
      host: '127.0.0.1',
      port: 0,
      token: 'core-token',
      maxBodyBytes: 256 * 1024 * 1024,
    },
    tela: {
      mode: 'external',
      baseUrl: 'http://127.0.0.1:65534',
      apiKey: 'tela-secret',
      healthTimeoutMs: 1000,
    },
    core: { dataDir },
  })
}

test('v2 config patch merges partial updates, preserves secrets and rejects unknown fields', () => {
  const current = makeConfig(path.join(os.tmpdir(), 'tela-core-v2-config-api-data'))
  const publicView = publicConfig(current, 'C:\\config.json')
  assert.equal(publicView.config.server.token, null)
  assert.equal(publicView.config.tela.apiKey, null)
  assert.equal(publicView.secrets.serverToken, true)
  assert.equal(publicView.secrets.telaApiKey, true)

  const patched = mergeConfigPatch(current, {
    server: { maxBodyBytes: 1024 * 1024 },
    tela: { healthTimeoutMs: 777, apiKey: null },
  })
  assert.equal(patched.server.maxBodyBytes, 1024 * 1024)
  assert.equal(patched.tela.healthTimeoutMs, 777)
  assert.equal(patched.server.token, current.server.token)
  assert.equal(patched.tela.apiKey, current.tela.apiKey)
  assert.throws(
    () => mergeConfigPatch(current, { unknown: true }),
    /Unknown config field/,
  )
  assert.throws(
    () => mergeConfigPatch(current, { tela: { startupArgs: ['--listen', '0.0.0.0:9999'] } }),
    /Core-managed flag/,
  )
  assert.throws(
    () => mergeConfigPatch(current, { schemaVersion: 3 }),
    /schemaVersion cannot be changed/,
  )
})

test('v2 config patch accepts a managed Tela cache directory', () => {
  const current = validateV2Config({
    schemaVersion: 2,
    server: { token: 'core-token' },
    tela: { mode: 'managed', exe: 'D:\\Tela\\bin\\tela.exe' },
    core: { dataDir: path.join(os.tmpdir(), 'tela-core-cache-dir') },
  })
  const patched = mergeConfigPatch(current, {
    tela: { cacheDir: 'D:\\Tela\\cache-custom' },
  })
  assert.equal(patched.tela.cacheDir, path.resolve('D:\\Tela\\cache-custom'))
})

test('v2 Core config API redacts secrets, persists partial updates and reports restartRequired', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-config-api-'))
  const configPath = path.join(root, 'config.json')
  const initial = makeConfig(root)
  await saveV2Config(configPath, initial)
  const config = await loadV2Config(configPath)
  const core = new TelaCoreV2({ config, configPath, logger: noopLogger })
  await core.start({ port: 0, host: '127.0.0.1' })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  })

  const unauthorized = await fetch(`${core.url}/v1/core/config`)
  assert.equal(unauthorized.status, 401)

  const initialResponse = await fetch(`${core.url}/v1/core/config`, { headers: AUTH })
  assert.equal(initialResponse.status, 200)
  const initialPayload = await initialResponse.json()
  assert.equal(initialPayload.config.server.token, null)
  assert.equal(initialPayload.config.tela.apiKey, null)
  assert.deepEqual(initialPayload.secrets, { serverToken: true, telaApiKey: true })
  assert.equal(initialPayload.configPath, configPath)
  assert.equal(initialPayload.restartRequired, false)

  const patch = await fetch(`${core.url}/v1/core/config`, {
    method: 'PUT',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      server: { maxBodyBytes: 1024 * 1024 },
      tela: { healthTimeoutMs: 777 },
    }),
  })
  assert.equal(patch.status, 200)
  const patched = await patch.json()
  assert.equal(patched.restartRequired, false)
  assert.deepEqual(patched.appliedFields, ['server.maxBodyBytes', 'tela.healthTimeoutMs'])
  assert.equal(patched.config.server.maxBodyBytes, 1024 * 1024)
  assert.equal(patched.config.tela.healthTimeoutMs, 777)
  assert.equal(patched.config.server.token, null)
  assert.equal(patched.config.tela.apiKey, null)
  assert.equal(core.config.server.maxBodyBytes, 1024 * 1024)
  assert.equal(core.engine.config.tela.healthTimeoutMs, 777)

  const second = await fetch(`${core.url}/v1/core/config`, {
    method: 'PUT',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ tela: { apiKey: 'replacement-key' } }),
  })
  assert.equal(second.status, 200)
  const secondPayload = await second.json()
  assert.equal(secondPayload.restartRequired, false)
  assert.equal(secondPayload.secrets.telaApiKey, true)
  assert.equal(secondPayload.config.tela.apiKey, null)
  assert.equal(core.engine.client.apiKey, 'replacement-key')

  const socketPatch = await fetch(`${core.url}/v1/core/config`, {
    method: 'PUT',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ server: { port: core.port + 1 } }),
  })
  assert.equal(socketPatch.status, 200)
  const socketPayload = await socketPatch.json()
  assert.equal(socketPayload.restartRequired, true)
  assert.deepEqual(socketPayload.appliedFields, [])
  assert.equal(core.config.server.port, 0)

  const persisted = await loadV2Config(configPath)
  assert.equal(persisted.server.token, 'core-token')
  assert.equal(persisted.server.maxBodyBytes, 1024 * 1024)
  assert.equal(persisted.server.port, core.port + 1)
  assert.equal(persisted.tela.healthTimeoutMs, 777)
  assert.equal(persisted.tela.apiKey, 'replacement-key')

  const readBack = await (await fetch(`${core.url}/v1/core/config`, { headers: AUTH })).json()
  assert.equal(readBack.config.server.maxBodyBytes, 1024 * 1024)
  assert.equal(readBack.config.tela.healthTimeoutMs, 777)
  assert.equal(readBack.restartRequired, true)

  const beforeInvalid = await readFile(configPath, 'utf8')
  const invalid = await fetch(`${core.url}/v1/core/config`, {
    method: 'PUT',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ unknown: true }),
  })
  assert.equal(invalid.status, 400)
  assert.equal((await invalid.json()).error.code, 'invalid_config')
  assert.equal(await readFile(configPath, 'utf8'), beforeInvalid)
})

test('v2 config hot-applies modelsDir so model-assets scan updates without Core restart', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-modelsdir-hot-'))
  const modelsA = path.join(root, 'models-a')
  const modelsB = path.join(root, 'models-b')
  await mkdir(modelsA, { recursive: true })
  await mkdir(path.join(modelsA, 'diffusion_models'), { recursive: true })
  await writeFile(path.join(modelsA, 'diffusion_models', 'a.safetensors'), 'a')
  await mkdir(path.join(modelsB, 'checkpoints', 'sub'), { recursive: true })
  await mkdir(path.join(modelsB, 'unet'), { recursive: true })
  await writeFile(path.join(modelsB, 'checkpoints', 'sub', 'ckpt.safetensors'), 'ckpt')
  await writeFile(path.join(modelsB, 'unet', 'dit.safetensors'), 'dit')
  await writeFile(path.join(modelsB, 'checkpoints', 'ignore.gguf'), 'gguf')
  const configPath = path.join(root, 'config.json')
  const initial = makeConfig(root)
  await saveV2Config(configPath, initial)
  const config = await loadV2Config(configPath)
  config.tela.modelsDir = modelsA
  await saveV2Config(configPath, config)
  const core = new TelaCoreV2({ config: await loadV2Config(configPath), configPath, logger: noopLogger })
  await core.start({ port: 0, host: '127.0.0.1' })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  })

  const before = await (await fetch(`${core.url}/v1/core/model-assets`, { headers: AUTH })).json()
  assert.deepEqual(before.models.map((m) => m.name), ['a.safetensors'])

  const put = await fetch(`${core.url}/v1/core/config`, {
    method: 'PUT',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ tela: { modelsDir: modelsB } }),
  })
  assert.equal(put.status, 200)
  const putBody = await put.json()
  assert.equal(putBody.restartRequired, false)
  assert.ok(putBody.appliedFields.includes('tela.modelsDir'))

  const after = await (await fetch(`${core.url}/v1/core/model-assets`, { headers: AUTH })).json()
  assert.equal(after.modelsDir, modelsB)
  assert.deepEqual(after.models.map((m) => m.name).sort(), ['dit.safetensors', 'sub/ckpt.safetensors'])
})

test('v2 Core shutdown endpoint requires auth and stops the Core server', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-shutdown-'))
  const config = makeConfig(root)
  const core = new TelaCoreV2({ config, logger: noopLogger })
  await core.start({ port: 0, host: '127.0.0.1' })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  })

  const unauthorized = await fetch(`${core.url}/v1/core/shutdown`, { method: 'POST' })
  assert.equal(unauthorized.status, 401)
  assert.equal(core.started, true)

  const accepted = await fetch(`${core.url}/v1/core/shutdown`, {
    method: 'POST',
    headers: AUTH,
  })
  assert.equal(accepted.status, 202)
  assert.deepEqual(await accepted.json(), { ok: true, stopping: true })
  await waitFor(() => core.started === false && core.stopping === false, { timeoutMs: 5000 })
  await assert.rejects(fetch(`${core.url}/v1/core/status`, { headers: AUTH }))
})

test('v2 Core resource API persists limits and exposes them on engine status', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-resources-'))
  const configPath = path.join(root, 'config.json')
  const initial = validateV2Config({
    schemaVersion: 2,
    server: { token: 'core-token' },
    tela: {
      mode: 'managed',
      exe: 'D:\\Tela\\bin\\tela.exe',
      startupArgs: ['--spark', 'on'],
    },
    core: { dataDir: root },
  })
  await saveV2Config(configPath, initial)
  const core = new TelaCoreV2({
    config: await loadV2Config(configPath),
    configPath,
    logger: noopLogger,
  })
  await core.start({ port: 0, host: '127.0.0.1' })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  })

  const update = await fetch(`${core.url}/v1/core/resources`, {
    method: 'PUT',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ vramBudget: '8gb', gpuLimit: 70 }),
  })
  assert.equal(update.status, 200)
  const payload = await update.json()
  assert.deepEqual(payload.resources, { vramBudget: '8gb', gpuLimit: 70 })
  assert.deepEqual(payload.engine.resources, {
    vramBudget: '8gb',
    gpuLimit: 70,
  })

  const persisted = await loadV2Config(configPath)
  assert.equal(persisted.tela.vramBudget, '8gb')
  assert.equal(persisted.tela.gpuLimit, 70)

  const status = await (
    await fetch(`${core.url}/v1/core/status`, { headers: AUTH })
  ).json()
  assert.deepEqual(status.engine.resources, {
    vramBudget: '8gb',
    gpuLimit: 70,
  })
  const configResponse = await (
    await fetch(`${core.url}/v1/core/config`, { headers: AUTH })
  ).json()
  assert.equal(configResponse.config.tela.vramBudget, '8gb')
  assert.equal(configResponse.config.tela.gpuLimit, 70)
  assert.equal(configResponse.restartRequired, false)

  const beforeInvalid = await readFile(configPath, 'utf8')
  for (const body of [
    { gpuLimit: 5 },
    { vramBudget: 'too-much' },
    { unknown: true },
    {},
  ]) {
    const invalid = await fetch(`${core.url}/v1/core/resources`, {
      method: 'PUT',
      headers: { ...AUTH, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.equal(invalid.status, 400, JSON.stringify(body))
  }
  assert.equal(await readFile(configPath, 'utf8'), beforeInvalid)
})

test('v2 Core resource API rejects external Tela engines', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-resources-ext-'))
  const config = makeConfig(root)
  const core = new TelaCoreV2({ config, logger: noopLogger })
  await core.start({ port: 0, host: '127.0.0.1' })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  })

  const update = await fetch(`${core.url}/v1/core/resources`, {
    method: 'PUT',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ vramBudget: '8gb', gpuLimit: 70 }),
  })
  assert.equal(update.status, 409)
  assert.equal((await update.json()).error.code, 'external_engine')
  assert.equal(core.config.tela.vramBudget, 'auto')
  assert.equal(core.config.tela.gpuLimit, 100)
})
