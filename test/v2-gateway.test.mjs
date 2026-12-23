import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { TelaCoreV2 } from '../src/v2/core.js'
import { validateV2Config } from '../src/v2/config.js'
import { startFakeTela } from './helpers.mjs'

const noopLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}

function configFor(baseUrl, maxBodyBytes = 4096, dataDir = 'D:\\CoreData') {
  return validateV2Config({
    schemaVersion: 2,
    server: { token: 'core-token', maxBodyBytes },
    tela: { mode: 'external', baseUrl, apiKey: 'tela-secret' },
    core: { dataDir },
  })
}

test('v2 gateway proxies the official Tela surface with Core auth', async (t) => {
  const fake = await startFakeTela()
  t.after(() => fake.close())
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-gateway-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const core = new TelaCoreV2({ config: configFor(fake.baseUrl, 4096, root), logger: noopLogger })
  t.after(() => core.stop())
  await core.start({ port: 0, host: '127.0.0.1' })

  const health = await fetch(`${core.url}/health`)
  assert.equal(health.status, 200)
  assert.equal((await health.json()).version, '0.5.26')

  const unauthorized = await fetch(`${core.url}/v1/models`)
  assert.equal(unauthorized.status, 401)
  assert.equal((await unauthorized.json()).error.code, 'invalid_api_key')

  const models = await fetch(`${core.url}/v1/models`, {
    headers: { Authorization: 'Bearer core-token' },
  })
  assert.equal(models.status, 200)
  assert.deepEqual(await models.json(), { object: 'list', data: [] })

  const generated = await fetch(`${core.url}/v1/images/generations`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer core-token',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'image-model.safetensors',
      prompt: 'gateway test image',
      n: 1,
      response_format: 'b64_json',
    }),
  })
  assert.equal(generated.status, 200)
  const imageBody = await generated.json()
  assert.equal(imageBody.data.length, 1)
  const capture = fake.captures.find((item) => item.path === '/v1/images/generations')
  assert.ok(capture)
  assert.equal(capture.headers.authorization, 'Bearer tela-secret', 'Core token must not leak to Tela')
  assert.equal(capture.body.model, 'image-model.safetensors')
  assert.equal(capture.body.prompt, 'gateway test image')
  assert.equal(capture.body.response_format, 'b64_json')
  assert.match(capture.headers['content-length'], /^\d+$/)

  const free = await fetch(`${core.url}/free`, {
    method: 'POST',
    headers: { 'x-api-key': 'core-token' },
  })
  assert.equal(free.status, 200)
  assert.deepEqual(await free.json(), { ok: true })

  const failed = await fetch(`${core.url}/v1/images/generations`, {
    method: 'POST',
    headers: { Authorization: 'Bearer core-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'fail-this-request' }),
  })
  assert.equal(failed.status, 400)
  assert.equal((await failed.json()).error.code, 'test_bad_request')

  const status = await fetch(`${core.url}/v1/core/status`, {
    headers: { Authorization: 'Bearer core-token' },
  })
  assert.equal(status.status, 200)
  const statusBody = await status.json()
  assert.equal(statusBody.service, 'tela-core')
  assert.equal(statusBody.engine.mode, 'external')

  const overLimit = await fetch(`${core.url}/v1/images/generations`, {
    method: 'POST',
    headers: { Authorization: 'Bearer core-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'x'.repeat(8192) }),
  })
  assert.equal(overLimit.status, 413)
  assert.equal((await overLimit.json()).error.code, 'payload_too_large')
})

test('v2 gateway exposes Core engine control endpoints', async (t) => {
  const fake = await startFakeTela()
  t.after(() => fake.close())
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-gateway-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const core = new TelaCoreV2({ config: configFor(fake.baseUrl, 4096, root), logger: noopLogger })
  t.after(() => core.stop())
  await core.start({ port: 0, host: '127.0.0.1' })
  const headers = { Authorization: 'Bearer core-token' }

  const start = await fetch(`${core.url}/v1/core/engine/start`, { method: 'POST', headers })
  assert.equal(start.status, 200)
  assert.equal((await start.json()).engine.status, 'external')

  const free = await fetch(`${core.url}/v1/core/engine/free`, { method: 'POST', headers })
  assert.equal(free.status, 200)
  assert.deepEqual((await free.json()).result, { ok: true })

  const stopped = await fetch(`${core.url}/v1/core/engine/stop`, { method: 'POST', headers })
  assert.equal(stopped.status, 200)
  assert.equal((await stopped.json()).engine.status, 'external')
})
