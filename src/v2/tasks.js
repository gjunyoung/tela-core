import crypto from 'node:crypto'
import { spawn as nodeSpawn } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { CoreError, serializeJobError } from '../errors.js'
import {
  resourceStartupArgs,
  stripResourceFlags,
  writeJsonAtomic,
} from './config.js'
import { formatLoraSpec } from './loras.js'
import { resolveModelFileReferences } from './model-assets.js'
import { telaChildEnv } from './tela-cache.js'

const COMMANDS = new Set(['render', 'refmod', 'pull', 'quantize', 'doctor'])
const TERMINAL = new Set(['succeeded', 'failed', 'canceled'])
const LOG_LIMIT = 64 * 1024
const TASKS_SCHEMA_VERSION = 1

function flagName(token) {
  if (typeof token !== 'string' || !token.startsWith('-') || token === '-' || token === '--') {
    return null
  }
  const index = token.indexOf('=')
  return (index > 0 ? token.slice(0, index) : token).toLowerCase()
}

function flagSegments(args) {
  const segments = []
  for (const token of args) {
    const flag = flagName(token)
    if (flag !== null) {
      segments.push({ flag, tokens: [token] })
    } else if (segments.length === 0) {
      segments.push({ flag: null, tokens: [token] })
    } else {
      segments[segments.length - 1].tokens.push(token)
    }
  }
  return segments
}

/// Applies a render profile's startup flags as defaults while letting flags
/// supplied by the client win, matching the ComfyUI-like override model.
export function mergeRenderArgs(startupArgs, clientArgs) {
  if (!Array.isArray(startupArgs) || startupArgs.length === 0) return [...clientArgs]
  const clientFlags = new Set(clientArgs.map(flagName).filter(Boolean))
  const kept = []
  for (const segment of flagSegments(startupArgs)) {
    if (segment.flag !== null && clientFlags.has(segment.flag)) continue
    kept.push(...segment.tokens)
  }
  return [...kept, ...clientArgs]
}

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

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function appendCapped(existing, chunk, limit = LOG_LIMIT) {
  if (existing.length >= limit) return existing
  const next = existing + String(chunk)
  return next.length > limit ? next.slice(0, limit) : next
}

function newTaskId() {
  return `task_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`
}

function serializeTaskError(error) {
  const serialized = serializeJobError(error)
  if (error instanceof CoreError && error.code === 'cli_failed') return serialized
  return serialized
}

export class TaskManager {
  constructor({
    config,
    engine,
    gate,
    logger = noopLogger(),
    spawnImpl = nodeSpawn,
  }) {
    this.config = config
    this.engine = engine
    this.gate = gate
    this.logger = logger
    this.spawnImpl = spawnImpl
    this.tasksDir = config.core.dataDir
    this.tasksFile = path.join(this.tasksDir, 'tasks.json')
    this.tasks = []
    this.byId = new Map()
    this.listeners = new Set()
    this.cancelRequested = new Set()
    this.workerRunning = false
    this.workerPromise = null
    this.activeChild = null
    this.stopping = false
    this.shutdownError = null
    this.initialized = false
    this.persistChain = Promise.resolve()
  }

  async init() {
    if (this.initialized) return
    await mkdir(this.tasksDir, { recursive: true })
    let payload = null
    try {
      payload = JSON.parse(await readFile(this.tasksFile, 'utf8'))
    } catch (error) {
      if (error && error.code !== 'ENOENT') {
        this.logger.warn(`[core] ignoring unreadable task metadata: ${error.message}`)
      }
    }
    const rows = payload && Array.isArray(payload.tasks) ? payload.tasks : []
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      if (typeof row.id !== 'string' || !row.id || this.byId.has(row.id)) continue
      if (typeof row.command !== 'string' || !COMMANDS.has(row.command)) continue
      if (!Array.isArray(row.args) || !row.args.every((item) => typeof item === 'string')) continue
      const task = {
        id: row.id,
        command: row.command,
        args: [...row.args],
        profileId: typeof row.profileId === 'string' ? row.profileId : null,
        startupArgs: Array.isArray(row.startupArgs)
          ? row.startupArgs.filter((item) => typeof item === 'string')
          : [],
        status: typeof row.status === 'string' ? row.status : 'failed',
        createdAt: typeof row.createdAt === 'string' ? row.createdAt : new Date().toISOString(),
        startedAt: typeof row.startedAt === 'string' ? row.startedAt : null,
        finishedAt: typeof row.finishedAt === 'string' ? row.finishedAt : null,
        exitCode: Number.isInteger(row.exitCode) ? row.exitCode : null,
        signal: typeof row.signal === 'string' ? row.signal : null,
        stdout: typeof row.stdout === 'string' ? row.stdout.slice(0, LOG_LIMIT) : '',
        stderr: typeof row.stderr === 'string' ? row.stderr.slice(0, LOG_LIMIT) : '',
        error: row.error && typeof row.error === 'object' ? { ...row.error } : null,
      }
      if (!['queued', 'running', 'succeeded', 'failed', 'canceled'].includes(task.status)) {
        task.status = 'failed'
        task.error = { code: 'invalid_task_state', message: 'Unknown persisted task state' }
      }
      if (task.status === 'queued' || task.status === 'running') {
        task.status = 'failed'
        task.finishedAt = new Date().toISOString()
        task.error = { code: 'core_restarted', message: 'Task was interrupted when Tela Core restarted' }
      }
      this.tasks.push(task)
      this.byId.set(task.id, task)
    }
    this.initialized = true
    if (rows.length) await this._persist()
  }

  _persist() {
    this.persistChain = this.persistChain
      .then(() => writeJsonAtomic(this.tasksFile, {
        schemaVersion: TASKS_SCHEMA_VERSION,
        tasks: this.tasks,
      }))
      .catch((error) => {
        this.logger.warn(`[core] failed to persist tasks: ${error.message}`)
      })
    return this.persistChain
  }

  _emit(task) {
    const snapshot = clone(task)
    for (const listener of [...this.listeners]) {
      try {
        listener(snapshot)
      } catch (error) {
        this.logger.warn(`[core] task listener failed: ${error.message}`)
      }
    }
  }

  _public(task) {
    return clone(task)
  }

  list() {
    return [...this.tasks]
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .map((task) => this._public(task))
  }

  get(id) {
    const task = this.byId.get(id)
    if (!task) {
      throw new CoreError('task_not_found', `Task not found: ${id}`, { status: 404 })
    }
    return this._public(task)
  }

  subscribeTask(id, listener) {
    const task = this.byId.get(id)
    if (!task) {
      throw new CoreError('task_not_found', `Task not found: ${id}`, { status: 404 })
    }
    this.listeners.add(listener)
    listener(this._public(task))
    return () => this.listeners.delete(listener)
  }

  enqueue({ command, args, runtime } = {}) {
    if (!this.initialized) throw new CoreError('core_not_ready', 'Task manager is not initialized', { status: 503 })
    if (this.stopping) throw new CoreError('core_stopping', 'Tela Core is shutting down', { status: 503 })
    if (typeof command !== 'string' || !COMMANDS.has(command)) {
      throw new CoreError(
        'invalid_task',
        `Task command must be one of: ${[...COMMANDS].join(', ')}`,
        { status: 400 },
      )
    }
    if (args === undefined) args = []
    if (!Array.isArray(args) || !args.every((item) => typeof item === 'string')) {
      throw new CoreError('invalid_task', 'Task args must be an array of strings', { status: 400 })
    }
    let startupArgs = []
    if (command === 'render' && runtime?.startupArgs !== undefined) {
      if (!Array.isArray(runtime.startupArgs) || !runtime.startupArgs.every((item) => typeof item === 'string')) {
        throw new CoreError('invalid_task', 'Profile startup args must be an array of strings', { status: 400 })
      }
      startupArgs = [...runtime.startupArgs]
      if (typeof runtime.checkpoint === 'string' && runtime.checkpoint.trim()) {
        startupArgs.push('--checkpoint', runtime.checkpoint)
      }
      if (Array.isArray(runtime.loras)) {
        for (const lora of runtime.loras) {
          startupArgs.push('--lora', formatLoraSpec(lora))
        }
      }
    }
    if (command === 'render') {
      startupArgs = resolveModelFileReferences([
        ...stripResourceFlags(startupArgs),
        ...resourceStartupArgs(this.config.tela),
      ], this.config.tela.modelsDir)
    }
    const task = {
      id: newTaskId(),
      command,
      args: [...args],
      profileId: command === 'render' && typeof runtime?.profileId === 'string' ? runtime.profileId : null,
      startupArgs,
      status: 'queued',
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      exitCode: null,
      signal: null,
      stdout: '',
      stderr: '',
      error: null,
    }
    this.tasks.push(task)
    this.byId.set(task.id, task)
    void this._persist()
    this._emit(task)
    this._schedule()
    return this._public(task)
  }

  async cancel(id) {
    const task = this.byId.get(id)
    if (!task) throw new CoreError('task_not_found', `Task not found: ${id}`, { status: 404 })
    if (task.status === 'queued') {
      task.status = 'canceled'
      task.finishedAt = new Date().toISOString()
      task.error = null
      await this._persist()
      this._emit(task)
      return this._public(task)
    }
    if (task.status === 'running') {
      this.cancelRequested.add(task.id)
      if (this.activeChild) {
        try { this.activeChild.kill() } catch { /* already gone */ }
      }
      return this._public(task)
    }
    throw new CoreError('task_not_cancelable', `Task is already ${task.status}: ${id}`, { status: 409 })
  }

  _schedule() {
    if (this.workerRunning || this.stopping) return
    this.workerRunning = true
    this.workerPromise = this._runLoop()
      .catch((error) => {
        this.logger.error(`[core] task worker failed: ${error.message}`)
      })
      .finally(() => {
        this.workerRunning = false
        this.workerPromise = null
        if (!this.stopping && this.tasks.some((task) => task.status === 'queued')) {
          this._schedule()
        }
      })
  }

  async _runLoop() {
    while (!this.stopping) {
      const task = this.tasks.find((item) => item.status === 'queued')
      if (!task) break
      await this._runTask(task)
    }
  }

  _finish(task, status, error = null) {
    task.status = status
    task.error = error
    task.finishedAt = new Date().toISOString()
    this.cancelRequested.delete(task.id)
  }

  async _runTask(task) {
    await this.gate.enterExclusive()
    let child = null
    try {
      if (this.stopping) return
      if (task.status !== 'queued') return
      task.status = 'running'
      task.startedAt = new Date().toISOString()
      await this._persist()
      this._emit(task)
      if (this.cancelRequested.has(task.id)) {
        this._finish(task, 'canceled')
        await this._persist()
        this._emit(task)
        return
      }
      try {
        await this.engine.prepareForCli()
      } catch (error) {
        this._finish(task, 'failed', serializeTaskError(error))
        await this._persist()
        this._emit(task)
        return
      }
      if (this.cancelRequested.has(task.id)) {
        this._finish(task, 'canceled')
        await this._persist()
        this._emit(task)
        return
      }
      if (this.stopping) {
        this._finish(task, 'failed', this.shutdownError || {
          code: 'core_stopped',
          message: 'Tela Core stopped while the task was queued',
        })
        await this._persist()
        this._emit(task)
        return
      }
      const exe = this.config.tela.exe
      if (!exe) {
        this._finish(task, 'failed', { code: 'tela_cli_missing', message: 'tela.exe is not configured for CLI tasks' })
        await this._persist()
        this._emit(task)
        return
      }
      try {
        const cliArgs = task.command === 'render'
          ? mergeRenderArgs(task.startupArgs, task.args)
          : task.args
        child = this.spawnImpl(exe, [task.command, ...cliArgs], {
          env: { ...process.env, ...telaChildEnv(this.config.tela) },
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (error) {
        this._finish(task, 'failed', { code: 'cli_spawn_failed', message: String(error.message || error) })
        await this._persist()
        this._emit(task)
        return
      }
      this.activeChild = child
      child.stdout?.setEncoding?.('utf8')
      child.stderr?.setEncoding?.('utf8')
      child.stdout?.on('data', (chunk) => { task.stdout = appendCapped(task.stdout, chunk) })
      child.stderr?.on('data', (chunk) => { task.stderr = appendCapped(task.stderr, chunk) })
      if (this.cancelRequested.has(task.id) || this.stopping) {
        try { child.kill() } catch { /* already gone */ }
      }
      let spawnError = null
      await new Promise((resolve) => {
        let settled = false
        const finish = (code, signal, error) => {
          if (settled) return
          settled = true
          if (Number.isInteger(code)) task.exitCode = code
          if (signal) task.signal = signal
          if (error) spawnError = error
          resolve()
        }
        child.once('error', (error) => finish(null, null, error))
        child.once('close', (code, signal) => finish(code, signal, null))
      })
      this.activeChild = null
      if (this.stopping) {
        this._finish(task, 'failed', this.shutdownError || { code: 'core_stopped', message: 'Tela Core stopped while the task was running' })
      } else if (this.cancelRequested.has(task.id)) {
        this._finish(task, 'canceled')
      } else if (spawnError) {
        this._finish(task, 'failed', {
          code: 'cli_spawn_failed',
          message: String((spawnError && spawnError.message) || spawnError),
        })
      } else if (task.exitCode === 0) {
        this._finish(task, 'succeeded')
      } else {
        this._finish(task, 'failed', {
          code: 'cli_failed',
          message: `Tela CLI exited with ${task.exitCode === null ? `signal ${task.signal || 'unknown'}` : `code ${task.exitCode}`}`,
        })
      }
      await this._persist()
      this._emit(task)
    } catch (error) {
      if (!TERMINAL.has(task.status)) {
        this._finish(task, 'failed', serializeTaskError(error))
        await this._persist().catch(() => undefined)
        this._emit(task)
      }
    } finally {
      if (this.activeChild === child) this.activeChild = null
      this.gate.leaveExclusive()
    }
  }

  async shutdown() {
    if (!this.initialized) return
    this.stopping = true
    this.shutdownError = { code: 'core_stopped', message: 'Tela Core stopped while the task was running' }
    for (const task of this.tasks) {
      if (task.status === 'queued') {
        task.status = 'failed'
        task.finishedAt = new Date().toISOString()
        task.error = { code: 'core_stopped', message: 'Tela Core stopped while the task was queued' }
      } else if (task.status === 'running') {
        this.cancelRequested.add(task.id)
      }
    }
    if (this.activeChild) {
      try { this.activeChild.kill() } catch { /* already gone */ }
    }
    await this._persist()
    if (this.workerPromise) {
      await Promise.race([this.workerPromise, delay(5000)])
    }
    for (const task of this.tasks) {
      if (task.status === 'running') {
        task.status = 'failed'
        task.finishedAt = new Date().toISOString()
        task.error = this.shutdownError
        this.cancelRequested.delete(task.id)
      }
    }
    await this._persist()
  }
}
