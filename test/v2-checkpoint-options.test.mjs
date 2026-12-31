import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn as nodeSpawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  applyRequestCheckpoint,
  hotSwappableCheckpointName,
  isCheckpointModelRequest,
  splitHotSwappableCheckpoint,
} from '../src/v2/checkpoint-options.js'
import { createRuntimeSpec, runtimeFromProfile } from '../src/v2/runtime.js'
import { TelaCoreV2 } from '../src/v2/core.js'
import { validateV2Config } from '../src/v2/config.js'

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-tela-engine.mjs')
const noopLogger = { debug() {}, info() {}, warn() {}, error() {} }
const AUTH = { Authorization: 'Bearer core-token' }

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

async function makeModelsTree() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-hot-ckpt-'))
  const modelsDir = path.join(root, 'models')
  await mkdir(path.join(modelsDir, 'diffusion_models', 'nested'), { recursive: true })
  await mkdir(path.join(modelsDir, 'checkpoints'), { recursive: true })
  await mkdir(path.join(modelsDir, 'unet'), { recursive: true })
  for (const rel of [
    'diffusion_models/a.safetensors',
    'diffusion_models/b.safetensors',
    'diffusion_models/中文 模型.safetensors',
    'diffusion_models/nested/d.safetensors',
    'checkpoints/c.safetensors',
    'unet/u.safetensors',
  ]) {
    await writeFile(path.join(modelsDir, rel), 'fake weights header placeholder')
  }
  return { root, modelsDir }
}

async function removeTree(root) {
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
}

test('hotSwappableCheckpointName accepts only top-level diffusion_models bare files', async (t) => {
  const { root, modelsDir } = await makeModelsTree()
  t.after(() => removeTree(root))
  assert.equal(hotSwappableCheckpointName('a.safetensors', modelsDir), 'a.safetensors')
  assert.equal(hotSwappableCheckpointName('diffusion_models/b.safetensors', modelsDir), 'b.safetensors')
  assert.equal(
    hotSwappableCheckpointName(path.join(modelsDir, 'diffusion_models', '中文 模型.safetensors'), modelsDir),
    '中文 模型.safetensors',
  )
  assert.equal(hotSwappableCheckpointName('checkpoints/c.safetensors', modelsDir), null)
  assert.equal(hotSwappableCheckpointName('unet/u.safetensors', modelsDir), null)
  assert.equal(hotSwappableCheckpointName('nested/d.safetensors', modelsDir), null)
  assert.equal(hotSwappableCheckpointName('diffusion_models/nested/d.safetensors', modelsDir), null)
  assert.equal(hotSwappableCheckpointName('missing.safetensors', modelsDir), null)
  assert.equal(hotSwappableCheckpointName('https://example.com/a.safetensors', modelsDir), null)
  assert.equal(hotSwappableCheckpointName('../a.safetensors', modelsDir), null)
  assert.equal(hotSwappableCheckpointName('a.safetensors', ''), null)
})

test('splitHotSwappableCheckpoint separates eligible checkpoint and keeps others in startupArgs', async (t) => {
  const { root, modelsDir } = await makeModelsTree()
  t.after(() => removeTree(root))
  const ok = splitHotSwappableCheckpoint(
    ['--quant', 'dit=int8', '--checkpoint=a.safetensors', '--steps', '8'],
    modelsDir,
  )
  assert.deepEqual(ok, {
    startupArgs: ['--quant', 'dit=int8', '--steps', '8'],
    checkpoint: 'a.safetensors',
  })

  const alias = splitHotSwappableCheckpoint(['--model', 'b.safetensors'], modelsDir)
  assert.deepEqual(alias, { startupArgs: [], checkpoint: 'b.safetensors' })

  const fallbackArgs = ['--checkpoint', 'checkpoints/c.safetensors', '--quant', 'dit=int8']
  const fallback = splitHotSwappableCheckpoint(fallbackArgs, modelsDir)
  assert.deepEqual(fallback, { startupArgs: fallbackArgs, checkpoint: null })
})

test('createRuntimeSpec fingerprint ignores hot-swappable checkpoint but not startup-level flags', async (t) => {
  const { root, modelsDir } = await makeModelsTree()
  t.after(() => removeTree(root))
  const pA = { id: 'pa', name: 'A', startupArgs: ['--checkpoint', 'a.safetensors'] }
  const pB = { id: 'pb', name: 'B', startupArgs: ['--checkpoint', 'b.safetensors'] }
  const ra = runtimeFromProfile(pA, { modelsDir })
  const rb = runtimeFromProfile(pB, { modelsDir })
  assert.equal(ra.checkpoint, 'a.safetensors')
  assert.equal(rb.checkpoint, 'b.safetensors')
  assert.deepEqual(ra.startupArgs, [])
  assert.equal(ra.key, rb.key, 'only checkpoint differs -> same process fingerprint')

  // Idempotent re-wrapping of an already-built runtime spec (engine._desiredRuntime path).
  const rewrapped = createRuntimeSpec({ ...ra, modelsDir })
  assert.equal(rewrapped.key, ra.key)
  assert.equal(rewrapped.checkpoint, 'a.safetensors')

  const quantA = createRuntimeSpec({ startupArgs: ['--checkpoint', 'a.safetensors', '--quant', 'dit=int8'], modelsDir })
  const quantB = createRuntimeSpec({ startupArgs: ['--checkpoint', 'a.safetensors', '--quant', 'dit=w4a8'], modelsDir })
  assert.notEqual(quantA.key, quantB.key, 'quant is HTTP-denied and must change fingerprint')

  const teA = createRuntimeSpec({ startupArgs: ['--checkpoint', 'a.safetensors', '--text-encoder', 'x.safetensors'], modelsDir })
  const teB = createRuntimeSpec({ startupArgs: ['--checkpoint', 'a.safetensors', '--text-encoder', 'y.safetensors'], modelsDir })
  assert.notEqual(teA.key, teB.key, 'text-encoder must still change fingerprint')

  const c1 = createRuntimeSpec({ startupArgs: ['--checkpoint', 'checkpoints/c.safetensors'], modelsDir })
  const a1 = runtimeFromProfile(pA, { modelsDir })
  assert.notEqual(c1.key, a1.key, 'fallback checkpoint stays in startup fingerprint')

  const noCkpt = createRuntimeSpec({ startupArgs: [], modelsDir })
  assert.notEqual(noCkpt.key, ra.key, 'explicit checkpoint runtime differs from no-checkpoint default')
})

test('applyRequestCheckpoint injects model on fresh generation only and respects caller model', () => {
  assert.equal(isCheckpointModelRequest('POST', '/v1/images/generations'), true)
  assert.equal(isCheckpointModelRequest('POST', '/v1/images/edits'), true)
  assert.equal(isCheckpointModelRequest('POST', '/v1/videos'), true)
  assert.equal(isCheckpointModelRequest('POST', '/v1/videos/v1/remix'), false)
  assert.equal(isCheckpointModelRequest('GET', '/v1/videos'), false)

  const injected = JSON.parse(applyRequestCheckpoint({
    method: 'POST',
    pathname: '/v1/images/generations',
    contentType: 'application/json',
    body: Buffer.from('{"prompt":"hi"}'),
    checkpoint: 'a.safetensors',
  }).toString('utf8'))
  assert.equal(injected.model, 'a.safetensors')
  assert.equal(injected.prompt, 'hi')

  const explicit = applyRequestCheckpoint({
    method: 'POST',
    pathname: '/v1/images/generations',
    contentType: 'application/json',
    body: Buffer.from('{"prompt":"hi","model":"mine.safetensors"}'),
    checkpoint: 'a.safetensors',
  }).toString('utf8')
  assert.equal(JSON.parse(explicit).model, 'mine.safetensors')

  const remix = applyRequestCheckpoint({
    method: 'POST',
    pathname: '/v1/videos/vid_1/remix',
    contentType: 'application/json',
    body: Buffer.from('{"prompt":"again"}'),
    checkpoint: 'a.safetensors',
  })
  assert.equal(remix.toString('utf8'), '{"prompt":"again"}')

  const boundary = '----TestBoundary123'
  const multipart = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="prompt"\r\n\r\nhello\r\n` +
    `--${boundary}--\r\n`,
  )
  const mpOut = applyRequestCheckpoint({
    method: 'POST',
    pathname: '/v1/videos',
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: multipart,
    checkpoint: 'b.safetensors',
  }).toString('utf8')
  assert.match(mpOut, /name="model"\r\n\r\nb\.safetensors\r\n/)
  assert.ok(mpOut.endsWith(`--${boundary}--\r\n`))

  const existingMp = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\ncaller.safetensors\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="prompt"\r\n\r\nhello\r\n` +
    `--${boundary}--\r\n`,
  )
  const existingOut = applyRequestCheckpoint({
    method: 'POST',
    pathname: '/v1/videos',
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: existingMp,
    checkpoint: 'b.safetensors',
  }).toString('utf8')
  assert.equal(existingOut, existingMp.toString('utf8'), 'multipart caller model is not duplicated or replaced')
})

test('switching diffusion_models checkpoints reuses serve PID; quant/text-encoder changes and non-standard folders restart it', async (t) => {
  const { root, modelsDir } = await makeModelsTree()
  const enginePort = await freePort()
  const captureFile = path.join(root, 'engine-captures.jsonl')
  process.env.FAKE_TELA_CAPTURE_FILE = captureFile

  const config = validateV2Config({
    schemaVersion: 2,
    server: { host: '127.0.0.1', port: 0, token: 'core-token' },
    tela: {
      mode: 'managed',
      exe: process.execPath,
      modelsDir,
      host: '127.0.0.1',
      port: enginePort,
      startFree: true,
      startupArgs: [],
      startTimeoutMs: 10000,
    },
    core: { dataDir: path.join(root, 'core-data') },
  })
  const launches = []
  const children = []
  const spawnImpl = (exe, args, options) => {
    if (args[0] !== 'serve') {
      const quick = nodeSpawn(process.execPath, ['-e', 'process.exit(0)'], options)
      children.push(quick)
      return quick
    }
    const launch = { args: [...args], pid: null }
    launches.push(launch)
    const child = nodeSpawn(exe, [fixture, ...args], options)
    child.once('spawn', () => { launch.pid = child.pid })
    children.push(child)
    return child
  }
  const core = new TelaCoreV2({
    config,
    logger: noopLogger,
    spawnImpl,
    versionProbe: async () => 'sfumato tela 0.5.26 (abi v5)',
  })
  await core.start({ port: 0, host: '127.0.0.1' })
  t.after(async () => {
    delete process.env.FAKE_TELA_CAPTURE_FILE
    await core.stop().catch(() => undefined)
    await Promise.all(children.map((child) => new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve()
      child.once('close', resolve)
      if (child.exitCode === null && child.signalCode === null) child.kill()
      setTimeout(resolve, 3000).unref()
    })))
    await removeTree(root)
  })

  const createProfile = async (id, startupArgs, uses = ['image.generate', 'image.edit', 'video.text']) => {
    const res = await fetch(`${core.url}/v1/core/profiles`, {
      method: 'POST',
      headers: { ...AUTH, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, name: id, uses, startupArgs }),
    })
    assert.equal(res.status, 201)
  }
  await createProfile('pa', ['--checkpoint', 'a.safetensors'])
  await createProfile('pb', ['--checkpoint', 'b.safetensors'])
  await createProfile('pquant', ['--checkpoint', 'b.safetensors', '--quant', 'dit=w4a8'])
  await createProfile('pte', ['--checkpoint', 'a.safetensors', '--text-encoder', 'other-te.safetensors'])
  await createProfile('pcheckpoints', ['--checkpoint', 'checkpoints/c.safetensors'])
  await createProfile('pnested', ['--checkpoint', 'diffusion_models/nested/d.safetensors'])

  async function post(pathname, profileId, body = { prompt: 'test' }, extraHeaders = {}) {
    const res = await fetch(`${core.url}${pathname}`, {
      method: 'POST',
      headers: {
        ...AUTH,
        'Content-Type': 'application/json',
        ...(profileId ? { 'X-Tela-Core-Profile': profileId } : {}),
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    })
    assert.ok(res.status === 200 || res.status === 202, `${pathname} returned ${res.status}: ${await res.clone().text()}`)
    return res.json()
  }

  async function lastCaptureFor(predicate, attempts = 40) {
    let lastSeenCount = 0
    for (let i = 0; i < attempts; i += 1) {
      try {
        const raw = await readFile(captureFile, 'utf8')
        const lines = raw.trim().split('\n').filter(Boolean)
        lastSeenCount = lines.length
        const items = lines.map((line) => JSON.parse(line))
        for (let k = items.length - 1; k >= 0; k -= 1) {
          if (predicate(items[k])) return items[k]
        }
      } catch { /* capture file not written yet */ }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error(`Timed out waiting for matching engine capture (saw ${lastSeenCount} lines)`)
  }

  await post('/v1/images/generations', 'pa')
  const pid1 = core.engine.child?.pid
  assert.ok(pid1 > 0)
  assert.equal(launches.length, 1)
  assert.ok(launches[0].args.some((arg) => arg.endsWith('a.safetensors')), 'initial spawn preloads profile checkpoint')
  const capA = await lastCaptureFor((item) => item.method === 'POST' && item.path === '/v1/images/generations')
  assert.equal(JSON.parse(Buffer.from(capA.bodyBase64, 'base64').toString('utf8')).model, 'a.safetensors')

  // Profile switch with only checkpoint changed: NO restart, request goes to same process.
  await post('/v1/images/generations', 'pb')
  assert.equal(launches.length, 1, 'checkpoint-only profile switch must not spawn a new serve process')
  assert.equal(core.engine.child.pid, pid1)
  assert.equal(core.engine.statusSnapshot().profile.id, 'pb')
  const capB = await lastCaptureFor((item) => item.pid === pid1 && item.path === '/v1/images/generations' && Buffer.from(item.bodyBase64, 'base64').toString('utf8').includes('b.safetensors'))
  assert.equal(JSON.parse(Buffer.from(capB.bodyBase64, 'base64').toString('utf8')).model, 'b.safetensors')

  // Caller-supplied model wins.
  await post('/v1/images/generations', 'pa', { prompt: 'explicit', model: 'caller.safetensors' })
  const capExplicit = await lastCaptureFor((item) => item.path === '/v1/images/generations' && Buffer.from(item.bodyBase64, 'base64').toString('utf8').includes('caller.safetensors'))
  assert.equal(JSON.parse(Buffer.from(capExplicit.bodyBase64, 'base64').toString('utf8')).model, 'caller.safetensors')
  assert.equal(core.engine.child.pid, pid1)

  // Multipart video generation receives injected model field on the same PID.
  const boundary = '----CoreHotModelBoundary'
  const mpBody = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="prompt"\r\n\r\nmp video\r\n` +
    `--${boundary}--\r\n`,
  )
  const mpRes = await fetch(`${core.url}/v1/videos`, {
    method: 'POST',
    headers: {
      ...AUTH,
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'X-Tela-Core-Profile': 'pb',
    },
    body: mpBody,
  })
  assert.equal(mpRes.status, 202)
  const capVideo = await lastCaptureFor((item) => item.path === '/v1/videos' && item.bodyBase64)
  const videoRaw = Buffer.from(capVideo.bodyBase64, 'base64').toString('latin1')
  assert.match(videoRaw, /name="model"\r\n\r\nb\.safetensors\r\n/)
  assert.equal(capVideo.pid, pid1)

  // Remix never gets profile checkpoint injected (inherits source job model).
  const beforeRemixCount = launches.length
  await post('/v1/videos/vid_fake/remix', 'pb', { prompt: 'remix it' })
  const capRemix = await lastCaptureFor((item) => item.path === '/v1/videos/vid_fake/remix')
  const remixJson = JSON.parse(Buffer.from(capRemix.bodyBase64, 'base64').toString('utf8'))
  assert.equal(remixJson.model, undefined)
  assert.equal(launches.length, beforeRemixCount, 'remix with same hot runtime does not restart')

  // quant changes must restart serve process.
  await post('/v1/images/generations', 'pquant')
  assert.equal(launches.length, 2, 'changing --quant restarts serve')
  const pid2 = core.engine.child.pid
  assert.notEqual(pid2, pid1)

  // Switching back to pa restarts once, then inline with same checkpoint shares with pa.
  await post('/v1/images/generations', 'pa')
  const pid3 = core.engine.child.pid
  assert.equal(launches.length, 3)
  assert.notEqual(pid3, pid2)

  const inlineB64 = Buffer.from(JSON.stringify({ startupArgs: ['--checkpoint', 'a.safetensors'] })).toString('base64url')
  await post('/v1/images/generations', null, { prompt: 'inline' }, { 'X-Tela-Core-Runtime': inlineB64 })
  assert.equal(launches.length, 3, 'inline runtime with identical non-checkpoint flags shares process with profile pa')
  assert.equal(core.engine.child.pid, pid3)

  // text-encoder changes restart.
  await post('/v1/images/generations', 'pte')
  assert.equal(launches.length, 4, 'changing --text-encoder restarts serve')
  assert.notEqual(core.engine.child.pid, pid3)

  // checkpoints/ and nested diffusion_models folders fall back to startup args and restart.
  await post('/v1/images/generations', 'pcheckpoints')
  assert.equal(launches.length, 5, 'checkpoint in checkpoints/ uses startup fallback and restarts')
  assert.ok(launches[4].args.includes('--checkpoint'))
  assert.ok(launches[4].args.some((arg) => arg.includes('c.safetensors')))

  await post('/v1/images/generations', 'pnested')
  assert.equal(launches.length, 6, 'nested diffusion_models checkpoint falls back to process switch')

  // CLI render tasks still receive profile checkpoint via merged startupArgs (and client args override).
  const taskRes = await fetch(`${core.url}/v1/tasks`, {
    method: 'POST',
    headers: { ...AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: 'render', profileId: 'pa', args: ['--prompt', 'task prompt'] }),
  })
  assert.equal(taskRes.status, 202)
  const taskJson = await taskRes.json()
  const startup = taskJson.task.startupArgs
  const ckptIdx = startup.indexOf('--checkpoint')
  assert.ok(ckptIdx >= 0 && startup[ckptIdx + 1].endsWith('a.safetensors'), `render task should keep profile checkpoint: ${JSON.stringify(startup)}`)
})
