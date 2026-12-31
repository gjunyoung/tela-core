import { existsSync, readdirSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import path from 'node:path'

const ASSET_DIRS = [
  ['models', 'diffusion_models'],
  ['models', 'checkpoints'],
  ['models', 'unet'],
  ['textEncoders', 'text_encoders'],
  ['loras', 'loras'],
  ['vaes', 'vae'],
  ['upscalers', 'upscale_models'],
  ['latentUpscalers', 'latent_upscale_models'],
]

const UPSCALER_MODEL_NAME = /(relayvsr|seedvr2|taomate|refvsr|upsampler)/i

async function scanDirectory(current, relative, files) {
  let entries
  try {
    entries = await readdir(current, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const childRelative = relative ? `${relative}/${entry.name}` : entry.name
    const child = path.join(current, entry.name)
    if (entry.isDirectory()) {
      await scanDirectory(child, childRelative, files)
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.safetensors')) {
      files.push({ name: childRelative, path: child })
    }
  }
}

export async function scanModelAssets(modelsDir = '') {
  const result = {
    modelsDir: modelsDir || '',
    models: [],
    textEncoders: [],
    loras: [],
    vaes: [],
    upscalers: [],
    latentUpscalers: [],
  }
  if (!modelsDir) return result
  const seenByCategory = Object.fromEntries(Object.keys(result).filter((key) => Array.isArray(result[key])).map((key) => [key, new Set()]))
  for (const [key, folder] of ASSET_DIRS) {
    const files = []
    await scanDirectory(path.join(modelsDir, folder), '', files)
    const seen = seenByCategory[key]
    for (const file of files) {
      if (seen.has(file.path)) continue
      seen.add(file.path)
      result[key].push(file)
    }
  }
  for (const key of Object.keys(seenByCategory)) {
    result[key].sort((left, right) => left.name.localeCompare(right.name))
  }
  const knownPaths = new Set(result.upscalers.map((item) => item.path))
  for (const model of result.models) {
    if (!UPSCALER_MODEL_NAME.test(path.basename(model.name))) continue
    if (knownPaths.has(model.path)) continue
    knownPaths.add(model.path)
    result.upscalers.push(model)
  }
  result.upscalers.sort((left, right) => left.name.localeCompare(right.name))
  return result
}

const MODEL_FLAG_DIRS = {
  '--checkpoint': ['diffusion_models', '.'],
  '--model': ['diffusion_models', '.'],
  '--text-encoder': ['text_encoders'],
  '--vae': ['vae'],
  '--image-vae': ['vae'],
  '--video-vae': ['vae'],
  '--audio-vae': ['vae'],
  '--upscaler': ['upscale_models', 'diffusion_models'],
  '--lora': ['loras'],
}

function listSafeFilesSync(dir, out = [], depth = 0, maxDepth = 6) {
  if (depth > maxDepth) return out
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (depth < maxDepth) listSafeFilesSync(full, out, depth + 1, maxDepth)
    } else if (entry.isFile()) out.push(full)
  }
  return out
}

/// Tela resolves bare model filenames only in the top-level folder of a category,
/// while many users organise models into nested folders (e.g. diffusion_models/minimax_pic/).
/// Resolve bare `<name>.safetensors` values in profile startupArgs to their full paths
/// before spawning `tela serve` or `tela render`. Paths with directories, absolute paths,
/// and non-file preset names (like `relayvsr:x2`) are left untouched.
export function resolveModelFileReferences(startupArgs, modelsDir = '') {
  if (!Array.isArray(startupArgs) || !modelsDir || !String(modelsDir).trim()) {
    return Array.isArray(startupArgs) ? [...startupArgs] : []
  }
  const rootDir = path.resolve(modelsDir)
  if (!existsSync(rootDir)) return [...startupArgs]

  const indexCache = new Map()
  const indexFor = (folders) => {
    const key = folders.join('|')
    if (indexCache.has(key)) return indexCache.get(key)
    const byName = new Map()
    for (const folder of folders) {
      const baseDir = folder === '.' ? rootDir : path.join(rootDir, folder)
      for (const file of listSafeFilesSync(baseDir, [], 0, folder === '.' ? 0 : 6)) {
        if (!file.toLowerCase().endsWith('.safetensors')) continue
        const base = path.basename(file).toLowerCase()
        if (!byName.has(base)) byName.set(base, [])
        byName.get(base).push(file)
      }
    }
    for (const list of byName.values()) list.sort((a, b) => a.localeCompare(b))
    indexCache.set(key, byName)
    return byName
  }

  const resolveValue = (flag, rawValue) => {
    if (typeof rawValue !== 'string' || !rawValue.trim()) return rawValue
    const colon = rawValue.indexOf(':')
    const namePart = colon > 0 ? rawValue.slice(0, colon) : rawValue
    const suffix = colon > 0 ? rawValue.slice(colon) : ''
    if (!namePart.toLowerCase().endsWith('.safetensors')) return rawValue
    if (namePart.includes('/') || namePart.includes('\\')) return rawValue
    const folders = MODEL_FLAG_DIRS[flag]
    if (!folders) return rawValue
    const matches = indexFor(folders).get(namePart.toLowerCase())
    if (!matches || !matches.length) return rawValue
    return matches[0].replace(/\\/g, '/') + suffix
  }

  const result = []
  for (let i = 0; i < startupArgs.length; i += 1) {
    const token = startupArgs[i]
    if (typeof token !== 'string') {
      result.push(token)
      continue
    }
    const eq = token.indexOf('=')
    const inlineFlag = token.startsWith('--') && eq > 0 ? token.slice(0, eq).toLowerCase() : null
    if (inlineFlag && MODEL_FLAG_DIRS[inlineFlag]) {
      result.push(`${token.slice(0, eq)}=${resolveValue(inlineFlag, token.slice(eq + 1))}`)
      continue
    }
    const flag = token.startsWith('--') ? token.toLowerCase() : ''
    if (MODEL_FLAG_DIRS[flag] && i + 1 < startupArgs.length && typeof startupArgs[i + 1] === 'string' && !startupArgs[i + 1].startsWith('--')) {
      result.push(token)
      result.push(resolveValue(flag, startupArgs[i + 1]))
      i += 1
      continue
    }
    result.push(token)
  }
  return result
}
