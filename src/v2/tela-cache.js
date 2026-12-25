import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { resolveMediaTool } from './media-tools.js'

/// Mirrors the workflow used by Tela Workbench: keep Tela's cache on the
/// drive where Tela is installed instead of Tela's own user-profile default.
export function defaultTelaCacheDir(telaExe) {
  if (typeof telaExe !== 'string' || !telaExe.trim()) return ''
  const exeDir = path.dirname(path.resolve(telaExe))
  const installDir = path.basename(exeDir).toLowerCase() === 'bin'
    ? path.dirname(exeDir)
    : exeDir
  return path.join(installDir, 'cache')
}

export function telaCacheEnv(tela) {
  if (!tela || typeof tela !== 'object') return {}
  const configured = typeof tela.cacheDir === 'string' ? tela.cacheDir.trim() : ''
  const cacheDir = configured
    ? path.resolve(configured)
    : defaultTelaCacheDir(tela.exe)
  if (!cacheDir) return {}
  return {
    TELA_CACHE: cacheDir,
    TELA_SPILL_DIR: path.join(cacheDir, 'spill'),
  }
}

function ensureDir(dir) {
  try {
    mkdirSync(dir, { recursive: true })
  } catch {
    // Tela will report a concrete filesystem error if the directory is truly unusable.
  }
  return dir
}

/// Full environment envelope for Tela child processes (both `tela serve` and CLI
/// tasks like render/pull/refmod) so caches, VRAM spill files, temp downloads,
/// HF cache, model write root and default outputs never fall back to C:\Users.
export function telaChildEnv(tela) {
  if (!tela || typeof tela !== 'object') return {}
  const env = { ...telaCacheEnv(tela) }
  if (env.TELA_CACHE) {
    ensureDir(env.TELA_CACHE)
    ensureDir(env.TELA_SPILL_DIR)
    const tmpDir = ensureDir(path.join(env.TELA_CACHE, 'tmp'))
    env.TMP = tmpDir
    env.TEMP = tmpDir
    env.HF_HOME = ensureDir(path.join(env.TELA_CACHE, 'hf'))
    env.HF_HUB_CACHE = env.HF_HOME
    env.XDG_CACHE_HOME = ensureDir(path.join(env.TELA_CACHE, 'xdg'))
  }
  if (typeof tela.modelsDir === 'string' && tela.modelsDir.trim()) {
    env.TELA_MODELS = ensureDir(path.resolve(tela.modelsDir))
  }
  if (typeof tela.workDir === 'string' && tela.workDir.trim()) {
    env.TELA_WORK_DIR = ensureDir(path.resolve(tela.workDir))
  }
  if (typeof tela.outputDir === 'string' && tela.outputDir.trim()) {
    env.TELA_OUTPUT_DIR = ensureDir(path.resolve(tela.outputDir))
  }
  // Guarantee bundled ffmpeg/ffprobe are reachable even when the desktop app is
  // launched without them on the system PATH (e.g. from Explorer or Start menu).
  const ffmpeg = resolveMediaTool('ffmpeg', tela.exe, process.env)
  if (ffmpeg) env.TELA_FFMPEG = ffmpeg
  const ffprobe = resolveMediaTool('ffprobe', tela.exe, process.env)
  if (ffprobe) env.TELA_FFPROBE = ffprobe
  return env
}
