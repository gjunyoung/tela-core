import crypto from 'node:crypto'
import http from 'node:http'
import { createReadStream, statSync } from 'node:fs'
import { CoreError, TelaError } from '../errors.js'
import { loadV2Config, saveV2Config } from './config.js'
import { applyCurrentLoras } from './lora-options.js'
import { applyRequestCheckpoint } from './checkpoint-options.js'
import { scanModelAssets } from './model-assets.js'
import { createRuntimeSpec, runtimeFromProfile as buildProfileRuntime } from './runtime.js'
import { hotApplyConfig, mergeConfigPatch, publicConfig } from './settings.js'
import { CORE_VERSION } from './version.js'

const PUBLIC_SERVICE_PATHS = new Set(['/health', '/livez', '/readyz', '/metrics'])
const TERMINAL_TASK_STATUSES = new Set(['succeeded', 'failed', 'canceled'])
const VIDEO_GENERATION_USES = new Set([
  'video.text',
  'video.keyframe',
  'video.reference',
  'video.remake',
])
const VIDEO_PROFILE_USES = new Set([
  ...VIDEO_GENERATION_USES,
  'video.remix',
])
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])
const PRIVATE_REQUEST_HEADERS = new Set([
  'authorization',
  'x-api-key',
  'host',
  'content-length',
  'accept-encoding',
  'expect',
  'x-tela-core-profile',
  'x-tela-core-runtime',
  'x-tela-core-use',
  'x-tela-core-client',
])

function noopLogger() {
  return {
    debug() {},
    info() {},
    warn() {},
    error() {},
  }
}

function sendJson(res, status, payload, extraHeaders = {}, onSent) {
  const text = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    ...extraHeaders,
  })
  if (typeof onSent === 'function') res.end(text, onSent)
  else res.end(text)
}

function sendError(res, error) {
  if (error instanceof TelaError) {
    sendJson(res, error.status || 502, {
      error: {
        type: 'tela_error',
        code: error.code || 'tela_error',
        message: error.message,
        ...(error.upstream ? { upstream: error.upstream } : {}),
      },
    })
    return
  }
  if (error instanceof CoreError) {
    sendJson(res, error.status || 400, {
      error: {
        code: error.code,
        message: error.message,
        ...(error.details !== undefined ? { details: error.details } : {}),
      },
    })
    return
  }
  sendJson(res, 500, {
    error: { code: 'internal_error', message: String((error && error.message) || error || 'Unknown error') },
  })
}

function requestToken(req) {
  const authorization = req.headers.authorization
  if (typeof authorization === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim())
    if (match) return match[1].trim()
  }
  const apiKey = req.headers['x-api-key']
  return typeof apiKey === 'string' ? apiKey.trim() : ''
}

function tokensEqual(a, b) {
  const left = Buffer.from(String(a || ''))
  const right = Buffer.from(String(b || ''))
  return left.length > 0 && left.length === right.length && crypto.timingSafeEqual(left, right)
}

function requestHasCoreAuth(req, token) {
  return tokensEqual(requestToken(req), token)
}

async function readBody(req, maxBytes) {
  const method = req.method || 'GET'
  if (method === 'GET' || method === 'HEAD') return undefined
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > maxBytes) {
    req.resume()
    throw new CoreError('payload_too_large', `Request body exceeds ${maxBytes} bytes`, {
      status: 413,
      details: { limitBytes: maxBytes },
    })
  }
  const chunks = []
  let total = 0
  let exceeded = false
  for await (const chunk of req) {
    total += chunk.length
    if (total > maxBytes) {
      exceeded = true
      chunks.length = 0
      continue
    }
    if (!exceeded) chunks.push(chunk)
  }
  if (exceeded) {
    throw new CoreError('payload_too_large', `Request body exceeds ${maxBytes} bytes`, {
      status: 413,
      details: { limitBytes: maxBytes },
    })
  }
  return Buffer.concat(chunks)
}

async function readJsonObject(req, maxBytes, label) {
  const raw = await readBody(req, maxBytes)
  let payload
  try {
    payload = JSON.parse(raw.toString('utf8') || '{}')
  } catch {
    throw new CoreError('invalid_json', `${label} must be valid JSON`, { status: 400 })
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new CoreError('invalid_request', `${label} must be a JSON object`, { status: 400 })
  }
  return payload
}

function requestHeader(req, name) {
  const value = req.headers[name]
  if (Array.isArray(value)) return value.join(',')
  return typeof value === 'string' && value.length > 0 ? value : null
}

function capabilityForRequest(method, pathname) {
  if (method === 'POST' && pathname === '/v1/images/generations') return 'image.generate'
  if (method === 'POST' && pathname === '/v1/images/edits') return 'image.edit'
  if (method === 'POST' && /^\/v1\/videos\/[^/]+\/remix$/.test(pathname)) return 'video.remix'
  return null
}

function requestProfileUse(req) {
  const value = requestHeader(req, 'x-tela-core-use')
  if (value === null) return null
  const use = value.trim()
  if (!VIDEO_GENERATION_USES.has(use)) {
    throw new CoreError(
      'invalid_use',
      `X-Tela-Core-Use must be one of ${[...VIDEO_GENERATION_USES].join(', ')} for video generation`,
      { status: 400 },
    )
  }
  return use
}

function inlineRuntimeFromJson(payload, label = 'Runtime configuration', modelsDir = '') {
  if (Array.isArray(payload)) payload = { startupArgs: payload }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new CoreError('invalid_runtime', `${label} must be a JSON object`, { status: 400 })
  }
  const allowed = new Set(['startupArgs', 'name'])
  for (const key of Object.keys(payload)) {
    if (!allowed.has(key)) {
      throw new CoreError('invalid_runtime', `Unknown inline runtime field "${key}"`, { status: 400 })
    }
  }
  if (!Array.isArray(payload.startupArgs)) {
    throw new CoreError('invalid_runtime', `${label} requires a startupArgs array`, { status: 400 })
  }
  try {
    return createRuntimeSpec({
      startupArgs: payload.startupArgs,
      name: payload.name,
      inline: true,
      modelsDir,
    })
  } catch (error) {
    throw new CoreError('invalid_runtime', error.message, { status: 400, cause: error })
  }
}

function inlineRuntimeFromHeader(value, modelsDir = '') {
  let payload
  try {
    payload = JSON.parse(Buffer.from(value, 'base64url').toString('utf8') || '{}')
  } catch {
    throw new CoreError(
      'invalid_runtime',
      'X-Tela-Core-Runtime must be base64url-encoded JSON with a startupArgs array',
      { status: 400 },
    )
  }
  return inlineRuntimeFromJson(payload, undefined, modelsDir)
}

function buildUpstreamHeaders(req, body, apiKey) {
  const headers = {}
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    if (HOP_BY_HOP.has(name) || PRIVATE_REQUEST_HEADERS.has(name)) continue
    headers[name] = Array.isArray(value) ? value.join(', ') : String(value)
  }
  headers['accept-encoding'] = 'identity'
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  if (body !== undefined) headers['Content-Length'] = String(body.length)
  return headers
}

function responseHeaders(upstream) {
  const headers = {}
  upstream.headers.forEach((value, name) => {
    if (HOP_BY_HOP.has(name) || name === 'content-encoding') return
    headers[name] = value
  })
  return headers
}

/// Streams an upstream body to the client. Tela 0.6.2 (Server v2) serves
/// non-blocking 64 KiB media streams and zero-thread SSE; if the downstream
/// client disconnects while write() is backpressured, `drain` never fires, so
/// the wait must also race `close`/`error` and cancel the upstream reader.
async function streamResponse(res, upstream, method, extraHeaders = {}) {
  res.writeHead(upstream.status, upstream.statusText || undefined, { ...responseHeaders(upstream), ...extraHeaders })
  if (method === 'HEAD' || !upstream.body) {
    try { await upstream.body?.cancel() } catch { /* ignore */ }
    res.end()
    return
  }
  const reader = upstream.body.getReader()
  let closed = Boolean(res.writableEnded || res.destroyed)
  const onClose = () => { closed = true }
  res.on('close', onClose)
  try {
    for (;;) {
      if (closed || res.writableEnded || res.destroyed) break
      const { value, done } = await reader.read()
      if (done || closed || res.writableEnded || res.destroyed) break
      if (!res.write(Buffer.from(value))) {
        const canContinue = await new Promise((resolve) => {
          const cleanup = () => {
            res.off('drain', onDrain)
            res.off('close', onStop)
            res.off('error', onStop)
          }
          const onDrain = () => { cleanup(); resolve(true) }
          const onStop = () => { cleanup(); resolve(false) }
          res.once('drain', onDrain)
          res.once('close', onStop)
          res.once('error', onStop)
        })
        if (!canContinue) break
      }
    }
  } finally {
    res.off('close', onClose)
    try { await reader.cancel() } catch { /* stream already closed */ }
  }
  if (!res.writableEnded && !res.destroyed) res.end()
}

function streamLocalFile(req, res, filePath, contentType) {
  const size = statSync(filePath).size
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': String(size),
    'Cache-Control': 'no-cache',
  })
  if ((req.method || 'GET') === 'HEAD') {
    res.end()
    return
  }
  const stream = createReadStream(filePath)
  stream.on('error', () => {
    if (!res.writableEnded) res.destroy()
  })
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}

function safeHeaderToken(value) {
  return String(value ?? '').replace(/[^\x20-\x7E]/g, '').slice(0, 120)
}

function extractImageIds(payload) {
  const ids = []
  const list = Array.isArray(payload?.data) ? payload.data : []
  for (const item of list) {
    if (item && typeof item.id === 'string' && item.id.trim()) {
      ids.push(item.id.trim())
      continue
    }
    const url = typeof item?.url === 'string' ? item.url : ''
    const match = /\/v1\/images\/([^/?#]+)\/content/.exec(url)
    if (match && match[1]) {
      try { ids.push(decodeURIComponent(match[1])) } catch { ids.push(match[1]) }
    }
  }
  return ids
}

export function createServer({
  config,
  engine,
  registry,
  gate = null,
  profiles = null,
  features = null,
  tasks = null,
  artifacts = null,
  activity = null,
  configPath = null,
  requestShutdown = null,
  logger = noopLogger(),
  fetchImpl = globalThis.fetch,
}) {
  const server = http.createServer((req, res) => {
    handleHttp(req, res).catch((error) => {
      if (!res.headersSent) {
        sendError(res, error)
      } else {
        res.destroy()
      }
    })
  })

  async function withExclusive(fn) {
    if (!gate) return fn()
    await gate.enterExclusive()
    try {
      return await fn()
    } finally {
      gate.leaveExclusive()
    }
  }

  function profileRuntime(profile) {
    return buildProfileRuntime(profile, { modelsDir: config.tela.modelsDir || '' })
  }

  function defaultProfileRuntime() {
    if (!profiles) return null
    const state = profiles.list()
    const profileId = state.defaults['image.generate']
      || state.defaults['image.edit']
      || Object.values(state.defaults)[0]
    const profile = profileId ? state.profiles.find((item) => item.id === profileId) : null
    return profile ? profileRuntime(profile) : null
  }

  /// A remix operation can run without a dedicated video.remix profile.
  /// Prefer the live engine that owns the source job, then a configured video
  /// profile for a cold start.
  function currentVideoProfileRuntime() {
    if (!profiles) return null
    const state = profiles.list()
    const byId = new Map(state.profiles.map((profile) => [profile.id, profile]))
    for (const use of [
      'video.text',
      'video.keyframe',
      'video.reference',
      'video.remake',
      'video.remix',
    ]) {
      const profileId = state.defaults[use]
      if (!profileId) continue
      const profile = byId.get(profileId)
      if (profile && profile.uses.some((item) => VIDEO_PROFILE_USES.has(item))) {
        return profileRuntime(profile)
      }
    }
    const profile = state.profiles.find((item) =>
      item.uses.some((use) => VIDEO_PROFILE_USES.has(use)),
    )
    return profile ? profileRuntime(profile) : null
  }

  function featureDisabled(feature) {
    return new CoreError(
      'feature_disabled',
      `Feature "${feature}" is disabled in Core`,
      { status: 403 },
    )
  }

  function assertRequestFeatureAllowed(req, url) {
    if (!features) return
    const method = req.method || 'GET'
    if (method === 'OPTIONS') return
    const pathname = url.pathname
    const capability = capabilityForRequest(method, pathname)
    if (capability && !features.allowsUse(capability)) {
      throw featureDisabled(capability)
    }
    if (pathname === '/v1/videos' && method === 'POST') {
      if (!features.allowsGroup('video')) throw featureDisabled('video')
      const use = requestProfileUse(req)
      if (use && !features.allowsUse(use)) throw featureDisabled(use)
      return
    }
    if (pathname.startsWith('/v1/videos')) {
      if (!features.allowsGroup('video')) throw featureDisabled('video')
      return
    }
    if (pathname.startsWith('/v1/images')) {
      if (!features.allowsGroup('image')) throw featureDisabled('image')
    }
  }

  /// Selects the Tela runtime for an official request. Explicit Core headers
  /// win; otherwise the use's current profile (or the active engine for reads)
  /// supplies the runtime. External Tela owns its own startup configuration.
  function runtimeForOfficialRequest(req, url) {
    const profileHeader = requestHeader(req, 'x-tela-core-profile')
    const runtimeHeader = requestHeader(req, 'x-tela-core-runtime')
    if (runtimeHeader !== null) {
      if (profileHeader !== null) {
        throw new CoreError(
          'invalid_runtime',
          'Use either X-Tela-Core-Profile or X-Tela-Core-Runtime, not both',
          { status: 400 },
        )
      }
      return inlineRuntimeFromHeader(runtimeHeader, config.tela.modelsDir || '')
    }
    if (profileHeader !== null) {
      if (!profiles) {
        throw new CoreError('profiles_unavailable', 'Core profile support is not enabled', { status: 503 })
      }
      const profileId = profileHeader.trim()
      if (!profileId) {
        throw new CoreError('invalid_profile', 'X-Tela-Core-Profile must name a profile', { status: 400 })
      }
      return profileRuntime(profiles.get(profileId))
    }
    if (!profiles || engine.mode === 'external') return null
    if (req.method === 'POST' && url.pathname === '/v1/videos') {
      const use = requestProfileUse(req)
      if (!use) {
        throw new CoreError(
          'use_required',
          `POST /v1/videos requires either X-Tela-Core-Use (<use>: ${[...VIDEO_GENERATION_USES].join(', ')} — uses the profile bound to that use in the UI) or X-Tela-Core-Profile (<profile id> — passes through a specific profile directly). The tela-core CLI sets these headers automatically.`,
          { status: 400 },
        )
      }
      return profileRuntime(profiles.resolveForCapability(use))
    }
    const capability = capabilityForRequest(req.method || 'GET', url.pathname)
    if (capability === 'video.remix') {
      if (profiles.getDefaults()['video.remix']) {
        return profileRuntime(profiles.resolveForCapability('video.remix'))
      }
      if (engine.activeRuntime) return engine.activeRuntime
      return currentVideoProfileRuntime()
    }
    if (capability) return profileRuntime(profiles.resolveForCapability(capability))
    if (
      (req.method === 'GET' || req.method === 'HEAD')
      && (url.pathname.startsWith('/v1/videos') || url.pathname.startsWith('/v1/images/'))
    ) {
      // Headerless read-only media queries follow the active or in-flight target
      // engine. Falling back to defaultProfileRuntime() here would pick e.g. the
      // image.generate profile while a video engine is starting and bounce the
      // engine back and forth, starving jobs. Cached completed artifacts are
      // already served locally before this point.
      return engine.activeRuntime || engine.targetRuntime || null
    }
    return engine.activeRuntime || defaultProfileRuntime()
  }

  function runtimeForEngineStart(payload) {
    const hasProfile = payload.profileId !== undefined
    const hasArgs = payload.startupArgs !== undefined
    if (hasProfile && hasArgs) {
      throw new CoreError('invalid_runtime', 'Use either profileId or startupArgs', { status: 400 })
    }
    if (hasProfile) {
      if (!profiles) {
        throw new CoreError('profiles_unavailable', 'Core profile support is not enabled', { status: 503 })
      }
      if (typeof payload.profileId !== 'string' || !payload.profileId.trim()) {
        throw new CoreError('invalid_profile', 'profileId must be a profile id', { status: 400 })
      }
      return profileRuntime(profiles.get(payload.profileId.trim()))
    }
    if (hasArgs) {
      if (!Array.isArray(payload.startupArgs)) {
        throw new CoreError('invalid_runtime', 'startupArgs must be an array of official serve arguments', { status: 400 })
      }
      try {
        return createRuntimeSpec({
          startupArgs: payload.startupArgs,
          name: 'Engine start',
          inline: true,
          modelsDir: config.tela.modelsDir || '',
        })
      } catch (error) {
        throw new CoreError('invalid_runtime', error.message, { status: 400, cause: error })
      }
    }
    return defaultProfileRuntime()
  }

  /// B tasks are raw official CLI invocations. Only render accepts the
  /// serve-style model stack flags, so profile defaults and per-request
  /// runtime configuration apply to render exclusively.
  function runtimeForUpscaleTaskPayload(payload) {
    if (payload.command !== 'render') {
      throw new CoreError('invalid_task', 'video.upscale tasks must run through the internal render command', { status: 400 })
    }
    const hasRuntime = Object.hasOwn(payload, 'runtime') && payload.runtime !== undefined && payload.runtime !== null
    if (hasRuntime) {
      throw new CoreError('invalid_task', 'video.upscale tasks select a saved profile, not runtime', { status: 400 })
    }
    if (!profiles) {
      throw new CoreError('profiles_unavailable', 'Core profile support is not enabled', { status: 503 })
    }
    const profileId = typeof payload.profileId === 'string' && payload.profileId.trim()
      ? payload.profileId.trim()
      : null
    const profile = profileId
      ? profiles.get(profileId)
      : profiles.resolveForCapability('video.upscale')
    if (!profile.uses.includes('video.upscale')) {
      throw new CoreError(
        'profile_use_mismatch',
        `Profile ${profile.id} does not declare use video.upscale`,
        { status: 409 },
      )
    }
    return profileRuntime(profile)
  }

  function runtimeForTaskPayload(payload) {
    const command = payload.command
    const taskUse = payload.use
    if (taskUse !== undefined && taskUse !== null && taskUse !== '') {
      if (taskUse !== 'video.upscale') {
        throw new CoreError('invalid_task', 'Task use only supports video.upscale when specified', { status: 400 })
      }
      return runtimeForUpscaleTaskPayload(payload)
    }
    const hasRuntime = Object.hasOwn(payload, 'runtime') && payload.runtime !== undefined
    const hasProfile = Object.hasOwn(payload, 'profileId') && payload.profileId !== undefined
    const runtimeProvided = hasRuntime && payload.runtime !== null
    const profileProvided = hasProfile
      && payload.profileId !== null
      && payload.profileId !== ''
    if (command !== 'render') {
      if (runtimeProvided || profileProvided) {
        throw new CoreError(
          'invalid_task',
          'Profile defaults and runtime configuration are only supported for render tasks',
          { status: 400 },
        )
      }
      return null
    }
    if (runtimeProvided && profileProvided) {
      throw new CoreError('invalid_task', 'Use either profileId or runtime, not both', { status: 400 })
    }
    if (runtimeProvided) {
      try {
        return inlineRuntimeFromJson(payload.runtime, 'Task runtime', config.tela.modelsDir || '')
      } catch (error) {
        throw new CoreError('invalid_task', error.message, { status: 400, cause: error })
      }
    }
    if (profileProvided) {
      if (typeof payload.profileId !== 'string') {
        throw new CoreError('invalid_task', 'profileId must be a profile id', { status: 400 })
      }
      if (!profiles) {
        throw new CoreError('profiles_unavailable', 'Core profile support is not enabled', { status: 503 })
      }
      return profileRuntime(profiles.get(payload.profileId.trim()))
    }
    if (hasRuntime || hasProfile) return null
    if (!profiles) return null
    const defaultId = profiles.getDefaults().render
    return defaultId ? profileRuntime(profiles.get(defaultId)) : null
  }

  async function configState() {
    if (!configPath) return { config, restartRequired: false }
    try {
      const stored = await loadV2Config(configPath)
      return {
        config: stored,
        restartRequired: JSON.stringify(stored) !== JSON.stringify(config),
      }
    } catch (error) {
      if (error instanceof CoreError && error.code === 'config_missing') {
        return { config, restartRequired: false }
      }
      throw error
    }
  }

  let activityRefreshInFlight = false
  let lastActivityRefreshAt = 0
  async function refreshActiveLedgerJobs(visibleItems) {
    if (!activity || activityRefreshInFlight) return
    const now = Date.now()
    if (now - lastActivityRefreshAt < 4000) return
    if (engine.status !== 'ready' || !engine.client?.baseUrl) return
    const activeRows = visibleItems
      .filter((item) => (item.status === 'queued' || item.status === 'running') && item.jobId)
      .slice(0, 10)
    if (activeRows.length === 0) return
    activityRefreshInFlight = true
    lastActivityRefreshAt = now
    const clientInfo = engine.client
    const headers = clientInfo.apiKey ? { Authorization: `Bearer ${clientInfo.apiKey}` } : {}
    try {
      await Promise.all(activeRows.map(async (row) => {
        try {
          const r = await fetchImpl(`${clientInfo.baseUrl}/v1/videos/${encodeURIComponent(row.jobId)}`, {
            method: 'GET',
            headers,
            signal: AbortSignal.timeout(5000),
          })
          if (r.status === 404) {
            activity.updateByJobId(row.jobId, {
              status: 'failed',
              error: { code: 'job_not_found', message: '当前引擎中已找不到该任务（可能引擎已重启或任务已被清理）。' },
            })
            return
          }
          if (!r.ok) return
          const payload = await r.json()
          const job = payload && payload.video && typeof payload.video === 'object' ? payload.video : payload
          if (job && job.id) {
            if (artifacts) artifacts.noteVideoJob(job, { activityId: row.id })
            else activity.applyVideoView(job, row.id)
          }
        } catch { /* keep previous status on transient poll failure */ }
      }))
    } finally {
      activityRefreshInFlight = false
    }
  }

  async function handleCore(req, res, pathname, url = null) {
    const method = req.method || 'GET'
    if (pathname === '/v1/core/activity' || pathname === '/v1/core/activity/report') {
      if (!activity) {
        throw new CoreError('activity_unavailable', 'Core activity ledger is not enabled', { status: 503 })
      }
      if (method === 'GET' && pathname === '/v1/core/activity') {
        const search = url ? url.searchParams : new URLSearchParams()
        const limit = Number(search.get('limit') || 200)
        const status = String(search.get('status') || '')
        const use = String(search.get('use') || '')
        const items = activity.list({ limit, status, use })
        sendJson(res, 200, { items })
        void refreshActiveLedgerJobs(items)
        return
      }
      if (method === 'POST' && pathname === '/v1/core/activity/report') {
        const payload = await readJsonObject(req, 65536, 'Activity report')
        const updated = activity.reportDelivery({
          activityId: typeof payload.activityId === 'string' ? payload.activityId : null,
          jobId: typeof payload.jobId === 'string' ? payload.jobId : null,
          file: typeof payload.file === 'string' ? payload.file : '',
        })
        sendJson(res, 200, { ok: Boolean(updated), item: updated || null })
        return
      }
      sendJson(res, 405, { error: { code: 'method_not_allowed', message: `Method ${method} not allowed for ${pathname}` } })
      return
    }
    if (method === 'GET' && pathname === '/v1/core/status') {
      const profileState = profiles ? profiles.list() : null
      sendJson(res, 200, {
        service: 'tela-core',
        version: CORE_VERSION,
        engine: engine.statusSnapshot(),
        models: {
          cached: registry.loadedAt ? registry.models.length : 0,
          loadedAt: registry.loadedAt,
        },
        profiles: profileState ? {
          count: profileState.profiles.length,
          defaults: profileState.defaults,
        } : null,
      })
      return
    }
    if (method === 'GET' && pathname === '/v1/core/config') {
      const state = await configState()
      sendJson(res, 200, {
        ...publicConfig(state.config, configPath),
        restartRequired: state.restartRequired,
      })
      return
    }
    if (method === 'PUT' && pathname === '/v1/core/config') {
      if (!configPath) {
        throw new CoreError(
          'config_unavailable',
          'This Core instance was started without a config file; configuration changes cannot be persisted',
          { status: 503 },
        )
      }
      const payload = await readJsonObject(req, config.server.maxBodyBytes, 'Config update')
      const state = await configState()
      const next = mergeConfigPatch(state.config, payload, { configPath })
      await saveV2Config(configPath, next)
      const { appliedFields, restartRequired } = hotApplyConfig(config, next)
      if ((appliedFields.includes('tela.startupArgs') || appliedFields.includes('tela.modelsDir')) && engine) {
        engine.defaultRuntime = createRuntimeSpec({
          startupArgs: config.tela.startupArgs || [],
          modelsDir: config.tela.modelsDir || '',
        })
      }
      if ((appliedFields.includes('tela.baseUrl') || appliedFields.includes('tela.apiKey')) && engine?.mode === 'external') {
        engine.refreshExternalClient?.()
      }
      sendJson(res, 200, {
        ...publicConfig(next, configPath),
        restartRequired,
        appliedFields,
      })
      return
    }
    if (method === 'PUT' && pathname === '/v1/core/resources') {
      if (config.tela.mode === 'external') {
        throw new CoreError(
          'external_engine',
          'Resource limits can only be changed for a Tela engine started by Core',
          { status: 409 },
        )
      }
      const payload = await readJsonObject(req, config.server.maxBodyBytes, 'Resource limit update')
      const keys = Object.keys(payload)
      if (keys.length === 0) {
        throw new CoreError(
          'invalid_request',
          'Resource limit update requires vramBudget or gpuLimit',
          { status: 400 },
        )
      }
      for (const key of keys) {
        if (key !== 'vramBudget' && key !== 'gpuLimit') {
          throw new CoreError(
            'invalid_request',
            `Unknown resource limit field "${key}"`,
            { status: 400 },
          )
        }
      }
      const state = await configState()
      const next = mergeConfigPatch(state.config, { tela: payload }, configPath ? { configPath } : {})
      if (configPath) await saveV2Config(configPath, next)
      config.tela.vramBudget = next.tela.vramBudget
      config.tela.gpuLimit = next.tela.gpuLimit
      engine.config.tela.vramBudget = next.tela.vramBudget
      engine.config.tela.gpuLimit = next.tela.gpuLimit
      sendJson(res, 200, {
        resources: {
          vramBudget: config.tela.vramBudget,
          gpuLimit: config.tela.gpuLimit,
        },
        engine: engine.statusSnapshot(),
      })
      return
    }
    if (method === 'GET' && pathname === '/v1/core/capabilities') {
      const capabilities = profiles ? profiles.capabilities() : []
      sendJson(res, 200, {
        capabilities: features
          ? capabilities.filter((capability) => features.allowsUse(capability.id))
          : capabilities,
      })
      return
    }
    if (method === 'GET' && pathname === '/v1/core/features') {
      if (!features) {
        throw new CoreError('features_unavailable', 'Core feature support is not enabled', { status: 503 })
      }
      sendJson(res, 200, { features: features.all() })
      return
    }
    if (method === 'PUT' && pathname === '/v1/core/features') {
      if (!features) {
        throw new CoreError('features_unavailable', 'Core feature support is not enabled', { status: 503 })
      }
      const payload = await readJsonObject(req, config.server.maxBodyBytes, 'Feature update')
      const next = await features.update(payload.features)
      sendJson(res, 200, { features: next })
      return
    }
    if (method === 'GET' && pathname === '/v1/core/model-assets') {
      sendJson(res, 200, await scanModelAssets(config.tela.modelsDir || ''))
      return
    }
    if (profiles && pathname === '/v1/core/defaults') {
      if (method === 'GET') {
        sendJson(res, 200, { defaults: profiles.getDefaults() })
        return
      }
      if (method === 'PUT') {
        const payload = await readJsonObject(req, config.server.maxBodyBytes, 'Defaults')
        const defaults = await profiles.setDefaults(payload.defaults, { merge: payload.replace !== true })
        sendJson(res, 200, { defaults })
        return
      }
    }
    if (profiles && pathname === '/v1/core/profiles') {
      if (method === 'GET') {
        sendJson(res, 200, profiles.list())
        return
      }
      if (method === 'POST') {
        const payload = await readJsonObject(req, config.server.maxBodyBytes, 'Profile')
        const profile = await profiles.create(payload)
        sendJson(res, 201, { profile })
        return
      }
    }
    let profileId = null
    if (profiles) {
      const lorasMatch = /^\/v1\/core\/profiles\/([^/]+)\/loras$/.exec(pathname)
      if (lorasMatch) {
        let lorasProfileId
        try {
          lorasProfileId = decodeURIComponent(lorasMatch[1])
        } catch {
          throw new CoreError('invalid_request', 'Invalid profile id')
        }
        if (method === 'GET') {
          sendJson(res, 200, { loras: profiles.get(lorasProfileId).loras })
          return
        }
        if (method === 'PUT') {
          const payload = await readJsonObject(req, config.server.maxBodyBytes, 'Profile LoRAs')
          const profile = await profiles.setLoras(lorasProfileId, payload.loras)
          sendJson(res, 200, { loras: profile.loras })
          return
        }
      }
      const match = /^\/v1\/core\/profiles\/([^/]+)$/.exec(pathname)
      if (match) {
        try {
          profileId = decodeURIComponent(match[1])
        } catch {
          throw new CoreError('invalid_request', 'Invalid profile id')
        }
      }
    }
    if (profileId) {
      if (method === 'GET') {
        sendJson(res, 200, { profile: profiles.get(profileId) })
        return
      }
      if (method === 'PUT') {
        const payload = await readJsonObject(req, config.server.maxBodyBytes, 'Profile')
        const profile = await profiles.update(profileId, payload)
        sendJson(res, 200, { profile })
        return
      }
      if (method === 'DELETE') {
        const deleted = await profiles.delete(profileId)
        sendJson(res, 200, { deleted })
        return
      }
    }
    if (method === 'POST' && pathname === '/v1/core/engine/start') {
      const payload = await readJsonObject(req, config.server.maxBodyBytes, 'Engine start request')
      const runtime = runtimeForEngineStart(payload)
      const result = await withExclusive(async () => {
        await engine.activateRuntime(runtime)
        return engine.health()
      })
      sendJson(res, 200, { engine: engine.statusSnapshot(), health: result })
      return
    }
    if (method === 'POST' && pathname === '/v1/core/engine/stop') {
      await withExclusive(() => engine.stop())
      sendJson(res, 200, { engine: engine.statusSnapshot() })
      return
    }
    if (method === 'POST' && pathname === '/v1/core/engine/free') {
      const result = await withExclusive(() => engine.free())
      sendJson(res, 200, { engine: engine.statusSnapshot(), result })
      return
    }
    if (method === 'GET' && pathname === '/v1/core/engine/logs') {
      sendJson(res, 200, { logs: [...(engine.logs || [])] })
      return
    }
    if (method === 'POST' && pathname === '/v1/core/shutdown') {
      req.resume()
      if (!requestShutdown) {
        throw new CoreError('shutdown_unavailable', 'Core shutdown is not available', { status: 503 })
      }
      sendJson(res, 202, { ok: true, stopping: true }, {}, () => {
        setImmediate(() => requestShutdown())
      })
      return
    }
    sendJson(res, 404, { error: { code: 'not_found', message: `No Core route ${method} ${pathname}` } })
  }

  async function handleTasks(req, res, pathname) {
    if (!tasks) {
      sendJson(res, 404, { error: { code: 'not_found', message: 'Core task API is not enabled' } })
      return
    }
    const method = req.method || 'GET'
    const match = /^\/v1\/tasks(?:\/([^/]+))?(?:\/(cancel|events))?$/.exec(pathname)
    if (!match) {
      sendJson(res, 404, { error: { code: 'not_found', message: `No task route ${method} ${pathname}` } })
      return
    }
    let id
    if (match[1]) {
      try {
        id = decodeURIComponent(match[1])
      } catch {
        throw new CoreError('invalid_request', 'Invalid task id')
      }
    }
    const action = match[2] || ''
    if (!id && method === 'GET') {
      sendJson(res, 200, { tasks: tasks.list() })
      return
    }
    if (!id && method === 'POST') {
      const raw = await readBody(req, config.server.maxBodyBytes)
      let payload
      try {
        payload = JSON.parse(raw.toString('utf8') || '{}')
      } catch {
        throw new CoreError('invalid_json', 'Request body must be a JSON object', { status: 400 })
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new CoreError('invalid_task', 'Request body must be a JSON object', { status: 400 })
      }
      const upscaleTask = payload.use === 'video.upscale'
      if (
        features &&
        payload.command === 'render' &&
        ((upscaleTask && !features.allowsUse('video.upscale'))
          || (!upscaleTask && !features.isEnabled('render')))
      ) {
        throw featureDisabled(upscaleTask ? 'video.upscale' : 'render')
      }
      if (payload.command === 'render' && !upscaleTask) {
        const hasProfile = typeof payload.profileId === 'string' && payload.profileId.trim().length > 0
        const hasRuntime = payload.runtime !== undefined && payload.runtime !== null
        if (!hasProfile && !hasRuntime) {
          throw new CoreError(
            'render_profile_required',
            'Bare render tasks without profileId or runtime are disabled',
            { status: 400 },
          )
        }
      }
      const runtime = runtimeForTaskPayload(payload)
      const task = tasks.enqueue({ command: payload.command, args: payload.args, runtime })
      sendJson(res, 202, { task })
      return
    }
    if (!id) {
      throw new CoreError('invalid_request', 'Task id is required')
    }
    if (!action && method === 'GET') {
      sendJson(res, 200, { task: tasks.get(id) })
      return
    }
    if (action === 'cancel' && method === 'POST') {
      req.resume()
      sendJson(res, 200, { task: await tasks.cancel(id) })
      return
    }
    if (action === 'events' && method === 'GET') {
      tasks.get(id)
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      res.flushHeaders?.()
      const unsubscribe = tasks.subscribeTask(id, (task) => {
        if (res.writableEnded) return
        res.write(`event: task\ndata: ${JSON.stringify(task)}\n\n`)
        if (TERMINAL_TASK_STATUSES.has(task.status)) res.end()
      })
      res.on('close', unsubscribe)
      return
    }
    sendJson(res, 404, { error: { code: 'not_found', message: `No task route ${method} ${pathname}` } })
  }

  async function proxyOfficial(req, res, url) {
    assertRequestFeatureAllowed(req, url)
    const method = req.method || 'GET'
    const pathname = url.pathname
    const runtime = runtimeForOfficialRequest(req, url)

    const videoContentMatch = (method === 'GET' || method === 'HEAD')
      ? /^\/v1\/videos\/([^/]+)\/content$/.exec(pathname)
      : null
    const imageContentMatch = (method === 'GET' || method === 'HEAD')
      ? /^\/v1\/images\/([^/]+)\/content$/.exec(pathname)
      : null
    const videoStatusMatch = method === 'GET' ? /^\/v1\/videos\/([^/]+)$/.exec(pathname) : null
    const videoListGet = method === 'GET' && pathname === '/v1/videos'
    const remixMatch = method === 'POST' ? /^\/v1\/videos\/([^/]+)\/remix$/.exec(pathname) : null

    // Refuse to destroy a live source job by switching away from the engine that
    // holds it for a remix on a different profile/runtime.
    if (remixMatch && artifacts && engine.mode !== 'external') {
      let sourceId = remixMatch[1]
      try { sourceId = decodeURIComponent(remixMatch[1]) } catch { /* keep raw */ }
      const sourceEntry = artifacts.getVideo(sourceId)
      if (
        sourceEntry?.runtimeKey
        && engine.activeRuntime?.key === sourceEntry.runtimeKey
        && runtime?.key
        && runtime.key !== sourceEntry.runtimeKey
      ) {
        throw new CoreError(
          'source_runtime_mismatch',
          `Source video ${sourceId} belongs to profile "${sourceEntry.profileName || sourceEntry.profileId || 'unknown'}", but this remix targets a different profile. Switching now would restart the engine and discard the source job. Pass a local source video file to a command that accepts files, bind video.remix to the same profile, or pass that profile explicitly.`,
          {
            status: 409,
            details: {
              sourceVideoId: sourceId,
              sourceProfileId: sourceEntry.profileId,
              targetProfileId: runtime.profileId || null,
            },
          },
        )
      }
    }

    // Serve already-archived outputs straight from Core's cache. This never
    // touches the GPU and does not enter RequestGate (works during CLI tasks too).
    if (videoContentMatch && artifacts) {
      const vid = decodeURIComponent(videoContentMatch[1])
      const cached = artifacts.getVideo(vid)
      if (cached?.filePath) {
        streamLocalFile(req, res, cached.filePath, cached.contentType || 'video/mp4', `${vid}.mp4`)
        return
      }
    }
    if (imageContentMatch && artifacts) {
      const imgId = decodeURIComponent(imageContentMatch[1])
      const cached = artifacts.getImage(imgId)
      if (cached?.filePath) {
        streamLocalFile(req, res, cached.filePath, cached.contentType || 'image/png', `${imgId}.png`)
        return
      }
    }
    if (videoStatusMatch && artifacts && engine.mode !== 'external') {
      const vid = decodeURIComponent(videoStatusMatch[1])
      const cached = artifacts.getVideo(vid)
      const engineHoldsRuntime = engine.status === 'ready'
        && engine.activeRuntime
        && cached?.runtimeKey
        && engine.activeRuntime.key === cached.runtimeKey
      if (cached?.status === 'completed' && cached.jobView && !engineHoldsRuntime) {
        sendJson(res, 200, { ...cached.jobView, status: 'completed', progress: 100 })
        return
      }
    }

    const isImagePost = method === 'POST' && (pathname === '/v1/images/generations' || pathname === '/v1/images/edits')
    const isVideoPost = method === 'POST' && pathname === '/v1/videos'
    const headerlessVideoRead = (method === 'GET' || method === 'HEAD')
      && pathname.startsWith('/v1/videos')
      && requestHeader(req, 'x-tela-core-profile') === null
      && requestHeader(req, 'x-tela-core-runtime') === null
      && requestHeader(req, 'x-tela-core-use') === null
      && engine.mode !== 'external'
    const isTrackedSubmit = isImagePost || isVideoPost || Boolean(remixMatch)
    let use = null
    if (isImagePost) use = pathname.endsWith('/edits') ? 'image.edit' : 'image.generate'
    else if (remixMatch) use = 'video.remix'
    else if (isVideoPost) use = requestProfileUse(req)
    const explicitProfile = requestHeader(req, 'x-tela-core-profile') !== null
      || requestHeader(req, 'x-tela-core-runtime') !== null

    let ledgerEntry = null
    if (isTrackedSubmit && activity) {
      ledgerEntry = activity.begin({
        kind: isImagePost ? 'image' : 'video',
        use,
        method,
        path: pathname,
        client: requestHeader(req, 'x-tela-core-client') || 'http',
        profileId: runtime?.profileId || null,
        profileName: runtime?.name || null,
        profileSource: explicitProfile ? 'explicit' : 'default',
      })
    }

    const meta = {
      ledgerId: ledgerEntry?.id || null,
      use,
      isTrackedSubmit,
      isImagePost,
      isVideoPost,
      isRemix: Boolean(remixMatch),
      videoStatusId: videoStatusMatch ? decodeURIComponent(videoStatusMatch[1]) : null,
      videoListGet,
      videoContentId: videoContentMatch ? decodeURIComponent(videoContentMatch[1]) : null,
    }

    if (headerlessVideoRead && !runtime && !engine.client) {
      throw new CoreError(
        'engine_not_running',
        'Tela engine is not running and no video runtime is active. Start the engine first or pass X-Tela-Core-Profile explicitly.',
        { status: 503 },
      )
    }

    if (!gate) {
      await proxyOfficialUngated(req, res, url, runtime, meta)
      return
    }
    for (;;) {
      const wanted = headerlessVideoRead
        ? (engine.activeRuntime || engine.targetRuntime || runtime)
        : runtime
      await gate.enterRequest()
      if (engine.runtimeMatches(wanted)) {
        try {
          await proxyOfficialUngated(req, res, url, wanted, meta)
        } finally {
          gate.leaveRequest()
        }
        return
      }
      gate.leaveRequest()
      await gate.enterExclusive()
      try {
        const target = headerlessVideoRead
          ? (engine.activeRuntime || engine.targetRuntime || runtime)
          : runtime
        if (!engine.runtimeMatches(target)) {
          await engine.activateRuntime(target)
        }
      } finally {
        gate.leaveExclusive()
      }
    }
  }

  async function proxyOfficialUngated(req, res, url, runtime, meta = null) {
    const method = req.method || 'GET'
    let body = await readBody(req, config.server.maxBodyBytes)
    if (runtime && runtime.checkpoint) {
      body = applyRequestCheckpoint({
        method,
        pathname: url.pathname,
        contentType: String(req.headers['content-type'] || ''),
        body,
        checkpoint: runtime.checkpoint,
      })
    }
    if (runtime && Array.isArray(runtime.loras) && runtime.loras.length > 0) {
      body = applyCurrentLoras({
        method,
        pathname: url.pathname,
        contentType: String(req.headers['content-type'] || ''),
        body,
        loras: runtime.loras,
      })
    }
    const client = await engine.ensure(runtime)
    const headers = buildUpstreamHeaders(req, body, client.apiKey)
    const controller = new AbortController()
    const abortOnClose = () => {
      if (!res.writableEnded) controller.abort()
    }
    res.on('close', abortOnClose)
    const noteLedgerFailure = (code, message, canceled = false) => {
      if (meta?.ledgerId && activity) {
        activity.update(meta.ledgerId, {
          status: canceled ? 'canceled' : 'failed',
          error: { code, message },
        })
      }
    }
    // Tela 0.6.2 (Server v2) match_route only handles GET/POST/DELETE/OPTIONS
    // and rejects HEAD with 404/405. Answer HEAD from Core using a GET upstream
    // probe so callers still get status + exact Content-Length without the body.
    const upstreamMethod = method === 'HEAD' ? 'GET' : method
    const upstreamHeaders = { ...headers }
    if (method === 'HEAD') {
      for (const key of Object.keys(upstreamHeaders)) {
        if (key.toLowerCase() === 'content-length') delete upstreamHeaders[key]
      }
    }
    let upstream
    try {
      upstream = await fetchImpl(`${client.baseUrl}${url.pathname}${url.search}`, {
        method: upstreamMethod,
        headers: upstreamHeaders,
        ...(body !== undefined && method !== 'HEAD' ? { body } : {}),
        signal: controller.signal,
        redirect: 'manual',
      })
    } catch (error) {
      if (controller.signal.aborted) {
        noteLedgerFailure('client_aborted', '调用方在请求完成前断开连接', true)
        return
      }
      noteLedgerFailure(
        error && (error.name === 'AbortError' || error.name === 'TimeoutError') ? 'tela_timeout' : 'tela_unavailable',
        error?.message || 'Engine request failed',
      )
      if (error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
        throw new CoreError('tela_timeout', 'Tela request timed out or was aborted', { status: 504, cause: error })
      }
      throw new CoreError('tela_unavailable', 'Tela engine request failed', { status: 502, cause: error })
    }
    try {
      const upstreamType = String(upstream.headers.get('content-type') || '').toLowerCase()
      const contentLengthNum = Number(upstream.headers.get('content-length') || 0)
      const isJsonBody = upstreamType.includes('application/json')
      const bufferJson = isJsonBody && (
        (!upstream.ok && (contentLengthNum === 0 || contentLengthNum <= 262144))
        || (upstream.ok && (meta?.isVideoPost || meta?.isRemix || meta?.videoStatusId || meta?.videoListGet))
        || (upstream.ok && meta?.isImagePost && contentLengthNum > 0 && contentLengthNum <= 1048576)
      )

      const extraHeaders = {}
      if (meta?.ledgerId) extraHeaders['x-tela-core-activity-id'] = safeHeaderToken(meta.ledgerId)
      if (runtime?.profileId) extraHeaders['x-tela-core-profile-id'] = safeHeaderToken(runtime.profileId)

      if (bufferJson) {
        const rawBuf = Buffer.from(await upstream.arrayBuffer())
        let payload = null
        try { payload = rawBuf.length ? JSON.parse(rawBuf.toString('utf8')) : null } catch { payload = null }
        let outBuf = rawBuf

        if (!upstream.ok) {
          const errObj = payload?.error && typeof payload.error === 'object' ? payload.error : null
          const errMessage = errObj?.message || (typeof payload?.error === 'string' ? payload.error : '') || rawBuf.toString('utf8').slice(0, 300)
          const errCode = errObj?.code || `http_${upstream.status}`
          if (meta?.isTrackedSubmit) noteLedgerFailure(errCode, errMessage || `HTTP ${upstream.status}`)
        } else if (payload && typeof payload === 'object') {
          let changed = false
          if (meta?.isVideoPost || meta?.isRemix) {
            const videoObj = payload.video && typeof payload.video === 'object' ? payload.video : payload
            const vid = payload.id || videoObj.id
            if (vid) {
              const view = {
                ...videoObj,
                id: String(vid),
                status: videoObj.status || payload.status || 'queued',
                progress: videoObj.progress ?? payload.progress ?? 0,
              }
              artifacts?.noteVideoJob(view, { runtime, use: meta.use, activityId: meta.ledgerId })
              if (!meta?.ledgerId && activity) activity.applyVideoView(view)
            }
          }
          if (meta?.videoStatusId) {
            const job = payload.video && typeof payload.video === 'object' ? payload.video : payload
            const view = { ...job, id: job.id || meta.videoStatusId }
            artifacts?.updateVideoStatus(meta.videoStatusId, view, { runtime })
            if (!artifacts && activity) activity.applyVideoView(view)
            if (job.status === 'completed' && artifacts) {
              // Background relay cache: protects the finished file against
              // serve eviction and future profile switches.
              void artifacts.archiveVideo(meta.videoStatusId, client, job)
            }
          }
          if (meta?.videoListGet && Array.isArray(payload.data) && artifacts) {
            const existing = new Set(payload.data.map((x) => (x && x.id ? String(x.id) : '')))
            const extras = artifacts.listCachedCompletedVideos(30).filter((x) => !existing.has(String(x.id)))
            if (extras.length) {
              payload.data = [...payload.data, ...extras]
              changed = true
            }
          }
          if (meta?.isImagePost && Array.isArray(payload.data)) {
            const ids = extractImageIds(payload)
            if (ids.length && artifacts) {
              artifacts.noteImageIds(ids, { runtime, use: meta.use, activityId: meta.ledgerId })
            }
            activity?.update(meta?.ledgerId, { status: 'succeeded' })
          }
          if (changed) {
            outBuf = Buffer.from(JSON.stringify(payload), 'utf8')
          }
        }

        const outHeaders = { ...responseHeaders(upstream), ...extraHeaders }
        outHeaders['content-type'] = outHeaders['content-type'] || 'application/json'
        outHeaders['content-length'] = String(outBuf.length)
        res.writeHead(upstream.status, outHeaders)
        res.end(outBuf)
        return
      }

      if (method === 'HEAD') {
        await streamResponse(res, upstream, 'HEAD', extraHeaders)
        return
      }

      await streamResponse(res, upstream, method, extraHeaders)
      if (upstream.ok) {
        if (meta?.isImagePost && meta.ledgerId && activity) {
          activity.update(meta.ledgerId, { status: 'succeeded' })
        }
        if (meta?.videoContentId && artifacts) {
          void artifacts.archiveVideo(meta.videoContentId, client)
        }
      } else if (meta?.isTrackedSubmit) {
        noteLedgerFailure(`http_${upstream.status}`, `Upstream returned HTTP ${upstream.status}`)
      }
    } catch (error) {
      if (controller.signal.aborted) {
        noteLedgerFailure('client_aborted', '调用方在结果返回前断开连接', true)
        return
      }
      noteLedgerFailure('tela_stream_failed', error?.message || 'Could not stream the Tela response')
      throw new CoreError('tela_stream_failed', 'Could not stream the Tela response', { status: 502, cause: error })
    } finally {
      res.off('close', abortOnClose)
    }
  }

  async function handleHttp(req, res) {
    let url
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1')
    } catch {
      sendJson(res, 400, { error: { code: 'invalid_request', message: 'Invalid request URL' } })
      return
    }
    const method = req.method || 'GET'
    const pathname = url.pathname
    const isCoreRoute = pathname === '/v1/core' || pathname.startsWith('/v1/core/')
    const isTaskRoute = pathname === '/v1/tasks' || pathname.startsWith('/v1/tasks/')
    const isTelaRoute = pathname === '/free' || pathname.startsWith('/v1/')
    const isPublicService = (method === 'GET' || method === 'HEAD') && PUBLIC_SERVICE_PATHS.has(pathname)
    // Official Tela supports --cors-origin. Browsers send the preflight without
    // Authorization, so let the official engine answer OPTIONS for its routes.
    const isOfficialPreflight = method === 'OPTIONS' && !isCoreRoute && !isTaskRoute
      && (pathname === '/free' || pathname.startsWith('/v1/'))
    const needsAuth = !isOfficialPreflight && (isCoreRoute || isTaskRoute || (isTelaRoute && !isPublicService))

    if (needsAuth && !requestHasCoreAuth(req, config.server.token)) {
      sendJson(res, 401, { error: { type: 'authentication_error', code: 'invalid_api_key', message: 'Invalid API key' } }, {
        'WWW-Authenticate': 'Bearer',
      })
      return
    }
    if (isOfficialPreflight) {
      await proxyOfficial(req, res, url)
      return
    }
    if (isCoreRoute) {
      await handleCore(req, res, pathname, url)
      return
    }
    if (isTaskRoute) {
      await handleTasks(req, res, pathname)
      return
    }
    if (!isTelaRoute && !isPublicService) {
      sendJson(res, 404, { error: { code: 'not_found', message: `No route ${method} ${pathname}` } })
      return
    }
    await proxyOfficial(req, res, url)
  }

  return server
}

export function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve(server.address())
    })
  })
}
