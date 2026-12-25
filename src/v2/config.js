import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { CoreError } from '../errors.js'
import { defaultTelaCacheDir } from './tela-cache.js'
import { defaultConfigPath, isPortableConfigPath, resolvePortableRootDir } from './portable.js'

export { defaultConfigPath } from './portable.js'

export const CONFIG_SCHEMA_VERSION = 2
export const DEFAULT_SERVER_PORT = 17870
export const DEFAULT_TELA_PORT = 8765
export const DEFAULT_HOST = '127.0.0.1'
export const DEFAULT_MAX_BODY_BYTES = 256 * 1024 * 1024

// These flags are owned by Core so the engine endpoint, auth, model root and
// lifecycle stay under Core's control. All other official serve flags can be
// passed through in tela.startupArgs.
const RESERVED_SERVE_FLAGS = new Set([
  '--listen',
  '--port',
  '--api-key',
  '--api-key-file',
  '--models',
  '--start-free',
  '--idle-unload-seconds',
  '--allow-local-paths',
  '--work-dir',
])

export function randomToken() {
  return crypto.randomBytes(32).toString('base64url')
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function requireString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new CoreError('invalid_config', `Config field "${field}" must be a non-empty string`)
  }
  return value
}

function optionalString(value, field) {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value !== 'string') {
    throw new CoreError('invalid_config', `Config field "${field}" must be a string`)
  }
  return value
}

function requireInteger(value, field, { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new CoreError('invalid_config', `Config field "${field}" must be an integer between ${min} and ${max}`)
  }
  return value
}

function requireBoolean(value, field) {
  if (typeof value !== 'boolean') {
    throw new CoreError('invalid_config', `Config field "${field}" must be a boolean`)
  }
  return value
}

function resolvePath(value, field, baseDir = process.cwd()) {
  return path.resolve(baseDir, requireString(value, field))
}

function isInsideDir(baseDir, targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return false
  const relative = path.relative(baseDir, targetPath)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function toDiskRelative(value, baseDir) {
  if (!value || !isInsideDir(baseDir, value)) return value
  const relative = path.relative(baseDir, value)
  return relative === '' ? '.' : relative.split(path.sep).join('/')
}

export function normalizeStartupArgs(value, field = 'tela.startupArgs') {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    throw new CoreError('invalid_config', `Config field "${field}" must be an array of strings`)
  }
  const args = []
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new CoreError('invalid_config', `Config field "${field}" must contain non-empty strings`)
    }
    const trimmed = item.trim()
    if (trimmed === 'serve') {
      throw new CoreError('invalid_config', `Config field "${field}" must not include the "serve" subcommand`)
    }
    const flag = trimmed.split('=', 1)[0].toLowerCase()
    if (RESERVED_SERVE_FLAGS.has(flag)) {
      throw new CoreError('invalid_config', `Config field "${field}" must not contain Core-managed flag "${flag}"`)
    }
    args.push(trimmed)
  }
  return args
}

function parseVramBudgetValue(value) {
  if (typeof value !== 'string') return null
  const text = value.trim().toLowerCase()
  if (text === 'auto') return 'auto'
  const match = /^([1-9]\d*)(gb|mb)$/.exec(text)
  if (!match) return null
  const amount = Number(match[1])
  if (!Number.isSafeInteger(amount)) return null
  if (match[2] === 'gb' && amount > 1024) return null
  if (match[2] === 'mb' && amount > 1024 * 1024) return null
  return `${amount}${match[2]}`
}

function coerceGpuLimitValue(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 10 && value <= 100 ? value : null
  }
  if (typeof value !== 'string') return null
  const text = value.trim().toLowerCase()
  if (text === 'off' || text === 'auto') return 100
  const match = /^(\d{1,3})%?$/.exec(text)
  if (!match) return null
  const limit = Number(match[1])
  return limit >= 10 && limit <= 100 ? limit : null
}

function resourceLimitsFromStartupArgs(args) {
  let vramBudget = null
  let gpuLimit = null
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (typeof token !== 'string') continue
    const lower = token.toLowerCase()
    let field = null
    let value = null
    if (lower === '--vram-budget' || lower === '--gpu-limit') {
      field = lower === '--vram-budget' ? 'vramBudget' : 'gpuLimit'
      value = args[index + 1] ?? null
      if (value !== null) index += 1
    } else if (lower.startsWith('--vram-budget=') || lower.startsWith('--gpu-limit=')) {
      field = lower.startsWith('--vram-budget=') ? 'vramBudget' : 'gpuLimit'
      value = token.slice(token.indexOf('=') + 1)
    }
    if (field === null || value === null) continue
    if (field === 'vramBudget') {
      const parsed = parseVramBudgetValue(value)
      if (parsed !== null) vramBudget = parsed
    } else {
      const parsed = coerceGpuLimitValue(value)
      if (parsed !== null) gpuLimit = parsed
    }
  }
  return { vramBudget, gpuLimit }
}

export function normalizeVramBudget(value, field = 'tela.vramBudget') {
  if (value === undefined || value === null || value === '') return 'auto'
  const parsed = parseVramBudgetValue(value)
  if (parsed === null) {
    throw new CoreError(
      'invalid_config',
      `Config field "${field}" must be "auto" or a size such as "6gb" or "7230mb"`,
    )
  }
  return parsed
}

export function normalizeGpuLimit(value, field = 'tela.gpuLimit') {
  if (value === undefined || value === null || value === '') return 100
  const parsed = coerceGpuLimitValue(value)
  if (parsed === null) {
    throw new CoreError(
      'invalid_config',
      `Config field "${field}" must be 10 through 100 (or "off"/"auto" for legacy compatibility)`,
    )
  }
  return parsed
}

/// Removes the two resource-limit flags and their values from a serve/render
/// argument list. Core owns these limits globally so stale profile flags can
/// never contradict the homepage controls.
export function stripResourceFlags(args) {
  if (!Array.isArray(args)) return []
  const result = []
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (typeof token !== 'string') {
      result.push(token)
      continue
    }
    const lower = token.toLowerCase()
    const flag = lower.split('=', 1)[0]
    if (flag === '--vram-budget' || flag === '--gpu-limit') {
      if (!lower.includes('=')) index += 1
      continue
    }
    result.push(token)
  }
  return result
}

export function resourceStartupArgs(tela) {
  const args = []
  if (tela.vramBudget && tela.vramBudget !== 'auto') {
    args.push('--vram-budget', tela.vramBudget)
  }
  if (Number.isInteger(tela.gpuLimit) && tela.gpuLimit < 100) {
    args.push('--gpu-limit', `${tela.gpuLimit}%`)
  }
  return args
}

function normalizeBaseUrl(value, field) {
  const raw = requireString(value, field).trim()
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new CoreError('invalid_config', `Config field "${field}" must be a valid HTTP(S) URL`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new CoreError('invalid_config', `Config field "${field}" must be an HTTP(S) URL`)
  }
  return raw.replace(/\/+$/, '')
}

export function validateV2Config(input, options = {}) {
  if (!isObject(input)) {
    throw new CoreError('invalid_config', 'Config must be a JSON object')
  }
  if (input.schemaVersion !== CONFIG_SCHEMA_VERSION) {
    throw new CoreError('invalid_config', `Unsupported config schemaVersion (expected ${CONFIG_SCHEMA_VERSION})`)
  }
  if (!isObject(input.server)) {
    throw new CoreError('invalid_config', 'Config field "server" must be an object')
  }
  if (!isObject(input.tela)) {
    throw new CoreError('invalid_config', 'Config field "tela" must be an object')
  }
  if (!isObject(input.core)) {
    throw new CoreError('invalid_config', 'Config field "core" must be an object')
  }

  const server = {
    host: optionalString(input.server.host, 'server.host') || DEFAULT_HOST,
    port: input.server.port === undefined
      ? DEFAULT_SERVER_PORT
      : requireInteger(input.server.port, 'server.port', { min: 0, max: 65535 }),
    token: requireString(input.server.token, 'server.token'),
    maxBodyBytes: input.server.maxBodyBytes === undefined
      ? DEFAULT_MAX_BODY_BYTES
      : requireInteger(input.server.maxBodyBytes, 'server.maxBodyBytes', { min: 1024, max: 4 * 1024 * 1024 * 1024 }),
  }

  const configPath = options.configPath ? path.resolve(options.configPath) : null
  const baseDir = options.baseDir
    || (configPath ? path.dirname(configPath) : process.cwd())
  const portable = options.portable !== undefined
    ? Boolean(options.portable)
    : (configPath ? isPortableConfigPath(configPath) : false)
  const rootDir = options.rootDir
    || (configPath ? path.dirname(configPath) : baseDir)
  // Engine work files and default agent input/output folders always live inside
  // the Tela Core program/package folder, never in the C-drive user profile
  // (legacy config.json lives under ~/.tela/core, so do not use rootDir there).
  const packageRoot = options.packageRoot
    ? path.resolve(options.packageRoot)
    : (portable ? rootDir : resolvePortableRootDir())
  const ioRoot = portable ? rootDir : packageRoot
  const defaultDataDir = portable
    ? path.join(rootDir, 'core-data')
    : path.join(os.homedir(), '.tela', 'core', 'data')

  const telaInput = input.tela
  const mode = optionalString(telaInput.mode, 'tela.mode') || 'managed'
  if (mode !== 'managed' && mode !== 'external') {
    throw new CoreError('invalid_config', 'Config field "tela.mode" must be "managed" or "external"')
  }
  const startupArgs = normalizeStartupArgs(telaInput.startupArgs, 'tela.startupArgs')
  const legacyResourceLimits = resourceLimitsFromStartupArgs(startupArgs)
  const vramBudget = normalizeVramBudget(
    telaInput.vramBudget ?? legacyResourceLimits.vramBudget ?? 'auto',
    'tela.vramBudget',
  )
  const gpuLimit = normalizeGpuLimit(
    telaInput.gpuLimit ?? legacyResourceLimits.gpuLimit ?? 100,
    'tela.gpuLimit',
  )
  const apiKey = optionalString(telaInput.apiKey, 'tela.apiKey')
  const startTimeoutMs = telaInput.startTimeoutMs === undefined
    ? 120000
    : requireInteger(telaInput.startTimeoutMs, 'tela.startTimeoutMs', { min: 1000, max: 3600000 })
  const healthTimeoutMs = telaInput.healthTimeoutMs === undefined
    ? 2500
    : requireInteger(telaInput.healthTimeoutMs, 'tela.healthTimeoutMs', { min: 100, max: 60000 })

  const portFallbackInput = telaInput.portFallback === undefined
    ? (portable ? 'pick-free' : 'error')
    : optionalString(telaInput.portFallback, 'tela.portFallback') || 'error'
  if (!['error', 'pick-free'].includes(portFallbackInput)) {
    throw new CoreError('invalid_config', 'Config field "tela.portFallback" must be "error" or "pick-free"')
  }
  const modelsDir = telaInput.modelsDir
    ? resolvePath(telaInput.modelsDir, 'tela.modelsDir', baseDir)
    : (portable ? path.join(rootDir, 'model') : '')
  const workDir = telaInput.workDir
    ? resolvePath(telaInput.workDir, 'tela.workDir', baseDir)
    : path.join(ioRoot, 'cache', 'work')
  const outputDir = telaInput.outputDir
    ? resolvePath(telaInput.outputDir, 'tela.outputDir', baseDir)
    : (portable ? path.join(rootDir, 'output') : '')

  let tela
  if (mode === 'managed') {
    const exe = resolvePath(telaInput.exe, 'tela.exe', baseDir)
    const host = optionalString(telaInput.host, 'tela.host') || DEFAULT_HOST
    const port = telaInput.port === undefined
      ? DEFAULT_TELA_PORT
      : requireInteger(telaInput.port, 'tela.port', { min: 1, max: 65535 })
    const cacheDir = telaInput.cacheDir
      ? resolvePath(telaInput.cacheDir, 'tela.cacheDir', baseDir)
      : (portable ? path.join(rootDir, 'cache') : defaultTelaCacheDir(exe))
    tela = {
      mode,
      exe,
      host,
      port,
      apiKey,
      modelsDir,
      startFree: telaInput.startFree === undefined ? true : requireBoolean(telaInput.startFree, 'tela.startFree'),
      idleUnloadSeconds: telaInput.idleUnloadSeconds === undefined
        ? 0
        : requireInteger(telaInput.idleUnloadSeconds, 'tela.idleUnloadSeconds', { min: 0, max: 31536000 }),
      allowLocalPaths: telaInput.allowLocalPaths === undefined
        ? false
        : requireBoolean(telaInput.allowLocalPaths, 'tela.allowLocalPaths'),
      workDir,
      cacheDir,
      startupArgs,
      vramBudget,
      gpuLimit,
      portFallback: portFallbackInput,
      startTimeoutMs,
      healthTimeoutMs,
      ...(outputDir ? { outputDir } : {}),
    }
  } else {
    const exe = telaInput.exe ? resolvePath(telaInput.exe, 'tela.exe', baseDir) : ''
    const cacheDir = telaInput.cacheDir
      ? resolvePath(telaInput.cacheDir, 'tela.cacheDir', baseDir)
      : (portable ? path.join(rootDir, 'cache') : '')
    tela = {
      mode,
      exe,
      baseUrl: normalizeBaseUrl(telaInput.baseUrl, 'tela.baseUrl'),
      apiKey,
      startupArgs,
      vramBudget,
      gpuLimit,
      startTimeoutMs,
      healthTimeoutMs,
      ...(modelsDir ? { modelsDir } : {}),
      ...(workDir ? { workDir } : {}),
      ...(cacheDir ? { cacheDir } : {}),
      ...(outputDir ? { outputDir } : {}),
    }
  }

  const core = {
    dataDir: input.core.dataDir
      ? resolvePath(input.core.dataDir, 'core.dataDir', baseDir)
      : defaultDataDir,
    inputDir: input.core.inputDir
      ? resolvePath(input.core.inputDir, 'core.inputDir', baseDir)
      : path.join(ioRoot, 'input'),
    outputDir: input.core.outputDir
      ? resolvePath(input.core.outputDir, 'core.outputDir', baseDir)
      : path.join(ioRoot, 'output'),
  }

  return { schemaVersion: CONFIG_SCHEMA_VERSION, server, tela, core }
}

export async function readJsonFile(filePath) {
  const raw = await readFile(filePath, 'utf8')
  try {
    return JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch (error) {
    throw new CoreError('invalid_config', `Invalid JSON file ${filePath}: ${error.message}`, { cause: error })
  }
}

export async function loadV2Config(configPath = defaultConfigPath()) {
  const resolvedPath = path.resolve(configPath)
  if (!existsSync(resolvedPath)) {
    throw new CoreError('config_missing', `Core config was not found: ${resolvedPath}`, { status: 404 })
  }
  const raw = await readJsonFile(resolvedPath)
  return validateV2Config(raw, { configPath: resolvedPath })
}

export async function writeJsonAtomic(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true })
  const temp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(temp, filePath)
}

/// Keeps on-disk paths portable: paths inside the config folder are persisted as
/// relative paths (forward slashes), while external paths outside the folder
/// (e.g. a shared ComfyUI model dir) stay absolute.
export function toDiskConfig(config, configPath) {
  const baseDir = path.dirname(path.resolve(configPath))
  const copy = JSON.parse(JSON.stringify(config))
  if (copy.tela) {
    for (const field of ['exe', 'modelsDir', 'workDir', 'cacheDir', 'outputDir']) {
      if (copy.tela[field]) copy.tela[field] = toDiskRelative(copy.tela[field], baseDir)
    }
  }
  if (copy.core) {
    for (const field of ['dataDir', 'inputDir', 'outputDir']) {
      if (copy.core[field]) copy.core[field] = toDiskRelative(copy.core[field], baseDir)
    }
  }
  return copy
}

export async function saveV2Config(configPath, config) {
  const resolvedPath = path.resolve(configPath)
  const validated = validateV2Config(config, { configPath: resolvedPath })
  await writeJsonAtomic(resolvedPath, toDiskConfig(validated, resolvedPath))
  return validated
}

export async function initV2Config({
  configPath = defaultConfigPath(),
  mode = 'managed',
  telaExe,
  modelsDir,
  baseUrl,
  apiKey,
  host = DEFAULT_HOST,
  port = DEFAULT_TELA_PORT,
  serverHost = DEFAULT_HOST,
  serverPort = DEFAULT_SERVER_PORT,
  dataDir,
  startupArgs = [],
  maxBodyBytes,
  startFree = true,
  idleUnloadSeconds = 0,
  allowLocalPaths = false,
  workDir = '',
  cacheDir = '',
  token,
  force = false,
} = {}) {
  if (existsSync(configPath) && !force) {
    throw new CoreError('config_exists', `Config already exists: ${configPath} (use --force to overwrite)`, { status: 409 })
  }
  const tela = mode === 'managed'
    ? {
        mode,
        exe: telaExe,
        host,
        port,
        apiKey: apiKey || '',
        modelsDir: modelsDir || '',
        startFree,
        idleUnloadSeconds,
        allowLocalPaths,
        workDir,
        cacheDir,
        startupArgs,
      }
    : {
        mode,
        exe: telaExe || '',
        baseUrl,
        apiKey: apiKey || '',
        startupArgs,
      }
  const config = await saveV2Config(configPath, {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    server: {
      host: serverHost,
      port: serverPort,
      token: token || randomToken(),
      ...(maxBodyBytes !== undefined ? { maxBodyBytes } : {}),
    },
    tela,
    core: { ...(dataDir ? { dataDir } : {}) },
  })
  return { configPath: path.resolve(configPath), config }
}
