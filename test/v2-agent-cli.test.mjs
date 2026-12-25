import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { existsSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn as nodeSpawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { TelaCoreV2 } from '../src/v2/core.js'
import { validateV2Config } from '../src/v2/config.js'
import { runAgentCommand } from '../src/v2/agent_cli.js'
import { PNG_1X1, startFakeTela, waitFor } from './helpers.mjs'

const fakeCliFixture = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-tela-cli.mjs')

const MP4_BYTES = Buffer.from('00000018667479706d70343200000000', 'hex')

function makeIo() {
  let out = ''
  let err = ''
  return {
    io: {
      stdout: { write(chunk) { out += String(chunk); return true } },
      stderr: { write(chunk) { err += String(chunk); return true } },
    },
    get out() { return out },
    get err() { return err },
  }
}

async function startMockCore(handler, profilesState = {}) {
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', async () => {
      const raw = Buffer.concat(chunks)
      let body = null
      try { body = raw.length ? JSON.parse(raw.toString('utf8')) : null } catch { body = null }
      const url = new URL(req.url, 'http://127.0.0.1')
      const entry = { method: req.method, path: url.pathname, search: url.search, headers: req.headers, body, raw }
      requests.push(entry)
      try {
        const result = handler ? await handler(entry) : null
        if (result !== undefined && result !== null) {
          if (Buffer.isBuffer(result.body)) {
            res.writeHead(result.status || 200, { 'Content-Type': result.type || 'application/octet-stream' })
            res.end(result.body)
          } else {
            res.writeHead(result.status || 200, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify(result.json))
          }
          return
        }
        const profiles = profilesState.profiles || []
        const defaults = profilesState.defaults || {}
        if (req.method === 'GET' && url.pathname === '/v1/core/profiles') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ profiles, defaults }))
          return
        }
        if (req.method === 'GET' && url.pathname === '/v1/core/features') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ features: profilesState.features || {} }))
          return
        }
        if (req.method === 'GET' && url.pathname === '/v1/core/status') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ service: 'tela-core', engine: { status: 'ready', mode: 'managed' }, profiles: { count: profiles.length, defaults } }))
          return
        }
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { code: 'not_found', message: 'unmocked route ' + url.pathname } }))
      } catch (error) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { code: 'mock_error', message: String(error.message || error) } }))
      }
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function setupEnv(t, handler, profilesState = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-agent-cli-'))
  const mock = await startMockCore(handler, profilesState)
  const port = Number(new URL(mock.url).port)
  const configPath = path.join(root, 'config.json')
  await writeFile(configPath, JSON.stringify({
    schemaVersion: 2,
    server: { host: '127.0.0.1', port, token: 'test-token' },
    tela: { mode: 'external', baseUrl: 'http://127.0.0.1:1' },
    core: { dataDir: path.join(root, 'data') },
  }), 'utf8')
  t.after(async () => {
    await mock.close()
    await rm(root, { recursive: true, force: true })
  })
  const run = async (args) => {
    const ioBox = makeIo()
    const code = await runAgentCommand(args[0], [...args.slice(1), '--config', configPath, '--root', root], ioBox.io)
    return { code, out: ioBox.out, err: ioBox.err }
  }
  return { root, mock, configPath, run }
}

test('agent image edit uploads data URIs, supports mask modifiers, and never overwrites by default', async (t) => {
  const env = await setupEnv(t, (entry) => {
    if (entry.method === 'POST' && entry.path === '/v1/images/edits') {
      return { json: { data: [{ url: `${env.mock.url}/v1/images/img_001/content` }] } }
    }
    if (entry.path === '/v1/images/img_001/content') return { body: PNG_1X1, type: 'image/png' }
    return undefined
  }, {
    profiles: [{ id: 'edit-pro', name: '改图配置', uses: ['image.edit'] }],
    defaults: { 'image.edit': 'edit-pro' },
  })
  await mkdir(path.join(env.root, 'input'), { recursive: true })
  await writeFile(path.join(env.root, 'input', 'face.png'), PNG_1X1)
  await writeFile(path.join(env.root, 'input', 'mask.png'), PNG_1X1)

  const args = [
    'image', 'edit',
    '--image', 'face.png',
    '--prompt', '把外套换成深灰色',
    '--mask', 'mask.png',
    '--mask-invert',
    '--mask-grow', '8',
    '--mask-feather', '10',
    '--denoise', '0.85',
  ]
  const first = await env.run(args)
  assert.equal(first.code, 0, first.err)
  const editCalls = env.mock.requests.filter((r) => r.path === '/v1/images/edits')
  assert.equal(editCalls.length, 1)
  assert.equal(editCalls[0].headers['x-tela-core-profile'], undefined, 'default binding omits X-Tela-Core-Profile')
  assert.equal(editCalls[0].headers.authorization, 'Bearer test-token')
  const body = editCalls[0].body
  assert.match(body.image, /^data:image\/png;base64,/)
  assert.match(body.mask, /^data:image\/png;base64,/)
  assert.equal(body.mask_invert, true)
  assert.equal(body.mask_grow, 8)
  assert.equal(body.mask_feather, 10)
  assert.ok(body.options.includes('denoise=0.85'))

  const saved1 = first.out.trim()
  assert.ok(saved1.startsWith(path.join(env.root, 'output')))
  assert.ok(existsSync(saved1))
  assert.deepEqual(await readFile(saved1), PNG_1X1)

  // Same explicit --out without --overwrite should produce a _1 file and keep the original intact.
  const third = await env.run([...args, '--out', saved1])
  assert.equal(third.code, 0, third.err)
  assert.notEqual(third.out.trim(), saved1)
  assert.match(path.basename(third.out.trim()), /_1\.png$/)
  assert.ok(existsSync(third.out.trim()))
  assert.deepEqual(await readFile(saved1), PNG_1X1)
})

test('configured core.inputDir / core.outputDir drive agent input lookup, default save and guide', async (t) => {
  const env = await setupEnv(t, (entry) => {
    if (entry.method === 'POST' && entry.path === '/v1/images/edits') {
      return { json: { data: [{ url: `${env.mock.url}/v1/images/img_cfg/content` }] } }
    }
    if (entry.path === '/v1/images/img_cfg/content') return { body: PNG_1X1, type: 'image/png' }
    return undefined
  }, {
    profiles: [{ id: 'edit-pro', name: '改图配置', uses: ['image.edit'] }],
    defaults: { 'image.edit': 'edit-pro' },
  })
  const customIn = path.join(env.root, 'inbox-materials')
  const customOut = path.join(env.root, 'outbox-results')
  await mkdir(customIn, { recursive: true })
  await writeFile(path.join(customIn, 'only-here.png'), PNG_1X1)
  const raw = JSON.parse(await readFile(env.configPath, 'utf8'))
  raw.core.inputDir = customIn
  raw.core.outputDir = customOut
  await writeFile(env.configPath, JSON.stringify(raw), 'utf8')

  const edit = await env.run(['image', 'edit', '--image', 'only-here.png', '--prompt', '测试自定义目录'])
  assert.equal(edit.code, 0, edit.err)
  const savedPath = edit.out.trim()
  assert.ok(savedPath.startsWith(customOut + path.sep), `expected save in customOut, got ${savedPath}`)

  // Single-command --out-dir still overrides the configured default.
  const overrideOut = path.join(env.root, 'override-out')
  const withFlag = await env.run(['image', 'edit', '--image', 'only-here.png', '--prompt', '测试覆盖', '--out-dir', overrideOut])
  assert.equal(withFlag.code, 0, withFlag.err)
  assert.ok(withFlag.out.trim().startsWith(overrideOut + path.sep), withFlag.out)

  const guide = await env.run(['guide'])
  assert.equal(guide.code, 0, guide.err)
  assert.ok(guide.out.includes(customIn), 'guide shows configured inputDir')
  assert.ok(guide.out.includes(customOut), 'guide shows configured outputDir')
})

test('--profile resolves Chinese names, checks uses, and overrides header only when valid', async (t) => {
  const env = await setupEnv(t, (entry) => {
    if (entry.path === '/v1/images/generations') {
      return { json: { data: [{ b64_json: PNG_1X1.toString('base64') }] } }
    }
    return undefined
  }, {
    profiles: [
      { id: 'gen-a', name: '生图A', uses: ['image.generate'] },
      { id: 'edit-only', name: '纯改图', uses: ['image.edit'] },
    ],
    defaults: {},
  })

  const bad = await env.run(['image', 'gen', '--prompt', 'cat', '--profile', '纯改图'])
  assert.equal(bad.code, 2)
  assert.match(bad.err, /不包含本命令需要的/)
  assert.match(bad.err, /生图A\(gen-a\)/)
  assert.equal(env.mock.requests.some((r) => r.path === '/v1/images/generations'), false)

  const ok = await env.run(['image', 'gen', '--prompt', 'cat', '--profile', '生图A'])
  assert.equal(ok.code, 0, ok.err)
  const genCall = env.mock.requests.find((r) => r.path === '/v1/images/generations')
  assert.equal(genCall.headers['x-tela-core-profile'], 'gen-a')
  assert.ok(existsSync(ok.out.trim()))

  const missing = await env.run(['image', 'gen', '--prompt', 'cat', '--profile', '不存在'])
  assert.equal(missing.code, 2)
  assert.match(missing.err, /现有配置/)
})

test('CLI translates profile_not_configured and feature_disabled into actionable Chinese hints', async (t) => {
  const env = await setupEnv(t, (entry) => {
    if (entry.path === '/v1/images/edits') {
      return { status: 409, json: { error: { code: 'profile_not_configured', message: 'No default profile is configured for image.edit' } } }
    }
    if (entry.path === '/v1/images/generations') {
      return { status: 403, json: { error: { code: 'feature_disabled', message: 'Feature "imageGenerate" is disabled in Core' } } }
    }
    return undefined
  }, {
    profiles: [{ id: 'edit-pro', name: '改图配置', uses: ['image.edit'] }],
  })
  const notBound = await env.run(['image', 'edit', '--image', 'x.png', '--prompt', 'a'])
  // x.png doesn't exist locally -> precheck catches file first (exit 2), then create it:
  assert.equal(notBound.code, 2)
  await mkdir(path.join(env.root, 'input'), { recursive: true })
  await writeFile(path.join(env.root, 'input', 'x.png'), PNG_1X1)
  const unbound = await env.run(['image', 'edit', '--image', 'x.png', '--prompt', 'a'])
  assert.equal(unbound.code, 2)
  assert.match(unbound.err, /还没有绑定默认模型/)
  assert.match(unbound.err, /改图配置\(edit-pro\)/)
  assert.match(unbound.err, /--profile/)

  const disabled = await env.run(['image', 'gen', '--prompt', 'cat', '--json'])
  assert.equal(disabled.code, 2)
  const payload = JSON.parse(disabled.out)
  assert.equal(payload.ok, false)
  assert.equal(payload.code, 'feature_disabled')
  assert.match(payload.hint, /开关/)
})

test('video text defaults to preview off, saves MP4 and writes anti-loss job record; --preview fetches frames', async (t) => {
  let polls = 0
  const env = await setupEnv(t, (entry) => {
    if (entry.method === 'POST' && entry.path === '/v1/videos') {
      return { status: 202, json: { id: 'vid_test1', status: 'queued' } }
    }
    if (entry.path === '/v1/videos/vid_test1' && entry.method === 'GET') {
      polls += 1
      if (polls < 3) return { json: { id: 'vid_test1', status: 'in_progress', progress: 20, preview_available: true } }
      return { json: { id: 'vid_test1', status: 'completed', progress: 100, preview_available: false } }
    }
    if (entry.path === '/v1/videos/vid_test1/content') return { body: MP4_BYTES, type: 'video/mp4' }
    if (entry.path === '/v1/videos/vid_test1/preview') return { body: PNG_1X1, type: 'image/png' }
    return undefined
  })

  const noPreview = await env.run(['video', 'text', '--prompt', 'quiet canal', '--seconds', '3', '--poll-interval', '0.05'])
  assert.equal(noPreview.code, 0, noPreview.err)
  assert.equal(noPreview.out.trim(), path.join(env.root, 'output', 'vid_test1.mp4'))
  assert.deepEqual(await readFile(noPreview.out.trim()), MP4_BYTES)
  assert.match(noPreview.err, /JOB_ID=vid_test1/)
  assert.ok(existsSync(path.join(env.root, 'output', '.jobs', 'vid_test1.json')))
  assert.equal(env.mock.requests.some((r) => r.path === '/v1/videos/vid_test1/preview'), false)
  const post1 = env.mock.requests.find((r) => r.path === '/v1/videos' && r.method === 'POST')
  assert.equal(post1.headers['x-tela-core-use'], 'video.text')
  assert.equal(post1.body.preview, 'off')

  polls = 0
  // Preview on: override --out to avoid _1 suffix assumptions and check preview PNG written.
  const withPreview = await env.run(['video', 'text', '--prompt', 'quiet canal', '--preview', '--poll-interval', '0.05'])
  assert.equal(withPreview.code, 0, withPreview.err)
  const previewFile = withPreview.out.trim().replace(/\.mp4$/, '_preview.png')
  assert.ok(existsSync(previewFile), 'preview PNG should be saved when --preview is enabled')
  assert.ok(env.mock.requests.some((r) => r.path === '/v1/videos/vid_test1/preview'))
  const post2 = env.mock.requests.filter((r) => r.path === '/v1/videos' && r.method === 'POST')[1]
  assert.equal(post2.body.preview, 'auto')
})

test('video timeout exits 3 with resume hint and does not cancel job; --no-wait prints id', async (t) => {
  const env = await setupEnv(t, (entry) => {
    if (entry.method === 'POST' && entry.path === '/v1/videos') {
      return { status: 202, json: { id: 'vid_slow', status: 'queued' } }
    }
    if (entry.path === '/v1/videos/vid_slow' && entry.method === 'GET') {
      return { json: { id: 'vid_slow', status: 'in_progress', progress: 5 } }
    }
    return undefined
  })
  const timeout = await env.run(['video', 'text', '--prompt', 'long shot', '--timeout', '0.2', '--poll-interval', '0.05'])
  assert.equal(timeout.code, 3)
  assert.match(timeout.err, /vid_slow/)
  assert.match(timeout.err, /video wait vid_slow/)
  assert.equal(env.mock.requests.some((r) => r.method === 'DELETE'), false)

  const noWait = await env.run(['video', 'text', '--prompt', 'long shot', '--no-wait'])
  assert.equal(noWait.code, 0, noWait.err)
  assert.equal(noWait.out.trim(), 'vid_slow')
})

test('video shots rejects top-level prompt, embeds shot media and sends no top-level prompt', async (t) => {
  const env = await setupEnv(t, (entry) => {
    if (entry.path === '/v1/videos' && entry.method === 'POST') {
      return { status: 202, json: { id: 'vid_story', status: 'queued' } }
    }
    return undefined
  })
  await mkdir(path.join(env.root, 'input'), { recursive: true })
  await writeFile(path.join(env.root, 'input', 'a.png'), PNG_1X1)
  await writeFile(path.join(env.root, 'input', 'board.json'), JSON.stringify({
    shots: [
      { prompt: '镜头1', seconds: 3, ref: ['a.png:0.92mp'], chain: false },
      { prompt: '镜头2', seconds: 2, chain: true, first_frame: 'a.png' },
    ],
  }), 'utf8')

  const conflict = await env.run(['video', 'shots', '--file', 'board.json', '--prompt', '不应出现'])
  assert.equal(conflict.code, 2)
  assert.equal(env.mock.requests.some((r) => r.path === '/v1/videos' && r.method === 'POST'), false)

  const ok = await env.run(['video', 'shots', '--file', 'board.json', '--no-wait'])
  assert.equal(ok.code, 0, ok.err)
  const post = env.mock.requests.find((r) => r.path === '/v1/videos' && r.method === 'POST')
  assert.equal(post.body.prompt, undefined)
  assert.equal(post.headers['x-tela-core-use'], 'video.text')
  assert.equal(post.body.shots.length, 2)
  assert.ok(post.body.shots[0].ref[0].data.startsWith('data:image/png;base64,'))
  assert.equal(post.body.shots[0].ref[0].size, '0.92mp')
  assert.match(post.body.shots[1].first_frame, /^data:image\/png;base64,/)
})

test('video upscale submits use video.upscale task with local args and returns produced file', async (t) => {
  let savedArgs = []
  const env = await setupEnv(t, (entry) => {
    if (entry.method === 'POST' && entry.path === '/v1/tasks') {
      savedArgs = entry.body.args
      assert.equal(entry.body.use, 'video.upscale')
      assert.equal(entry.body.profileId, undefined)
      return { status: 202, json: { task: { id: 'task_up1', status: 'queued' } } }
    }
    if (entry.method === 'GET' && entry.path === '/v1/tasks/task_up1') {
      const target = savedArgs[savedArgs.indexOf('-o') + 1]
      // Simulate the external Tela process producing its output file.
      requireWriteSync(target)
      return { json: { task: { id: 'task_up1', status: 'succeeded', args: savedArgs, stdout: '', stderr: '' } } }
    }
    return undefined
  }, {
    profiles: [{ id: 'ups', name: '超分方案', uses: ['video.upscale'] }],
    defaults: { 'video.upscale': 'ups' },
  })
  await mkdir(path.join(env.root, 'input'), { recursive: true })
  await writeFile(path.join(env.root, 'input', 'clip.mp4'), MP4_BYTES)

  const res = await env.run(['video', 'upscale', '--input', 'clip.mp4', '--upscaler', 'relayvsr:x2', '--poll-interval', '0.05'])
  assert.equal(res.code, 0, res.err)
  const outFile = res.out.trim()
  assert.ok(existsSync(outFile))
  assert.match(outFile, /upscale-clip.*\.mp4$/)
  assert.ok(savedArgs.includes('-i'))
  assert.ok(savedArgs.includes('--upscaler'))
  assert.ok(savedArgs.includes('relayvsr:x2'))
})

test('refmod build waits and verifies refmods list; video remix translates 404 source loss', async (t) => {
  let refArgs = []
  const env = await setupEnv(t, (entry) => {
    if (entry.path === '/v1/tasks' && entry.method === 'POST') {
      refArgs = entry.body.args
      return { status: 202, json: { task: { id: 'task_ref1', status: 'queued' } } }
    }
    if (entry.path === '/v1/tasks/task_ref1' && entry.method === 'GET') {
      return { json: { task: { id: 'task_ref1', status: 'succeeded', args: refArgs } } }
    }
    if (entry.path === '/v1/refmods') return { json: { data: [{ id: 'hero_face' }] } }
    if (entry.path === '/v1/videos/vid_old/remix') {
      return { status: 404, json: { error: { code: 'not_found', message: 'Video job not found: vid_old' } } }
    }
    return undefined
  })
  await mkdir(path.join(env.root, 'input'), { recursive: true })
  await writeFile(path.join(env.root, 'input', 'face.png'), PNG_1X1)
  const built = await env.run(['refmod', 'build', '--name', 'hero_face', '--ref', 'face.png:1mp', '--concept', 'character', '--poll-interval', '0.05'])
  assert.equal(built.code, 0, built.err)
  assert.match(built.out, /--refmod hero_face:0.85/)
  assert.ok(refArgs.includes('--ref'))
  assert.match(refArgs[refArgs.indexOf('--ref') + 1], /face\.png:1mp$/)
  assert.equal(refArgs[refArgs.indexOf('-o') + 1], 'hero_face')

  const remix = await env.run(['video', 'remix', 'vid_old', '--prompt', '改成夜景'])
  assert.equal(remix.code, 2)
  assert.match(remix.err, /源视频/)
  assert.match(remix.err, /重新生成/)
})

test('guide command renders self-contained instructions with resolved paths and --profile examples', async (t) => {
  const env = await setupEnv(t)
  const zh = await env.run(['guide'])
  assert.equal(zh.code, 0)
  assert.match(zh.out, /# Tela Core 命令行指南（CLI 版）/)
  assert.ok(zh.out.includes(env.root.replaceAll('\\', '/') ) || zh.out.includes(env.root))
  assert.ok(zh.out.includes('tela-core image edit'))
  assert.ok(!zh.out.includes('cli.js" image edit'))
  assert.ok(!zh.out.includes('tela-core.exe" image edit'))
  assert.ok(!zh.out.includes('{cli}'))
  assert.ok(!zh.out.includes('{outputDir}'))
  assert.ok(!zh.out.includes('tela render'))

  const en = await env.run(['guide', '--lang', 'en'])
  assert.equal(en.code, 0)
  assert.match(en.out, /# Tela Core CLI guide \(for AI\)/)
  assert.ok(en.out.includes('tela-core video upscale'))
  assert.ok(!en.out.includes('{cli}'))
  assert.ok(!en.out.includes('{outputDir}'))
})

function requireWriteSync(filePath) {
  writeFileSync(filePath, MP4_BYTES)
}

test('end-to-end video upscale through real TelaCoreV2 obeys videoUpscale flag and ignores render switch', async (t) => {
  const fake = await startFakeTela()
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-agent-e2e-'))
  const spawnImpl = (exe, args, opts) => {
    const script = "const a=process.argv.slice(1);const i=a.indexOf('-o');if(i>=0){require('fs').writeFileSync(a[i+1],Buffer.from('upscaled-mp4'))}console.log('fake upscale ok')"
    return nodeSpawn(process.execPath, ['-e', script, ...args], opts)
  }
  const config = validateV2Config({
    schemaVersion: 2,
    server: { host: '127.0.0.1', port: 0, token: 'e2e-token' },
    tela: { mode: 'external', exe: process.execPath, baseUrl: fake.baseUrl, apiKey: 'tela-secret', healthTimeoutMs: 1000 },
    core: { dataDir: path.join(root, 'core-data') },
  }, { configPath: path.join(root, 'e2e-config.json') })
  const core = new TelaCoreV2({
    config,
    spawnImpl,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  })
  t.after(async () => {
    await core.stop().catch(() => undefined)
    await fake.close().catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  })
  await core.start({ port: 0, host: '127.0.0.1' })

  const auth = { Authorization: 'Bearer e2e-token', 'Content-Type': 'application/json' }
  const profileRes = await fetch(`${core.url}/v1/core/profiles`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ id: 'up-e2e', name: '超分方案E2E', uses: ['video.upscale'], startupArgs: ['--upscaler', 'relayvsr'] }),
  })
  assert.equal(profileRes.status, 201)
  await fetch(`${core.url}/v1/core/defaults`, {
    method: 'PUT', headers: auth, body: JSON.stringify({ defaults: { 'video.upscale': 'up-e2e' } }),
  })
  // Turn OFF legacy render switch while keeping videoUpscale ON.
  const featRes = await fetch(`${core.url}/v1/core/features`, {
    method: 'PUT', headers: auth, body: JSON.stringify({ features: { render: false } }),
  })
  assert.equal(featRes.status, 200)

  const configPath = path.join(root, 'e2e-config.json')
  await writeFile(configPath, JSON.stringify({ ...config, server: { ...config.server, port: core.port } }), 'utf8')

  await mkdir(path.join(root, 'input'), { recursive: true })
  await writeFile(path.join(root, 'input', 'in.mp4'), MP4_BYTES)

  const ioBox = makeIo()
  const code = await runAgentCommand('video', [
    'upscale', '--input', 'in.mp4',
    '--config', configPath, '--root', root, '--poll-interval', '0.05',
  ], ioBox.io)
  assert.equal(code, 0, ioBox.err)
  const produced = ioBox.out.trim()
  assert.ok(existsSync(produced), `expected produced file at ${produced}`)
  assert.equal(await readFile(produced, 'utf8'), 'upscaled-mp4')
  assert.ok(fake.captures.some((item) => item.path === '/free'), 'Core released serve VRAM before the upscale task')

  // videoUpscale OFF must block the semantic upscale task with 403 feature_disabled.
  await fetch(`${core.url}/v1/core/features`, {
    method: 'PUT', headers: auth, body: JSON.stringify({ features: { videoUpscale: false } }),
  })
  const blockedBox = makeIo()
  const blockedCode = await runAgentCommand('video', [
    'upscale', '--input', 'in.mp4',
    '--config', configPath, '--root', root, '--poll-interval', '0.05',
  ], blockedBox.io)
  assert.equal(blockedCode, 2)
  assert.match(blockedBox.err, /feature_disabled|开关/)
})

test('video wait translates 404 video job not found into clear task-lost guidance', async (t) => {
  const env = await setupEnv(t, (entry) => {
    if (entry.path === '/v1/videos/vid_gone') {
      return { status: 404, json: { error: { code: 'not_found', message: 'Video job not found: vid_gone' } } }
    }
    return undefined
  })
  const res = await env.run(['video', 'wait', 'vid_gone', '--poll-interval', '0.05'])
  assert.equal(res.code, 1)
  assert.match(res.err, /video_job_lost/)
  assert.match(res.err, /重新提交/)
  assert.doesNotMatch(res.err, /核对任务 id/)
})
