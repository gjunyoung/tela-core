import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  defaultConfigPath,
  initV2Config,
  loadV2Config,
  validateV2Config,
} from '../src/v2/config.js'

test('v2 config validates managed defaults without Workbench fields', () => {
  const config = validateV2Config({
    schemaVersion: 2,
    server: { token: 'token' },
    tela: { exe: 'D:\\Tela\\bin\\tela.exe' },
    core: {},
  })
  assert.equal(config.schemaVersion, 2)
  assert.equal(config.tela.mode, 'managed')
  assert.equal(config.tela.startFree, true)
  assert.equal(config.tela.allowLocalPaths, false)
  assert.equal(config.tela.idleUnloadSeconds, 0)
  assert.equal(config.tela.cacheDir, path.resolve('D:\\Tela\\cache'))
  assert.deepEqual(config.tela.startupArgs, [])
  assert.equal(config.tela.vramBudget, 'auto')
  assert.equal(config.tela.gpuLimit, 100)
  assert.equal(config.server.port, 17870)
  assert.equal(config.server.maxBodyBytes, 256 * 1024 * 1024)
  assert.equal(config.core.dataDir, path.join(os.homedir(), '.tela', 'core', 'data'))
  assert.ok(defaultConfigPath().endsWith(path.join('.tela', 'core', 'config.json')))
})

test('v2 config accepts external mode and rejects Core-managed startup flags', () => {
  const external = validateV2Config({
    schemaVersion: 2,
    server: { token: 'token' },
    tela: { mode: 'external', baseUrl: 'http://127.0.0.1:8765/', apiKey: 'key' },
    core: { dataDir: 'D:\\CoreData' },
  })
  assert.equal(external.tela.baseUrl, 'http://127.0.0.1:8765')
  assert.throws(
    () => validateV2Config({
      schemaVersion: 2,
      server: { token: 'token' },
      tela: { exe: 'D:\\tela.exe', startupArgs: ['--models', 'D:\\models'] },
      core: {},
    }),
    (error) => error.code === 'invalid_config' && /Core-managed/.test(error.message),
  )
  assert.throws(
    () => validateV2Config({
      schemaVersion: 1,
      server: { token: 'token' },
      tela: { exe: 'D:\\tela.exe' },
      core: {},
    }),
    (error) => error.code === 'invalid_config' && /schemaVersion/.test(error.message),
  )
})

test('v2 init writes an official-only config and loadV2Config round-trips it', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const configPath = path.join(root, 'config.json')
  const { config } = await initV2Config({
    configPath,
    mode: 'managed',
    telaExe: 'D:\\Tela\\bin\\tela.exe',
    modelsDir: 'D:\\Tela\\model',
    cacheDir: 'D:\\Tela\\cache',
    startupArgs: ['--spark', 'on', '--vram-budget', '6gb'],
    token: 'fixed-token',
  })
  assert.equal(config.schemaVersion, 2)
  assert.equal(config.server.token, 'fixed-token')
  assert.equal(config.tela.vramBudget, '6gb')
  const loaded = await loadV2Config(configPath)
  assert.equal(loaded.tela.exe, path.resolve('D:\\Tela\\bin\\tela.exe'))
  assert.equal(loaded.tela.modelsDir, path.resolve('D:\\Tela\\model'))
  assert.equal(loaded.tela.cacheDir, path.resolve('D:\\Tela\\cache'))
  assert.deepEqual(loaded.tela.startupArgs, ['--spark', 'on', '--vram-budget', '6gb'])
  assert.equal(loaded.tela.vramBudget, '6gb')
  assert.equal(loaded.tela.gpuLimit, 100)
  assert.ok(JSON.parse(await readFile(configPath, 'utf8')).server.token)
  await assert.rejects(
    () => initV2Config({ configPath, telaExe: 'D:\\Tela\\bin\\tela.exe' }),
    (error) => error.code === 'config_exists',
  )
  await assert.rejects(
    () => initV2Config({ configPath: path.join(root, 'external.json'), mode: 'external' }),
    (error) => error.code === 'invalid_config',
  )
})

test('v2 config validates resource limits and reads legacy startup flags', () => {
  const migrated = validateV2Config({
    schemaVersion: 2,
    server: { token: 'token' },
    tela: {
      exe: 'D:\\Tela\\bin\\tela.exe',
      startupArgs: ['--spark', 'on', '--vram-budget', '7230mb', '--gpu-limit', '70%'],
    },
    core: {},
  })
  assert.equal(migrated.tela.vramBudget, '7230mb')
  assert.equal(migrated.tela.gpuLimit, 70)

  const explicit = validateV2Config({
    schemaVersion: 2,
    server: { token: 'token' },
    tela: {
      exe: 'D:\\Tela\\bin\\tela.exe',
      startupArgs: ['--vram-budget', '6gb', '--gpu-limit', '70%'],
      vramBudget: '8gb',
      gpuLimit: 80,
    },
    core: {},
  })
  assert.equal(explicit.tela.vramBudget, '8gb')
  assert.equal(explicit.tela.gpuLimit, 80)

  assert.throws(
    () => validateV2Config({
      schemaVersion: 2,
      server: { token: 'token' },
      tela: { exe: 'D:\\Tela\\bin\\tela.exe', vramBudget: '12tb' },
      core: {},
    }),
    /tela\.vramBudget/,
  )
  assert.throws(
    () => validateV2Config({
      schemaVersion: 2,
      server: { token: 'token' },
      tela: { exe: 'D:\\Tela\\bin\\tela.exe', gpuLimit: 5 },
      core: {},
    }),
    /tela\.gpuLimit/,
  )
})
