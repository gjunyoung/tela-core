import crypto from 'node:crypto'
import { normalizeStartupArgs } from './config.js'
import { normalizeLoras } from './loras.js'

export function runtimeFingerprint(startupArgs) {
  return crypto.createHash('sha256').update(JSON.stringify(startupArgs)).digest('hex')
}

/// A concrete Tela serve startup configuration. Two profiles with the same
/// official startup flags share a fingerprint, so Core can reuse the running
/// engine across them, client-supplied inline configurations included.
export function createRuntimeSpec(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Runtime specification must be an object')
  }
  const startupArgs = normalizeStartupArgs(input.startupArgs ?? [], 'runtime.startupArgs')
  const loras = normalizeLoras(input.loras ?? [])
  return Object.freeze({
    profileId: typeof input.profileId === 'string' && input.profileId ? input.profileId : null,
    name: typeof input.name === 'string' && input.name ? input.name.slice(0, 200) : null,
    inline: Boolean(input.inline),
    startupArgs,
    loras,
    key: runtimeFingerprint(startupArgs),
  })
}

export function runtimeFromProfile(profile) {
  return createRuntimeSpec({
    startupArgs: profile.startupArgs,
    loras: profile.loras ?? [],
    profileId: profile.id,
    name: profile.name,
    inline: false,
  })
}

export function runtimeFromStartupArgs(startupArgs) {
  return createRuntimeSpec({ startupArgs })
}

export function runtimeLabel(runtime) {
  if (!runtime) return null
  if (runtime.profileId) return runtime.profileId
  if (runtime.name) return runtime.name
  return runtime.inline ? 'inline runtime' : 'config defaults'
}
