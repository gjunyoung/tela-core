import { existsSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'

const CHECKPOINT_FLAGS = new Set(['--checkpoint', '--model'])
const CHECKPOINT_MODEL_PATH = /^\/v1\/(?:images\/(?:generations|edits)|videos)$/

function isBareModelId(value) {
  return (
    typeof value === 'string'
    && value.length > '.safetensors'.length
    && value.toLowerCase().endsWith('.safetensors')
    && !value.startsWith('.')
    && !value.includes('..')
    && !value.includes('/')
    && !value.includes('\\')
    && !value.includes(':')
  )
}

/// Returns the bare filename when `value` points to a `.safetensors` file that
/// lives directly inside `<modelsDir>/diffusion_models/` (top level, real file),
/// so Tela's HTTP `model` field can address it without a path separator and
/// `GET /v1/models` can discover it. Returns null for nested paths, other model
/// folders (`checkpoints/`, `unet/`), URLs, or missing files — those callers keep
/// `--checkpoint` in the serve startup arguments (restart-on-change fallback).
export function hotSwappableCheckpointName(value, modelsDir = '') {
  if (typeof value !== 'string' || typeof modelsDir !== 'string') return null
  const raw = value.trim()
  if (!modelsDir.trim() || !raw || raw.includes('://') || raw.toLowerCase().startsWith('hf:')) return null
  if (!raw.toLowerCase().endsWith('.safetensors') || raw.includes('..')) return null

  const targetDir = path.resolve(modelsDir, 'diffusion_models')
  const hasSeparators = raw.includes('/') || raw.includes('\\') || path.isAbsolute(raw) || /^[a-zA-Z]:/.test(raw)
  const candidate = hasSeparators
    ? path.resolve(modelsDir, raw)
    : path.join(targetDir, raw)
  if (path.dirname(candidate).toLowerCase() !== targetDir.toLowerCase()) return null

  const base = path.basename(candidate)
  if (!isBareModelId(base)) return null
  try {
    if (!statSync(candidate).isFile()) return null
    const realDir = realpathSync(targetDir)
    if (path.dirname(realpathSync(candidate)).toLowerCase() !== realDir.toLowerCase()) return null
  } catch {
    return null
  }
  return base
}

function checkpointTokenIndexes(startupArgs) {
  const indexes = []
  let lastValue = null
  for (let i = 0; i < startupArgs.length; i += 1) {
    const token = startupArgs[i]
    if (typeof token !== 'string') continue
    const eq = token.indexOf('=')
    const inlineFlag = token.startsWith('--') && eq > 0 ? token.slice(0, eq).toLowerCase() : null
    if (inlineFlag && CHECKPOINT_FLAGS.has(inlineFlag)) {
      indexes.push(i)
      lastValue = token.slice(eq + 1)
      continue
    }
    const flag = token.startsWith('--') ? token.toLowerCase() : ''
    if (CHECKPOINT_FLAGS.has(flag) && i + 1 < startupArgs.length) {
      indexes.push(i, i + 1)
      lastValue = startupArgs[i + 1]
      i += 1
    }
  }
  return { indexes, lastValue }
}

/// Splits a hot-swappable `--checkpoint`/`--model` out of serve startupArgs so
/// it no longer contributes to the engine process fingerprint. Non-eligible
/// values stay in `startupArgs` untouched and yield `checkpoint: null`.
export function splitHotSwappableCheckpoint(startupArgs, modelsDir = '', explicitCheckpoint) {
  const args = Array.isArray(startupArgs) ? startupArgs : []
  const hasExplicit = typeof explicitCheckpoint === 'string' && explicitCheckpoint.trim().length > 0
  const { indexes, lastValue } = checkpointTokenIndexes(args)
  if (!hasExplicit && lastValue === null) return { startupArgs: [...args], checkpoint: null }

  const candidate = hasExplicit ? explicitCheckpoint : lastValue
  const name = hotSwappableCheckpointName(candidate, modelsDir)
  if (!name) {
    if (hasExplicit && indexes.length === 0) {
      return { startupArgs: [...args, '--checkpoint', explicitCheckpoint.trim()], checkpoint: null }
    }
    return { startupArgs: [...args], checkpoint: null }
  }
  const drop = new Set(indexes)
  return {
    startupArgs: args.filter((_, index) => !drop.has(index)),
    checkpoint: name,
  }
}

/// Full path used only when spawning `tela serve` so the initial profile's
/// checkpoint is preloaded and Tela's startup preset/family defaults stay intact.
export function checkpointServeLaunchPath(checkpoint, modelsDir) {
  return path.resolve(modelsDir, 'diffusion_models', checkpoint).replace(/\\/g, '/')
}

/// Only fresh generation endpoints receive profile model injection. Remix must
/// keep inheriting the source video's model when the caller omits `model`.
export function isCheckpointModelRequest(method, pathname) {
  return method === 'POST' && CHECKPOINT_MODEL_PATH.test(pathname)
}

function multipartBoundary(contentType) {
  const match = /(?:^|;)\s*boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType)
  const boundary = match ? (match[1] ?? match[2]).trim() : ''
  return boundary || null
}

function multipartHasModelField(body, boundary) {
  const delimiter = Buffer.from(`--${boundary}`)
  const headerSeparator = Buffer.from('\r\n\r\n')
  const modelAttr = /name\s*=\s*"model"/i
  let offset = 0
  while (offset < body.length) {
    const start = body.indexOf(delimiter, offset)
    if (start < 0) break
    const after = start + delimiter.length
    if (body[after] === 0x2d && body[after + 1] === 0x2d) break
    const headerEnd = body.indexOf(headerSeparator, after)
    if (headerEnd < 0) break
    const headers = body.subarray(after, headerEnd).toString('latin1')
    const disposition = headers.split(/\r?\n/).find((line) => /^content-disposition:/i.test(line)) || ''
    if (modelAttr.test(disposition)) return true
    offset = headerEnd + 4
  }
  return false
}

/// Injects the profile's checkpoint as the top-level HTTP `model` field on fresh
/// generation requests unless the caller already specified a non-empty `model`
/// (in JSON body or multipart form field). Works for JSON and multipart bodies.
export function applyRequestCheckpoint({
  method,
  pathname,
  contentType,
  body,
  checkpoint,
}) {
  if (!checkpoint || !Buffer.isBuffer(body) || body.length === 0) return body
  if (!isCheckpointModelRequest(method, pathname)) return body
  const rawType = String(contentType || '')
  const type = rawType.toLowerCase()

  if (type.startsWith('application/json')) {
    let parsed
    try {
      parsed = JSON.parse(body.toString('utf8'))
    } catch {
      return body
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return body
    if (parsed.model !== undefined && parsed.model !== null) {
      if (typeof parsed.model !== 'string' || parsed.model !== '') return body
    }
    parsed.model = checkpoint
    return Buffer.from(JSON.stringify(parsed))
  }

  if (type.startsWith('multipart/form-data')) {
    const boundary = multipartBoundary(rawType)
    if (!boundary || multipartHasModelField(body, boundary)) return body
    const closing = Buffer.from(`--${boundary}--`)
    const index = body.lastIndexOf(closing)
    if (index < 0) return body
    const field = Buffer.from(
      `--${boundary}\r\n`
      + 'Content-Disposition: form-data; name="model"\r\n'
      + `\r\n${checkpoint}\r\n`,
    )
    return Buffer.concat([body.subarray(0, index), field, body.subarray(index)])
  }
  return body
}
