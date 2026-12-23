import { EngineManager } from './engine.js'
import { FeatureStore } from './features.js'
import { RequestGate } from './gate.js'
import { ModelRegistry } from './models.js'
import { ProfileStore } from './profiles.js'
import { createServer, listen as listenHttp } from './server.js'
import { TaskManager } from './tasks.js'

function noopLogger() {
  return {
    debug() {},
    info() {},
    warn() {},
    error() {},
  }
}

function displayHost(host) {
  if (!host || host === '0.0.0.0' || host === '::') return '127.0.0.1'
  return host
}

export class TelaCoreV2 {
  constructor({
    config,
    configPath = null,
    logger = noopLogger(),
    fetchImpl = globalThis.fetch,
    spawnImpl,
    versionProbe,
  }) {
    if (!config) throw new Error('TelaCoreV2 requires a validated v2 config')
    this.config = config
    this.configPath = configPath
    this.logger = logger
    this.engine = new EngineManager({
      config,
      logger,
      fetchImpl,
      ...(spawnImpl ? { spawnImpl } : {}),
      ...(versionProbe ? { versionProbe } : {}),
    })
    this.registry = new ModelRegistry({ engine: this.engine })
    this.gate = new RequestGate()
    this.features = new FeatureStore({
      dataDir: config.core.dataDir,
      logger,
    })
    this.profiles = new ProfileStore({
      dataDir: config.core.dataDir,
      logger,
    })
    this.tasks = new TaskManager({
      config,
      engine: this.engine,
      gate: this.gate,
      logger,
      ...(spawnImpl ? { spawnImpl } : {}),
    })
    this.server = createServer({
      config,
      engine: this.engine,
      registry: this.registry,
      gate: this.gate,
      profiles: this.profiles,
      features: this.features,
      tasks: this.tasks,
      configPath,
      requestShutdown: () => {
        if (this.shutdownRequested) return
        this.shutdownRequested = true
        this.stop().catch((error) => {
          this.logger.warn(`[core] shutdown error: ${error.message}`)
        })
      },
      logger,
      fetchImpl,
    })
    this.started = false
    this.stopping = false
    this.shutdownRequested = false
    this.host = null
    this.port = null
    this.url = null
  }

  async start({ port = this.config.server.port, host = this.config.server.host } = {}) {
    if (this.started) throw new Error('TelaCoreV2 is already started')
    await this.tasks.init()
    await this.profiles.init()
    await this.features.init()
    const address = await listenHttp(this.server, port, host)
    this.host = host
    this.port = address.port
    this.url = `http://${displayHost(host)}:${this.port}`
    this.started = true
    this.logger.info(`[core] listening on ${this.url}`)
    return this
  }

  async stop() {
    if (!this.started) return
    this.stopping = true
    this.started = false
    await new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        resolve()
      }
      try {
        this.server.close(finish)
        this.server.closeAllConnections?.()
      } catch {
        finish()
      }
      const timer = setTimeout(finish, 3000)
      timer.unref?.()
    })
    await this.tasks.shutdown().catch((error) => {
      this.logger.warn(`[core] task shutdown error: ${error.message}`)
    })
    await this.engine.stop().catch((error) => {
      this.logger.warn(`[core] engine shutdown error: ${error.message}`)
    })
    this.stopping = false
  }
}
