import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { EngineManager } from '../src/v2/engine.js'
import { validateV2Config } from '../src/v2/config.js'
import { resolveModelFileReferences } from '../src/v2/model-assets.js'
import { findMediaTool } from '../src/v2/media-tools.js'
import { telaChildEnv } from '../src/v2/tela-cache.js'

const noopLogger = { debug() {}, info() {}, warn() {}, error() {} }

function managedConfig(modelsDir = 'D:\\Models') {
  return validateV2Config({
    schemaVersion: 2,
    server: { token: 'token' },
    tela: { mode: 'managed', exe: 'D:\\Tela\\bin\\tela.exe', modelsDir, healthTimeoutMs: 200 },
    core: { dataDir: 'D:\\CoreData' },
  })
}

test('managed engine default health policy requires 3 strikes 1.8s apart', () => {
  const engine = new EngineManager({ config: managedConfig(), logger: noopLogger })
  assert.equal(engine.healthProbeRetries, 3)
  assert.equal(engine.healthRetryDelayMs, 1800)
})

test('managed ensure() tolerates two consecutive health failures without restarting engine', async () => {
  const engine = new EngineManager({
    config: managedConfig(),
    logger: noopLogger,
    healthRetryDelayMs: 5,
  })
  let healthCalls = 0
  let stopCalls = 0
  let startCalls = 0
  const healthyPayload = { ok: true, status: 'ok', version: '0.5.26', abi_version: 5, ready: true }
  const fakeClient = {
    health: async () => {
      healthCalls += 1
      if (healthCalls <= 2) throw new Error('HTTP timeout under CUDA graph load')
      return healthyPayload
    },
  }
  engine.child = { exitCode: null, signalCode: null }
  engine.client = fakeClient
  engine.activeRuntime = engine.defaultRuntime
  engine.status = 'ready'
  engine._stopChild = async () => { stopCalls += 1 }
  engine._startManaged = async () => { startCalls += 1; throw new Error('should not restart') }

  const client = await engine.ensure()
  assert.equal(client, fakeClient)
  assert.equal(healthCalls, 3)
  assert.equal(stopCalls, 0)
  assert.equal(startCalls, 0)
  assert.equal(engine.status, 'ready')
})

test('managed ensure() restarts only after all 3 health probes fail', async () => {
  const engine = new EngineManager({
    config: managedConfig(),
    logger: noopLogger,
    healthRetryDelayMs: 5,
  })
  let healthCalls = 0
  let stopCalls = 0
  let startCalls = 0
  const fakeClient = {
    health: async () => {
      healthCalls += 1
      throw new Error('engine unreachable')
    },
  }
  engine.child = { exitCode: null, signalCode: null }
  engine.client = fakeClient
  engine.activeRuntime = engine.defaultRuntime
  engine._stopChild = async () => {
    stopCalls += 1
    engine.child = null
    engine.activeRuntime = null
  }
  engine._startManaged = async () => {
    startCalls += 1
    engine.child = { exitCode: null, signalCode: null }
    engine.client = fakeClient
    engine.activeRuntime = engine.defaultRuntime
    return { client: fakeClient }
  }

  const client = await engine.ensure()
  assert.equal(client, fakeClient)
  assert.equal(healthCalls, 3)
  assert.equal(stopCalls, 1)
  assert.equal(startCalls, 1)
})

test('resolveModelFileReferences resolves bare filenames inside nested model folders', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-models-resolve-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const writeAsset = async (rel) => {
    const full = path.join(root, ...rel.split('/'))
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(full, 'x')
    return full.replace(/\\/g, '/')
  }
  const ckpt = await writeAsset('diffusion_models/minimax_pic/model-nvfp4.safetensors')
  const te = await writeAsset('text_encoders/qwen3vl_8b_TE/te-int8.safetensors')
  const vae = await writeAsset('vae/flux2/flux-vae.safetensors')
  const lora = await writeAsset('loras/pack/my-lora.safetensors')

  const out = resolveModelFileReferences([
    '--preset', 'ideogram4.6',
    '--checkpoint', 'model-nvfp4.safetensors',
    '--text-encoder=te-int8.safetensors',
    '--image-vae', 'flux-vae.safetensors',
    '--lora', 'my-lora.safetensors:0.8',
    '--upscaler', 'relayvsr:x2',
    '--checkpoint', 'D:/existing/path/keep.safetensors',
    '--checkpoint', 'missing-not-on-disk.safetensors',
  ], root)

  assert.deepEqual(out, [
    '--preset', 'ideogram4.6',
    '--checkpoint', ckpt,
    `--text-encoder=${te}`,
    '--image-vae', vae,
    '--lora', `${lora}:0.8`,
    '--upscaler', 'relayvsr:x2',
    '--checkpoint', 'D:/existing/path/keep.safetensors',
    '--checkpoint', 'missing-not-on-disk.safetensors',
  ])
})

test('findMediaTool and telaChildEnv pick up ffmpeg/ffprobe beside tela.exe without PATH', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-media-env-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const binDir = path.join(root, 'engine', 'tela', 'bin')
  await mkdir(binDir, { recursive: true })
  const telaExe = path.join(binDir, 'tela.exe')
  const ffmpegExe = path.join(binDir, 'ffmpeg.exe')
  const ffprobeExe = path.join(binDir, 'ffprobe.exe')
  await writeFile(telaExe, 'stub')
  await writeFile(ffmpegExe, 'stub')
  await writeFile(ffprobeExe, 'stub')
  const cleanEnv = { PATH: '' }

  assert.equal(findMediaTool('ffmpeg', telaExe, cleanEnv), ffmpegExe)
  assert.equal(findMediaTool('ffprobe', telaExe, cleanEnv), ffprobeExe)

  const childEnv = telaChildEnv({ exe: telaExe, cacheDir: path.join(root, 'cache') })
  assert.equal(childEnv.TELA_FFMPEG, ffmpegExe)
  assert.equal(childEnv.TELA_FFPROBE, ffprobeExe)
})

test('telaChildEnv falls back to package-bundled ffmpeg when external tela has none nearby', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-pkg-fallback-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const pkgBin = path.join(root, 'engine', 'tela', 'bin')
  await mkdir(pkgBin, { recursive: true })
  await writeFile(path.join(pkgBin, 'ffmpeg.exe'), 'stub')
  await writeFile(path.join(pkgBin, 'ffprobe.exe'), 'stub')
  const prevRoot = process.env.TELA_CORE_ROOT_DIR
  const prevFfmpeg = process.env.TELA_FFMPEG
  const prevFfprobe = process.env.TELA_FFPROBE
  t.after(() => {
    if (prevRoot === undefined) delete process.env.TELA_CORE_ROOT_DIR
    else process.env.TELA_CORE_ROOT_DIR = prevRoot
    if (prevFfmpeg === undefined) delete process.env.TELA_FFMPEG
    else process.env.TELA_FFMPEG = prevFfmpeg
    if (prevFfprobe === undefined) delete process.env.TELA_FFPROBE
    else process.env.TELA_FFPROBE = prevFfprobe
  })
  process.env.TELA_CORE_ROOT_DIR = root
  delete process.env.TELA_FFMPEG
  delete process.env.TELA_FFPROBE

  const externalBin = path.join(root, 'external-tela', 'bin')
  await mkdir(externalBin, { recursive: true })
  const childEnv = telaChildEnv({ exe: path.join(externalBin, 'tela.exe'), cacheDir: path.join(root, 'cache') })
  assert.equal(childEnv.TELA_FFMPEG, path.join(pkgBin, 'ffmpeg.exe'))
  assert.equal(childEnv.TELA_FFPROBE, path.join(pkgBin, 'ffprobe.exe'))
})
