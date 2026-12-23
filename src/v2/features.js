import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { CoreError } from '../errors.js'
import { writeJsonAtomic } from './config.js'

const SCHEMA_VERSION = 1

export const DEFAULT_FEATURES = Object.freeze({
  imageGenerate: true,
  imageEdit: true,
  videoText: true,
  videoKeyframe: true,
  videoReference: true,
  videoRemake: true,
  videoRemix: true,
  videoUpscale: true,
  render: true,
})

const FEATURE_KEYS = new Set(Object.keys(DEFAULT_FEATURES))

const USE_FEATURE_GATES = Object.freeze({
  'image.generate': ['imageGenerate'],
  'image.edit': ['imageEdit'],
  'video.text': ['videoText'],
  'video.keyframe': ['videoKeyframe'],
  'video.reference': ['videoReference'],
  'video.remake': ['videoRemake'],
  'video.remix': ['videoRemix'],
  'video.upscale': ['videoUpscale'],
  render: ['render'],
})

const FEATURE_GROUPS = Object.freeze({
  image: ['imageGenerate', 'imageEdit'],
  video: ['videoText', 'videoKeyframe', 'videoReference', 'videoRemake', 'videoRemix'],
})

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function cleanFeatures(input, { rejectUnknown = false } = {}) {
  if (!isObject(input)) {
    throw new CoreError('invalid_features', 'Features must be a JSON object', { status: 400 })
  }
  const next = {}
  for (const [key, value] of Object.entries(input)) {
    if (!FEATURE_KEYS.has(key)) {
      if (rejectUnknown) {
        throw new CoreError('invalid_features', `Unknown feature flag: ${key}`, { status: 400 })
      }
      continue
    }
    if (typeof value !== 'boolean') {
      throw new CoreError('invalid_features', `Feature flag ${key} must be a boolean`, { status: 400 })
    }
    next[key] = value
  }
  return next
}

function migrateFeatures(source) {
  const imageEnabled = source.image !== false
  const videoEnabled = source.video !== false
  const videoGenerateEnabled = source.videoGenerate !== false
  const read = (key, fallback = true) => (source[key] === undefined ? fallback : source[key] !== false)
  return {
    imageGenerate: imageEnabled && read('imageGenerate'),
    imageEdit: imageEnabled && read('imageEdit'),
    videoText: videoEnabled && videoGenerateEnabled && read('videoText', true),
    videoKeyframe: videoEnabled && videoGenerateEnabled && read('videoKeyframe', true),
    videoReference: videoEnabled && videoGenerateEnabled && read('videoReference', true),
    videoRemake: videoEnabled && read('videoRemake'),
    videoRemix: videoEnabled && read('videoRemix'),
    videoUpscale: videoEnabled && read('videoUpscale'),
    render: read('render'),
  }
}

export function featureAllowsUse(features, use) {
  const gates = USE_FEATURE_GATES[use]
  if (!gates) return false
  const flags = features && isObject(features.features) ? features.features : features
  if (!flags) return true
  return gates.every((key) => flags[key] !== false)
}

export class FeatureStore {
  constructor({ dataDir, logger }) {
    this.dataDir = dataDir
    this.logger = logger
    this.file = path.join(dataDir, 'features.json')
    this.values = { ...DEFAULT_FEATURES }
    this.initialized = false
  }

  async init() {
    if (this.initialized) return
    let stored = null
    try {
      stored = JSON.parse(await readFile(this.file, 'utf8'))
    } catch (error) {
      if (!error || error.code !== 'ENOENT') {
        this.logger?.warn?.(`[core] ignoring invalid feature settings: ${error?.message || error}`)
      }
    }
    const source = stored && isObject(stored.features) ? stored.features : stored
    if (isObject(source)) {
      try {
        const cleaned = cleanFeatures(migrateFeatures(source))
        this.values = { ...DEFAULT_FEATURES, ...cleaned }
      } catch (error) {
        this.logger?.warn?.(`[core] ignoring invalid feature settings: ${error.message}`)
      }
    }
    this.initialized = true
  }

  all() {
    return clone(this.values)
  }

  isEnabled(key) {
    return this.values[key] === true
  }

  allowsUse(use) {
    const gates = USE_FEATURE_GATES[use]
    if (!gates) return false
    return gates.every((key) => this.values[key] === true)
  }

  allowsGroup(group) {
    const keys = FEATURE_GROUPS[group]
    return Array.isArray(keys) && keys.some((key) => this.values[key] === true)
  }

  async update(patch) {
    const next = cleanFeatures(patch, { rejectUnknown: true })
    const nextValues = { ...this.values, ...next }
    await writeJsonAtomic(this.file, {
      schemaVersion: SCHEMA_VERSION,
      features: nextValues,
    })
    this.values = nextValues
    return this.all()
  }
}
