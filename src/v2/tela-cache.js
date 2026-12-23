import path from 'node:path'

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
