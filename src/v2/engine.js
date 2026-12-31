import crypto from 'node:crypto'
import { existsSync } from 'node:fs'
import net from 'node:net'
import { spawn as nodeSpawn } from 'node:child_process'
import { CoreError, TelaError } from '../errors.js'
import { TelaClient, isTelaHealth } from '../tela-client.js'
import { assertTelaVersionSupported, probeTelaVersion } from '../tela-version.js'
import { resourceStartupArgs, stripResourceFlags } from './config.js'
import { createRuntimeSpec } from './runtime.js'
import { resolveModelFileReferences } from './model-assets.js'
import { checkpointServeLaunchPath } from './checkpoint-options.js'
import { telaChildEnv } from './tela-cache.js'
import { bundledTelaExePath, resolvePortableRootDir } from './portable.js'

const LOG_LIMIT = 300
const START_POLL_MS = 100

function noopLogger() {
  return {
    debug() {},
    info() {},
    warn() {},
    error() {},
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function withTimeout(promise, ms) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`operation timed out after ${ms}ms`)), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

function connectHost(host) {
  if (!host || host === '0.0.0.0' || host === '::') return '127.0.0.1'
  return host
}

export function isPortOpen(host, port, timeoutMs = 800) {
  return new Promise((resolve) => {
    let settled = false
    const socket = net.createConnection({ host: connectHost(host), port: Number(port) })
    const finish = (value) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

export function findFreePort(host, preferredStart = 0) {
  const bindHost = connectHost(host)
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', reject)
    server.listen(preferredStart, bindHost, () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => (port ? resolve(port) : reject(new Error('Could not find a free port'))))
    })
  })
}

export class EngineManager {
  constructor({
    config,
    logger = noopLogger(),
    fetchImpl = globalThis.fetch,
    spawnImpl = nodeSpawn,
    versionProbe = probeTelaVersion,
    healthProbeRetries = 3,
    healthRetryDelayMs = 1800,
  }) {
    this.config = config
    this.logger = logger
    this.fetchImpl = fetchImpl
    this.spawnImpl = spawnImpl
    this.versionProbe = versionProbe
    this.healthProbeRetries = Math.max(1, Number(healthProbeRetries) || 3)
    this.healthRetryDelayMs = Math.max(0, Number(healthRetryDelayMs) || 0)
    this.mode = config.tela.mode
    this.status = this.mode === 'external' ? 'external' : 'stopped'
    this.child = null
    this.client = null
    this.runtimeApiKey = ''
    this.startArgs = []
    this.logs = []
    this.lastError = null
    this.stopping = false
    this.onBeforeEngineStop = null
    this._harvestedChild = null
    this.activePort = config.tela.port ?? null
    this.portFallbackInfo = null
    this.portConflict = null
    this.defaultRuntime = createRuntimeSpec({
      startupArgs: config.tela.startupArgs || [],
      modelsDir: config.tela.modelsDir || '',
    })
    this.activeRuntime = null
    this.targetRuntime = null
    if (this.mode === 'external') {
      this.client = new TelaClient({
        baseUrl: config.tela.baseUrl,
        apiKey: config.tela.apiKey || '',
        fetchImpl,
      })
    }
  }

  _log(level, message) {
    const line = String(message == null ? '' : message)
    for (const part of line.split(/\r?\n/)) {
      if (!part.trim()) continue
      this.logs.push(part)
      if (this.logs.length > LOG_LIMIT) this.logs.splice(0, this.logs.length - LOG_LIMIT)
    }
    const fn = this.logger[level] || this.logger.debug || this.logger.info
    if (typeof fn === 'function') fn.call(this.logger, `[tela] ${line}`)
  }

  _managedBaseUrl() {
    return `http://${connectHost(this.config.tela.host)}:${this.activePort || this.config.tela.port}`
  }

  _serveArgs(runtime = this.activeRuntime || this.defaultRuntime) {
    const { tela } = this.config
    const args = ['serve', '--listen', `${tela.host}:${this.activePort || tela.port}`]
    if (tela.modelsDir) args.push('--models', tela.modelsDir)
    if (tela.startFree) args.push('--start-free')
    if (tela.idleUnloadSeconds > 0) args.push('--idle-unload-seconds', String(tela.idleUnloadSeconds))
    if (tela.allowLocalPaths) args.push('--allow-local-paths')
    if (tela.workDir) args.push('--work-dir', tela.workDir)
    if (runtime.checkpoint && tela.modelsDir) {
      args.push('--checkpoint', checkpointServeLaunchPath(runtime.checkpoint, tela.modelsDir))
    }
    args.push(...resolveModelFileReferences(stripResourceFlags(runtime.startupArgs), tela.modelsDir))
    args.push(...resourceStartupArgs(tela))
    return args
  }

  _attachChild(child) {
    this.child = child
    child.stdout?.setEncoding?.('utf8')
    child.stderr?.setEncoding?.('utf8')
    child.stdout?.on('data', (chunk) => this._log('debug', chunk))
    child.stderr?.on('data', (chunk) => this._log('debug', chunk))
    child.on('error', (error) => {
      this.lastError = error.message
      child.spawnFailed = error
      this._log('error', `engine process error: ${error.message}`)
    })
    child.on('exit', (code, signal) => {
      if (this.child !== child) return
      this.child = null
      this.client = null
      this.activeRuntime = null
      if (!this.stopping) {
        this.status = 'stopped'
        this._log('warn', `engine exited (code=${code}, signal=${signal || ''})`)
      }
    })
  }

  async _waitForHealth(client, child) {
    const { tela } = this.config
    const deadline = Date.now() + tela.startTimeoutMs
    let lastHealth = null
    while (Date.now() <= deadline) {
      if (child && (child.exitCode !== null || child.signalCode !== null)) {
        throw new CoreError('engine_exited', 'Tela engine exited before becoming ready', {
          status: 502,
          details: { recentLogs: this.logs.slice(-20) },
        })
      }
      if (child && child.spawnFailed) {
        throw new CoreError('engine_start_failed', `Tela engine could not be started: ${child.spawnFailed.message}`, {
          status: 502,
          cause: child.spawnFailed,
          details: { recentLogs: this.logs.slice(-20) },
        })
      }
      try {
        const health = await client.health({ timeoutMs: tela.healthTimeoutMs })
        if (isTelaHealth(health)) {
          lastHealth = health
          assertTelaVersionSupported(health)
          if (tela.startFree || health.ready === true) return health
        }
      } catch (error) {
        if (error instanceof TelaError && error.status === 401) {
          throw new CoreError('engine_auth_failed', 'Tela engine rejected the Core API key', {
            status: 502,
            details: { recentLogs: this.logs.slice(-20) },
          })
        }
        if (error instanceof CoreError) throw error
      }
      await delay(START_POLL_MS)
    }
    throw new CoreError('engine_start_timeout', 'Tela engine did not become ready in time', {
      status: 504,
      details: { timeoutMs: tela.startTimeoutMs, lastHealth, recentLogs: this.logs.slice(-20) },
    })
  }

  async _startManaged(runtime = this.defaultRuntime) {
    const { tela } = this.config
    if (!existsSync(tela.exe)) {
      throw new CoreError('engine_exe_missing', `tela.exe was not found: ${tela.exe}`, { status: 409 })
    }
    let reportedVersion
    try {
      reportedVersion = await this.versionProbe(tela.exe)
    } catch (error) {
      throw new CoreError('tela_version_check_failed', `Could not read Tela version from ${tela.exe}: ${error.message}`, {
        status: 503,
        cause: error,
      })
    }
    assertTelaVersionSupported(reportedVersion)
    this.activePort = tela.port
    if (await isPortOpen(tela.host, tela.port)) {
      if (tela.portFallback === 'pick-free') {
        const freePort = await findFreePort(tela.host)
        this.activePort = freePort
        this.portFallbackInfo = { configuredPort: tela.port, usedPort: freePort }
        this.portConflict = null
        this._log('warn', `port ${tela.port} is in use; falling back to free port ${freePort}`)
      } else {
        this.portConflict = { host: connectHost(tela.host), port: tela.port }
        const error = new CoreError(
          'engine_port_in_use',
          `Tela engine port ${tela.host}:${tela.port} is already in use. Start on a free port (tela.portFallback="pick-free") or connect to the existing service (tela.mode="external").`,
          { status: 409, details: { host: connectHost(tela.host), port: tela.port } },
        )
        this.lastError = error.message
        throw error
      }
    } else {
      this.portFallbackInfo = null
      this.portConflict = null
    }

    const apiKey = tela.apiKey || crypto.randomBytes(24).toString('base64url')
    const client = new TelaClient({
      baseUrl: this._managedBaseUrl(),
      apiKey,
      fetchImpl: this.fetchImpl,
    })
    const args = this._serveArgs(runtime)
    this.startArgs = args
    this.runtimeApiKey = apiKey
    this.lastError = null
    this.status = 'starting'
    this.targetRuntime = runtime
    this._log('info', `starting Tela serve: ${args.join(' ')}`)
    const child = this.spawnImpl(tela.exe, args, {
      env: { ...process.env, ...telaChildEnv(tela), TELA_API_KEY: apiKey },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    this._attachChild(child)
    this.client = client
    try {
      const health = await this._waitForHealth(client, child)
      this.status = 'ready'
      this.activeRuntime = runtime
      this.portConflict = null
      this.lastError = null
      this._log('info', `engine ready (${health.version || 'unknown version'})`)
      return { client, health }
    } catch (error) {
      this.targetRuntime = null
      await this._stopChild().catch(() => undefined)
      if (error instanceof CoreError) throw error
      throw new CoreError('engine_start_failed', `Tela engine failed to start: ${error.message}`, {
        status: 502,
        cause: error,
        details: { recentLogs: this.logs.slice(-20) },
      })
    }
  }

  _isLive() {
    return Boolean(
      this.child
      && this.child.exitCode === null
      && this.child.signalCode === null,
    )
  }

  _desiredRuntime(runtime) {
    if (!runtime) return this.activeRuntime || this.defaultRuntime
    return createRuntimeSpec({ ...runtime, modelsDir: this.config.tela.modelsDir || '' })
  }

  /// True when the managed engine is already running with the requested
  /// startup flags. External engines are always considered ready: Core has no
  /// control over their startup configuration.
  runtimeMatches(runtime = null) {
    if (this.mode === 'external') return true
    const desired = this._desiredRuntime(runtime)
    return this._isLive()
      && Boolean(this.activeRuntime)
      && this.activeRuntime.key === desired.key
  }

  /// A running Tela engine can stop answering /health for a few seconds while it
  /// compiles CUDA graphs or loads weights. Never restart it on a single timeout:
  /// require consecutive failures separated by healthRetryDelayMs.
  async _probeManagedReachable(client, retries = this.healthProbeRetries) {
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      if (this.child && !this._isLive()) return false
      try {
        const health = await client.health({ timeoutMs: this.config.tela.healthTimeoutMs })
        if (isTelaHealth(health)) return true
      } catch {
        // counted as a failed probe below
      }
      if (attempt < retries && this.healthRetryDelayMs > 0) {
        this._log('debug', `Tela health check failed (${attempt}/${retries}); retrying in ${this.healthRetryDelayMs}ms`)
        await delay(this.healthRetryDelayMs)
      }
    }
    return false
  }

  async ensure(runtime = null) {
    if (this.stopping) {
      throw new CoreError('engine_stopping', 'Tela Core is shutting down', { status: 503 })
    }
    if (this.mode === 'external') {
      try {
        const health = await this.client.health({ timeoutMs: this.config.tela.healthTimeoutMs })
        if (!isTelaHealth(health)) {
          throw new CoreError('engine_unavailable', 'The configured external Tela server does not answer like Tela', {
            status: 503,
          })
        }
        assertTelaVersionSupported(health)
        return this.client
      } catch (error) {
        if (error instanceof CoreError) throw error
        throw new CoreError('engine_unavailable', `External Tela engine is unavailable at ${this.config.tela.baseUrl}`, {
          status: 503,
          cause: error,
        })
      }
    }
    const desired = this._desiredRuntime(runtime)
    this.targetRuntime = desired
    const live = this._isLive()
    if (live && this.client && this.activeRuntime) {
      if (this.activeRuntime.key !== desired.key) {
        throw new CoreError(
          'runtime_switch_required',
          'The requested Tela runtime differs from the active engine runtime; activate it through the Core request gate first',
          {
            status: 409,
            details: {
              activeProfile: this.activeRuntime.profileId,
              requestedProfile: desired.profileId,
            },
          },
        )
      }
      if (await this._probeManagedReachable(this.client)) {
        this.status = 'ready'
        this.activeRuntime = desired
        return this.client
      }
      this._log('warn', `tracked Tela engine is not reachable after ${this.healthProbeRetries} consecutive health checks; restarting it`)
      await this._stopChild()
    } else if (live) {
      this._log('warn', 'tracked Tela engine has no active runtime; restarting it')
      await this._stopChild()
    }
    const { client } = await this._startManaged(desired)
    return client
  }

  /// Called only while holding the Core request gate exclusively. It drains
  /// the serve queue before stopping it so an A/B switch does not kill
  /// requests Tela is still processing. Core harvests finished video/image
  /// outputs into its local cache before the old process exits.
  async activateRuntime(runtime = null) {
    if (this.stopping) {
      throw new CoreError('engine_stopping', 'Tela Core is shutting down', { status: 503 })
    }
    if (this.mode === 'external') return this.ensure(runtime)
    const desired = this._desiredRuntime(runtime)
    this.targetRuntime = desired
    const live = this._isLive()
    if (live && this.client) {
      if (this.activeRuntime && this.activeRuntime.key === desired.key) {
        if (await this._probeManagedReachable(this.client)) {
          this.status = 'ready'
          this.activeRuntime = desired
          return this.client
        }
        this._log('warn', `tracked Tela engine failed ${this.healthProbeRetries} consecutive health checks before activateRuntime; restarting it`)
        await this._stopChild()
      } else {
        const reachable = await this._probeManagedReachable(this.client)
        if (reachable) await this._waitForServeIdle(this.client)
        await this._stopChild()
      }
    } else if (live) {
      await this._stopChild()
    }
    this._log('info', `activating Tela runtime ${desired.profileId || (desired.inline ? 'inline' : 'config defaults')}`)
    const { client } = await this._startManaged(desired)
    return client
  }

  async _stopChild({ skipHarvest = false } = {}) {
    const child = this.child
    if (!child) return
    if (
      !skipHarvest
      && typeof this.onBeforeEngineStop === 'function'
      && this.client
      && this.status === 'ready'
      && this._harvestedChild !== child
    ) {
      this._harvestedChild = child
      try {
        await withTimeout(Promise.resolve(this.onBeforeEngineStop(this.client)), 15000)
      } catch (error) {
        this._log('warn', `artifact relay harvest before stop skipped: ${error.message}`)
      }
    }
    this._log('info', 'stopping Tela engine')
    await new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        resolve()
      }
      child.once('exit', finish)
      try { child.kill() } catch { finish() }
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* already gone */ }
        finish()
      }, 5000)
      timer.unref?.()
    })
    if (this.child === child) {
      this.child = null
      this.client = this.mode === 'external' ? this.client : null
      this.activeRuntime = null
    }
    if (this.mode === 'managed') this.status = 'stopped'
  }

  async stop() {
    this.stopping = true
    if (this.mode === 'managed') await this._stopChild({ skipHarvest: true })
    this.client = this.mode === 'external'
      ? new TelaClient({
          baseUrl: this.config.tela.baseUrl,
          apiKey: this.config.tela.apiKey || '',
          fetchImpl: this.fetchImpl,
        })
      : null
    this.status = this.mode === 'external' ? 'external' : 'stopped'
    this.activeRuntime = null
    this.targetRuntime = null
    this.stopping = false
    this.activePort = this.config.tela.port ?? null
    this.portFallbackInfo = null
    this.portConflict = null
  }

  refreshExternalClient() {
    if (this.mode !== 'external') return
    this.client = new TelaClient({
      baseUrl: this.config.tela.baseUrl,
      apiKey: this.config.tela.apiKey || '',
      fetchImpl: this.fetchImpl,
    })
    this.status = 'external'
  }

  async health() {
    const client = await this.ensure()
    return client.health({ timeoutMs: this.config.tela.healthTimeoutMs })
  }

  async models() {
    const client = await this.ensure()
    return client.models()
  }

  async free() {
    const client = await this.ensure()
    return client.free()
  }

  async _waitForServeIdle(client, timeoutMs = 30 * 60 * 1000) {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const health = await client.health({ timeoutMs: this.config.tela.healthTimeoutMs })
      const queued = Number(health && health.jobs_queued) || 0
      const active = Number(health && health.jobs_in_progress) || 0
      if (queued === 0 && active === 0) return health
      if (Date.now() >= deadline) {
        throw new CoreError('engine_busy', 'Tela serve still has queued or running requests', {
          status: 409,
          details: { queued, active, timeoutMs },
        })
      }
      await delay(250)
    }
  }

  // Called while holding the Core request gate exclusively. It never starts a
  // managed serve process just to run a CLI task; managed engines are only
  // drained when they are already alive. External engines must be reachable.
  async prepareForCli() {
    if (this.mode === 'external') {
      const client = await this.ensure()
      await this._waitForServeIdle(client)
      await client.free()
      return { serveRunning: true, freed: true }
    }
    const live = this.child && this.child.exitCode === null && this.child.signalCode === null
    if (!live) return { serveRunning: false, freed: false }
    const client = await this.ensure()
    await this._waitForServeIdle(client)
    await client.free()
    return { serveRunning: true, freed: true }
  }

  statusSnapshot() {
    const bundledCandidate = bundledTelaExePath(resolvePortableRootDir())
    return {
      mode: this.mode,
      status: this.status,
      ...(this.mode === 'managed' && (this.activePort || this.config.tela.port)
        ? { port: this.activePort || this.config.tela.port, configuredPort: this.config.tela.port }
        : {}),
      ...(this.portFallbackInfo ? { portFallback: this.portFallbackInfo } : {}),
      ...(this.portConflict ? { portConflict: this.portConflict } : {}),
      ...(bundledCandidate && existsSync(bundledCandidate) ? { bundledExe: bundledCandidate } : {}),
      ...(this.config.tela.exe ? { exe: this.config.tela.exe } : {}),
      ...(this.config.tela.baseUrl ? { baseUrl: this.config.tela.baseUrl } : {}),
      args: [...this.startArgs],
      profile: this.activeRuntime ? {
        id: this.activeRuntime.profileId,
        name: this.activeRuntime.name,
        inline: this.activeRuntime.inline,
      } : null,
      resources: {
        vramBudget: this.config.tela.vramBudget ?? 'auto',
        gpuLimit: this.config.tela.gpuLimit ?? 100,
      },
      lastError: this.lastError,
    }
  }
}
