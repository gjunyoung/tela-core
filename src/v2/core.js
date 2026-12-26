import { constants as fsConstants } from 'node:fs'
import { access, mkdir, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { CoreError } from '../errors.js'
import { isPortableConfigPath } from './portable.js'
import { EngineManager } from './engine.js'
import { ActivityLedger } from './activity.js'
import { ArtifactStore } from './artifacts.js'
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
    this.activity = new ActivityLedger({
      dataDir: config.core.dataDir,
      logger,
    })
    this.artifacts = new ArtifactStore({
      dataDir: config.core.dataDir,
      fetchImpl,
      logger,
      onJobSnapshot: (jobView, meta = {}) => {
        this.activity.applyVideoView(jobView, meta.activityId)
      },
    })
    this.engine.onBeforeEngineStop = async (client) => {
      if (!client?.baseUrl || this.engine.mode === 'external') return
      await this.artifacts.harvest(client, { budgetMs: 12000 })
      await this.artifacts.flush()
    }
    this.server = createServer({
      config,
      engine: this.engine,
      registry: this.registry,
      gate: this.gate,
      profiles: this.profiles,
      features: this.features,
      tasks: this.tasks,
      artifacts: this.artifacts,
      activity: this.activity,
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
    if (this.configPath && isPortableConfigPath(this.configPath)) {
      const rootDir = path.dirname(path.resolve(this.configPath))
      const cacheDir = this.config.tela.cacheDir || path.join(rootDir, 'cache')
      const targetDirs = [
        this.config.core.dataDir,
        cacheDir,
        path.join(cacheDir, 'tmp'),
        this.config.tela.modelsDir || path.join(rootDir, 'model'),
        this.config.tela.workDir || path.join(rootDir, 'cache', 'work'),
        this.config.core.inputDir || path.join(rootDir, 'input'),
        this.config.core.outputDir || path.join(rootDir, 'output'),
      ]
      try {
        for (const dir of targetDirs) await mkdir(dir, { recursive: true })
        const defaultModelDir = path.join(rootDir, 'model')
        const resolvedModelsDir = path.resolve(this.config.tela.modelsDir || defaultModelDir)
        if (resolvedModelsDir.toLowerCase() === defaultModelDir.toLowerCase()) {
          for (const sub of ['diffusion_models', 'text_encoders', 'vae', 'upscale_models', 'loras']) {
            await mkdir(path.join(defaultModelDir, sub), { recursive: true })
          }
        }
        await access(rootDir, fsConstants.W_OK)
        const probe = path.join(rootDir, `.write-probe-${process.pid}`)
        await writeFile(probe, 'ok', 'utf8')
        await rm(probe, { force: true })
      } catch (error) {
        throw new CoreError(
          'portable_dir_not_writable',
          `Tela Core folder is not writable: ${rootDir}. Move the whole Tela Core folder out of protected directories (such as Program Files) to a writable folder such as D:\\TelaCore and start again.`,
          { status: 500, cause: error },
        )
      }
    } else {
      // Non-portable (legacy) installs also keep engine temp work and default
      // agent input/output folders inside the Tela Core folder. Best-effort so a
      // temporarily unavailable custom directory never blocks Core startup.
      for (const dir of [this.config.tela.workDir, this.config.core.inputDir, this.config.core.outputDir]) {
        if (!dir) continue
        await mkdir(dir, { recursive: true }).catch((error) => {
          this.logger.warn(`[core] could not create folder ${dir}: ${error.message}`)
        })
      }
    }
    await this.tasks.init()
    await this.profiles.init()
    await this.features.init()
    await this.artifacts.init()
    await this.activity.init()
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
    await Promise.all([
      this.artifacts.drain(6000).catch(() => undefined),
      this.activity.flush().catch(() => undefined),
    ])
    this.stopping = false
  }
}
