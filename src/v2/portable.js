import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function legacyConfigDir() {
  return path.join(os.homedir(), '.tela', 'core')
}

export function legacyConfigPath() {
  return path.join(legacyConfigDir(), 'config.json')
}

export function bundledTelaExePath(rootDir) {
  return path.join(rootDir, 'engine', 'tela', 'bin', process.platform === 'win32' ? 'tela.exe' : 'tela')
}

function looksLikeRepoRoot(dir) {
  return existsSync(path.join(dir, 'src', 'v2', 'cli.js')) && existsSync(path.join(dir, 'package.json'))
}

/// Resolves the Tela Core package root directory that owns portable config.json,
/// data/, cache/, model/, input/ and output/:
/// - TELA_CORE_ROOT_DIR override wins;
/// - SEA sidecar (tela-core.exe) uses its directory, or its parent when inside core/;
/// - script mode walks up from the entry script to find the repository root.
export function resolvePortableRootDir({
  env = process.env,
  execPath = process.execPath,
  entryPath = process.argv[1],
} = {}) {
  const override = env.TELA_CORE_ROOT_DIR
  if (typeof override === 'string' && override.trim()) return path.resolve(override.trim())

  const execDir = path.dirname(path.resolve(execPath))
  const execName = path.basename(execPath).toLowerCase()
  if (execName.startsWith('tela-core')) {
    return path.basename(execDir).toLowerCase() === 'core' ? path.dirname(execDir) : execDir
  }

  let current = entryPath ? path.dirname(path.resolve(entryPath)) : process.cwd()
  for (let depth = 0; depth < 8; depth += 1) {
    if (looksLikeRepoRoot(current)) return current
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }

  return path.basename(execDir).toLowerCase() === 'core' ? path.dirname(execDir) : execDir
}

/// A config file living directly in the Tela Core root (or any non-legacy folder)
/// is a portable config; the classic %USERPROFILE%/.tela/core/config.json keeps
/// legacy defaults so existing installations never change behavior on upgrade.
export function isPortableConfigPath(configPath) {
  const dir = path.dirname(path.resolve(configPath))
  return dir.toLowerCase() !== legacyConfigDir().toLowerCase()
}

/// Config lookup order: explicit env TELACORE_CONFIG -> <portableRoot>/config.json
/// if present -> legacy ~/.tela/core/config.json if present -> <portableRoot>/config.json
/// (created on init). Relative resolution of --config is done by the caller.
export function defaultConfigPath() {
  if (process.env.TELACORE_CONFIG) return path.resolve(process.env.TELACORE_CONFIG)
  const portableCandidate = path.join(resolvePortableRootDir(), 'config.json')
  if (existsSync(portableCandidate)) return portableCandidate
  const legacy = legacyConfigPath()
  if (existsSync(legacy)) return legacy
  return portableCandidate
}

export function bundledEngineRelativeExe() {
  return process.platform === 'win32'
    ? 'engine/tela/bin/tela.exe'
    : 'engine/tela/bin/tela'
}
