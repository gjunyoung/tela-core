import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { TelaCoreV2 } from '../src/v2/core.js'
import { EngineManager } from '../src/v2/engine.js'
import {
  initV2Config,
  loadV2Config,
  saveV2Config,
  validateV2Config,
} from '../src/v2/config.js'
import { defaultConfigPath, bundledTelaExePath } from '../src/v2/portable.js'
import { telaCacheEnv, telaChildEnv } from '../src/v2/tela-cache.js'
import {
  chooseVariantForCuda,
  engineAssetName,
  engineReleaseUrl,
  parseCudaVersionFromSmi,
} from '../scripts/build-offline-bundle.mjs'

async function makeTempRoot(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tela-portable-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  return dir
}

function baseRawConfig(extraTela = {}) {
  return {
    schemaVersion: 2,
    server: { host: '127.0.0.1', port: 0, token: 'test-token' },
    tela: {
      mode: 'managed',
      exe: 'engine/tela/bin/tela.exe',
      ...extraTela,
    },
    core: {},
  }
}

test('defaultConfigPath prefers TELACORE_CONFIG then portable config then legacy', async (t) => {
  const rootDir = await makeTempRoot(t)
  const prevRoot = process.env.TELA_CORE_ROOT_DIR
  const prevCfg = process.env.TELACORE_CONFIG
  t.after(() => {
    if (prevRoot === undefined) delete process.env.TELA_CORE_ROOT_DIR
    else process.env.TELA_CORE_ROOT_DIR = prevRoot
    if (prevCfg === undefined) delete process.env.TELACORE_CONFIG
    else process.env.TELACORE_CONFIG = prevCfg
  })
  delete process.env.TELACORE_CONFIG
  process.env.TELA_CORE_ROOT_DIR = rootDir

  const legacy = path.join(os.homedir(), '.tela', 'core', 'config.json')
  const portable = path.join(rootDir, 'config.json')
  if (fs.existsSync(legacy)) {
    assert.equal(defaultConfigPath(), legacy, 'existing legacy config is preserved')
  } else {
    assert.equal(defaultConfigPath(), portable)
  }

  await fsp.writeFile(portable, JSON.stringify(baseRawConfig()))
  assert.equal(defaultConfigPath(), portable, 'portable config wins once present')

  const explicit = path.join(rootDir, 'custom.json')
  process.env.TELACORE_CONFIG = explicit
  assert.equal(defaultConfigPath(), explicit)
})

test('portable config resolves relative paths against config dir and keeps them relative on disk', async (t) => {
  const rootDir = await makeTempRoot(t)
  const configPath = path.join(rootDir, 'config.json')
  await fsp.writeFile(configPath, JSON.stringify(baseRawConfig()))

  const loaded = await loadV2Config(configPath)
  assert.equal(loaded.tela.exe, path.join(rootDir, 'engine', 'tela', 'bin', 'tela.exe'))
  assert.equal(loaded.tela.modelsDir, path.join(rootDir, 'model'))
  assert.equal(loaded.tela.workDir, path.join(rootDir, 'cache', 'work'))
  assert.equal(loaded.tela.cacheDir, path.join(rootDir, 'cache'))
  assert.equal(loaded.tela.outputDir, path.join(rootDir, 'output'))
  assert.equal(loaded.core.dataDir, path.join(rootDir, 'core-data'))
  assert.equal(loaded.core.inputDir, path.join(rootDir, 'input'))
  assert.equal(loaded.core.outputDir, path.join(rootDir, 'output'))
  assert.equal(loaded.tela.portFallback, 'pick-free')

  loaded.tela.vramBudget = '8gb'
  await saveV2Config(configPath, loaded)
  const rawOnDisk = JSON.parse(await fsp.readFile(configPath, 'utf8'))
  assert.equal(rawOnDisk.tela.exe, 'engine/tela/bin/tela.exe')
  assert.equal(rawOnDisk.tela.modelsDir, 'model')
  assert.equal(rawOnDisk.tela.cacheDir, 'cache')
  assert.equal(rawOnDisk.tela.workDir, 'cache/work')
  assert.equal(rawOnDisk.core.dataDir, 'core-data')
  assert.equal(rawOnDisk.core.inputDir, 'input')
  assert.equal(rawOnDisk.core.outputDir, 'output')
  assert.equal(rawOnDisk.tela.vramBudget, '8gb')

  // External model dir outside package root stays absolute and unchanged.
  const externalModels = path.join(os.homedir(), 'ComfyUI-Shared', 'models')
  rawOnDisk.tela.modelsDir = externalModels
  await saveV2Config(configPath, rawOnDisk)
  const roundTrip = await loadV2Config(configPath)
  assert.equal(roundTrip.tela.modelsDir, path.resolve(externalModels))
  assert.equal(roundTrip.tela.exe, path.join(rootDir, 'engine', 'tela', 'bin', 'tela.exe'))
})

test('non-portable legacy config keeps legacy defaults and relative path resolution via baseDir', async () => {
  const legacyDir = path.join(os.homedir(), '.tela', 'core')
  const packageRoot = path.resolve('/opt/tela-core-app')
  const cfg = validateV2Config(
    baseRawConfig({ exe: 'D:/Tela/bin/tela.exe', portFallback: undefined }),
    { configPath: path.join(legacyDir, 'config.json'), packageRoot },
  )
  assert.equal(cfg.core.dataDir, path.join(os.homedir(), '.tela', 'core', 'data'))
  assert.equal(cfg.tela.modelsDir, '')
  assert.equal(cfg.tela.cacheDir, 'D:\\Tela\\cache')
  assert.equal(cfg.tela.portFallback, 'error')
  assert.equal(cfg.tela.outputDir, undefined)
  // Engine work folder and default agent input/output folders always live under
  // the Tela Core program folder, never under the C-drive legacy config folder.
  assert.equal(cfg.tela.workDir, path.join(packageRoot, 'cache', 'work'))
  assert.equal(cfg.core.inputDir, path.join(packageRoot, 'input'))
  assert.equal(cfg.core.outputDir, path.join(packageRoot, 'output'))
  assert.ok(!cfg.tela.workDir.toLowerCase().startsWith(legacyDir.toLowerCase()))
})

test('PUT /v1/core/config on portable Core persists relative paths', async (t) => {
  const rootDir = await makeTempRoot(t)
  const configPath = path.join(rootDir, 'config.json')
  const { config } = await initV2Config({
    configPath,
    telaExe: 'engine/tela/bin/tela.exe',
    serverPort: 0,
    port: 8765,
  })
  assert.ok(config.server.token)
  const core = new TelaCoreV2({ config, configPath, logger: { info() {}, warn() {}, error() {}, debug() {} } })
  await core.start({ port: 0, host: '127.0.0.1' })
  t.after(() => core.stop())

  const res = await fetch(`${core.url}/v1/core/config`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.server.token}` },
    body: JSON.stringify({ tela: { modelsDir: 'model' } }),
  })
  assert.equal(res.status, 200)
  const onDisk = JSON.parse(await fsp.readFile(configPath, 'utf8'))
  assert.equal(onDisk.tela.modelsDir, 'model')
  assert.equal(onDisk.tela.exe, 'engine/tela/bin/tela.exe')
  assert.equal(onDisk.core.dataDir, 'core-data')
  for (const sub of ['diffusion_models', 'text_encoders', 'vae', 'upscale_models', 'loras']) {
    assert.ok(fs.existsSync(path.join(rootDir, 'model', sub)), `model subdir created: ${sub}`)
  }
  assert.ok(fs.existsSync(path.join(rootDir, 'input')))
  assert.ok(fs.existsSync(path.join(rootDir, 'output')))
  assert.ok(fs.existsSync(path.join(rootDir, 'cache', 'tmp')))
})

test('telaChildEnv injects full portable envelope for both serve and CLI tasks', async (t) => {
  const rootDir = await makeTempRoot(t)
  const tela = {
    exe: path.join(rootDir, 'engine', 'tela', 'bin', 'tela.exe'),
    cacheDir: path.join(rootDir, 'cache'),
    modelsDir: path.join(rootDir, 'model'),
    workDir: path.join(rootDir, 'cache', 'work'),
    outputDir: path.join(rootDir, 'output'),
  }
  const env = telaChildEnv(tela)
  assert.equal(env.TELA_CACHE, tela.cacheDir)
  assert.equal(env.TELA_SPILL_DIR, path.join(tela.cacheDir, 'spill'))
  assert.equal(env.TMP, path.join(tela.cacheDir, 'tmp'))
  assert.equal(env.TEMP, env.TMP)
  assert.equal(env.TELA_MODELS, tela.modelsDir)
  assert.equal(env.TELA_WORK_DIR, tela.workDir)
  assert.equal(env.TELA_OUTPUT_DIR, tela.outputDir)
  assert.ok(env.HF_HOME.startsWith(rootDir))
  assert.equal(env.HF_HUB_CACHE, env.HF_HOME)
  for (const dir of [env.TELA_CACHE, env.TELA_SPILL_DIR, env.TMP, env.TELA_MODELS, env.TELA_WORK_DIR, env.TELA_OUTPUT_DIR, env.HF_HOME]) {
    assert.ok(fs.existsSync(dir), `expected directory to exist: ${dir}`)
  }

  // Legacy helper shape unchanged (used by existing callers/tests).
  assert.deepEqual(Object.keys(telaCacheEnv({ cacheDir: tela.cacheDir })).sort(), ['TELA_CACHE', 'TELA_SPILL_DIR'])
})

function fakeChildProcess() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.exitCode = null
  child.signalCode = null
  child.kill = () => {
    child.exitCode = 0
    child.emit('exit', 0, null)
    return true
  }
  return child
}

test('managed engine port conflict supports both error mode and pick-free fallback', async (t) => {
  const rootDir = await makeTempRoot(t)
  const fakeExe = path.join(rootDir, 'tela.exe')
  await fsp.writeFile(fakeExe, 'fake')
  const blocker = net.createServer()
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => blocker.close(resolve)))
  const occupiedPort = blocker.address().port

  const baseCfg = validateV2Config(
    baseRawConfig({ exe: fakeExe, port: occupiedPort, portFallback: 'error' }),
  )
  const strictEngine = new EngineManager({
    config: baseCfg,
    versionProbe: async () => 'sfumato tela 0.5.26',
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  })
  await assert.rejects(() => strictEngine.ensure(), (err) => {
    assert.equal(err.code, 'engine_port_in_use')
    assert.equal(err.details.port, occupiedPort)
    return true
  })
  assert.deepEqual(strictEngine.statusSnapshot().portConflict, { host: '127.0.0.1', port: occupiedPort })

  let spawnedArgs = null
  let seenUrl = ''
  const fallbackCfg = validateV2Config(
    baseRawConfig({ exe: fakeExe, port: occupiedPort, portFallback: 'pick-free' }),
  )
  const fallbackEngine = new EngineManager({
    config: fallbackCfg,
    versionProbe: async () => 'sfumato tela 0.5.26',
    spawnImpl: (exe, args) => {
      spawnedArgs = args
      return fakeChildProcess()
    },
    fetchImpl: async (url) => {
      seenUrl = String(url)
      return new Response(
        JSON.stringify({ ready: true, version: '0.5.26', abi_version: 5 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  })
  t.after(() => fallbackEngine.stop())
  await fallbackEngine.ensure()
  assert.notEqual(fallbackEngine.activePort, occupiedPort)
  assert.equal(fallbackEngine.portFallbackInfo.configuredPort, occupiedPort)
  assert.equal(fallbackEngine.portFallbackInfo.usedPort, fallbackEngine.activePort)
  assert.ok(spawnedArgs.includes(`127.0.0.1:${fallbackEngine.activePort}`))
  assert.ok(seenUrl.includes(`:${fallbackEngine.activePort}/`))
  const snap = fallbackEngine.statusSnapshot()
  assert.equal(snap.port, fallbackEngine.activePort)
  assert.ok(snap.bundledExe === undefined || typeof snap.bundledExe === 'string')
  assert.equal(bundledTelaExePath(rootDir), path.join(rootDir, 'engine', 'tela', 'bin', 'tela.exe'))
})

test('offline bundle build helpers select CUDA variant and official URLs', () => {
  assert.equal(parseCudaVersionFromSmi('NVIDIA-SMI 595.79 Driver Version: 595.79 CUDA Version: 13.2'), '13.2')
  assert.equal(parseCudaVersionFromSmi('no gpu'), null)
  assert.equal(chooseVariantForCuda('13.2'), 'cu134')
  assert.equal(chooseVariantForCuda('12.8'), 'cu128')
  assert.equal(chooseVariantForCuda(null), 'cu128')
  assert.equal(engineAssetName('cu134'), 'tela-windows-x86_64-cu134.zip')
  assert.equal(
    engineReleaseUrl('0.5.26', 'tela-windows-x86_64-cu134.zip'),
    'https://github.com/sfumato-ai/tela/releases/download/v0.5.26/tela-windows-x86_64-cu134.zip',
  )
})
