import { existsSync } from 'node:fs'
import path from 'node:path'
import { bundledTelaExePath, resolvePortableRootDir } from './portable.js'

const TOOL_ENV_KEYS = {
  ffmpeg: 'TELA_FFMPEG',
  ffprobe: 'TELA_FFPROBE',
}

/// Locate ffmpeg.exe / ffprobe.exe in the same priority order Tela expects:
/// explicit env override -> next to the engine's tela.exe -> system PATH.
export function findMediaTool(tool, telaExe = '', env = process.env) {
  if (tool !== 'ffmpeg' && tool !== 'ffprobe') return ''
  const exeName = process.platform === 'win32' ? `${tool}.exe` : tool
  const envKey = TOOL_ENV_KEYS[tool]
  const fromEnv = typeof env[envKey] === 'string' ? env[envKey].trim() : ''
  if (fromEnv && existsSync(fromEnv)) return path.resolve(fromEnv)
  if (typeof telaExe === 'string' && telaExe.trim()) {
    const besideEngine = path.join(path.dirname(path.resolve(telaExe)), exeName)
    if (existsSync(besideEngine)) return besideEngine
  }
  const pathValue = typeof env.PATH === 'string' ? env.PATH : ''
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir || !dir.trim()) continue
    const candidate = path.join(dir.trim(), exeName)
    if (existsSync(candidate)) return candidate
  }
  return ''
}

/// Resolve ffmpeg/ffprobe for Core child processes and doctor checks:
/// env override -> beside tela.exe -> system PATH -> bundled <package>/engine/tela/bin/.
export function resolveMediaTool(tool, telaExe = '', env = process.env) {
  const direct = findMediaTool(tool, telaExe, env)
  if (direct) return direct
  const bundledDir = path.dirname(bundledTelaExePath(resolvePortableRootDir({ env })))
  const candidate = path.join(bundledDir, process.platform === 'win32' ? `${tool}.exe` : tool)
  return existsSync(candidate) ? candidate : ''
}
