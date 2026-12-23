import http from 'node:http'

export const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
export const FAKE_VIDEO_MP4 = Buffer.from('fake-mp4-result')

export async function waitFor(predicate, { timeoutMs = 5000, intervalMs = 25 } = {}) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await predicate()
    if (value) return value
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function sendJson(res, status, payload, headers = {}) {
  const text = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(text),
    ...headers,
  })
  res.end(text)
}

function sendError(res, status, code, message) {
  sendJson(res, status, { error: { code, message } })
}

function authorized(req, apiKey) {
  if (!apiKey) return true
  const authorization = req.headers.authorization
  if (typeof authorization === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim())
    if (match && match[1] === apiKey) return true
  }
  return req.headers['x-api-key'] === apiKey
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

export async function startFakeTela({
  apiKey = 'tela-secret',
  version = '0.5.26',
  png = PNG_1X1,
  delayMs = 0,
  videoBytes = FAKE_VIDEO_MP4,
  videoCompleteAfterPolls = 2,
  videoPreview = PNG_1X1,
  models = [],
  refmods = [],
  extraHealth = {},
  videoEventsDelayMs = 5,
  corsOrigin = '',
} = {}) {
  const captures = []
  let active = 0
  let maxActive = 0
  let nextVideoId = 0
  let nextImageId = 0
  let jobsQueued = 0
  let jobsInProgress = 0
  const videoJobs = new Map()
  const imageArtifacts = new Map()

  function healthPayload() {
    return {
      status: 'ok',
      ok: true,
      ready: true,
      version,
      abi_version: 5,
      gpu: 'test-gpu',
      jobs_queued: jobsQueued,
      jobs_in_progress: jobsInProgress,
      vram_loaded: false,
      ...extraHealth,
    }
  }

  function imageView(item) {
    return {
      ...(item.b64_json ? { b64_json: item.b64_json } : {}),
      ...(item.url ? { url: item.url } : {}),
    }
  }

  function videoView(state) {
    const base = {
      id: state.id,
      frames: state.frames,
      size: state.size,
      prompt: state.prompt,
      remixed_from_video_id: state.remixedFrom,
      created_at: state.createdAt,
    }
    if (state.failed) {
      return {
        ...base,
        status: 'failed',
        progress: 0,
        preview_available: false,
        error: { type: 'test_video_failure', code: 'test_video_failed', message: 'Test video failure' },
      }
    }
    if (state.completed) {
      return {
        ...base,
        status: 'completed',
        progress: 100,
        preview_available: false,
      }
    }
    return {
      ...base,
      status: state.polls > 0 ? 'in_progress' : 'queued',
      progress: Math.min(99, Math.round((state.polls / Math.max(1, videoCompleteAfterPolls)) * 100)),
      preview_available: state.polls > 0,
    }
  }

  function makeVideoState(id, { raw, parsed }) {
    return {
      id,
      polls: 0,
      fail: raw.includes('fail-video-request'),
      completed: false,
      failed: false,
      prompt: parsed && typeof parsed.prompt === 'string' ? parsed.prompt : '',
      remixedFrom: null,
      frames: parsed && parsed.frames !== undefined ? parsed.frames : 73,
      size: parsed && parsed.size ? String(parsed.size) : '512x512',
      createdAt: Math.floor(Date.now() / 1000),
    }
  }

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname
    const method = req.method || 'GET'

    if (method === 'GET' && pathname === '/health') {
      sendJson(res, 200, healthPayload())
      return
    }
    if (method === 'GET' && pathname === '/livez') {
      sendJson(res, 200, { status: 'ok', alive: true })
      return
    }
    if (method === 'GET' && pathname === '/readyz') {
      sendJson(res, 200, { status: 'ok', ready: true })
      return
    }
    if (method === 'GET' && pathname === '/metrics') {
      const text = [
        'tela_ready 1',
        `tela_jobs_queued ${jobsQueued}`,
        `tela_jobs_active ${jobsInProgress}`,
        'tela_requests_total 0',
        'tela_renders_total 0',
        'tela_vram_free_bytes 0',
        '',
      ].join('\n')
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4' })
      res.end(text)
      return
    }
    if (method === 'OPTIONS' && corsOrigin && (pathname === '/free' || pathname.startsWith('/v1/'))) {
      captures.push({ method, path: pathname, headers: { ...req.headers } })
      const origin = req.headers.origin
      const headers = origin === corsOrigin
        ? {
            'Access-Control-Allow-Origin': corsOrigin,
            'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': 'Authorization, Content-Type, x-api-key',
          }
        : {}
      res.writeHead(204, headers)
      res.end()
      return
    }

    if (apiKey && !authorized(req, apiKey)) {
      sendJson(res, 401, {
        error: { type: 'authentication_error', code: 'invalid_api_key', message: 'Invalid API key' },
      }, { 'WWW-Authenticate': 'Bearer' })
      return
    }

    const captureHeaders = { ...req.headers }
    if (method === 'POST' && pathname === '/free') {
      captures.push({ method, path: pathname, headers: captureHeaders })
      sendJson(res, 200, { ok: true })
      return
    }

    if (method === 'GET' && pathname === '/v1/models') {
      captures.push({ method, path: pathname, headers: captureHeaders })
      sendJson(res, 200, { object: 'list', data: clone(models) })
      return
    }
    const modelRoute = /^\/v1\/models\/([^/]+)$/.exec(pathname)
    if (method === 'GET' && modelRoute) {
      const id = decodeURIComponent(modelRoute[1])
      const model = models.find((item) => item && item.id === id)
      if (!model) {
        sendError(res, 404, 'model_not_found', 'Model not found')
        return
      }
      captures.push({ method, path: pathname, headers: captureHeaders })
      sendJson(res, 200, clone(model))
      return
    }
    if (method === 'GET' && pathname === '/v1/refmods') {
      captures.push({ method, path: pathname, headers: captureHeaders })
      sendJson(res, 200, {
        object: 'list',
        data: refmods.map((item) => (typeof item === 'string' ? { id: item, object: 'refmod' } : clone(item))),
      })
      return
    }

    if (method === 'POST' && pathname === '/v1/images/generations') {
      active += 1
      maxActive = Math.max(maxActive, active)
      try {
        const raw = await readBody(req)
        let body
        try {
          body = JSON.parse(raw.toString('utf8'))
        } catch {
          sendError(res, 400, 'invalid_json', 'Invalid JSON')
          return
        }
        captures.push({ method, path: pathname, headers: captureHeaders, body })
        if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs))
        if (body.prompt === 'fail-this-request') {
          sendJson(res, 400, {
            error: { type: 'invalid_request_error', code: 'test_bad_request', message: 'Test rejection' },
          })
          return
        }
        if (body.response_format === 'url') {
          const id = `img_test_${++nextImageId}`
          imageArtifacts.set(id, { bytes: png, contentType: 'image/png' })
          sendJson(res, 200, { data: [{ url: `/v1/images/${id}/content` }] })
          return
        }
        const count = Math.max(1, Number(body.n) || 1)
        sendJson(res, 200, {
          data: Array.from({ length: count }, () => imageView({ b64_json: png.toString('base64') })),
        })
      } finally {
        active -= 1
      }
      return
    }
    if (method === 'POST' && pathname === '/v1/images/edits') {
      active += 1
      maxActive = Math.max(maxActive, active)
      try {
        const raw = await readBody(req)
        captures.push({ method, path: pathname, headers: captureHeaders, body: raw.toString('latin1') })
        if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs))
        const nMatch = /name="n"\r\n\r\n(\d+)/.exec(raw.toString('latin1'))
        const count = Math.max(1, Number(nMatch && nMatch[1]) || 1)
        sendJson(res, 200, {
          data: Array.from({ length: count }, () => imageView({ b64_json: png.toString('base64') })),
        })
      } finally {
        active -= 1
      }
      return
    }
    const imageContentRoute = /^\/v1\/images\/([^/]+)\/content$/.exec(pathname)
    if (method === 'GET' && imageContentRoute) {
      const id = decodeURIComponent(imageContentRoute[1])
      const artifact = imageArtifacts.get(id)
      if (!artifact) {
        sendError(res, 404, 'image_not_found', 'Image artifact not found')
        return
      }
      captures.push({ method, path: pathname, headers: captureHeaders })
      res.writeHead(200, {
        'Content-Type': artifact.contentType,
        'Content-Length': String(artifact.bytes.length),
      })
      res.end(artifact.bytes)
      return
    }

    if (method === 'GET' && pathname === '/v1/videos') {
      captures.push({ method, path: pathname, headers: captureHeaders, query: url.search })
      sendJson(res, 200, { object: 'list', data: [...videoJobs.values()].map(videoView) })
      return
    }
    if (method === 'POST' && pathname === '/v1/videos') {
      const raw = await readBody(req)
      const contentType = String(req.headers['content-type'] || '')
      let parsed = null
      if (contentType.includes('application/json')) {
        try { parsed = JSON.parse(raw.toString('utf8')) } catch { /* keep raw */ }
      }
      const id = `vid_test_${++nextVideoId}`
      captures.push({ method, path: pathname, headers: captureHeaders, raw: raw.toString('latin1'), parsed })
      const state = makeVideoState(id, { raw: raw.toString('latin1'), parsed })
      videoJobs.set(id, state)
      sendJson(res, 202, { id, status: 'queued', object: 'video' })
      return
    }
    const remixRoute = /^\/v1\/videos\/([^/]+)\/remix$/.exec(pathname)
    if (method === 'POST' && remixRoute) {
      const sourceId = decodeURIComponent(remixRoute[1])
      const source = videoJobs.get(sourceId)
      if (!source) {
        sendError(res, 404, 'video_not_found', 'Unknown video job')
        return
      }
      if (!source.completed || source.failed) {
        sendError(res, 409, 'video_not_completed', 'Source video is not completed')
        return
      }
      const raw = await readBody(req)
      const contentType = String(req.headers['content-type'] || '')
      let parsed = null
      if (contentType.includes('application/json')) {
        try { parsed = JSON.parse(raw.toString('utf8')) } catch { /* keep raw */ }
      }
      const id = `vid_test_${++nextVideoId}`
      const state = makeVideoState(id, { raw: raw.toString('latin1'), parsed })
      state.remixedFrom = sourceId
      videoJobs.set(id, state)
      captures.push({ method, path: pathname, headers: captureHeaders, raw: raw.toString('latin1'), parsed })
      sendJson(res, 202, {
        id,
        status: 'queued',
        object: 'video',
        remixed_from_video_id: sourceId,
      })
      return
    }
    const eventsRoute = /^\/v1\/videos\/([^/]+)\/events$/.exec(pathname)
    if (method === 'GET' && eventsRoute) {
      const id = decodeURIComponent(eventsRoute[1])
      const state = videoJobs.get(id)
      if (!state) {
        sendError(res, 404, 'video_not_found', 'Unknown video job')
        return
      }
      captures.push({ method, path: pathname, headers: captureHeaders })
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })
      const writeEvent = (name, payload) => {
        if (res.writableEnded) return
        res.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`)
      }
      if (state.completed || state.failed) {
        writeEvent(state.failed ? 'failed' : 'completed', videoView(state))
        res.end()
        return
      }
      writeEvent('progress', videoView({ ...state, polls: Math.max(1, state.polls) }))
      setTimeout(() => {
        if (res.writableEnded) return
        if (state.fail) {
          state.failed = true
          writeEvent('failed', videoView(state))
        } else {
          state.completed = true
          writeEvent('completed', videoView(state))
        }
        res.end()
      }, videoEventsDelayMs)
      return
    }
    const videoRoute = /^\/v1\/videos\/([^/]+)(?:\/(preview|content))?$/.exec(pathname)
    if (videoRoute) {
      const id = decodeURIComponent(videoRoute[1])
      const state = videoJobs.get(id)
      if (!state) {
        sendError(res, 404, 'video_not_found', 'Unknown video job')
        return
      }
      const action = videoRoute[2] || ''
      if (method === 'GET' && action === 'content') {
        if (state.failed) {
          sendError(res, 400, 'video_failed', 'Video job failed')
          return
        }
        if (!state.completed) {
          sendError(res, 409, 'video_not_ready', 'Video is not ready')
          return
        }
        captures.push({ method, path: pathname, headers: captureHeaders })
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(videoBytes.length) })
        res.end(videoBytes)
        return
      }
      if (method === 'GET' && action === 'preview') {
        if (state.completed || state.failed || state.polls < 1) {
          sendError(res, 404, 'preview_not_available', 'No preview yet')
          return
        }
        captures.push({ method, path: pathname, headers: captureHeaders })
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(videoPreview.length) })
        res.end(videoPreview)
        return
      }
      if (method === 'GET' && !action) {
        state.polls += 1
        if (state.polls < videoCompleteAfterPolls) {
          captures.push({ method, path: pathname, headers: captureHeaders })
          sendJson(res, 200, videoView(state))
          return
        }
        if (state.fail) state.failed = true
        else state.completed = true
        captures.push({ method, path: pathname, headers: captureHeaders })
        sendJson(res, 200, videoView(state))
        return
      }
      if (method === 'DELETE' && !action) {
        captures.push({ method, path: pathname, headers: captureHeaders })
        videoJobs.delete(id)
        sendJson(res, 200, { ok: true })
        return
      }
    }

    sendError(res, 404, 'not_found', `No route ${method} ${pathname}`)
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (!res.headersSent) sendError(res, 500, 'fake_internal_error', error.message)
      else res.destroy()
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  return {
    server,
    port: address.port,
    baseUrl: `http://127.0.0.1:${address.port}`,
    captures,
    get maxActive() { return maxActive },
    setJobs({ queued, inProgress } = {}) {
      if (queued !== undefined) jobsQueued = Number(queued) || 0
      if (inProgress !== undefined) jobsInProgress = Number(inProgress) || 0
    },
    close: () => new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections?.()
    }),
  }
}
