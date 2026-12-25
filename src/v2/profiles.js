import crypto from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { CoreError } from '../errors.js'
import { normalizeStartupArgs, writeJsonAtomic } from './config.js'
import { extractLoraArgs, normalizeLoras } from './loras.js'

const PROFILES_SCHEMA_VERSION = 4
const LEGACY_PROFILES_SCHEMA_VERSION = 1
const USES_PROFILES_SCHEMA_VERSION = 2
const LORA_PROFILES_SCHEMA_VERSION = 3
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const LOGGER_LIMIT = 500

export const PROFILE_USES = [
  { id: 'image.generate', label: 'Image generation', kind: 'http' },
  { id: 'image.edit', label: 'Image editing', kind: 'http' },
  { id: 'video.text', label: 'Text to video', kind: 'http' },
  { id: 'video.keyframe', label: 'Image to video', kind: 'http' },
  { id: 'video.reference', label: 'Reference video', kind: 'http' },
  { id: 'video.remake', label: 'Video remake', kind: 'http' },
  { id: 'video.remix', label: 'Video remix', kind: 'http' },
  { id: 'video.upscale', label: 'Video upscale', kind: 'cli' },
  { id: 'render', label: 'CLI render', kind: 'cli' },
]

const USE_IDS = PROFILE_USES.map((item) => item.id)
const USE_SET = new Set(USE_IDS)

const LEGACY_CAPABILITY_USES = {
  'image.generate': ['image.generate'],
  'image.edit': ['image.edit'],
  'video.generate': ['video.text', 'video.keyframe', 'video.reference', 'video.remake'],
  'video.remix': ['video.remix'],
  'render': ['render'],
}

function noopLogger() {
  return {
    debug() {},
    info() {},
    warn() {},
    error() {},
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeId(value) {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    throw new CoreError(
      'invalid_profile',
      'Profile id must start with a letter or digit and contain only letters, digits, ".", "_" or "-" (max 64 chars)',
    )
  }
  return value
}

function normalizeName(value, id) {
  if (value === undefined || value === null || value === '') return id
  if (typeof value !== 'string' || !value.trim()) {
    throw new CoreError('invalid_profile', 'Profile name must be a non-empty string')
  }
  return value.trim().slice(0, 200)
}

function normalizeDescription(value) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') {
    throw new CoreError('invalid_profile', 'Profile description must be a string')
  }
  return value.slice(0, 4000)
}

function normalizeStartup(value) {
  return normalizeStartupArgs(value, 'profile.startupArgs')
}

function normalizeUses(value, { fallback, errorCode = 'invalid_use' } = {}) {
  const source = value === undefined ? fallback : value
  if (source === undefined) {
    throw new CoreError(
      errorCode,
      'Profile must declare at least one use',
      { status: errorCode === 'invalid_profiles' ? 500 : 400 },
    )
  }
  if (!Array.isArray(source)) {
    throw new CoreError(
      errorCode,
      'Profile uses must be a non-empty array of Core uses',
      { status: errorCode === 'invalid_profiles' ? 500 : 400 },
    )
  }
  const selected = new Set()
  for (const item of source) {
    if (typeof item !== 'string' || !USE_SET.has(item)) {
      throw new CoreError(
        errorCode,
        `Unknown profile use: ${String(item)}`,
        { status: errorCode === 'invalid_profiles' ? 500 : 400 },
      )
    }
    selected.add(item)
  }
  if (selected.size === 0) {
    throw new CoreError(
      errorCode,
      'Profile must declare at least one use',
      { status: errorCode === 'invalid_profiles' ? 500 : 400 },
    )
  }
  return USE_IDS.filter((id) => selected.has(id))
}

function isLegacySeedPlaceholderRow(row) {
  return row.id === 'default'
    && row.name === '默认模型配置'
    && (row.description === undefined || row.description === null || row.description === '')
    && Array.isArray(row.startupArgs)
    && row.startupArgs.length === 0
    && typeof row.createdAt === 'string'
    && row.createdAt === row.updatedAt
}

function normalizeProfileInput(input, { id, existing } = {}) {
  if (!isObject(input)) {
    throw new CoreError('invalid_profile', 'Profile must be a JSON object')
  }
  const allowed = new Set(['id', 'name', 'description', 'startupArgs', 'uses', 'loras'])
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      throw new CoreError('invalid_profile', `Unknown profile field "${key}"`)
    }
  }
  const finalId = id || input.id || `profile_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`
  normalizeId(finalId)
  if (id && input.id !== undefined && input.id !== id) {
    throw new CoreError('invalid_profile', 'Profile id in body must match the URL')
  }
  const rawStartup = input.startupArgs === undefined ? existing?.startupArgs : input.startupArgs
  const startup = normalizeStartup(rawStartup)
  const extracted = extractLoraArgs(startup)
  let loras
  if (input.loras !== undefined) {
    loras = normalizeLoras(input.loras)
  } else if (extracted.hadLora) {
    loras = normalizeLoras(extracted.loras)
  } else {
    loras = normalizeLoras(existing?.loras ?? [], { status: 500 })
  }
  return {
    id: finalId,
    name: normalizeName(input.name === undefined ? existing?.name : input.name, finalId),
    description: normalizeDescription(input.description === undefined ? existing?.description : input.description),
    uses: normalizeUses(input.uses === undefined ? existing?.uses : input.uses),
    startupArgs: extracted.args,
    loras,
  }
}

export class ProfileStore {
  constructor({
    dataDir,
    logger = noopLogger(),
  }) {
    this.dataDir = dataDir
    this.file = path.join(dataDir, 'profiles.json')
    this.logger = logger
    this.profiles = []
    this.byId = new Map()
    this.defaults = {}
    this.loggerLimit = LOGGER_LIMIT
    this.initialized = false
    this.persistChain = Promise.resolve()
  }

  static _newProfile(input) {
    const now = new Date().toISOString()
    return { ...input, createdAt: now, updatedAt: now }
  }

  async init() {
    if (this.initialized) return
    await mkdir(this.dataDir, { recursive: true })
    let payload = null
    try {
      payload = JSON.parse(await readFile(this.file, 'utf8'))
    } catch (error) {
      if (!error || error.code !== 'ENOENT') {
        throw new CoreError('invalid_profiles', `Cannot read profile store: ${error.message}`, { status: 500 })
      }
    }
    if (!payload) {
      this.profiles = []
      this.byId = new Map()
      this.defaults = {}
      await this._persist()
      this.initialized = true
      return
    }
    const version = isObject(payload) ? payload.schemaVersion : null
    const legacyDefaults = version === LEGACY_PROFILES_SCHEMA_VERSION
    const migrating = version === LEGACY_PROFILES_SCHEMA_VERSION
      || version === USES_PROFILES_SCHEMA_VERSION
      || version === LORA_PROFILES_SCHEMA_VERSION
    if (
      !isObject(payload)
      || (
        version !== LEGACY_PROFILES_SCHEMA_VERSION
        && version !== USES_PROFILES_SCHEMA_VERSION
        && version !== LORA_PROFILES_SCHEMA_VERSION
        && version !== PROFILES_SCHEMA_VERSION
      )
      || !Array.isArray(payload.profiles)
    ) {
      throw new CoreError('invalid_profiles', 'Unsupported profiles.json format', { status: 500 })
    }
    const profiles = []
    const byId = new Map()
    const seedIds = new Set()
    for (const row of payload.profiles) {
      if (!isObject(row)) throw new CoreError('invalid_profiles', 'Profile entries must be objects', { status: 500 })
      if (typeof row.id !== 'string' || byId.has(row.id)) {
        throw new CoreError('invalid_profiles', 'Profile ids must be unique non-empty strings', { status: 500 })
      }
      normalizeId(row.id)
      let uses
      if (migrating && isLegacySeedPlaceholderRow(row)) seedIds.add(row.id)
      if (legacyDefaults) {
        uses = null
      } else {
        try {
          uses = normalizeUses(row.uses)
        } catch (error) {
          throw new CoreError('invalid_profiles', `Profile ${row.id} has invalid uses`, { status: 500, cause: error })
        }
      }
      const extracted = extractLoraArgs(normalizeStartup(row.startupArgs || []))
      let loras
      if (Array.isArray(row.loras)) {
        loras = normalizeLoras(row.loras, { status: 500 })
      } else if (extracted.hadLora) {
        loras = normalizeLoras(extracted.loras, { status: 500 })
      } else {
        loras = []
      }
      const profile = {
        id: row.id,
        name: normalizeName(row.name, row.id),
        description: normalizeDescription(row.description),
        uses,
        startupArgs: extracted.args,
        loras,
        createdAt: typeof row.createdAt === 'string' ? row.createdAt : new Date().toISOString(),
        updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : new Date().toISOString(),
      }
      profiles.push(profile)
      byId.set(profile.id, profile)
    }
    const defaults = {}
    if (payload.defaults !== undefined) {
      if (!isObject(payload.defaults)) {
        throw new CoreError('invalid_profiles', 'Profile defaults must be an object', { status: 500 })
      }
      for (const [entry, profileId] of Object.entries(payload.defaults)) {
        if (profileId === null || profileId === undefined || profileId === '') continue
        if (legacyDefaults) {
          const mappedUses = LEGACY_CAPABILITY_USES[entry]
          if (!mappedUses) {
            this.logger.warn(`[core] ignoring unknown legacy profile default: ${entry}`)
            continue
          }
          if (!byId.has(profileId)) {
            throw new CoreError('invalid_profiles', `Profile default for ${entry} references missing profile ${profileId}`, { status: 500 })
          }
          for (const use of mappedUses) defaults[use] = profileId
          continue
        }
        if (!USE_SET.has(entry)) {
          this.logger.warn(`[core] ignoring unknown persisted profile default: ${entry}`)
          continue
        }
        if (!byId.has(profileId)) {
          throw new CoreError('invalid_profiles', `Profile default for ${entry} references missing profile ${profileId}`, { status: 500 })
        }
        defaults[entry] = profileId
      }
    }
    if (legacyDefaults) {
      for (const profile of profiles) {
        const derived = USE_IDS.filter((use) => defaults[use] === profile.id)
        profile.uses = derived.length > 0 ? derived : [...USE_IDS]
      }
    }
    if (seedIds.size > 0) {
      for (const seedId of seedIds) {
        byId.delete(seedId)
      }
      for (const [use, profileId] of Object.entries(defaults)) {
        if (seedIds.has(profileId)) delete defaults[use]
      }
      while (profiles.some((profile) => seedIds.has(profile.id))) {
        const index = profiles.findIndex((profile) => seedIds.has(profile.id))
        profiles.splice(index, 1)
      }
    }
    for (const [use, profileId] of Object.entries(defaults)) {
      const profile = byId.get(profileId)
      if (!profile.uses.includes(use)) {
        throw new CoreError(
          'invalid_profiles',
          `Profile default for ${use} references profile ${profileId}, which does not declare that use`,
          { status: 500 },
        )
      }
    }
    this.profiles = profiles
    this.byId = byId
    this.defaults = defaults
    this.initialized = true
    if (migrating) await this._persist()
  }

  _requireInitialized() {
    if (!this.initialized) throw new CoreError('not_ready', 'Profile store is not initialized', { status: 503 })
  }

  _persist() {
    this.persistChain = this.persistChain
      .then(() => writeJsonAtomic(this.file, {
        schemaVersion: PROFILES_SCHEMA_VERSION,
        profiles: this.profiles,
        defaults: this.defaults,
      }))
      .catch((error) => {
        this.logger.warn(`[core] failed to persist profiles: ${error.message}`)
      })
    return this.persistChain
  }

  list() {
    this._requireInitialized()
    return {
      profiles: this.profiles.map((profile) => clone(profile)),
      defaults: { ...this.defaults },
    }
  }

  capabilities() {
    return PROFILE_USES.map((use) => ({ ...use }))
  }

  get(id) {
    this._requireInitialized()
    const profile = this.byId.get(id)
    if (!profile) {
      throw new CoreError('profile_not_found', `Profile not found: ${id}`, { status: 404 })
    }
    return clone(profile)
  }

  resolveForCapability(use, requestedProfileId) {
    this._requireInitialized()
    if (!USE_SET.has(use)) {
      throw new CoreError('invalid_use', `Unknown profile use: ${use}`, { status: 400 })
    }
    const profileId = requestedProfileId || this.defaults[use]
    if (!profileId) {
      throw new CoreError('profile_not_configured', `No default profile is configured for ${use}`, { status: 409 })
    }
    const profile = this.get(profileId)
    if (!profile.uses.includes(use)) {
      throw new CoreError(
        'profile_use_mismatch',
        `Profile ${profileId} does not declare use ${use}`,
        { status: 409 },
      )
    }
    return profile
  }

  async create(input) {
    this._requireInitialized()
    const profileInput = normalizeProfileInput(input)
    if (this.byId.has(profileInput.id)) {
      throw new CoreError('profile_exists', `Profile already exists: ${profileInput.id}`, { status: 409 })
    }
    const profile = ProfileStore._newProfile(profileInput)
    this.profiles.push(profile)
    this.byId.set(profile.id, profile)
    await this._persist()
    return clone(profile)
  }

  async update(id, input) {
    this._requireInitialized()
    const existing = this.byId.get(id)
    if (!existing) {
      throw new CoreError('profile_not_found', `Profile not found: ${id}`, { status: 404 })
    }
    const normalized = normalizeProfileInput(input, { id, existing })
    const removedDefaults = Object.entries(this.defaults)
      .filter(([use, profileId]) => profileId === id && !normalized.uses.includes(use))
      .map(([use]) => use)
    if (removedDefaults.length) {
      throw new CoreError(
        'profile_in_use',
        `Profile ${id} is still the default for: ${removedDefaults.join(', ')}`,
        { status: 409, details: { uses: removedDefaults } },
      )
    }
    const updated = {
      ...existing,
      name: normalized.name,
      description: normalized.description,
      uses: normalized.uses,
      startupArgs: normalized.startupArgs,
      loras: normalized.loras,
      updatedAt: new Date().toISOString(),
    }
    const index = this.profiles.findIndex((profile) => profile.id === id)
    this.profiles[index] = updated
    this.byId.set(id, updated)
    await this._persist()
    return clone(updated)
  }

  async delete(id) {
    this._requireInitialized()
    if (!this.byId.has(id)) {
      throw new CoreError('profile_not_found', `Profile not found: ${id}`, { status: 404 })
    }
    const referencedBy = Object.entries(this.defaults)
      .filter(([, profileId]) => profileId === id)
      .map(([use]) => use)
    if (referencedBy.length) {
      throw new CoreError(
        'profile_in_use',
        `Profile ${id} is still the default for: ${referencedBy.join(', ')}`,
        { status: 409, details: { uses: referencedBy } },
      )
    }
    this.profiles = this.profiles.filter((profile) => profile.id !== id)
    this.byId.delete(id)
    await this._persist()
    return { id }
  }

  async setLoras(id, value) {
    this._requireInitialized()
    const existing = this.byId.get(id)
    if (!existing) {
      throw new CoreError('profile_not_found', `Profile not found: ${id}`, { status: 404 })
    }
    const loras = normalizeLoras(value)
    const updated = {
      ...existing,
      loras,
      updatedAt: new Date().toISOString(),
    }
    const index = this.profiles.findIndex((profile) => profile.id === id)
    this.profiles[index] = updated
    this.byId.set(id, updated)
    await this._persist()
    return clone(updated)
  }

  async setDefaults(input, { merge = false } = {}) {
    this._requireInitialized()
    if (!isObject(input)) {
      throw new CoreError('invalid_defaults', 'Defaults must be an object', { status: 400 })
    }
    const next = merge ? { ...this.defaults } : {}
    for (const [use, profileId] of Object.entries(input)) {
      if (!USE_SET.has(use)) {
        throw new CoreError('invalid_use', `Unknown profile use in defaults: ${use}`, { status: 400 })
      }
      if (profileId === null || profileId === undefined || profileId === '') {
        delete next[use]
        continue
      }
      if (typeof profileId !== 'string' || !this.byId.has(profileId)) {
        throw new CoreError('profile_not_found', `Defaults reference unknown profile: ${profileId}`, { status: 400 })
      }
      const profile = this.byId.get(profileId)
      if (!profile.uses.includes(use)) {
        throw new CoreError(
          'profile_use_mismatch',
          `Profile ${profileId} does not declare use ${use}`,
          { status: 400 },
        )
      }
      next[use] = profileId
    }
    this.defaults = next
    await this._persist()
    return { ...next }
  }

  getDefaults() {
    this._requireInitialized()
    return { ...this.defaults }
  }
}
