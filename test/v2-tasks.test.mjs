import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn as nodeSpawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { TelaCoreV2 } from '../src/v2/core.js'
import { validateV2Config } from '../src/v2/config.js'
import { RequestGate } from '../src/v2/gate.js'
import { mergeRenderArgs, TaskManager } from '../src/v2/tasks.js'
import { startFakeTela, waitFor } from './helpers.mjs'

const cliFixture = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-tela-cli.mjs')
const noopLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}

function configFor(baseUrl, root, resources = {}) {
  return validateV2Config({
    schemaVersion: 2,
    server: { token: 'core-token' },
    tela: {
      mode: 'external',
      exe: process.execPath,
      baseUrl,
      apiKey: 'tela-secret',
      healthTimeoutMs: 1000,
      ...resources,
    },
    core: { dataDir: root },
  })
}

async function api(core, pathname, { method = 'GET', body } = {}) {
  const response = await fetch(`${core.url}${pathname}`, {
    method,
    headers: {
      Authorization: 'Bearer core-token',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const payload = await response.json().catch(() => null)
  return { response, payload }
}

async function waitForTask(core, id, timeoutMs = 5000) {
  let task
  await waitFor(async () => {
    const result = await api(core, `/v1/tasks/${id}`)
    task = result.payload && result.payload.task
    return task && ['succeeded', 'failed', 'canceled'].includes(task.status)
  }, { timeoutMs, intervalMs: 25 })
  return task
}

test('v2 task API runs official CLI commands with serve coordination and logs', async (t) => {
  const fake = await startFakeTela()
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-tasks-'))
  const taskEnvs = []
  const taskLaunches = []
  const spawnImpl = (exe, args, options) => {
    taskEnvs.push(options.env)
    taskLaunches.push([...args])
    return nodeSpawn(exe, [cliFixture, ...args], options)
  }
  const core = new TelaCoreV2({
    config: configFor(fake.baseUrl, root, {
      vramBudget: '6gb',
      gpuLimit: 60,
    }),
    logger: noopLogger,
    spawnImpl,
  })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    await fake.close().catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  })
  await core.start({ port: 0, host: '127.0.0.1' })

  const bare = await api(core, '/v1/tasks', {
    method: 'POST',
    body: { command: 'render', args: ['--prompt', 'bare image'] },
  })
  assert.equal(bare.response.status, 400)
  assert.equal(bare.payload.error.code, 'render_profile_required')

  const created = await api(core, '/v1/tasks', {
    method: 'POST',
    body: {
      command: 'render',
      args: ['--prompt', 'task image', '--size', '512x512'],
      runtime: { startupArgs: [] },
    },
  })
  assert.equal(created.response.status, 202, JSON.stringify(created.payload))
  assert.equal(created.payload.task.command, 'render')
  const finished = await waitForTask(core, created.payload.task.id)
  assert.equal(finished.status, 'succeeded', JSON.stringify(finished.error))
  assert.equal(finished.exitCode, 0)
  assert.match(finished.stdout, /fake tela render ok .*--prompt task image/)
  assert.equal(finished.stderr, '')
  const renderLaunch = taskLaunches.find((args) => args[0] === 'render')
  assert.ok(renderLaunch)
  assert.equal(
    renderLaunch.filter((arg) => arg === '--vram-budget').length,
    1,
  )
  assert.equal(renderLaunch[renderLaunch.indexOf('--vram-budget') + 1], '6gb')
  assert.equal(renderLaunch.filter((arg) => arg === '--gpu-limit').length, 1)
  assert.equal(renderLaunch[renderLaunch.indexOf('--gpu-limit') + 1], '60%')
  assert.ok(taskEnvs.some((env) => env.TELA_CACHE), 'CLI tasks inherit the Tela cache environment')
  assert.ok(fake.captures.some((item) => item.path === '/free'), 'a running serve is released before the CLI task')

  const listed = await api(core, '/v1/tasks')
  assert.equal(listed.response.status, 200)
  assert.ok(listed.payload.tasks.some((task) => task.id === finished.id))

  const events = await fetch(`${core.url}/v1/tasks/${finished.id}/events`, {
    headers: { Authorization: 'Bearer core-token' },
  })
  assert.equal(events.status, 200)
  assert.match(events.headers.get('content-type'), /^text\/event-stream/)
  const streamBody = await events.text()
  assert.match(streamBody, /event: task/)
  assert.match(streamBody, new RegExp(finished.id))

  const invalid = await api(core, '/v1/tasks', {
    method: 'POST',
    body: { command: 'serve', args: [] },
  })
  assert.equal(invalid.response.status, 400)
  assert.equal(invalid.payload.error.code, 'invalid_task')
  const missing = await api(core, '/v1/tasks/nope')
  assert.equal(missing.response.status, 404)
})

test('v2 task API cancels a running CLI task', async (t) => {
  const fake = await startFakeTela()
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-tasks-'))
  const spawnImpl = (exe, args, options) => nodeSpawn(exe, [cliFixture, ...args], options)
  const core = new TelaCoreV2({
    config: configFor(fake.baseUrl, root),
    logger: noopLogger,
    spawnImpl,
  })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    await fake.close().catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  })
  await core.start({ port: 0, host: '127.0.0.1' })

  const created = await api(core, '/v1/tasks', {
    method: 'POST',
    body: { command: 'render', args: ['--sleep-ms', '10000'], runtime: { startupArgs: [] } },
  })
  assert.equal(created.response.status, 202)
  const id = created.payload.task.id
  await waitFor(async () => {
    const current = await api(core, `/v1/tasks/${id}`)
    return current.payload.task.status === 'running'
  }, { timeoutMs: 3000, intervalMs: 25 })
  const canceled = await api(core, `/v1/tasks/${id}/cancel`, { method: 'POST' })
  assert.equal(canceled.response.status, 200)
  const finished = await waitForTask(core, id)
  assert.equal(finished.status, 'canceled')
})

test('v2 task API passes through every official CLI-only command', async (t) => {
  const fake = await startFakeTela()
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-tasks-'))
  const spawnImpl = (exe, args, options) => nodeSpawn(exe, [cliFixture, ...args], options)
  const core = new TelaCoreV2({
    config: configFor(fake.baseUrl, root),
    logger: noopLogger,
    spawnImpl,
  })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    await fake.close().catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  })
  await core.start({ port: 0, host: '127.0.0.1' })
  for (const command of ['render', 'refmod', 'pull', 'quantize', 'doctor']) {
    const created = await api(core, '/v1/tasks', {
      method: 'POST',
      body: {
        command,
        args: ['--probe', command],
        ...(command === 'render' ? { runtime: { startupArgs: [] } } : {}),
      },
    })
    assert.equal(created.response.status, 202)
    const finished = await waitForTask(core, created.payload.task.id)
    assert.equal(finished.status, 'succeeded', `${command}: ${JSON.stringify(finished.error)}`)
    if (command === 'doctor') {
      assert.equal(JSON.parse(finished.stdout).version, '0.5.26')
    } else {
      assert.match(finished.stdout, new RegExp(`fake tela ${command} ok --probe ${command}`))
    }
  }
})

test('v2 render profile args act as defaults while client flags win', () => {
  const merged = mergeRenderArgs(
    ['--checkpoint', 'profile.safetensors', '--text-encoder', 'te.safetensors', '--quant', 'text=auto', '--spark'],
    ['--prompt', 'task image', '--checkpoint', 'client.safetensors', '--size', '512x512'],
  )
  assert.deepEqual(merged, [
    '--text-encoder', 'te.safetensors',
    '--quant', 'text=auto',
    '--spark',
    '--prompt', 'task image',
    '--checkpoint', 'client.safetensors',
    '--size', '512x512',
  ])
  assert.deepEqual(mergeRenderArgs([], ['--prompt', 'raw']), ['--prompt', 'raw'])
})

test('v2 render tasks resolve profile defaults and per-request runtime overrides', async (t) => {
  const fake = await startFakeTela()
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-tasks-'))
  const spawnImpl = (exe, args, options) => nodeSpawn(exe, [cliFixture, ...args], options)
  const core = new TelaCoreV2({
    config: configFor(fake.baseUrl, root),
    logger: noopLogger,
    spawnImpl,
  })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    await fake.close().catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  })
  await core.start({ port: 0, host: '127.0.0.1' })
  const profileArgs = [
    '--checkpoint', 'profile.safetensors',
    '--image-vae', 'profile-vae.safetensors',
    '--quant', 'text=auto',
  ]
  const profile = await api(core, '/v1/core/profiles', {
    method: 'POST',
    body: {
      id: 'render-profile',
      name: 'Render profile',
      uses: ['render'],
      startupArgs: profileArgs,
    },
  })
  assert.equal(profile.response.status, 201, JSON.stringify(profile.payload))
  const defaults = await api(core, '/v1/core/defaults', {
    method: 'PUT',
    body: { defaults: { render: 'render-profile' } },
  })
  assert.equal(defaults.response.status, 200)

  const implicitDefault = await api(core, '/v1/tasks', {
    method: 'POST',
    body: {
      command: 'render',
      args: ['--prompt', 'task image'],
    },
  })
  assert.equal(implicitDefault.response.status, 400)
  assert.equal(implicitDefault.payload.error.code, 'render_profile_required')

  const first = await api(core, '/v1/tasks', {
    method: 'POST',
    body: {
      command: 'render',
      profileId: 'render-profile',
      args: ['--prompt', 'task image', '--checkpoint', 'client.safetensors'],
    },
  })
  assert.equal(first.response.status, 202, JSON.stringify(first.payload))
  const firstDone = await waitForTask(core, first.payload.task.id)
  assert.equal(firstDone.status, 'succeeded', JSON.stringify(firstDone.error))
  assert.match(firstDone.stdout, /--image-vae profile-vae\.safetensors/)
  assert.match(firstDone.stdout, /--quant text=auto/)
  assert.match(firstDone.stdout, /--checkpoint client\.safetensors/)
  assert.doesNotMatch(firstDone.stdout, /--checkpoint profile\.safetensors/)
  assert.equal(firstDone.profileId, 'render-profile')
  assert.deepEqual(firstDone.startupArgs, profileArgs)

  const inline = await api(core, '/v1/tasks', {
    method: 'POST',
    body: {
      command: 'render',
      args: ['--prompt', 'inline runtime'],
      runtime: {
        startupArgs: ['--checkpoint', 'inline.safetensors', '--text-encoder', 'inline-te.safetensors'],
      },
    },
  })
  assert.equal(inline.response.status, 202, JSON.stringify(inline.payload))
  const inlineDone = await waitForTask(core, inline.payload.task.id)
  assert.equal(inlineDone.status, 'succeeded', JSON.stringify(inlineDone.error))
  assert.match(inlineDone.stdout, /--text-encoder inline-te\.safetensors/)
  assert.doesNotMatch(inlineDone.stdout, /profile-vae\.safetensors/)
  assert.equal(inlineDone.profileId, null)

  const raw = await api(core, '/v1/tasks', {
    method: 'POST',
    body: { command: 'render', args: ['--prompt', 'raw render'], profileId: null },
  })
  assert.equal(raw.response.status, 400)
  assert.equal(raw.payload.error.code, 'render_profile_required')

  const upscaleProfile = await api(core, '/v1/core/profiles', {
    method: 'POST',
    body: {
      id: 'upscale-profile',
      name: 'Upscale profile',
      uses: ['video.upscale'],
      startupArgs: ['--upscaler', 'relayvsr'],
      loras: [{ file: 'adapters/taomate.safetensors', strength: '1.0' }],
    },
  })
  assert.equal(upscaleProfile.response.status, 201, JSON.stringify(upscaleProfile.payload))
  const upscaled = await api(core, '/v1/tasks', {
    method: 'POST',
    body: {
      command: 'render',
      profileId: 'upscale-profile',
      args: ['-i', 'clip.mp4', '-o', 'clip_2x.mp4'],
    },
  })
  assert.equal(upscaled.response.status, 202, JSON.stringify(upscaled.payload))
  const upscaledDone = await waitForTask(core, upscaled.payload.task.id)
  assert.equal(upscaledDone.status, 'succeeded', JSON.stringify(upscaledDone.error))
  assert.match(upscaledDone.stdout, /--upscaler relayvsr/)
  assert.match(upscaledDone.stdout, /--lora adapters\/taomate\.safetensors:1/)

  const defaultsUpscale = await api(core, '/v1/core/defaults', {
    method: 'PUT',
    body: { defaults: { 'video.upscale': 'upscale-profile' } },
  })
  assert.equal(defaultsUpscale.response.status, 200, JSON.stringify(defaultsUpscale.payload))
  const byUse = await api(core, '/v1/tasks', {
    method: 'POST',
    body: {
      command: 'render',
      use: 'video.upscale',
      args: ['-i', 'clip.mp4', '-o', 'clip_use_2x.mp4'],
    },
  })
  assert.equal(byUse.response.status, 202, JSON.stringify(byUse.payload))
  const byUseDone = await waitForTask(core, byUse.payload.task.id)
  assert.equal(byUseDone.status, 'succeeded', JSON.stringify(byUseDone.error))
  assert.equal(byUseDone.profileId, 'upscale-profile')
  assert.match(byUseDone.stdout, /--upscaler relayvsr/)

  const wrongUse = await api(core, '/v1/tasks', {
    method: 'POST',
    body: {
      command: 'render',
      use: 'video.upscale',
      profileId: 'render-profile',
      args: ['-i', 'clip.mp4'],
    },
  })
  assert.equal(wrongUse.response.status, 409)
  assert.equal(wrongUse.payload.error.code, 'profile_use_mismatch')

  const rejected = await api(core, '/v1/tasks', {
    method: 'POST',
    body: { command: 'refmod', args: ['--probe', 'x'], profileId: 'render-profile' },
  })
  assert.equal(rejected.response.status, 400)
  assert.equal(rejected.payload.error.code, 'invalid_task')
})

test('v2 CLI task waits for Tela serve queues to drain and calls /free before running', async (t) => {
  const fake = await startFakeTela()
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-tasks-'))
  const spawnImpl = (exe, args, options) => nodeSpawn(exe, [cliFixture, ...args], options)
  const core = new TelaCoreV2({
    config: configFor(fake.baseUrl, root),
    logger: noopLogger,
    spawnImpl,
  })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    await fake.close().catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  })
  await core.start({ port: 0, host: '127.0.0.1' })
  fake.setJobs({ queued: 1, inProgress: 0 })
  const created = await api(core, '/v1/tasks', {
    method: 'POST',
    body: { command: 'render', args: ['--prompt', 'wait for idle'], runtime: { startupArgs: [] } },
  })
  const id = created.payload.task.id
  await waitFor(async () => {
    const current = await api(core, `/v1/tasks/${id}`)
    return current.payload.task.status === 'running'
  }, { timeoutMs: 3000, intervalMs: 25 })
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(fake.captures.some((item) => item.path === '/free'), false)
  fake.setJobs({ queued: 0, inProgress: 0 })
  const finished = await waitForTask(core, id, 5000)
  assert.equal(finished.status, 'succeeded', JSON.stringify(finished.error))
  assert.equal(fake.captures.some((item) => item.path === '/free'), true)
})

test('v2 task manager marks interrupted persisted tasks failed after restart', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-tasks-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const config = validateV2Config({
    schemaVersion: 2,
    server: { token: 'token' },
    tela: { mode: 'external', exe: process.execPath, baseUrl: 'http://127.0.0.1:1' },
    core: { dataDir: root },
  })
  const timestamp = '2026-12-21T00:00:00.000Z'
  const base = {
    command: 'render',
    args: [],
    createdAt: timestamp,
    startedAt: null,
    finishedAt: null,
    exitCode: null,
    signal: null,
    stdout: '',
    stderr: '',
    error: null,
  }
  await writeFile(path.join(root, 'tasks.json'), JSON.stringify({
    schemaVersion: 1,
    tasks: [
      { ...base, id: 'task_queued', status: 'queued' },
      { ...base, id: 'task_running', status: 'running' },
      { ...base, id: 'task_done', status: 'succeeded', finishedAt: timestamp, exitCode: 0 },
    ],
  }), 'utf8')
  const manager = new TaskManager({
    config,
    engine: { prepareForCli: async () => undefined },
    gate: new RequestGate(),
    spawnImpl: () => { throw new Error('no task should be spawned during recovery') },
  })
  await manager.init()
  const recovered = manager.list()
  for (const id of ['task_queued', 'task_running']) {
    const task = recovered.find((item) => item.id === id)
    assert.equal(task.status, 'failed')
    assert.equal(task.error.code, 'core_restarted')
  }
  assert.equal(recovered.find((item) => item.id === 'task_done').status, 'succeeded')
})
