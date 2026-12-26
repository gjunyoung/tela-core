import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { TelaCoreV2 } from '../src/v2/core.js'
import { validateV2Config } from '../src/v2/config.js'
import { ActivityLedger } from '../src/v2/activity.js'
import { startFakeTela } from './helpers.mjs'

const noopLogger = { debug() {}, info() {}, warn() {}, error() {} }
const AUTH = { Authorization: 'Bearer core-token' }

test('activity ledger tracks image/video requests with profile source and error summary, and persists', async (t) => {
  const fake = await startFakeTela({ version: '0.6.1' })
  t.after(() => fake.close())
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'tela-core-activity-'))
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

  const config = validateV2Config({
    schemaVersion: 2,
    server: { token: 'core-token' },
    tela: { mode: 'external', baseUrl: fake.baseUrl, apiKey: 'tela-secret' },
    core: { dataDir },
  })
  const core = new TelaCoreV2({ config, logger: noopLogger })
  t.after(() => core.stop())
  await core.start({ port: 0, host: '127.0.0.1' })

  async function api(pathname, { method = 'GET', body, headers = {}, auth = true } = {}) {
    return fetch(`${core.url}${pathname}`, {
      method,
      headers: {
        ...(auth ? AUTH : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  }

  // Unauthenticated ledger access is rejected by Core auth.
  const unauth = await api('/v1/core/activity', { auth: false })
  assert.equal(unauth.status, 401)

  // Successful image generation via default route.
  const imgOk = await api('/v1/images/generations', {
    method: 'POST',
    headers: { 'X-Tela-Core-Client': 'WorkBuddy' },
    body: { prompt: 'a cat on a windowsill', response_format: 'b64_json' },
  })
  assert.equal(imgOk.status, 200)
  const activityHeaderId = imgOk.headers.get('x-tela-core-activity-id')
  assert.ok(activityHeaderId && activityHeaderId.startsWith('act_'))

  // Failed image generation records upstream error message.
  const imgFail = await api('/v1/images/generations', {
    method: 'POST',
    body: { prompt: 'fail-this-request' },
  })
  assert.equal(imgFail.status, 400)

  // Custom client header must not leak to the upstream Tela engine.
  const imgCapture = fake.captures.find((c) => c.path === '/v1/images/generations' && c.body?.prompt === 'a cat on a windowsill')
  assert.ok(imgCapture)
  assert.equal(imgCapture.headers['x-tela-core-client'], undefined)
  assert.equal(imgCapture.headers['x-tela-core-activity-id'], undefined)

  const listed = await (await api('/v1/core/activity?limit=10')).json()
  assert.equal(listed.items.length, 2)
  const okRow = listed.items.find((r) => r.id === activityHeaderId)
  assert.equal(okRow.status, 'succeeded')
  assert.equal(okRow.use, 'image.generate')
  assert.equal(okRow.client, 'WorkBuddy')
  assert.equal(okRow.profileSource, 'default')
  assert.ok(Number.isFinite(okRow.durationMs) && okRow.durationMs >= 0)

  const failRow = listed.items.find((r) => r.status === 'failed')
  assert.ok(failRow)
  assert.equal(failRow.error.message, 'Test rejection')
  assert.equal(failRow.use, 'image.generate')

  // CLI report-back attaches final local file path (absolute only).
  const outputFile = path.join(dataDir, 'out-image.png')
  const badReport = await api('/v1/core/activity/report', {
    method: 'POST',
    body: { activityId: activityHeaderId, file: 'relative-only.png' },
  })
  assert.equal((await badReport.json()).ok, false)

  const goodReport = await api('/v1/core/activity/report', {
    method: 'POST',
    body: { activityId: activityHeaderId, file: outputFile },
  })
  assert.equal((await goodReport.json()).ok, true)
  const afterReport = await (await api('/v1/core/activity')).json()
  assert.equal(afterReport.items.find((r) => r.id === activityHeaderId).file, outputFile)

  await core.stop()

  // New ActivityLedger on same dataDir keeps terminal rows and files.
  const reloaded = new ActivityLedger({ dataDir, logger: noopLogger })
  await reloaded.init()
  const persisted = reloaded.list()
  assert.equal(persisted.length, 2)
  assert.equal(persisted.find((r) => r.id === activityHeaderId).file, outputFile)
})

test('ActivityLedger marks unfinished rows interrupted on restart and enforces cap', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'tela-core-activity-cap-'))
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

  const ledger = new ActivityLedger({ dataDir, maxItems: 60, logger: noopLogger })
  await ledger.init()
  for (let i = 0; i < 80; i += 1) {
    const row = ledger.begin({ kind: 'image', use: 'image.generate', client: 'test' })
    if (i % 10 !== 0) ledger.update(row.id, { status: 'succeeded' })
  }
  await ledger.flush()

  const restarted = new ActivityLedger({ dataDir, maxItems: 60, logger: noopLogger })
  await restarted.init()
  const items = restarted.list({ limit: 500 })
  assert.equal(items.length, 60, 'ledger capped at maxItems')
  const statuses = new Set(items.map((i) => i.status))
  assert.deepEqual([...statuses].sort(), ['interrupted', 'succeeded'])
  const interrupted = items.filter((i) => i.status === 'interrupted')
  assert.ok(interrupted.every((i) => i.error?.code === 'core_restarted' && i.durationMs !== null))
})
