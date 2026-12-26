import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createServer, listen } from '../src/v2/server.js'
import { RequestGate } from '../src/v2/gate.js'
import { ArtifactStore } from '../src/v2/artifacts.js'
import { ActivityLedger } from '../src/v2/activity.js'
import { runtimeFromProfile } from '../src/v2/runtime.js'
import { CoreError } from '../src/errors.js'
import { startFakeTela, waitFor, FAKE_VIDEO_MP4, PNG_1X1 } from './helpers.mjs'

const noopLogger = { debug() {}, info() {}, warn() {}, error() {} }
const AUTH = { Authorization: 'Bearer core-token' }

async function buildRig(t, { videoCompleteAfterPolls = 1 } = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'tela-core-artifacts-'))
  const telaServers = []
  const launchFake = async () => {
    const s = await startFakeTela({ apiKey: 'tela-secret', videoCompleteAfterPolls })
    telaServers.push(s)
    return s
  }
  const first = await launchFake()

  const profilesList = [
    { id: 'pa', name: 'Profile A', uses: ['video.text'], startupArgs: ['--checkpoint', 'a.safetensors'] },
    { id: 'pb', name: 'Profile B', uses: ['video.keyframe'], startupArgs: ['--checkpoint', 'b.safetensors'] },
  ]
  const defaults = { 'video.text': 'pa', 'video.keyframe': 'pb' }
  const profiles = {
    list: () => ({ profiles: profilesList, defaults: { ...defaults } }),
    getDefaults: () => ({ ...defaults }),
    get: (id) => {
      const found = profilesList.find((p) => p.id === id)
      if (!found) throw new CoreError('profile_not_found', `Profile not found: ${id}`, { status: 404 })
      return found
    },
    resolveForCapability: (use) => {
      const id = defaults[use]
      const found = profilesList.find((p) => p.id === id)
      if (!found) throw new CoreError('profile_not_configured', `No default profile for ${use}`, { status: 409 })
      return found
    },
  }

  const runtimeA = runtimeFromProfile(profilesList[0])
  const artifacts = new ArtifactStore({ dataDir, fetchImpl: globalThis.fetch, logger: noopLogger })
  const activity = new ActivityLedger({ dataDir, logger: noopLogger })
  await artifacts.init()
  await activity.init()

  const engine = {
    mode: 'managed',
    status: 'ready',
    activeRuntime: runtimeA,
    client: { baseUrl: first.baseUrl, apiKey: 'tela-secret' },
    logs: [],
    runtimeMatches(runtime) {
      const key = runtime?.key || ''
      return this.status === 'ready' && this.activeRuntime?.key === key
    },
    ensure() {
      return this.client
    },
    // Simulate real serve process switch: old process (and its in-memory job
    // table) is destroyed, and a brand-new process starts for the new profile.
    async activateRuntime(runtime) {
      if (engine.activeRuntime?.key === runtime.key) return engine.client
      const oldClient = engine.client
      const serverToKill = telaServers.find((s) => s.baseUrl === oldClient.baseUrl)
      if (serverToKill) await serverToKill.close()
      const fresh = await launchFake()
      engine.client = { baseUrl: fresh.baseUrl, apiKey: 'tela-secret' }
      engine.activeRuntime = runtime
      engine.status = 'ready'
      return engine.client
    },
  }

  // Mirror core.js wiring.
  activity && artifacts && (artifacts.onJobSnapshot = (jobView, meta = {}) => {
    activity.applyVideoView(jobView, meta.activityId)
  })
  engine.onBeforeEngineStop = async (client) => {
    await artifacts.harvest(client, { budgetMs: 8000 })
    await artifacts.flush()
  }

  // Hook real _stopChild-equivalent harvest into mock activateRuntime.
  const origActivate = engine.activateRuntime.bind(engine)
  engine.activateRuntime = async (runtime) => {
    const oldClient = engine.client
    if (engine.activeRuntime?.key !== runtime.key && engine.status === 'ready') {
      // Real EngineManager drains /health jobs_queued & jobs_in_progress before
      // stopping serve; fake engine advances job state when polled individually.
      const headers = { Authorization: `Bearer ${oldClient.apiKey}` }
      const listRes = await fetch(`${oldClient.baseUrl}/v1/videos?limit=100`, { headers })
      if (listRes.ok) {
        const payload = await listRes.json()
        for (const job of payload.data || []) {
          if (job.status !== 'completed' && job.status !== 'failed') {
            await fetch(`${oldClient.baseUrl}/v1/videos/${encodeURIComponent(job.id)}`, { headers })
          }
        }
      }
      await engine.onBeforeEngineStop(oldClient)
    }
    return origActivate(runtime)
  }

  const server = createServer({
    config: {
      server: { token: 'core-token', maxBodyBytes: 64 * 1024 * 1024, port: 0 },
      tela: { mode: 'managed', startupArgs: [] },
      core: { dataDir },
    },
    engine,
    registry: { models: [], loadedAt: null },
    gate: new RequestGate(),
    profiles,
    features: null,
    tasks: null,
    artifacts,
    activity,
    logger: noopLogger,
  })
  await listen(server, 0, '127.0.0.1')
  const baseUrl = `http://127.0.0.1:${server.address().port}`

  t.after(async () => {
    await new Promise((resolve) => server.close(() => resolve()))
    server.closeAllConnections?.()
    for (const s of telaServers) await s.close().catch(() => undefined)
    await artifacts.drain(5000).catch(() => undefined)
    await activity.flush().catch(() => undefined)
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  async function api(pathname, { method = 'GET', body, headers = {}, auth = true } = {}) {
    return fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        ...(auth ? AUTH : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  }

  return { api, engine, artifacts, activity, runtimeA }
}

test('use_required explains both official options and --profile alone passes through', async (t) => {
  const { api, activity } = await buildRig(t)
  const missing = await api('/v1/videos', { method: 'POST', body: { prompt: 'no use' } })
  assert.equal(missing.status, 400)
  const err = (await missing.json()).error
  assert.equal(err.code, 'use_required')
  assert.match(err.message, /X-Tela-Core-Use/)
  assert.match(err.message, /X-Tela-Core-Profile/)
  assert.match(err.message, /tela-core CLI/)

  const withProfileOnly = await api('/v1/videos', {
    method: 'POST',
    headers: { 'X-Tela-Core-Profile': 'pb', 'X-Tela-Core-Client': 'ExternalBot' },
    body: { prompt: 'profile only pass through' },
  })
  assert.equal(withProfileOnly.status, 202)
  const job = await withProfileOnly.json()
  const rows = activity.list()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].jobId, job.id)
  assert.equal(rows[0].profileId, 'pb')
  assert.equal(rows[0].profileSource, 'explicit')
  assert.equal(rows[0].client, 'ExternalBot')
})

test('finished and unpolled videos survive a profile switch that kills the old engine', async (t) => {
  const { api, engine, activity } = await buildRig(t)

  // 1) Polled to completion, background archive kicks in.
  const submit1 = await api('/v1/videos', {
    method: 'POST',
    headers: { 'X-Tela-Core-Use': 'video.text' },
    body: { prompt: 'video one on profile A' },
  })
  const vid1 = (await submit1.json()).id
  const poll1 = await api(`/v1/videos/${vid1}`)
  assert.equal((await poll1.json()).status, 'completed')

  // 2) Completed on engine, but Agent has NOT polled status yet before switch.
  const submit2 = await api('/v1/videos', {
    method: 'POST',
    headers: { 'X-Tela-Core-Use': 'video.text' },
    body: { prompt: 'video two on profile A' },
  })
  const vid2 = (await submit2.json()).id

  // Image url-mode artifact also registered for relay caching.
  const imgRes = await api('/v1/images/generations', {
    method: 'POST',
    headers: { 'X-Tela-Core-Profile': 'pa' },
    body: { prompt: 'image one', response_format: 'url' },
  })
  assert.equal(imgRes.status, 200)
  const imgPayload = await imgRes.json()
  assert.match(imgPayload.data[0].url, /^\/v1\/images\//)
  const imageId = /\/v1\/images\/([^/]+)\/content/.exec(imgPayload.data[0].url)[1]

  // Switch to Profile B: closes old fake serve process, starting a fresh one.
  const switchRes = await api('/v1/videos', {
    method: 'POST',
    headers: { 'X-Tela-Core-Use': 'video.keyframe' },
    body: { prompt: 'force switch to profile B' },
  })
  assert.equal(switchRes.status, 202)
  assert.equal(engine.activeRuntime.profileId, 'pb')

  const status1 = await api(`/v1/videos/${vid1}`)
  assert.equal(status1.status, 200)
  assert.equal((await status1.json()).status, 'completed')

  const content1 = await api(`/v1/videos/${vid1}/content`)
  assert.equal(content1.status, 200)
  assert.deepEqual(Buffer.from(await content1.arrayBuffer()), FAKE_VIDEO_MP4)

  // Harvest-before-stop archived vid2 even though nobody polled it.
  const status2 = await api(`/v1/videos/${vid2}`)
  assert.equal(status2.status, 200)
  assert.equal((await status2.json()).status, 'completed')
  const content2 = await api(`/v1/videos/${vid2}/content`)
  assert.equal(content2.status, 200)
  assert.deepEqual(Buffer.from(await content2.arrayBuffer()), FAKE_VIDEO_MP4)

  // Image also retrieved from Core archive after old engine died.
  const imgContent = await api(`/v1/images/${imageId}/content`)
  assert.equal(imgContent.status, 200)
  assert.deepEqual(Buffer.from(await imgContent.arrayBuffer()), PNG_1X1)

  // Generation rows succeeded in the ledger.
  const rows = activity.list()
  const succeededJobIds = new Set(rows.filter((r) => r.status === 'succeeded').map((r) => r.jobId).filter(Boolean))
  assert.ok(succeededJobIds.has(vid1))
  assert.ok(succeededJobIds.has(vid2))
})

test('remix that would destroy a live source video on a different profile is rejected clearly', async (t) => {
  const { api, engine, activity } = await buildRig(t)
  const srcRes = await api('/v1/videos', {
    method: 'POST',
    headers: { 'X-Tela-Core-Use': 'video.text' },
    body: { prompt: 'source on A' },
  })
  const srcId = (await srcRes.json()).id
  await api(`/v1/videos/${srcId}`)

  const remix = await api(`/v1/videos/${srcId}/remix`, {
    method: 'POST',
    headers: { 'X-Tela-Core-Profile': 'pb' },
    body: { prompt: 'try remix on profile B' },
  })
  assert.equal(remix.status, 409)
  assert.equal((await remix.json()).error.code, 'source_runtime_mismatch')
  assert.equal(engine.activeRuntime.profileId, 'pa', 'engine must not switch away from live source')

  // With same runtime key (or omitted profile falling back to active), remix is not blocked by guard.
  void activity
})
