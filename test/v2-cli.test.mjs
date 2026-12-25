import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import net from 'node:net'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TelaCoreV2 } from '../src/v2/core.js'
import { loadV2Config, saveV2Config, validateV2Config } from '../src/v2/config.js'
import { startFakeTela, PNG_1X1 } from './helpers.mjs'

const execFileAsync = promisify(execFile)
const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'v2', 'cli.js')
const cliFixture = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-tela-cli.mjs')
const noopLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}

async function runCli(args, options = {}) {
  return execFileAsync(process.execPath, [cli, ...args], {
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
    ...options,
  })
}

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

test('v2 CLI init/token/doctor create and check an official-only config', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-cli-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const configPath = path.join(root, 'config.json')
  const modelsDir = path.join(root, 'models')
  const cacheDir = path.join(root, 'cache')
  const dataDir = path.join(root, 'data')
  await mkdir(modelsDir, { recursive: true })
  const initArgs = [
    'init',
    '--config', configPath,
    '--tela-exe', process.execPath,
    '--models-dir', modelsDir,
    '--cache-dir', cacheDir,
    '--data-dir', dataDir,
    '--port', String(await freePort()),
    '--tela-port', String(await freePort()),
  ]
  const init = await runCli(initArgs)
  assert.match(init.stdout, /Config written:/)
  const config = await loadV2Config(configPath)
  const raw = JSON.parse(await readFile(configPath, 'utf8'))
  assert.equal(raw.schemaVersion, 2)
  assert.equal(raw.pageConfigs, undefined)
  assert.equal(raw.models, undefined)
  assert.equal(config.tela.mode, 'managed')
  assert.equal(config.tela.startFree, true)
  assert.equal(config.tela.exe, path.resolve(process.execPath))
  assert.equal(config.tela.cacheDir, path.resolve(cacheDir))

  const token = await runCli(['token', '--config', configPath])
  assert.equal(token.stdout.trim(), config.server.token)

  const doctorText = await runCli(['doctor', '--config', configPath])
  assert.match(doctorText.stdout, /Tela Core doctor/)
  assert.match(doctorText.stdout, /OK/)
  const doctor = await runCli(['doctor', '--config', configPath, '--json'])
  const report = JSON.parse(doctor.stdout)
  assert.equal(report.ok, true)
  assert.equal(report.checks.find((item) => item.name === 'tela-exe').ok, true)
  assert.equal(report.checks.find((item) => item.name === 'tela-version').ok, true)

  await assert.rejects(
    () => runCli(initArgs),
    (error) => /already exists/.test(String(error.stderr || error.message)),
  )
})

test('v2 CLI status/models/task/api talk to the official-compatible Core', async (t) => {
  const fake = await startFakeTela()
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-cli-'))
  const config = validateV2Config({
    schemaVersion: 2,
    server: { host: '127.0.0.1', port: 0, token: 'core-token' },
    tela: {
      mode: 'external',
      exe: process.execPath,
      baseUrl: fake.baseUrl,
      apiKey: 'tela-secret',
      healthTimeoutMs: 1000,
    },
    core: { dataDir: root },
  })
  const { spawn } = await import('node:child_process')
  const core = new TelaCoreV2({
    config,
    logger: noopLogger,
    spawnImpl: (exe, args, options) => spawn(exe, [cliFixture, ...args], options),
  })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    await fake.close().catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  })
  await core.start({ port: 0, host: '127.0.0.1' })
  const configPath = path.join(root, 'config.json')
  await saveV2Config(configPath, {
    ...config,
    server: { ...config.server, port: core.port },
  })

  const status = await runCli(['status', '--config', configPath])
  const statusBody = JSON.parse(status.stdout)
  assert.equal(statusBody.service, 'tela-core')
  assert.equal(statusBody.engine.mode, 'external')

  const models = await runCli(['models', '--config', configPath])
  assert.deepEqual(JSON.parse(models.stdout), { object: 'list', data: [] })

  const createdProfile = await fetch(`${core.url}/v1/core/profiles`, {
    method: 'POST',
    headers: { Authorization: 'Bearer core-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'cli-render', name: 'CLI render', uses: ['render'], startupArgs: [] }),
  })
  assert.equal(createdProfile.status, 201)
  const task = await runCli(
    ['task', '--config', configPath, '--profile', 'cli-render', 'render', '--', '--prompt', 'cli task'],
    { cwd: root },
  )
  const taskBody = JSON.parse(task.stdout)
  assert.equal(taskBody.status, 'succeeded', JSON.stringify(taskBody.error))
  assert.equal(taskBody.exitCode, 0)
  assert.match(taskBody.stdout, /fake tela render ok --prompt cli task/)

  // Bare render without --profile is rejected with unified Chinese task error format and exit code 2.
  let bareErr = null
  try {
    await runCli(['task', '--config', configPath, 'render', '--', '--prompt', 'no profile'], { cwd: root })
  } catch (error) {
    bareErr = error
  }
  assert.ok(bareErr, 'bare task render should exit non-zero')
  assert.equal(bareErr.code, 2)
  assert.match(bareErr.stderr, /错误 \[render_profile_required\]/)
  assert.match(bareErr.stderr, /下一步：/)

  let bareJsonErr = null
  try {
    await runCli(['task', '--json', '--config', configPath, 'render', '--', '--prompt', 'no profile'], { cwd: root })
  } catch (error) {
    bareJsonErr = error
  }
  assert.ok(bareJsonErr)
  assert.equal(bareJsonErr.code, 2)
  assert.equal(JSON.parse(bareJsonErr.stdout).code, 'render_profile_required')

  const imagePath = path.join(root, 'edit.png')
  await writeFile(imagePath, PNG_1X1)
  const edit = await runCli([
    'api', 'POST', '/v1/images/edits',
    '--config', configPath,
    '--form', 'prompt=cli edit',
    '--file', `image=${imagePath}`,
    '--json',
  ])
  const editBody = JSON.parse(edit.stdout)
  assert.equal(editBody.data.length, 1)
})
