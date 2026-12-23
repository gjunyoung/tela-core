import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { TelaCoreV2 } from '../src/v2/core.js'
import { validateV2Config } from '../src/v2/config.js'
import { extractLoraArgs, normalizeLoras, parseLoraSpec } from '../src/v2/loras.js'
import { ProfileStore } from '../src/v2/profiles.js'
import { runtimeFromProfile } from '../src/v2/runtime.js'
import { startFakeTela } from './helpers.mjs'

const noopLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}

const AUTH = { Authorization: 'Bearer core-token' }

test('LoRA specs convert to structured entries and startup flags are extracted', () => {
  assert.deepEqual(parseLoraSpec('C:\\models\\style.safetensors:0.7:branch'), {
    file: 'C:\\models\\style.safetensors',
    strength: '0.7',
    mode: 'branch',
  })
  const extracted = extractLoraArgs([
    '--checkpoint',
    'model.safetensors',
    '--lora',
    'style.safetensors:0.8:branch',
    '--lora=none',
    '--lora',
    'detail.safetensors',
    '--sampler',
    'euler',
  ])
  assert.deepEqual(extracted.args, ['--checkpoint', 'model.safetensors', '--sampler', 'euler'])
  assert.equal(extracted.hadLora, true)
  assert.deepEqual(extracted.loras, [{ file: 'detail.safetensors' }])
  assert.deepEqual(normalizeLoras([
    { file: 'a.safetensors' },
    { file: 'a.safetensors', strength: '0.5' },
    { file: 'b.safetensors', strength: 1, mode: 'ref' },
  ]), [
    { file: 'a.safetensors' },
    { file: 'b.safetensors', strength: '1', mode: 'ref' },
  ])
})

test('profile stores migrate startup LoRA flags into a separate loras field', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-loras-migrate-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(path.join(root, 'profiles.json'), JSON.stringify({
    schemaVersion: 3,
    profiles: [
      {
        id: 'image',
        name: 'Image',
        description: '',
        uses: ['image.generate'],
        startupArgs: [
          '--checkpoint',
          'image.safetensors',
          '--lora',
          'style.safetensors:0.8:fold',
        ],
        createdAt: '2026-12-21T18:00:00.000Z',
        updatedAt: '2026-12-21T18:00:00.000Z',
      },
    ],
    defaults: { 'image.generate': 'image' },
  }))
  const store = new ProfileStore({ dataDir: root, logger: noopLogger })
  await store.init()
  const profile = store.get('image')
  assert.deepEqual(profile.startupArgs, ['--checkpoint', 'image.safetensors'])
  assert.deepEqual(profile.loras, [
    { file: 'style.safetensors', strength: '0.8', mode: 'fold' },
  ])
})

test('profile LoRA entries do not change the managed runtime fingerprint', () => {
  const plain = runtimeFromProfile({
    id: 'image',
    name: 'Image',
    startupArgs: ['--checkpoint', 'image.safetensors'],
    loras: [],
  })
  const withLora = runtimeFromProfile({
    id: 'image',
    name: 'Image',
    startupArgs: ['--checkpoint', 'image.safetensors'],
    loras: [{ file: 'style.safetensors' }],
  })
  assert.equal(plain.key, withLora.key)
  assert.deepEqual(withLora.loras, [{ file: 'style.safetensors' }])
})

test('Core profile API stores and updates LoRAs independently', async (t) => {
  const fake = await startFakeTela({ apiKey: '' })
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-loras-api-'))
  t.after(async () => {
    await fake.close()
    await rm(root, { recursive: true, force: true })
  })
  const config = validateV2Config({
    schemaVersion: 2,
    server: { host: '127.0.0.1', port: 0, token: 'core-token' },
    tela: {
      mode: 'external',
      exe: process.execPath,
      baseUrl: fake.baseUrl,
      startupArgs: [],
    },
    core: { dataDir: root },
  })
  const core = new TelaCoreV2({ config, logger: noopLogger })
  await core.start({ port: 0, host: '127.0.0.1' })
  t.after(() => core.stop())

  const created = await fetch(`${core.url}/v1/core/profiles`, {
    method: 'POST',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'image',
      name: 'Image',
      uses: ['image.generate'],
      startupArgs: ['--checkpoint', 'image.safetensors', '--lora', 'old.safetensors'],
      loras: [{ file: 'new.safetensors', strength: '0.6', mode: 'branch' }],
    }),
  })
  assert.equal(created.status, 201)
  const createdPayload = await created.json()
  assert.deepEqual(createdPayload.profile.startupArgs, ['--checkpoint', 'image.safetensors'])
  assert.deepEqual(createdPayload.profile.loras, [
    { file: 'new.safetensors', strength: '0.6', mode: 'branch' },
  ])

  const updated = await fetch(`${core.url}/v1/core/profiles/image/loras`, {
    method: 'PUT',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ loras: [{ file: 'replacement.safetensors' }] }),
  })
  assert.equal(updated.status, 200)
  assert.deepEqual((await updated.json()).loras, [{ file: 'replacement.safetensors' }])

  const read = await (
    await fetch(`${core.url}/v1/core/profiles/image`, { headers: AUTH })
  ).json()
  assert.deepEqual(read.profile.loras, [{ file: 'replacement.safetensors' }])
})
