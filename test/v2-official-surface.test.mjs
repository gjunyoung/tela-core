import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { TelaCoreV2 } from '../src/v2/core.js'
import { validateV2Config } from '../src/v2/config.js'
import { FAKE_VIDEO_MP4, PNG_1X1, startFakeTela } from './helpers.mjs'

const noopLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}

const AUTH = { Authorization: 'Bearer core-token' }

test('v2 Core mirrors the complete official Tela serve surface', async (t) => {
  const fake = await startFakeTela({
    models: [
      {
        id: 'minimax-h3-ref2va.safetensors',
        object: 'model',
        family: 'minimax-h3',
        owned_by: 'tela',
        capabilities: { audio: true, image: false, video: true, spectral: true },
        upscaler: false,
      },
      {
        id: 'relayvsr.safetensors',
        object: 'model',
        family: 'relayvsr',
        owned_by: 'tela',
        capabilities: { audio: false, image: true, video: true, spectral: false },
        upscaler: true,
      },
    ],
    refmods: ['hero', 'style'],
    corsOrigin: 'http://workbench.test',
  })
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-official-'))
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
  const core = new TelaCoreV2({ config, logger: noopLogger })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    await fake.close().catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  })
  await core.start({ port: 0, host: '127.0.0.1' })

  const unauthorized = await fetch(`${core.url}/v1/models`)
  assert.equal(unauthorized.status, 401)
  const missing = await fetch(`${core.url}/v1/models/nope`, { headers: AUTH })
  assert.equal(missing.status, 404)
  assert.equal((await missing.json()).error.code, 'model_not_found')

  const models = await (await fetch(`${core.url}/v1/models`, { headers: AUTH })).json()
  assert.equal(models.object, 'list')
  assert.equal(models.data.length, 2)
  const upscaler = await (await fetch(`${core.url}/v1/models/relayvsr.safetensors`, { headers: AUTH })).json()
  assert.equal(upscaler.upscaler, true)
  const refmods = await (await fetch(`${core.url}/v1/refmods`, { headers: AUTH })).json()
  assert.deepEqual(refmods.data.map((item) => item.id), ['hero', 'style'])

  const livez = await (await fetch(`${core.url}/livez`)).json()
  assert.equal(livez.alive, true)
  const readyz = await (await fetch(`${core.url}/readyz`)).json()
  assert.equal(readyz.ready, true)
  const metrics = await (await fetch(`${core.url}/metrics`)).text()
  assert.match(metrics, /^tela_ready 1/m)

  const preflight = await fetch(`${core.url}/v1/images/generations`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://workbench.test',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://workbench.test')

  const unauthFree = await fetch(`${core.url}/free`, { method: 'POST' })
  assert.equal(unauthFree.status, 401)
  const free = await fetch(`${core.url}/free`, { method: 'POST', headers: AUTH })
  assert.equal(free.status, 200)

  const generated = await fetch(`${core.url}/v1/images/generations`, {
    method: 'POST',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'minimax-h3-image.safetensors',
      prompt: 'official image',
      response_format: 'url',
    }),
  })
  assert.equal(generated.status, 200)
  const generatedBody = await generated.json()
  assert.match(generatedBody.data[0].url, /^\/v1\/images\/img_test_\d+\/content$/)
  const imageContent = await fetch(`${core.url}${generatedBody.data[0].url}`, { headers: AUTH })
  assert.equal(imageContent.status, 200)
  assert.deepEqual(Buffer.from(await imageContent.arrayBuffer()), PNG_1X1)

  const created = await fetch(`${core.url}/v1/videos`, {
    method: 'POST',
    headers: {
      ...AUTH,
      'Content-Type': 'application/json',
      'X-Tela-Core-Use': 'video.text',
    },
    body: JSON.stringify({
      model: 'minimax-h3-ref2va.safetensors',
      prompt: 'official video',
      frames: 17,
      size: '512x512',
      preview: 'linear',
    }),
  })
  assert.equal(created.status, 202)
  const videoCapture = fake.captures.find(
    (item) => item.method === 'POST' && item.path === '/v1/videos',
  )
  assert.ok(videoCapture)
  assert.equal(videoCapture.headers['x-tela-core-use'], undefined)
  const video = await created.json()
  const videoId = video.id
  const listedVideos = await (await fetch(`${core.url}/v1/videos?limit=10`, { headers: AUTH })).json()
  assert.ok(listedVideos.data.some((item) => item.id === videoId))

  const progress = await (await fetch(`${core.url}/v1/videos/${videoId}`, { headers: AUTH })).json()
  assert.equal(progress.status, 'in_progress')
  assert.equal(progress.preview_available, true)
  const preview = await fetch(`${core.url}/v1/videos/${videoId}/preview`, { headers: AUTH })
  assert.equal(preview.status, 200)
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), PNG_1X1)
  const completed = await (await fetch(`${core.url}/v1/videos/${videoId}`, { headers: AUTH })).json()
  assert.equal(completed.status, 'completed')
  const content = await fetch(`${core.url}/v1/videos/${videoId}/content`, { headers: AUTH })
  assert.equal(content.status, 200)
  assert.deepEqual(Buffer.from(await content.arrayBuffer()), FAKE_VIDEO_MP4)

  const remix = await fetch(`${core.url}/v1/videos/${videoId}/remix`, {
    method: 'POST',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'official remix', seed: 42 }),
  })
  assert.equal(remix.status, 202)
  const remixed = await remix.json()
  assert.equal(remixed.remixed_from_video_id, videoId)

  const events = await fetch(`${core.url}/v1/videos/${remixed.id}/events`, { headers: AUTH })
  assert.equal(events.status, 200)
  assert.match(events.headers.get('content-type'), /^text\/event-stream/)
  const eventStream = await events.text()
  assert.match(eventStream, /event: progress/)
  assert.match(eventStream, /event: completed/)
  assert.match(eventStream, new RegExp(remixed.id))

  const deleted = await fetch(`${core.url}/v1/videos/${remixed.id}`, { method: 'DELETE', headers: AUTH })
  assert.equal(deleted.status, 200)
  const gone = await fetch(`${core.url}/v1/videos/${remixed.id}`, { headers: AUTH })
  assert.equal(gone.status, 404)

  const multipart = new FormData()
  multipart.append('prompt', 'multipart official video')
  multipart.append('frames', '17')
  const multipartCreated = await fetch(`${core.url}/v1/videos`, {
    method: 'POST',
    headers: AUTH,
    body: multipart,
  })
  assert.equal(multipartCreated.status, 202)
  const multipartCapture = fake.captures
    .filter((item) => item.path === '/v1/videos' && /multipart\/form-data/.test(item.headers['content-type'] || ''))
    .pop()
  assert.ok(multipartCapture)
  assert.match(multipartCapture.raw, /multipart official video/)
  assert.match(String(multipartCapture.headers['content-length']), /^\d+$/)
})
