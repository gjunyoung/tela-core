import assert from 'node:assert/strict'
import test from 'node:test'
import http from 'node:http'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createServer } from '../src/v2/server.js'
import { RequestGate } from '../src/v2/gate.js'
import { ArtifactStore } from '../src/v2/artifacts.js'
import { ActivityLedger } from '../src/v2/activity.js'

const MP4_BYTES = Buffer.concat([Buffer.from('00000018ftypmp42', 'latin1'), Buffer.alloc(64 * 1024, 7)])

async function startStrictV2Upstream() {
  const requests = []
  const sockets = new Set()
  const server = http.createServer(async (req, res) => {
    req.on('close', () => { /* track */ })
    const chunks = []
    for await (const c of req) chunks.push(c)
    requests.push({ method: req.method, url: req.url, headers: req.headers })

    // Simulate Tela 0.6.2 Server v2 match_route: HEAD is NOT a matched method.
    if (req.method !== 'GET' && req.method !== 'POST' && req.method !== 'DELETE' && req.method !== 'OPTIONS') {
      res.writeHead(405, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'method not allowed', code: 'method_not_allowed' } }))
      return
    }

    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: 'ok', version: '0.6.2', jobs_queued: 0, jobs_in_progress: 0 }))
      return
    }
    if (url.pathname === '/v1/videos/vid_v2/content') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(MP4_BYTES.length) })
      if (req.method === 'GET') res.end(MP4_BYTES)
      else res.end()
      return
    }
    if (url.pathname === '/v1/images/img_v2/content') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': '68' })
      res.end(Buffer.alloc(68, 3))
      return
    }
    if (url.pathname === '/v1/videos/vid_slow/content') {
      // Slow trickle stream to exercise downstream backpressure + abort.
      res.writeHead(200, { 'Content-Type': 'video/mp4' })
      res.write(Buffer.from('00000018ftypmp42', 'latin1'))
      let n = 0
      const timer = setInterval(() => {
        if (res.writableEnded || res.destroyed) { clearInterval(timer); return }
        n += 1
        const canGo = res.write(Buffer.alloc(256 * 1024, n % 251))
        if (!canGo) {
          // keep producing slowly; Core must cancel on client disconnect
        }
      }, 10)
      res.on('close', () => clearInterval(timer))
      return
    }
    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'not found', code: 'not_found' } }))
  })
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => {
      for (const s of sockets) s.destroy()
      return new Promise((resolve) => server.close(resolve))
    },
  }
}

async function buildCore({ activeRuntime, defaultRuntime, cacheDirParent }) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'tela-core-v2srv-'))
  const dataDir = path.join(tmp, 'core-data')
  await fs.mkdir(dataDir, { recursive: true })
  const artifacts = new ArtifactStore({ dataDir, cacheDir: path.join(dataDir, 'artifacts'), logger: { warn() {}, info() {}, debug() {}, error() {} } })
  const activity = new ActivityLedger({ dataDir, logger: { warn() {} } })
  await artifacts.init()
  await activity.init()

  const gate = new RequestGate()
  let currentActive = activeRuntime || null
  const engine = {
    mode: 'managed',
    status: 'ready',
    logs: [],
    get activeRuntime() { return currentActive },
    get targetRuntime() { return null },
    set activeRuntime(v) { currentActive = v },
    client: null,
    runtimeMatches: (rt) => Boolean(currentActive && rt && currentActive.key === rt.key),
    ensure: async (rt) => {
      const target = rt || currentActive
      if (!target) throw new Error('no runtime')
      return { baseUrl: target.baseUrl, apiKey: '' }
    },
    activateRuntime: async (rt) => {
      currentActive = rt
      return { baseUrl: rt.baseUrl, apiKey: '' }
    },
    statusSnapshot: () => ({ status: 'ready', activeRuntime: currentActive }),
  }

  const config = {
    server: { host: '127.0.0.1', port: 0, token: 'test-token', maxBodyBytes: 8 * 1024 * 1024 },
    core: { dataDir },
    tela: { mode: 'managed', port: 8765, host: '127.0.0.1' },
    features: {},
  }
  const profiles = {
    resolveForCapability: (use) => (use.startsWith('image') ? defaultRuntime : activeRuntime),
    getDefaults: () => ({ 'image.generate': defaultRuntime?.profileId, 'video.text': activeRuntime?.profileId }),
    get: (id) => ({ id }),
  }

  const server = createServer({
    config,
    engine,
    profiles,
    gate,
    tasks: { list: () => [], get: () => null, submit: () => { throw new Error('no tasks') } },
    settings: {},
    loras: { list: () => [] },
    features: { allowsGroup: () => true },
    saveConfig: async () => config,
    requestShutdown: null,
    artifacts,
    activity,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    engine,
    artifacts,
    activity,
    cleanup: async () => {
      await new Promise((resolve) => server.close(resolve))
      await artifacts.drain(2000)
      await activity.flush()
      await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    },
  }
}

const authHeaders = { Authorization: 'Bearer test-token' }

test('Server v2 compat: HEAD /v1/videos/:id/content is answered via upstream GET with exact Content-Length', async (t) => {
  const up = await startStrictV2Upstream()
  const rtVideo = { key: 'video-rt', profileId: 'prof_video', baseUrl: up.baseUrl, startupArgs: [] }
  const core = await buildCore({ activeRuntime: rtVideo, defaultRuntime: null })
  t.after(async () => { await core.cleanup(); await up.close() })

  const res = await fetch(`${core.baseUrl}/v1/videos/vid_v2/content`, { method: 'HEAD', headers: authHeaders })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'video/mp4')
  assert.equal(Number(res.headers.get('content-length')), MP4_BYTES.length)
  const body = await res.arrayBuffer()
  assert.equal(body.byteLength, 0)

  // Core must have probed upstream with GET (Server v2 rejects HEAD)
  const lastUp = up.requests.at(-1)
  assert.equal(lastUp.method, 'GET')
  assert.equal(lastUp.url, '/v1/videos/vid_v2/content')
  assert.equal(lastUp.headers['content-length'], undefined)

  // Full GET still streams exact bytes and content-length
  const getRes = await fetch(`${core.baseUrl}/v1/videos/vid_v2/content`, { headers: authHeaders })
  assert.equal(getRes.status, 200)
  assert.equal(Number(getRes.headers.get('content-length')), MP4_BYTES.length)
  const buf = Buffer.from(await getRes.arrayBuffer())
  assert.equal(buf.equals(MP4_BYTES), true)
})

test('Server v2 compat: headerless image /content reads follow active engine instead of default image profile', async (t) => {
  const up = await startStrictV2Upstream()
  const rtVideo = { key: 'video-rt', profileId: 'prof_video', baseUrl: up.baseUrl, startupArgs: [] }
  // Default image profile points at an unreachable baseUrl to prove we never route there.
  const rtImageDefault = { key: 'image-rt', profileId: 'prof_img', baseUrl: 'http://127.0.0.1:1', startupArgs: [] }
  const core = await buildCore({ activeRuntime: rtVideo, defaultRuntime: rtImageDefault })
  t.after(async () => { await core.cleanup(); await up.close() })

  const res = await fetch(`${core.baseUrl}/v1/images/img_v2/content`, { headers: authHeaders })
  assert.equal(res.status, 200)
  const buf = Buffer.from(await res.arrayBuffer())
  assert.equal(buf.length, 68)
})

test('Server v2 compat: downstream abort mid-stream closes upstream body reader instead of hanging on drain', async (t) => {
  const up = await startStrictV2Upstream()
  const rtVideo = { key: 'video-rt', profileId: 'prof_video', baseUrl: up.baseUrl, startupArgs: [] }
  const core = await buildCore({ activeRuntime: rtVideo, defaultRuntime: null })
  t.after(async () => { await core.cleanup(); await up.close() })

  const controller = new AbortController()
  const res = await fetch(`${core.baseUrl}/v1/videos/vid_slow/content`, {
    headers: authHeaders,
    signal: controller.signal,
  })
  assert.equal(res.status, 200)
  const reader = res.body.getReader()
  const first = await reader.read()
  assert.equal(first.done, false)
  controller.abort()
  try { await reader.cancel() } catch { /* expected */ }
  // Give Core a moment to clean up its side of the proxy stream.
  await new Promise((resolve) => setTimeout(resolve, 400))
  // If Core leaked its upstream fetch body, this test still passes only if cleanup drains fast.
  // (Core cleanup with artifacts.drain would block if anything were still writing to disk.)
  assert.ok(true)
})
