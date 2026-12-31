#!/usr/bin/env node
/// Builds the per-user Windows installer from an offline full staging tree
/// using Inno Setup 6 (portable ISCC.exe under build/tools or a system install).
///
/// Usage:
///   node scripts/build-installer.mjs [--staging <dir>] [--iscc <ISCC.exe>]
///     [--variant cu134|cu128] [--tela-version 0.6.2] [--skip-build]
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const options = {
    staging: path.join(root, 'build', 'offline-staging'),
    iscc: '',
    variant: 'cu134',
    telaVersion: '0.6.2',
    skipBuild: false,
    coreVersion: pkg.version,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--staging') options.staging = path.resolve(argv[++i])
    else if (token === '--iscc') options.iscc = path.resolve(argv[++i])
    else if (token === '--variant') options.variant = argv[++i]
    else if (token === '--tela-version') options.telaVersion = argv[++i]
    else if (token === '--skip-build') options.skipBuild = true
    else throw new Error(`Unknown option: ${token}`)
  }
  return options
}

function findIscc(explicit) {
  const candidates = [
    explicit,
    process.env.ISCC_PATH || '',
    path.join(root, 'build', 'tools', 'innosetup-6.7.4-runtime', 'ISCC.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
    'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe',
    'C:\\Program Files\\Inno Setup 6\\ISCC.exe',
  ].filter(Boolean)
  const found = candidates.find((candidate) => fs.existsSync(candidate))
  if (!found) {
    throw new Error(
      `Inno Setup ISCC.exe not found. Extract/install Inno Setup 6 into build/tools `
      + 'or pass --iscc <path-to-ISCC.exe>.',
    )
  }
  return found
}

function runOrThrow(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    windowsHide: true,
    ...options,
  })
  if (result.error || result.status !== 0) {
    throw new Error(
      `Command failed (${result.status ?? result.error?.message}): ${command} ${args.join(' ')}`,
    )
  }
}

async function sha256File(filePath) {
  const hash = crypto.createHash('sha256')
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', resolve)
    stream.on('error', reject)
  })
  return hash.digest('hex')
}

async function main() {
  const options = parseArgs(process.argv.slice(2))

  if (!options.skipBuild) {
    console.log(`==> Refreshing offline staging (Tela ${options.telaVersion} ${options.variant}, sidecar ${options.coreVersion})`)
    runOrThrow(process.execPath, [
      path.join(root, 'scripts', 'build-offline-bundle.mjs'),
      '--tela-version', options.telaVersion,
      '--variant', options.variant,
      '--skip-zip',
    ], { cwd: root })
  }

  const required = [
    'Tela Core.exe',
    path.join('core', 'tela-core.exe'),
    path.join('engine', 'tela', 'bin', 'tela.exe'),
    path.join('engine', 'BUNDLE-INFO.json'),
  ]
  for (const rel of required) {
    if (!fs.existsSync(path.join(options.staging, rel))) {
      throw new Error(`Offline staging is missing ${rel}: ${options.staging}`)
    }
  }
  for (const forbidden of ['config.json', 'core-data', 'cache']) {
    if (fs.existsSync(path.join(options.staging, forbidden))) {
      throw new Error(`Offline staging contains runtime state "${forbidden}"; rebuild staging before packaging.`)
    }
  }

  const iscc = findIscc(options.iscc)
  const langFile = path.join(path.dirname(iscc), 'Languages', 'ChineseSimplified.isl')
  if (!fs.existsSync(langFile)) {
    throw new Error(`ChineseSimplified.isl not found next to ISCC.exe: ${langFile}`)
  }

  const distDir = path.join(root, 'dist')
  await fsp.mkdir(distDir, { recursive: true })
  const issPath = path.join(root, 'packaging', 'tela-core.iss')
  const scriptDir = path.dirname(issPath)

  console.log(`==> Compiling installer with ISCC (${iscc})`)
  runOrThrow(iscc, [
    '/Q',
    `/DCoreVersion=${options.coreVersion}`,
    `/DAppDir=${options.staging}`,
    `/DOutputDir=${distDir}`,
    `/DSetupIconFile=${path.join(root, 'ui', 'windows', 'runner', 'resources', 'app_icon.ico')}`,
    issPath,
  ], { cwd: scriptDir })

  const setupName = `TelaCore-Setup-v${options.coreVersion}-win64-offline.exe`
  const setupPath = path.join(distDir, setupName)
  if (!fs.existsSync(setupPath)) {
    throw new Error(`Installer was not produced at ${setupPath}`)
  }
  const hash = await sha256File(setupPath)
  await fsp.writeFile(`${setupPath}.sha256`, `${hash}  ${setupName}\n`, 'utf8')
  const sizeMb = (fs.statSync(setupPath).size / (1024 * 1024)).toFixed(1)
  console.log(`==> Installer ready: ${setupPath} (${sizeMb} MB)`)
  console.log(`==> SHA-256: ${hash.toUpperCase()}`)
  console.log(`SETUP_SHA=${hash}`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
