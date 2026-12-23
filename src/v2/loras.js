import { CoreError } from '../errors.js'

const MAX_LORAS = 32
const LORA_MODES = new Set(['fold', 'branch', 'ref'])

function invalid(message, status = 400) {
  return new CoreError('invalid_loras', message, { status })
}

function clean(value) {
  let text = String(value ?? '').trim()
  if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
    text = text.slice(1, -1)
  }
  return text
}

export function parseLoraSpec(raw) {
  let file = clean(raw)
  let strength = ''
  let mode = ''
  let colon = file.lastIndexOf(':')
  if (colon > 0) {
    const tail = file.slice(colon + 1).toLowerCase()
    if (LORA_MODES.has(tail)) {
      mode = tail
      file = file.slice(0, colon)
    }
  }
  colon = file.lastIndexOf(':')
  if (colon > 0) {
    const tail = file.slice(colon + 1).trim()
    if (tail && Number.isFinite(Number(tail))) {
      strength = tail
      file = file.slice(0, colon)
    }
  }
  return {
    file: clean(file),
    ...(strength ? { strength } : {}),
    ...(mode ? { mode } : {}),
  }
}

function normalizeEntry(value, status) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('Every LoRA entry must be an object', status)
  }
  if (typeof value.file !== 'string' || !value.file.trim()) {
    throw invalid('LoRA file must be a non-empty string', status)
  }
  const file = value.file.trim()
  if (file.length > 4096) throw invalid('LoRA file path is too long', status)
  let strength = ''
  if (value.strength !== undefined && value.strength !== null && value.strength !== '') {
    if (typeof value.strength === 'number') {
      if (!Number.isFinite(value.strength)) throw invalid('LoRA strength must be a finite number', status)
      strength = String(value.strength)
    } else if (typeof value.strength === 'string' && Number.isFinite(Number(value.strength))) {
      strength = value.strength.trim()
    } else {
      throw invalid('LoRA strength must be a finite number', status)
    }
  }
  let mode = ''
  if (value.mode !== undefined && value.mode !== null && value.mode !== '') {
    if (typeof value.mode !== 'string') throw invalid('LoRA mode must be fold, branch or ref', status)
    mode = value.mode.trim().toLowerCase()
    if (!LORA_MODES.has(mode)) throw invalid('LoRA mode must be fold, branch or ref', status)
    if (!strength) throw invalid('LoRA mode requires an explicit strength', status)
  }
  return { file, ...(strength ? { strength } : {}), ...(mode ? { mode } : {}) }
}

export function normalizeLoras(value, { status = 400 } = {}) {
  if (!Array.isArray(value)) throw invalid('loras must be an array', status)
  if (value.length > MAX_LORAS) throw invalid(`At most ${MAX_LORAS} LoRA entries are allowed`, status)
  const entries = value.map((item) => normalizeEntry(item, status))
  const seen = new Set()
  const unique = []
  for (const entry of entries) {
    if (seen.has(entry.file)) continue
    seen.add(entry.file)
    unique.push(entry)
  }
  return unique
}

/// Removes `--lora` tokens from a serve startup argument array and returns
/// them as structured entries. This keeps profile startupArgs free of LoRA so
/// LoRA changes do not alter the engine runtime fingerprint.
export function extractLoraArgs(args) {
  if (!Array.isArray(args)) throw invalid('startupArgs must be an array')
  const remaining = []
  let loras = []
  let hadLora = false
  for (let index = 0; index < args.length; index++) {
    const token = args[index]
    if (typeof token !== 'string') {
      remaining.push(token)
      continue
    }
    if (token === '--lora') {
      const next = args[index + 1]
      if (typeof next !== 'string' || next.startsWith('--')) {
        remaining.push(token)
        continue
      }
      hadLora = true
      index++
      const value = clean(next)
      if (value.toLowerCase() === 'none') loras = []
      else loras.push(parseLoraSpec(value))
      continue
    }
    if (token.startsWith('--lora=')) {
      hadLora = true
      const value = clean(token.slice('--lora='.length))
      if (value.toLowerCase() === 'none') loras = []
      else loras.push(parseLoraSpec(value))
      continue
    }
    remaining.push(token)
  }
  return { args: remaining, loras, hadLora }
}

export function formatLoraSpec(entry) {
  const parts = [entry.file]
  if (entry.strength) parts.push(entry.strength)
  if (entry.mode) parts.push(entry.mode)
  return parts.join(':')
}
