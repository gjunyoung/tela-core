import crypto from 'node:crypto'
import http from 'node:http'
import { CoreError, TelaError } from '../errors.js'
import { loadV2Config, saveV2Config } from './config.js'
import { applyCurrentLoras } from './lora-options.js'
import { scanModelAssets } from './model-assets.js'
import { createRuntimeSpec, runtimeFromProfile } from './runtime.js'
import { mergeConfigPatch, publicConfig } from './settings.js'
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

function inlineRuntimeFromJson(payload, label = 'Runtime configuration') {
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
    })
  } catch (error) {
    throw new CoreError('invalid_runtime', error.message, { status: 400, cause: error })
  }
}

function inlineRuntimeFromHeader(value) {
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
  return inlineRuntimeFromJson(payload)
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
    if (HOP_BY_HOP.has(name) || name === 'content-encoding' || name === 'content-length') return
    headers[name] = value
  })
  return headers
}

async function streamResponse(res, upstream, method) {
  res.writeHead(upstream.status, upstream.statusText || undefined, responseHeaders(upstream))
  if (method === 'HEAD' || !upstream.body) {
    res.end()
    return
  }
  const reader = upstream.body.getReader()
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (!res.write(Buffer.from(value))) await new Promise((resolve) => res.once('drain', resolve))
    }
  } finally {
    try { await reader.cancel() } catch { /* stream already closed */ }
  }
  res.end()
}

export function createServer({
  config,
  engine,
  registry,
  gate = null,
  profiles = null,
  features = null,
  tasks = null,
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

  function defaultProfileRuntime() {
    if (!profiles) return null
    const state = profiles.list()
    const profileId = state.defaults['image.generate']
      || state.defaults['image.edit']
      || Object.values(state.defaults)[0]
    const profile = profileId ? state.profiles.find((item) => item.id === profileId) : null
    return profile ? runtimeFromProfile(profile) : null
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
        return runtimeFromProfile(profile)
      }
    }
    const profile = state.profiles.find((item) =>
      item.uses.some((use) => VIDEO_PROFILE_USES.has(use)),
    )
    return profile ? runtimeFromProfile(profile) : null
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
      return inlineRuntimeFromHeader(runtimeHeader)
    }
    if (profileHeader !== null) {
      if (!profiles) {
        throw new CoreError('profiles_unavailable', 'Core profile support is not enabled', { status: 503 })
      }
      const profileId = profileHeader.trim()
      if (!profileId) {
        throw new CoreError('invalid_profile', 'X-Tela-Core-Profile must name a profile', { status: 400 })
      }
      return runtimeFromProfile(profiles.get(profileId))
    }
    if (!profiles || engine.mode === 'external') return null
    if (req.method === 'POST' && url.pathname === '/v1/videos') {
      const use = requestProfileUse(req)
      if (!use) {
        throw new CoreError(
          'use_required',
          `POST /v1/videos requires X-Tela-Core-Use: ${[...VIDEO_GENERATION_USES].join(', ')}`,
          { status: 400 },
        )
      }
      return runtimeFromProfile(profiles.resolveForCapability(use))
    }
    const capability = capabilityForRequest(req.method || 'GET', url.pathname)
    if (capability === 'video.remix') {
      if (profiles.getDefaults()['video.remix']) {
        return runtimeFromProfile(profiles.resolveForCapability('video.remix'))
      }
      if (engine.activeRuntime) return engine.activeRuntime
      return currentVideoProfileRuntime()
    }
    if (capability) return runtimeFromProfile(profiles.resolveForCapability(capability))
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
      return runtimeFromProfile(profiles.get(payload.profileId.trim()))
    }
    if (hasArgs) {
      if (!Array.isArray(payload.startupArgs)) {
        throw new CoreError('invalid_runtime', 'startupArgs must be an array of official serve arguments', { status: 400 })
      }
      try {
        return createRuntimeSpec({ startupArgs: payload.startupArgs, name: 'Engine start', inline: true })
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
    return runtimeFromProfile(profile)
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
        return inlineRuntimeFromJson(payload.runtime, 'Task runtime')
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
      return runtimeFromProfile(profiles.get(payload.profileId.trim()))
    }
    if (hasRuntime || hasProfile) return null
    if (!profiles) return null
    const defaultId = profiles.getDefaults().render
    return defaultId ? runtimeFromProfile(profiles.get(defaultId)) : null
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

  async function handleCore(req, res, pathname) {
    const method = req.method || 'GET'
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
      const restartRequired = JSON.stringify(next) !== JSON.stringify(config)
      sendJson(res, 200, {
        ...publicConfig(next, configPath),
        restartRequired,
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
    const runtime = runtimeForOfficialRequest(req, url)
    if (!gate) {
      await proxyOfficialUngated(req, res, url, runtime)
      return
    }
    for (;;) {
      await gate.enterRequest()
      if (engine.runtimeMatches(runtime)) {
        try {
          await proxyOfficialUngated(req, res, url, runtime)
        } finally {
          gate.leaveRequest()
        }
        return
      }
      gate.leaveRequest()
      await gate.enterExclusive()
      try {
        if (!engine.runtimeMatches(runtime)) {
          await engine.activateRuntime(runtime)
        }
      } finally {
        gate.leaveExclusive()
      }
    }
  }

  async function proxyOfficialUngated(req, res, url, runtime) {
    const method = req.method || 'GET'
    let body = await readBody(req, config.server.maxBodyBytes)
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
    let upstream
    try {
      upstream = await fetchImpl(`${client.baseUrl}${url.pathname}${url.search}`, {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
        signal: controller.signal,
        redirect: 'manual',
      })
    } catch (error) {
      if (controller.signal.aborted) return
      if (error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
        throw new CoreError('tela_timeout', 'Tela request timed out or was aborted', { status: 504, cause: error })
      }
      throw new CoreError('tela_unavailable', 'Tela engine request failed', { status: 502, cause: error })
    }
    try {
      await streamResponse(res, upstream, method)
    } catch (error) {
      if (controller.signal.aborted) return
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
      await handleCore(req, res, pathname)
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
