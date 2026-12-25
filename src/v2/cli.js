#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { CoreError } from '../errors.js'
import {
  isTelaVersionSupported,
  MINIMUM_TELA_VERSION,
  parseTelaVersion,
  probeTelaVersion,
} from '../tela-version.js'
import {
  defaultConfigPath,
  initV2Config,
  loadV2Config,
} from './config.js'
import { runAgentCommand } from './agent_cli.js'
import { TelaCoreV2 } from './core.js'
import { isPortOpen } from './engine.js'
import { resolveMediaTool } from './media-tools.js'
import { CORE_VERSION } from './version.js'

const HELP = `tela-core ${CORE_VERSION} — official-capability control plane for sfumato-ai/tela

Usage:
  tela-core <command> [options]

Configuration:
  init --tela-exe <path> [--models-dir <dir>] [--cache-dir <dir>] [--mode managed|external]
       [--base-url <url>] [--api-key <key>] [--tela-host <host>] [--tela-port <n>]
       [--host <host>] [--port <n>] [--data-dir <dir>] [--startup-arg <arg> ...]
       [--allow-local-paths] [--no-start-free] [--idle-unload-seconds <n>]
       [--work-dir <dir>] [--config <path>] [--force]
  token [--config <path>]
  serve [--config <path>] [--host <host>] [--port <n>]
  doctor [--config <path>] [--json]

Core / official HTTP (requires a running Core server):
  status [--config <path>]
  models [--config <path>]
  engine start|stop|free|status [--config <path>]
  api <METHOD> <PATH> [--data <json> | --data-file <json-path>]
      [--form <name=value> ...] [--file <name=path> ...] [--use <use>] [--output <path>]

Agent semantic commands (see "guide"):
  guide [--lang zh|en]
  status --pretty | image gen|edit ... | video text|frame|ref|remake|remix|shots|upscale ...
  video wait|status|preview <job-id> | video list | refmod build|list | task wait <task-id>

Official CLI-only tasks:
  task [--config <path>] [--profile <id>] [--no-wait] [--timeout-ms <n>] <command> [-- <official args...>]
      <command>: render | refmod | pull | quantize | doctor
  tasks [--config <path>]
  task-status <id> [--config <path>]
  task-cancel <id> [--config <path>]
  task-events <id> [--config <path>]

Examples:
  tela-core init --tela-exe D:\\Tela\\bin\\tela.exe --models-dir D:\\Tela\\model
  tela-core serve
  tela-core api POST /v1/images/generations --data '{"model":"...","prompt":"..."}'
  tela-core api POST /v1/videos --use video.keyframe --data '{"prompt":"...","first_frame":"..."}'
  tela-core task render -- --checkpoint model.safetensors --prompt "..." -o out.png
`

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function intOption(value, name, fallback) {
  if (value === undefined) return fallback
  const number = Number(value)
  if (!Number.isInteger(number)) {
    throw new CoreError('invalid_option', `--${name} must be an integer`)
  }
  return number
}

function parseCommand(args, options) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true })
  } catch (error) {
    throw new CoreError('invalid_option', error.message)
  }
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
}

function displayHost(host) {
  if (!host || host === '0.0.0.0' || host === '::') return '127.0.0.1'
  return host
}

function serverUrl(config) {
  return `http://${displayHost(config.server.host)}:${config.server.port}`
}

function sseWrite(chunk) {
  process.stdout.write(chunk)
}

function consoleLogger() {
  return {
    debug() {},
    info(message) { console.log(message) },
    warn(message) { console.error(message) },
    error(message) { console.error(message) },
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function readJsonResponse(response, context) {
  const text = await response.text()
  let payload = null
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      if (response.ok) {
        throw new Error(`${context}: Core returned a non-JSON response`)
      }
    }
  }
  if (!response.ok) {
    const error = payload && payload.error
    const message = error && error.message
      ? `${error.code || 'request_failed'}: ${error.message}`
      : `request failed with HTTP ${response.status}`
    const failure = new Error(`${context}: ${message}`)
    failure.status = response.status
    failure.payload = payload
    throw failure
  }
  return payload
}

function makeClient(config, fetchImpl = globalThis.fetch) {
  const baseUrl = serverUrl(config)
  const headers = { Authorization: `Bearer ${config.server.token}` }
  return {
    baseUrl,
    token: config.server.token,
    headers,
    fetchImpl,
    async request(pathname, { method = 'GET', body, raw = false } = {}) {
      let response
      try {
        response = await fetchImpl(`${baseUrl}${pathname}`, {
          method,
          headers: {
            ...headers,
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        })
      } catch (error) {
        throw new Error(`Cannot reach Tela Core at ${baseUrl}: ${error.message}`)
      }
      if (raw) return response
      return readJsonResponse(response, `${method} ${pathname}`)
    },
  }
}

async function loadConfigFromValues(values) {
  const configPath = values.config ? path.resolve(values.config) : defaultConfigPath()
  const config = await loadV2Config(configPath)
  return { config, configPath }
}

async function cmdInit(args) {
  const { values } = parseCommand(args, {
    config: { type: 'string' },
    force: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
    mode: { type: 'string' },
    'tela-exe': { type: 'string' },
    'models-dir': { type: 'string' },
    'cache-dir': { type: 'string' },
    'base-url': { type: 'string' },
    'api-key': { type: 'string' },
    host: { type: 'string' },
    port: { type: 'string' },
    'tela-host': { type: 'string' },
    'tela-port': { type: 'string' },
    'data-dir': { type: 'string' },
    'startup-arg': { type: 'string', multiple: true },
    'allow-local-paths': { type: 'boolean' },
    'no-start-free': { type: 'boolean' },
    'idle-unload-seconds': { type: 'string' },
    'work-dir': { type: 'string' },
    'max-body-bytes': { type: 'string' },
    token: { type: 'string' },
  })
  if (values.help) {
    console.log(HELP)
    return
  }
  const mode = values.mode || 'managed'
  if (mode !== 'managed' && mode !== 'external') {
    throw new CoreError('invalid_option', '--mode must be "managed" or "external"')
  }
  if (mode === 'managed' && !values['tela-exe']) {
    throw new CoreError('invalid_option', 'managed init requires --tela-exe <path>')
  }
  if (mode === 'external' && !values['base-url']) {
    throw new CoreError('invalid_option', 'external mode requires --base-url <url>')
  }
  const configPath = values.config ? path.resolve(values.config) : defaultConfigPath()
  const { config } = await initV2Config({
    configPath,
    mode,
    telaExe: values['tela-exe'],
    modelsDir: values['models-dir'] || '',
    cacheDir: values['cache-dir'] || '',
    baseUrl: values['base-url'] || '',
    apiKey: values['api-key'] || '',
    host: values['tela-host'] || '127.0.0.1',
    port: intOption(values['tela-port'], 'tela-port', 8765),
    serverHost: values.host || '127.0.0.1',
    serverPort: intOption(values.port, 'port', 17870),
    dataDir: values['data-dir'] || undefined,
    startupArgs: values['startup-arg'] || [],
    maxBodyBytes: intOption(values['max-body-bytes'], 'max-body-bytes', undefined),
    startFree: !values['no-start-free'],
    idleUnloadSeconds: intOption(values['idle-unload-seconds'], 'idle-unload-seconds', 0),
    allowLocalPaths: Boolean(values['allow-local-paths']),
    workDir: values['work-dir'] || '',
    token: values.token || undefined,
    force: Boolean(values.force),
  })
  console.log(`Config written: ${configPath}`)
  console.log(`Mode: ${config.tela.mode}`)
  console.log('Start it with: tela-core serve --config <path>')
}

async function cmdServe(args) {
  const { values } = parseCommand(args, {
    config: { type: 'string' },
    host: { type: 'string' },
    port: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  })
  if (values.help) {
    console.log(HELP)
    return
  }
  const { config, configPath } = await loadConfigFromValues(values)
  const core = new TelaCoreV2({ config, configPath, logger: consoleLogger() })
  await core.start({
    port: intOption(values.port, 'port', config.server.port),
    host: values.host || config.server.host,
  })
  console.log(`Tela Core listening on ${core.url}`)
  console.log('Official A API and Core task API are available on this address.')
  console.log('Use `tela-core token --config <path>` to print the Core token.')
  let stopping = false
  const shutdown = async () => {
    if (stopping) return
    stopping = true
    try {
      await core.stop()
    } catch (error) {
      console.error(`shutdown error: ${error.message}`)
    }
    process.exit(0)
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  process.once('SIGBREAK', shutdown)
}

async function fetchHealth(url, apiKey) {
  const headers = {}
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(3000) })
  const text = await response.text()
  let payload = null
  try { payload = JSON.parse(text) } catch { /* not a Tela health response */ }
  return { response, payload }
}

async function cmdDoctor(args) {
  const { values } = parseCommand(args, {
    config: { type: 'string' },
    json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  })
  if (values.help) {
    console.log(HELP)
    return
  }
  const { config, configPath } = await loadConfigFromValues(values)
  const checks = []
  const check = (name, ok, detail, fatal = true) => checks.push({
    name,
    ok,
    fatal: ok ? false : fatal,
    detail: detail || '',
  })

  check('config', true, configPath)
  const exe = config.tela.exe || ''
  if (!exe) {
    check('tela-exe', false, 'tela.exe is not configured', false)
  } else if (!existsSync(exe)) {
    check('tela-exe', false, `not found: ${exe}`)
  } else {
    check('tela-exe', true, exe)
    try {
      const reported = await probeTelaVersion(exe)
      const version = parseTelaVersion(reported)
      check('tela-version', Boolean(version) && isTelaVersionSupported(version), version ? version.normalized : reported || 'unknown')
    } catch (error) {
      check('tela-version', false, `could not read --version: ${error.message}`)
    }
  }

  if (config.tela.mode === 'managed') {
    if (config.tela.modelsDir) {
      check('models-dir', existsSync(config.tela.modelsDir), config.tela.modelsDir)
    } else {
      check('models-dir', true, 'not configured; Tela will use its model-root defaults')
    }
    const portOpen = await isPortOpen(config.tela.host, config.tela.port)
    if (!portOpen) {
      check('tela-port', true, `${config.tela.host}:${config.tela.port} is free`)
    } else {
      try {
        const health = await fetchHealth(`http://${displayHost(config.tela.host)}:${config.tela.port}/health`, config.tela.apiKey)
        const version = health.payload && parseTelaVersion(health.payload.version)
        check('tela-port', health.response.ok && Boolean(health.payload && (health.payload.ok === true || health.payload.status === 'ok')),
          `in use; Tela health ${health.response.ok ? 'responded' : `HTTP ${health.response.status}`}; version ${version ? version.normalized : 'unknown'}`)
        if (version) check('running-tela-version', isTelaVersionSupported(version), version.normalized)
      } catch (error) {
        check('tela-port', false, `in use and does not answer /health: ${error.message}`)
      }
    }
  } else {
    try {
      const health = await fetchHealth(`${config.tela.baseUrl}/health`, config.tela.apiKey)
      const version = health.payload && parseTelaVersion(health.payload.version)
      check('external-tela', health.response.ok && Boolean(health.payload && (health.payload.ok === true || health.payload.status === 'ok')), `${config.tela.baseUrl} health ${health.response.status}`)
      if (version) check('external-tela-version', isTelaVersionSupported(version), version.normalized)
    } catch (error) {
      check('external-tela', false, `unreachable: ${error.message}`)
    }
  }

  const ffmpegPath = resolveMediaTool('ffmpeg', exe)
  const ffprobePath = resolveMediaTool('ffprobe', exe)
  check('ffmpeg', Boolean(ffmpegPath), ffmpegPath || 'not found; needed for image edit and video muxing (bundled next to tela.exe in offline full package)', false)
  check('ffprobe', Boolean(ffprobePath), ffprobePath || 'not found; needed to probe local image/video inputs (bundled next to tela.exe in offline full package)', false)

  const errors = checks.filter((item) => !item.ok && item.fatal)
  const warnings = checks.filter((item) => !item.ok && !item.fatal)
  const report = {
    ok: errors.length === 0,
    config: configPath,
    minimumTelaVersion: MINIMUM_TELA_VERSION,
    checks,
    errors: errors.length,
    warnings: warnings.length,
  }
  if (values.json) {
    printJson(report)
  } else {
    console.log('Tela Core doctor')
    console.log(`Config: ${configPath}`)
    for (const item of checks) {
      console.log(`${item.ok ? 'OK' : item.fatal ? 'ERROR' : 'WARN '} ${item.name}: ${item.detail}`)
    }
    console.log(report.ok ? 'OK' : 'FAILED')
  }
  if (!report.ok) process.exitCode = 1
}

async function cmdToken(args) {
  const { values } = parseCommand(args, {
    config: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  })
  if (values.help) {
    console.log(HELP)
    return
  }
  const { config } = await loadConfigFromValues(values)
  console.log(config.server.token)
}

async function cmdStatus(args) {
  const { values } = parseCommand(args, {
    config: { type: 'string' },
    json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  })
  if (values.help) {
    console.log(HELP)
    return
  }
  const { config } = await loadConfigFromValues(values)
  const client = makeClient(config)
  printJson(await client.request('/v1/core/status'))
}

async function cmdModels(args) {
  const { values } = parseCommand(args, {
    config: { type: 'string' },
    json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  })
  if (values.help) {
    console.log(HELP)
    return
  }
  const { config } = await loadConfigFromValues(values)
  const client = makeClient(config)
  printJson(await client.request('/v1/models'))
}

async function cmdEngine(args) {
  const { values, positionals } = parseCommand(args, {
    config: { type: 'string' },
    json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  })
  if (values.help) {
    console.log(HELP)
    return
  }
  const action = positionals[0]
  if (!['start', 'stop', 'free', 'status'].includes(action)) {
    throw new CoreError('invalid_option', 'engine requires one of: start, stop, free, status')
  }
  const { config } = await loadConfigFromValues(values)
  const client = makeClient(config)
  let result
  if (action === 'status') result = await client.request('/v1/core/status')
  else result = await client.request(`/v1/core/engine/${action}`, { method: 'POST' })
  printJson(result)
}

async function waitForTask(client, id, { timeoutMs = 0 } = {}) {
  const started = Date.now()
  for (;;) {
    const payload = await client.request(`/v1/tasks/${encodeURIComponent(id)}`)
    const task = payload && payload.task
    if (!task) throw new Error(`task ${id} disappeared`)
    if (['succeeded', 'failed', 'canceled'].includes(task.status)) return task
    if (timeoutMs > 0 && Date.now() - started > timeoutMs) {
      const err = new Error(`Task ${id} did not finish within ${timeoutMs} ms (still running in background)`)
      err.code = 'task_timeout'
      err.exitCode = 3
      err.taskId = id
      throw err
    }
    await sleep(500)
  }
}

function withTaskHint(err, code, message, hint, exitCode = 2) {
  const failure = err instanceof Error ? err : new Error(message)
  failure.code = code
  failure.message = message
  failure.hint = hint
  failure.exitCode = exitCode
  return failure
}

function mapTaskSubmitError(error) {
  const status = Number(error && error.status) || 0
  const apiErr = error && error.payload && error.payload.error
  const code = (apiErr && apiErr.code) || (error && error.code !== 'fetch failed' && error.code) || 'task_submit_failed'
  const detail = (apiErr && apiErr.message) || String((error && error.message) || error)
  if (code === 'render_profile_required') {
    return withTaskHint(
      error, code,
      '裸 task render 已停用，必须指定一个模型配置后才能渲染。',
      '在 render 前加 --profile <模型配置ID>（参数放在 -- 后面），例如：task --profile <id> render -- --prompt "一只猫" --size 1024x1024；或直接使用语义命令 image gen / video text。',
      2,
    )
  }
  if (code === 'profile_not_configured' || code === 'profile_not_found' || code === 'profile_use_mismatch') {
    return withTaskHint(
      error, code,
      `模型配置不可用：${detail}`,
      '确认 --profile 指向存在的模型配置，且该配置在界面「模型配置」中勾选了对应用途；也可先在界面绑定该用途的默认模型。',
      2,
    )
  }
  if (code === 'invalid_task' || code === 'invalid_runtime' || status === 400 || status === 409 || status === 422) {
    return withTaskHint(
      error, code === 'task_submit_failed' ? 'invalid_task' : code,
      `任务参数被拒绝：${detail}`,
      '检查 --profile 与 -- 后透传的官方参数写法（-- 前的选项只属于 tela-core）；可运行内置引擎 tela.exe <子命令> --help 对照官方参数。',
      2,
    )
  }
  if (!status && /Cannot reach Tela Core/i.test(detail)) {
    return withTaskHint(
      error, 'core_unreachable',
      `连不上 Tela Core 服务：${detail}`,
      '先确认 Tela Core 桌面端已打开（或已运行 tela-core serve），并用 --config 指定正确的 config.json。',
      2,
    )
  }
  return withTaskHint(
    error, code,
    `任务提交失败：${detail}`,
    '可查看 Tela Core 界面「日志」页排查服务端报错。',
    status >= 500 || status === 0 ? 1 : 2,
  )
}

async function cmdTask(args) {
  const separator = args.indexOf('--')
  const coreArgs = separator >= 0 ? args.slice(0, separator) : args
  const telaArgs = separator >= 0 ? args.slice(separator + 1) : []
  const { values, positionals } = parseCommand(coreArgs, {
    config: { type: 'string' },
    json: { type: 'boolean' },
    profile: { type: 'string' },
    'no-wait': { type: 'boolean' },
    'timeout-ms': { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  })
  if (values.help) {
    console.log(HELP)
    return
  }
  if (!positionals.length) {
    throw withTaskHint(
      new CoreError('invalid_command', ''),
      'invalid_command',
      'task 后需要跟一个官方子命令（render、refmod、pull、quantize、doctor）或 wait <任务id>。',
      '例如：tela-core task --profile <id> render -- --prompt "一只猫" --size 1024x1024',
      2,
    )
  }
  if (positionals.length > 1) {
    throw withTaskHint(
      new CoreError('invalid_command', ''),
      'invalid_command',
      `task 只接受 1 个官方子命令，多出了：${positionals.slice(1).join(' ')}。`,
      '官方引擎自身的参数请全部放在 -- 后面透传，例如：task render -- --steps 8 --size 1024x1024。',
      2,
    )
  }
  const command = positionals[0]
  const { config } = await loadConfigFromValues(values)
  const client = makeClient(config)
  let created
  try {
    created = await client.request('/v1/tasks', {
      method: 'POST',
      body: {
        command,
        args: telaArgs,
        ...(values.profile ? { profileId: values.profile } : {}),
      },
    })
  } catch (error) {
    throw mapTaskSubmitError(error)
  }
  if (values['no-wait'] || !created || !created.task) {
    printJson(created)
    return
  }
  const timeoutMs = intOption(values['timeout-ms'], 'timeout-ms', 0)
  const task = await waitForTask(client, created.task.id, { timeoutMs })
  printJson(task)
  if (task.status === 'failed' || task.status === 'canceled') {
    const tail = String(task.stderr || task.error || '').trim().split(/\r?\n/).filter(Boolean).pop() || '无 stderr 输出'
    const errText = task.status === 'canceled' ? '任务已被取消。' : `官方引擎子进程执行失败（退出码 ${task.exitCode}）：${tail}`
    process.stderr.write(`错误 [task_${task.status}] ${errText}\n下一步：完整 stdout/stderr 见上方 JSON 输出或界面「任务」页详情；若是选项不支持或模型不匹配，请检查所用模型配置的启动参数后重试。\n`)
    process.exitCode = 1
  }
}

async function cmdTasks(args) {
  const { values } = parseCommand(args, {
    config: { type: 'string' },
    json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  })
  if (values.help) {
    console.log(HELP)
    return
  }
  const { config } = await loadConfigFromValues(values)
  const client = makeClient(config)
  printJson(await client.request('/v1/tasks'))
}

async function cmdTaskStatus(args) {
  const { values, positionals } = parseCommand(args, {
    config: { type: 'string' },
    json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  })
  if (values.help) {
    console.log(HELP)
    return
  }
  const id = positionals[0]
  if (!id) throw new CoreError('invalid_option', 'task-status needs a task id')
  const { config } = await loadConfigFromValues(values)
  const client = makeClient(config)
  printJson(await client.request(`/v1/tasks/${encodeURIComponent(id)}`))
}

async function cmdTaskCancel(args) {
  const { values, positionals } = parseCommand(args, {
    config: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  })
  if (values.help) {
    console.log(HELP)
    return
  }
  const id = positionals[0]
  if (!id) throw new CoreError('invalid_option', 'task-cancel needs a task id')
  const { config } = await loadConfigFromValues(values)
  const client = makeClient(config)
  printJson(await client.request(`/v1/tasks/${encodeURIComponent(id)}/cancel`, { method: 'POST' }))
}

async function cmdTaskEvents(args) {
  const { values, positionals } = parseCommand(args, {
    config: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  })
  if (values.help) {
    console.log(HELP)
    return
  }
  const id = positionals[0]
  if (!id) throw new CoreError('invalid_option', 'task-events needs a task id')
  const { config } = await loadConfigFromValues(values)
  const client = makeClient(config)
  const response = await client.request(`/v1/tasks/${encodeURIComponent(id)}/events`, { raw: true })
  if (!response.ok) {
    const payload = await readJsonResponse(response, 'GET task events')
    printJson(payload)
    process.exitCode = 1
    return
  }
  if (!response.body) return
  for await (const chunk of response.body) sseWrite(Buffer.from(chunk))
}

async function cmdApi(args) {
  const { values, positionals } = parseCommand(args, {
    config: { type: 'string' },
    json: { type: 'boolean' },
    data: { type: 'string' },
    'data-file': { type: 'string' },
    form: { type: 'string', multiple: true },
    file: { type: 'string', multiple: true },
    use: { type: 'string' },
    output: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  })
  if (values.help) {
    console.log(HELP)
    return
  }
  const method = (positionals[0] || '').toUpperCase()
  const pathname = positionals[1]
  if (!/^[A-Z]+$/.test(method) || !pathname || !pathname.startsWith('/')) {
    throw new CoreError('invalid_option', 'api needs <METHOD> and an absolute <PATH>')
  }
  if (values.data !== undefined && values['data-file'] !== undefined) {
    throw new CoreError('invalid_option', 'Use either --data or --data-file')
  }
  const { config } = await loadConfigFromValues(values)
  const client = makeClient(config)
  const form = values.form || []
  const files = values.file || []
  const headers = { ...client.headers }
  if (values.use !== undefined) headers['X-Tela-Core-Use'] = values.use
  let body
  if (form.length || files.length) {
    if (values.data !== undefined || values['data-file'] !== undefined) {
      throw new CoreError('invalid_option', 'Use JSON data or multipart form/file options, not both')
    }
    const multipart = new FormData()
    for (const item of form) {
      const index = item.indexOf('=')
      if (index <= 0) throw new CoreError('invalid_option', '--form needs name=value')
      multipart.append(item.slice(0, index), item.slice(index + 1))
    }
    for (const item of files) {
      const index = item.indexOf('=')
      if (index <= 0) throw new CoreError('invalid_option', '--file needs field=path')
      const field = item.slice(0, index)
      const filePath = item.slice(index + 1)
      const buffer = await readFile(filePath)
      multipart.append(field, new Blob([buffer]), path.basename(filePath))
    }
    body = multipart
  } else if (values.data !== undefined || values['data-file'] !== undefined) {
    let parsed
    try {
      const raw = values['data-file'] !== undefined
        ? await readFile(values['data-file'], 'utf8')
        : values.data
      parsed = JSON.parse(raw)
    } catch (error) {
      throw new CoreError('invalid_json', `Invalid JSON request body: ${error.message}`)
    }
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(parsed)
  }
  let response
  try {
    response = await fetch(`${client.baseUrl}${pathname}`, {
      method,
      headers,
      ...(body !== undefined && method !== 'GET' && method !== 'HEAD' ? { body } : {}),
    })
  } catch (error) {
    throw new Error(`Cannot reach Tela Core at ${client.baseUrl}: ${error.message}`)
  }
  const bytes = Buffer.from(await response.arrayBuffer())
  if (values.output) {
    await writeFile(values.output, bytes)
    if (!response.ok) process.exitCode = 1
    console.log(`${response.status} ${response.statusText || ''} (${bytes.length} bytes) -> ${values.output}`.trim())
    return
  }
  const text = bytes.toString('utf8')
  if (values.json) {
    try { printJson(JSON.parse(text)) } catch { process.stdout.write(text.endsWith('\n') ? text : `${text}\n`) }
  } else {
    process.stdout.write(text.endsWith('\n') ? text : `${text}\n`)
  }
  if (!response.ok) process.exitCode = 1
}

async function main() {
  const raw = process.argv.slice(2)
  if (!raw.length || raw[0] === '--help' || raw[0] === '-h' || raw[0] === 'help') {
    console.log(HELP)
    return
  }
  if (raw[0] === '--version' || raw[0] === 'version') {
    console.log(CORE_VERSION)
    return
  }
  const [command, ...args] = raw
  if (['guide', 'image', 'video', 'refmod', 'task', 'status'].includes(command)) {
    const handled = await runAgentCommand(command, args)
    if (handled !== null) {
      if (handled !== 0) process.exitCode = handled
      return
    }
  }
  switch (command) {
    case 'init': await cmdInit(args); break
    case 'serve': await cmdServe(args); break
    case 'doctor': await cmdDoctor(args); break
    case 'token': await cmdToken(args); break
    case 'status': await cmdStatus(args); break
    case 'models': await cmdModels(args); break
    case 'engine': await cmdEngine(args); break
    case 'task': await cmdTask(args); break
    case 'tasks': await cmdTasks(args); break
    case 'task-status': await cmdTaskStatus(args); break
    case 'task-cancel': await cmdTaskCancel(args); break
    case 'task-events': await cmdTaskEvents(args); break
    case 'api': await cmdApi(args); break
    default:
      throw new CoreError('invalid_command', `Unknown command: ${command}\n\n${HELP}`)
  }
}

main().catch((error) => {
  if (process.argv[2] === 'task') {
    const code = (error && error.code) || 'task_error'
    let hint = (error && error.hint) || ''
    let message = (error && error.message) || String(error)
    if (code === 'task_timeout') {
      const id = (error && error.taskId) || ''
      message = `等待任务超时，后台任务仍在运行：${id}`
      hint = `稍后执行 task-status ${id} 查看进度或取消任务，不要重复提交。`
    }
    if (!hint) hint = '请检查 task 命令参数后重试（运行 tela-core task --help 查看用法）。'
    const exitCode = typeof error?.exitCode === 'number' ? error.exitCode : 2
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify({ ok: false, code, message, hint, exitCode }, null, 2))
    } else {
      console.error(`错误 [${code}] ${message}\n下一步：${hint}`)
    }
    process.exitCode = exitCode
    return
  }
  console.error(`error: ${error && error.message ? error.message : String(error)}`)
  process.exitCode = 1
})
