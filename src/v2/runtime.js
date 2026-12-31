import crypto from 'node:crypto'
import { normalizeStartupArgs } from './config.js'
import { normalizeLoras } from './loras.js'
import { splitHotSwappableCheckpoint } from './checkpoint-options.js'

export function runtimeFingerprint(startupArgs) {
  return crypto.createHash('sha256').update(JSON.stringify(startupArgs)).digest('hex')
}

/// A concrete Tela serve startup configuration. Two profiles with the same
/// official startup flags share a fingerprint, so Core can reuse the running
/// engine across them, client-supplied inline configurations included.
/// A `--checkpoint` located directly in `<modelsDir>/diffusion_models/` is
/// separated from process startup flags and injected per HTTP request instead,
/// so switching DiT checkpoints never restarts `tela serve`. Checkpoints in
/// other folders (or explicit model overrides from callers) stay on the
/// original startup/runtime behavior; startup-level flags such as `--quant`
/// and `--text-encoder` still contribute to the process fingerprint.
export function createRuntimeSpec(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Runtime specification must be an object')
  }
  const rawArgs = normalizeStartupArgs(input.startupArgs ?? [], 'runtime.startupArgs')
  const modelsDir = typeof input.modelsDir === 'string' ? input.modelsDir : ''
  const explicit = typeof input.checkpoint === 'string' && input.checkpoint.trim() ? input.checkpoint : undefined
  const { startupArgs, checkpoint } = splitHotSwappableCheckpoint(rawArgs, modelsDir, explicit)
  const loras = normalizeLoras(input.loras ?? [])
  const fingerprintArgs = checkpoint ? [...startupArgs, '--core-request-checkpoint'] : startupArgs
  return Object.freeze({
    profileId: typeof input.profileId === 'string' && input.profileId ? input.profileId : null,
    name: typeof input.name === 'string' && input.name ? input.name.slice(0, 200) : null,
    inline: Boolean(input.inline),
    startupArgs,
    checkpoint,
    loras,
    key: runtimeFingerprint(fingerprintArgs),
  })
}

export function runtimeFromProfile(profile, options = {}) {
  return createRuntimeSpec({
    startupArgs: profile.startupArgs,
    loras: profile.loras ?? [],
    modelsDir: options.modelsDir ?? '',
    profileId: profile.id,
    name: profile.name,
    inline: false,
  })
}

export function runtimeFromStartupArgs(startupArgs, options = {}) {
  return createRuntimeSpec({ startupArgs, modelsDir: options.modelsDir ?? '' })
}

export function runtimeLabel(runtime) {
  if (!runtime) return null
  if (runtime.profileId) return runtime.profileId
  if (runtime.name) return runtime.name
  return runtime.inline ? 'inline runtime' : 'config defaults'
}
