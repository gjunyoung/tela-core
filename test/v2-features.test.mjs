import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { TelaCoreV2 } from '../src/v2/core.js'
import { validateV2Config } from '../src/v2/config.js'
import { FeatureStore } from '../src/v2/features.js'
import { startFakeTela } from './helpers.mjs'

const noopLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}
const AUTH = { Authorization: 'Bearer core-token' }

test('v2 feature store persists flags and gates capabilities', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-features-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new FeatureStore({ dataDir: root, logger: noopLogger })
  await store.init()
  assert.equal(store.allowsUse('video.remix'), true)
  await store.update({ videoRemix: false })
  assert.equal(store.allowsUse('video.remix'), false)
  assert.equal(store.allowsUse('video.text'), true)
  assert.equal(store.allowsUse('image.generate'), true)
  const reloaded = new FeatureStore({ dataDir: root, logger: noopLogger })
  await reloaded.init()
  assert.equal(reloaded.all().videoRemix, false)
  await assert.rejects(() => store.update({ unknown: true }), (error) => error.code === 'invalid_features')
  await assert.rejects(() => store.update({ render: 'on' }), (error) => error.code === 'invalid_features')
})

test('v2 feature switches gate API requests and capabilities', async (t) => {
  const fake = await startFakeTela()
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-features-api-'))
  const config = validateV2Config({
    schemaVersion: 2,
    server: { host: '127.0.0.1', port: 0, token: 'core-token' },
    tela: {
      mode: 'external',
      baseUrl: fake.baseUrl,
      apiKey: 'tela-secret',
    },
    core: { dataDir: root },
  })
  const core = new TelaCoreV2({ config, logger: noopLogger })
  await core.start({ port: 0, host: '127.0.0.1' })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    await fake.close()
    await rm(root, { recursive: true, force: true })
  })

  async function api(pathname, { method = 'GET', body, headers = {} } = {}) {
    return fetch(`${core.url}${pathname}`, {
      method,
      headers: {
        ...AUTH,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  }

  const initial = await api('/v1/core/features')
  assert.equal(initial.status, 200)
  assert.equal((await initial.json()).features.videoRemix, true)

  const capabilities = await api('/v1/core/capabilities')
  assert.ok((await capabilities.json()).capabilities.some((item) => item.id === 'video.remix'))

  const disabledVideo = await api('/v1/core/features', {
    method: 'PUT',
    body: {
      features: {
        videoText: false,
        videoKeyframe: false,
        videoReference: false,
        videoRemake: false,
        videoRemix: false,
        videoUpscale: false,
      },
    },
  })
  assert.equal(disabledVideo.status, 200)
  assert.equal((await disabledVideo.json()).features.videoText, false)

  const filtered = await api('/v1/core/capabilities')
  const filteredIds = (await filtered.json()).capabilities.map((item) => item.id)
  assert.ok(filteredIds.includes('image.generate'))
  assert.ok(!filteredIds.some((id) => id.startsWith('video.')))

  const blockedVideo = await api('/v1/videos', {
    method: 'POST',
    headers: { 'X-Tela-Core-Use': 'video.text' },
    body: { prompt: 'cat' },
  })
  assert.equal(blockedVideo.status, 403)
  assert.equal((await blockedVideo.json()).error.code, 'feature_disabled')

  const blockedJobs = await api('/v1/videos')
  assert.equal(blockedJobs.status, 403)
  assert.equal((await blockedJobs.json()).error.code, 'feature_disabled')

  const remixOff = await api('/v1/core/features', {
    method: 'PUT',
    body: {
      features: {
        videoText: true,
        videoKeyframe: true,
        videoReference: true,
        videoRemake: true,
        videoRemix: false,
      },
    },
  })
  assert.equal(remixOff.status, 200)
  const blockedRemix = await api('/v1/videos/video_123/remix', {
    method: 'POST',
    body: { prompt: 'same scene at night' },
  })
  assert.equal(blockedRemix.status, 403)
  const blockedRemixPayload = await blockedRemix.json()
  assert.equal(blockedRemixPayload.error.code, 'feature_disabled')
  assert.match(blockedRemixPayload.error.message, /video\.remix/)

  await api('/v1/core/features', {
    method: 'PUT',
    body: { features: { imageGenerate: false, imageEdit: false } },
  })
  const blockedImage = await api('/v1/images/generations', {
    method: 'POST',
    body: { prompt: 'cat' },
  })
  assert.equal(blockedImage.status, 403)
  assert.equal((await blockedImage.json()).error.code, 'feature_disabled')

  await api('/v1/core/features', {
    method: 'PUT',
    body: { features: { render: false } },
  })
  const blockedRender = await api('/v1/tasks', {
    method: 'POST',
    body: { command: 'render', args: [] },
  })
  assert.equal(blockedRender.status, 403)
  assert.equal((await blockedRender.json()).error.code, 'feature_disabled')

  // video.upscale tasks are gated by videoUpscale, independent of render.
  await api('/v1/core/features', {
    method: 'PUT',
    body: { features: { videoUpscale: true } },
  })
  const upscaleTask = await api('/v1/tasks', {
    method: 'POST',
    body: { command: 'render', use: 'video.upscale', args: ['-i', 'a.mp4'] },
  })
  assert.equal(upscaleTask.status, 409) // video.upscale default profile not configured yet
  assert.equal((await upscaleTask.json()).error.code, 'profile_not_configured')

  const createdUpscaleProfile = await api('/v1/core/profiles', {
    method: 'POST',
    body: {
      id: 'upscale-only',
      uses: ['video.upscale'],
      startupArgs: ['--upscaler', 'relayvsr'],
    },
  })
  assert.equal(createdUpscaleProfile.status, 201)
  await api('/v1/core/defaults', {
    method: 'PUT',
    body: { defaults: { 'video.upscale': 'upscale-only' } },
  })
  const allowedUpscale = await api('/v1/tasks', {
    method: 'POST',
    body: { command: 'render', use: 'video.upscale', args: ['-i', 'a.mp4'] },
  })
  assert.equal(allowedUpscale.status, 202)

  await api('/v1/core/features', {
    method: 'PUT',
    body: { features: { videoUpscale: false, render: true } },
  })
  const blockedUpscale = await api('/v1/tasks', {
    method: 'POST',
    body: { command: 'render', use: 'video.upscale', args: ['-i', 'a.mp4'] },
  })
  assert.equal(blockedUpscale.status, 403)
  assert.equal((await blockedUpscale.json()).error.code, 'feature_disabled')
  await api('/v1/core/features', {
    method: 'PUT',
    body: { features: { videoUpscale: true, render: true } },
  })

  const invalid = await api('/v1/core/features', {
    method: 'PUT',
    body: { features: { render: 'no' } },
  })
  assert.equal(invalid.status, 400)
  assert.equal((await invalid.json()).error.code, 'invalid_features')
})
