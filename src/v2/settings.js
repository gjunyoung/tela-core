import { CoreError } from '../errors.js'
import { validateV2Config } from './config.js'

const TOP_LEVEL_FIELDS = new Set(['schemaVersion', 'server', 'tela', 'core'])
const SERVER_FIELDS = new Set(['host', 'port', 'token', 'maxBodyBytes'])
const TELA_FIELDS = new Set([
  'mode',
  'exe',
  'host',
  'port',
  'apiKey',
  'baseUrl',
  'modelsDir',
  'startFree',
  'idleUnloadSeconds',
  'allowLocalPaths',
  'workDir',
  'cacheDir',
  'outputDir',
  'portFallback',
  'startupArgs',
  'vramBudget',
  'gpuLimit',
  'startTimeoutMs',
  'healthTimeoutMs',
])
const CORE_FIELDS = new Set(['dataDir', 'inputDir', 'outputDir'])

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function rejectUnknown(object, allowed, label) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) {
      throw new CoreError('invalid_config', `Unknown ${label} field "${key}"`)
    }
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

/// The configuration an admin client is allowed to see. Tokens and API keys
/// are never returned in clear text; their presence is reported separately.
export function publicConfig(config, configPath = null) {
  const copy = clone(config)
  copy.server.token = null
  if (Object.hasOwn(copy.tela, 'apiKey')) copy.tela.apiKey = null
  return {
    config: copy,
    secrets: {
      serverToken: Boolean(config.server.token),
      telaApiKey: Boolean(config.tela.apiKey),
    },
    configPath: configPath || null,
  }
}

/// Merges a partial management update into the effective configuration.
/// Secret fields are preserved when omitted or explicitly null; sending an
/// empty tela.apiKey clears that key. All other fields are validated by the
/// regular schema validator before anything is persisted.
/// Fields whose change cannot be safely applied to an already-running Core
/// process in memory (bound HTTP socket, auth token, root stores, or engine
/// listen topology). Everything else is applied in place on save.
const CONFIG_RESTART_ONLY_PATHS = new Set([
  'server.host',
  'server.port',
  'server.token',
  'tela.mode',
  'tela.host',
  'tela.port',
  'core.dataDir',
])

function cloneValue(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

/// Applies non-restart fields of a validated `next` config into the live
/// `current` config object in place (preserving object identity so engine,
/// task runner and server closures all observe the update).
export function hotApplyConfig(current, next) {
  const appliedFields = []
  for (const section of ['server', 'tela', 'core']) {
    const source = next[section] || {}
    const target = current[section] || {}
    for (const key of Object.keys(source)) {
      const fieldPath = `${section}.${key}`
      if (CONFIG_RESTART_ONLY_PATHS.has(fieldPath)) continue
      if (JSON.stringify(current[section]?.[key]) === JSON.stringify(source[key])) continue
      target[key] = cloneValue(source[key])
      appliedFields.push(fieldPath)
    }
  }
  return { appliedFields, restartRequired: JSON.stringify(next) !== JSON.stringify(current) }
}

export function mergeConfigPatch(current, patch, options = {}) {
  if (!isObject(patch)) {
    throw new CoreError('invalid_config', 'Config update must be a JSON object')
  }
  rejectUnknown(patch, TOP_LEVEL_FIELDS, 'config')
  if (patch.schemaVersion !== undefined && patch.schemaVersion !== current.schemaVersion) {
    throw new CoreError('invalid_config', 'Config schemaVersion cannot be changed through this API')
  }
  const next = clone(current)
  const sections = [
    ['server', SERVER_FIELDS],
    ['tela', TELA_FIELDS],
    ['core', CORE_FIELDS],
  ]
  for (const [section, allowed] of sections) {
    const value = patch[section]
    if (value === undefined) continue
    if (!isObject(value)) {
      throw new CoreError('invalid_config', `Config field "${section}" must be an object`)
    }
    rejectUnknown(value, allowed, section)
    for (const [key, fieldValue] of Object.entries(value)) {
      if (section === 'server' && key === 'token' && (fieldValue === null || fieldValue === undefined)) {
        continue
      }
      if (section === 'tela' && key === 'apiKey' && (fieldValue === null || fieldValue === undefined)) {
        continue
      }
      next[section][key] = fieldValue
    }
  }
  return validateV2Config(next, options)
}
