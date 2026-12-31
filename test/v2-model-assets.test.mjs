import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { TelaCoreV2 } from '../src/v2/core.js'
import { validateV2Config } from '../src/v2/config.js'
import { scanModelAssets } from '../src/v2/model-assets.js'

const noopLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}

async function writeAsset(file) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, 'asset')
}

test('model asset scan lists installed model components', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-assets-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeAsset(path.join(root, 'diffusion_models', 'h3', 'h3-image.safetensors'))
  await writeAsset(path.join(root, 'diffusion_models', 'video.safetensors'))
  await writeAsset(path.join(root, 'checkpoints', 'alt', 'ckpt.safetensors'))
  await writeAsset(path.join(root, 'unet', 'unet-model.safetensors'))
  await writeFile(path.join(root, 'unet', 'weights.gguf'), 'not a gguf asset')
  await writeAsset(path.join(root, 'diffusion_models', 'seedvr2', 'seedvr2_7b_int8_convrot.safetensors'))
  await writeAsset(path.join(root, 'text_encoders', 'te.safetensors'))
  await writeAsset(path.join(root, 'loras', 'style', 'lora.safetensors'))
  await writeAsset(path.join(root, 'vae', 'vae.safetensors'))
  await writeAsset(path.join(root, 'upscale_models', 'relayvsr_x2_lightx2v_int8_convrot.safetensors'))
  await writeAsset(path.join(root, 'latent_upscale_models', 'taomate_upsampler.safetensors'))
  await writeFile(path.join(root, 'diffusion_models', 'notes.txt'), 'not an asset')

  const assets = await scanModelAssets(root)
  assert.equal(assets.modelsDir, root)
  assert.deepEqual(
    assets.models.map((item) => item.name),
    [
      'alt/ckpt.safetensors',
      'h3/h3-image.safetensors',
      'seedvr2/seedvr2_7b_int8_convrot.safetensors',
      'unet-model.safetensors',
      'video.safetensors',
    ],
  )
  assert.equal(
    assets.models.find((item) => item.name === 'h3/h3-image.safetensors')?.path,
    path.join(root, 'diffusion_models', 'h3', 'h3-image.safetensors'),
  )
  assert.deepEqual(assets.textEncoders.map((item) => item.name), ['te.safetensors'])
  assert.deepEqual(assets.loras.map((item) => item.name), ['style/lora.safetensors'])
  assert.deepEqual(assets.vaes.map((item) => item.name), ['vae.safetensors'])
  assert.deepEqual(assets.upscalers.map((item) => item.name), [
    'relayvsr_x2_lightx2v_int8_convrot.safetensors',
    'seedvr2/seedvr2_7b_int8_convrot.safetensors',
  ])
  assert.deepEqual(assets.latentUpscalers.map((item) => item.name), [
    'taomate_upsampler.safetensors',
  ])
})

test('Core serves scanned model assets over its protected API', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-assets-api-'))
  const dataDir = path.join(root, 'data')
  const modelsDir = path.join(root, 'models')
  await writeAsset(path.join(modelsDir, 'diffusion_models', 'h3-image.safetensors'))
  await writeAsset(path.join(modelsDir, 'text_encoders', 'te.safetensors'))
  const config = validateV2Config({
    schemaVersion: 2,
    server: { host: '127.0.0.1', port: 0, token: 'core-token' },
    tela: {
      mode: 'managed',
      exe: process.execPath,
      port: 8765,
      modelsDir,
    },
    core: { dataDir },
  })
  const core = new TelaCoreV2({ config, logger: noopLogger })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  })
  await core.start({ port: 0, host: '127.0.0.1' })

  const unauthorized = await fetch(`${core.url}/v1/core/model-assets`)
  assert.equal(unauthorized.status, 401)

  const response = await fetch(`${core.url}/v1/core/model-assets`, {
    headers: { Authorization: 'Bearer core-token' },
  })
  assert.equal(response.status, 200)
  const assets = await response.json()
  assert.deepEqual(assets.models.map((item) => item.name), ['h3-image.safetensors'])
  assert.deepEqual(assets.textEncoders.map((item) => item.name), ['te.safetensors'])
})
