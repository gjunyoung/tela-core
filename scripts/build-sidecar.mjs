#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')
const workDir = path.join(dist, 'sea')
const bundlePath = path.join(workDir, 'cli.cjs')
const blobPath = path.join(workDir, 'sea-prep.blob')
const seaConfigPath = path.join(workDir, 'sea-config.json')
const target = path.join(dist, 'tela-core.exe')

function runOrFail(command, args, label) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  })
  if (result.status !== 0) {
    process.stderr.write(`${label} failed (exit ${result.status})\n`)
    if (result.stdout) process.stderr.write(result.stdout)
    if (result.stderr) process.stderr.write(result.stderr)
    process.exit(1)
  }
  return result
}

await rm(workDir, { recursive: true, force: true })
await rm(target, { force: true })
await mkdir(workDir, { recursive: true })

await build({
  entryPoints: [path.join(root, 'src', 'v2', 'cli.js')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: `node${process.versions.node.split('.')[0]}`,
  outfile: bundlePath,
  logLevel: 'silent',
})

// SEA's main script must not begin with a shebang.
const bundle = await readFile(bundlePath, 'utf8')
await writeFile(bundlePath, bundle.replace(/^#!.*\r?\n/, ''), 'utf8')

await writeFile(seaConfigPath, JSON.stringify({
  main: bundlePath,
  output: blobPath,
  disableExperimentalSEAWarning: true,
  useSnapshot: false,
  useCodeCache: false,
}, null, 2))

runOrFail(process.execPath, ['--experimental-sea-config', seaConfigPath], 'SEA blob generation')
await cp(process.execPath, target)

const postjectCli = path.join(root, 'node_modules', 'postject', 'dist', 'cli.js')
runOrFail(process.execPath, [
  postjectCli,
  target,
  'NODE_SEA_BLOB',
  blobPath,
  '--sentinel-fuse',
  'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  '--overwrite',
], 'SEA resource injection')

const version = runOrFail(target, ['--version'], 'SEA sidecar smoke test')
process.stdout.write(version.stdout)
process.stdout.write(`sidecar: ${target}\n`)
