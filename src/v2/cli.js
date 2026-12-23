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
import { TelaCoreV2 } from './core.js'
import { isPortOpen } from './engine.js'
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

Official CLI-only tasks:
  task [--config <path>] [--no-wait] [--timeout-ms <n>] <command> [-- <official args...>]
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
  if (!values['tela-exe']) {
    throw new CoreError('invalid_option', 'init requires --tela-exe <path>')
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
      throw new Error(`task ${id} did not finish within ${timeoutMs} ms`)
    }
    await sleep(500)
  }
}

async function cmdTask(args) {
  const separator = args.indexOf('--')
  const coreArgs = separator >= 0 ? args.slice(0, separator) : args
  const telaArgs = separator >= 0 ? args.slice(separator + 1) : []
  const { values, positionals } = parseCommand(coreArgs, {
    config: { type: 'string' },
    json: { type: 'boolean' },
    'no-wait': { type: 'boolean' },
    'timeout-ms': { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  })
  if (values.help) {
    console.log(HELP)
    return
  }
  if (!positionals.length) {
    throw new CoreError('invalid_option', 'task needs an official command: render|refmod|pull|quantize|doctor')
  }
  if (positionals.length > 1) {
    throw new CoreError('invalid_option', 'Put official Tela CLI flags after --')
  }
  const command = positionals[0]
  const { config } = await loadConfigFromValues(values)
  const client = makeClient(config)
  const created = await client.request('/v1/tasks', { method: 'POST', body: { command, args: telaArgs } })
  if (values['no-wait'] || !created || !created.task) {
    printJson(created)
    return
  }
  const timeoutMs = intOption(values['timeout-ms'], 'timeout-ms', 0)
  printJson(await waitForTask(client, created.task.id, { timeoutMs }))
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
  console.error(`error: ${error && error.message ? error.message : String(error)}`)
  process.exitCode = 1
})
