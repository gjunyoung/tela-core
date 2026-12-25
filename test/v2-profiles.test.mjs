import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { TelaCoreV2 } from '../src/v2/core.js'
import { validateV2Config } from '../src/v2/config.js'
import { ProfileStore, PROFILE_USES } from '../src/v2/profiles.js'
import { startFakeTela } from './helpers.mjs'

const noopLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}

const AUTH = { Authorization: 'Bearer core-token' }

test('v2 profiles start empty, persist edits and validate defaults', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-profiles-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new ProfileStore({
    dataDir: root,
    logger: noopLogger,
  })
  await store.init()
  assert.deepEqual(store.list(), { profiles: [], defaults: {} })

  const created = await store.create({
    id: 'image-alt',
    name: 'Image alternative',
    uses: ['image.generate', 'image.edit'],
    startupArgs: ['--checkpoint', 'alt.safetensors', '--image-vae', 'alt-vae.safetensors'],
  })
  assert.equal(created.id, 'image-alt')
  await store.setDefaults({ 'image.generate': 'image-alt', 'image.edit': 'image-alt' })
  assert.deepEqual(store.getDefaults(), { 'image.generate': 'image-alt', 'image.edit': 'image-alt' })
  assert.deepEqual(store.resolveForCapability('image.generate').startupArgs, ['--checkpoint', 'alt.safetensors', '--image-vae', 'alt-vae.safetensors'])

  await store.update('image-alt', {
    name: 'Image alternative v2',
    startupArgs: ['--checkpoint', 'alt2.safetensors'],
  })
  await assert.rejects(
    store.create({
      id: 'bad',
      uses: ['image.generate'],
      startupArgs: ['--listen', '0.0.0.0:9999'],
    }),
    /Core-managed flag/,
  )
  await assert.rejects(
    store.create({ id: 'untagged', startupArgs: [] }),
    /at least one use/,
  )
  await assert.rejects(
    store.setDefaults({ 'not.a.capability': 'image-alt' }),
    /Unknown profile use/,
  )
  await assert.rejects(
    store.setDefaults({ 'image.generate': 'missing-profile' }),
    /unknown profile/,
  )
  await assert.rejects(
    store.setDefaults({ 'video.keyframe': 'image-alt' }),
    /does not declare use/,
  )
  await assert.rejects(
    store.update('image-alt', { uses: ['image.generate'] }),
    /still the default/,
  )
  await assert.rejects(store.delete('image-alt'), /still the default/)

  const reloaded = new ProfileStore({ dataDir: root, logger: noopLogger })
  await reloaded.init()
  assert.equal(reloaded.get('image-alt').name, 'Image alternative v2')
  assert.equal(reloaded.getDefaults()['image.edit'], 'image-alt')
  await reloaded.setDefaults({})
  await reloaded.delete('image-alt')
  assert.deepEqual(reloaded.list(), { profiles: [], defaults: {} })
})

test('v2 Core profile API manages profiles and defaults with Core auth', async (t) => {
  const fake = await startFakeTela()
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-profiles-api-'))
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
      apiKey: 'tela-secret',
      startupArgs: ['--checkpoint', 'seed.safetensors'],
    },
    core: { dataDir: root },
  })
  const core = new TelaCoreV2({ config, logger: noopLogger })
  await core.start({ port: 0, host: '127.0.0.1' })
  t.after(() => core.stop())

  const unauthorized = await fetch(`${core.url}/v1/core/profiles`)
  assert.equal(unauthorized.status, 401)

  const capabilities = await (await fetch(`${core.url}/v1/core/capabilities`, { headers: AUTH })).json()
  assert.equal(capabilities.capabilities.some((item) => item.id === 'video.keyframe'), true)

  const initial = await (await fetch(`${core.url}/v1/core/profiles`, { headers: AUTH })).json()
  assert.deepEqual(initial, { profiles: [], defaults: {} })

  const createResponse = await fetch(`${core.url}/v1/core/profiles`, {
    method: 'POST',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'h3-image',
      name: 'H3 Image',
      uses: ['image.generate', 'image.edit'],
      startupArgs: ['--checkpoint', 'h3-image.safetensors', '--text-encoder', 'h3-te.safetensors', '--image-vae', 'h3-vae.safetensors'],
    }),
  })
  assert.equal(createResponse.status, 201)
  const created = await createResponse.json()
  assert.equal(created.profile.id, 'h3-image')

  const defaultsResponse = await fetch(`${core.url}/v1/core/defaults`, {
    method: 'PUT',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ defaults: { 'image.generate': 'h3-image', 'image.edit': 'h3-image' } }),
  })
  assert.equal(defaultsResponse.status, 200)
  assert.deepEqual((await defaultsResponse.json()).defaults, {
    'image.generate': 'h3-image',
    'image.edit': 'h3-image',
  })

  const updateResponse = await fetch(`${core.url}/v1/core/profiles/h3-image`, {
    method: 'PUT',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'H3 Image Edited', startupArgs: ['--checkpoint', 'h3-v2.safetensors'] }),
  })
  assert.equal(updateResponse.status, 200)
  assert.equal((await updateResponse.json()).profile.name, 'H3 Image Edited')

  const inUse = await fetch(`${core.url}/v1/core/profiles/h3-image`, { method: 'DELETE', headers: AUTH })
  assert.equal(inUse.status, 409)
  assert.equal((await inUse.json()).error.code, 'profile_in_use')

  const second = await (await fetch(`${core.url}/v1/core/profiles`, {
    method: 'POST',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'unused',
      uses: ['video.text'],
      startupArgs: ['--checkpoint', 'unused.safetensors'],
    }),
  })).json()
  assert.equal(second.profile.id, 'unused')
  const deleted = await fetch(`${core.url}/v1/core/profiles/unused`, { method: 'DELETE', headers: AUTH })
  assert.equal(deleted.status, 200)
  assert.equal((await deleted.json()).deleted.id, 'unused')

  // Partial update merges by default instead of wiping other uses.
  const partial = await (await fetch(`${core.url}/v1/core/defaults`, {
    method: 'PUT',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ defaults: { 'image.generate': 'h3-image' } }),
  })).json()
  assert.deepEqual(partial.defaults, { 'image.generate': 'h3-image', 'image.edit': 'h3-image' })
  // Explicit null clears only that use.
  const nulled = await (await fetch(`${core.url}/v1/core/defaults`, {
    method: 'PUT',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ defaults: { 'image.edit': null } }),
  })).json()
  assert.deepEqual(nulled.defaults, { 'image.generate': 'h3-image' })
  // Restore second binding so delete remains protected until full replace clears all.
  await fetch(`${core.url}/v1/core/defaults`, {
    method: 'PUT',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ defaults: { 'image.edit': 'h3-image' } }),
  })

  const status = await (await fetch(`${core.url}/v1/core/status`, { headers: AUTH })).json()
  assert.equal(status.profiles.count, 1)
  assert.equal(status.profiles.defaults['image.generate'], 'h3-image')

  const cleared = await fetch(`${core.url}/v1/core/defaults`, {
    method: 'PUT',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ defaults: {}, replace: true }),
  })
  assert.equal(cleared.status, 200)
  const deleteLast = await fetch(`${core.url}/v1/core/profiles/h3-image`, {
    method: 'DELETE',
    headers: AUTH,
  })
  assert.equal(deleteLast.status, 200)
  const emptied = await (await fetch(`${core.url}/v1/core/profiles`, { headers: AUTH })).json()
  assert.deepEqual(emptied, { profiles: [], defaults: {} })
})

test('v2 profile store ignores legacy unknown capability defaults', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-profiles-legacy-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(path.join(root, 'profiles.json'), JSON.stringify({
    schemaVersion: 1,
    profiles: [
      { id: 'default', name: 'Default', startupArgs: [] },
    ],
    defaults: {
      'image.generate': 'default',
      'refmod': 'default',
    },
  }), 'utf8')
  const store = new ProfileStore({ dataDir: root, logger: noopLogger })
  await store.init()
  assert.deepEqual(store.getDefaults(), { 'image.generate': 'default' })
  assert.deepEqual(store.list().profiles[0].uses, ['image.generate'])
  assert.equal(store.resolveForCapability('image.generate').id, 'default')
})

test('v2 profile store removes an untouched auto-generated default profile', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-profiles-seed-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const seededAt = '2026-12-21T17:21:02.047Z'
  await writeFile(path.join(root, 'profiles.json'), JSON.stringify({
    schemaVersion: 2,
    profiles: [
      {
        id: 'default',
        name: '默认模型配置',
        description: '',
        uses: PROFILE_USES.map((use) => use.id),
        startupArgs: [],
        createdAt: seededAt,
        updatedAt: seededAt,
      },
      {
        id: 'image',
        name: 'Image stack',
        description: '',
        uses: ['image.generate'],
        startupArgs: ['--checkpoint', 'image.safetensors'],
        loras: [],
        createdAt: '2026-12-21T18:00:00.000Z',
        updatedAt: '2026-12-21T18:00:00.000Z',
      },
    ],
    defaults: {
      'image.generate': 'image',
      'video.keyframe': 'default',
    },
  }), 'utf8')
  const store = new ProfileStore({ dataDir: root, logger: noopLogger })
  await store.init()
  assert.deepEqual(store.list(), {
    profiles: [
      {
        id: 'image',
        name: 'Image stack',
        description: '',
        uses: ['image.generate'],
        startupArgs: ['--checkpoint', 'image.safetensors'],
        loras: [],
        createdAt: '2026-12-21T18:00:00.000Z',
        updatedAt: '2026-12-21T18:00:00.000Z',
      },
    ],
    defaults: { 'image.generate': 'image' },
  })
  const persisted = JSON.parse(await readFile(path.join(root, 'profiles.json'), 'utf8'))
  assert.equal(persisted.schemaVersion, 4)
  assert.deepEqual(persisted.profiles.map((profile) => profile.id), ['image'])
})
