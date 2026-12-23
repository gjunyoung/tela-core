import { readdir } from 'node:fs/promises'
import path from 'node:path'

const ASSET_DIRS = [
  ['models', 'diffusion_models'],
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
  for (const [key, folder] of ASSET_DIRS) {
    const files = []
    await scanDirectory(path.join(modelsDir, folder), '', files)
    files.sort((left, right) => left.name.localeCompare(right.name))
    result[key] = files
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
