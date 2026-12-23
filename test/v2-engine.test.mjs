import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import { spawn as nodeSpawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { EngineManager, isPortOpen } from '../src/v2/engine.js'
import { validateV2Config } from '../src/v2/config.js'
import { startFakeTela, waitFor } from './helpers.mjs'

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-tela-engine.mjs')
const noopLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}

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

function externalConfig(baseUrl) {
  return validateV2Config({
    schemaVersion: 2,
    server: { token: 'token' },
    tela: { mode: 'external', baseUrl, apiKey: 'tela-secret' },
    core: { dataDir: 'D:\\CoreData' },
  })
}

test('v2 engine external mode uses the official health/models endpoints', async (t) => {
  const fake = await startFakeTela()
  t.after(() => fake.close())
  const engine = new EngineManager({ config: externalConfig(fake.baseUrl), logger: noopLogger })
  const client = await engine.ensure()
  assert.equal(client.baseUrl, fake.baseUrl)
  assert.equal(engine.status, 'external')
  assert.equal((await engine.health()).version, '0.5.26')
  assert.deepEqual(await engine.models(), { object: 'list', data: [] })
})

test('v2 engine rejects an external Tela older than 0.5.26', async (t) => {
  const fake = await startFakeTela({ version: '0.5.25' })
  t.after(() => fake.close())
  const engine = new EngineManager({ config: externalConfig(fake.baseUrl), logger: noopLogger })
  await assert.rejects(
    () => engine.ensure(),
    (error) => error.code === 'tela_version_unsupported' && error.details.required === '0.5.26',
  )
})

test('v2 managed engine starts one start-free serve, reuses it, and passes official flags', async (t) => {
  const enginePort = await freePort()
  const config = validateV2Config({
    schemaVersion: 2,
    server: { token: 'token' },
    tela: {
      mode: 'managed',
      exe: process.execPath,
      host: '127.0.0.1',
      port: enginePort,
      modelsDir: 'D:\\Tela\\model',
      cacheDir: 'D:\\Tela\\cache-test',
      startFree: true,
      startupArgs: ['--spark', 'on', '--vram-budget', '6gb'],
      gpuLimit: 70,
      startTimeoutMs: 5000,
    },
    core: { dataDir: 'D:\\CoreData' },
  })
  const launches = []
  const children = []
  const spawnImpl = (exe, args, options) => {
    launches.push({ exe, args: [...args], env: { ...options.env } })
    const child = nodeSpawn(exe, [fixture, ...args], options)
    children.push(child)
    return child
  }
  const engine = new EngineManager({
    config,
    logger: noopLogger,
    spawnImpl,
    versionProbe: async () => 'sfumato tela 0.5.26 (abi v5)',
  })
  t.after(async () => {
    await engine.stop().catch(() => undefined)
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill()
    }
  })
  const client = await engine.ensure()
  assert.equal(engine.status, 'ready')
  assert.equal((await engine.ensure()), client, 'engine is reused without restart')
  assert.equal(launches.length, 1)
  assert.equal(launches[0].args[0], 'serve')
  assert.ok(launches[0].args.includes('--listen'))
  assert.ok(launches[0].args.includes(`127.0.0.1:${enginePort}`))
  assert.ok(launches[0].args.includes('--start-free'))
  assert.ok(launches[0].args.includes('--models'))
  assert.ok(launches[0].args.includes('--spark'))
  const launchArgs = launches[0].args
  assert.equal(launchArgs.filter((arg) => arg === '--vram-budget').length, 1)
  assert.equal(launchArgs[launchArgs.indexOf('--vram-budget') + 1], '6gb')
  assert.equal(launchArgs.filter((arg) => arg === '--gpu-limit').length, 1)
  assert.equal(launchArgs[launchArgs.indexOf('--gpu-limit') + 1], '70%')
  assert.deepEqual(engine.statusSnapshot().resources, {
    vramBudget: '6gb',
    gpuLimit: 70,
  })
  assert.ok(!launches[0].args.includes('--preset'), 'v2 does not build workbench model plans')
  assert.ok(typeof launches[0].env.TELA_API_KEY === 'string' && launches[0].env.TELA_API_KEY.length > 20)
  assert.ok(!launches[0].args.includes(launches[0].env.TELA_API_KEY))
  assert.equal(launches[0].env.TELA_CACHE, path.resolve('D:\\Tela\\cache-test'))
  assert.equal(launches[0].env.TELA_SPILL_DIR, path.resolve('D:\\Tela\\cache-test\\spill'))
  assert.equal(engine.statusSnapshot().mode, 'managed')
  assert.equal(engine.statusSnapshot().status, 'ready')

  await engine.stop()
  assert.equal(engine.status, 'stopped')
  await waitFor(() => children.every((child) => child.exitCode !== null || child.signalCode !== null), {
    timeoutMs: 5000,
    intervalMs: 25,
  })
  assert.equal(await isPortOpen('127.0.0.1', enginePort), false)
})

test('v2 managed engine preflights the installed Tela version before spawning', async () => {
  const config = validateV2Config({
    schemaVersion: 2,
    server: { token: 'token' },
    tela: { mode: 'managed', exe: process.execPath, port: await freePort(), startTimeoutMs: 5000 },
    core: { dataDir: 'D:\\CoreData' },
  })
  let spawnCalled = false
  const engine = new EngineManager({
    config,
    logger: noopLogger,
    versionProbe: async () => 'sfumato tela 0.5.25 (abi v5)',
    spawnImpl: () => {
      spawnCalled = true
      throw new Error('must not spawn an old Tela')
    },
  })
  await assert.rejects(
    () => engine.ensure(),
    (error) => error.code === 'tela_version_unsupported',
  )
  assert.equal(spawnCalled, false)
})
