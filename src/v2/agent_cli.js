import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { defaultConfigPath, loadV2Config } from './config.js'
import { AGENT_GUIDE_EN, AGENT_GUIDE_ZH } from './agent_guide_text.js'

const MAX_EMBED_FILE_BYTES = 160 * 1024 * 1024
const DEFAULT_IMAGE_TIMEOUT_S = 900
const DEFAULT_VIDEO_TIMEOUT_S = 1800
const REQUEST_TIMEOUT_MS = 30000

const USE_LABELS = {
  'image.generate': '生成图片 (image.generate)',
  'image.edit': '编辑图片 (image.edit)',
  'video.text': '文生视频 (video.text)',
  'video.keyframe': '首尾帧图生视频 (video.keyframe)',
  'video.reference': '参考生视频 (video.reference)',
  'video.remake': '视频编辑 / Remake (video.remake)',
  'video.remix': 'Remix 二创 (video.remix)',
  'video.upscale': '视频高清化 (video.upscale)',
}

const USE_FEATURE_KEYS = {
  'image.generate': 'imageGenerate',
  'image.edit': 'imageEdit',
  'video.text': 'videoText',
  'video.keyframe': 'videoKeyframe',
  'video.reference': 'videoReference',
  'video.remake': 'videoRemake',
  'video.remix': 'videoRemix',
  'video.upscale': 'videoUpscale',
}

const FEATURE_LABELS = {
  imageGenerate: '生成图片',
  imageEdit: '编辑图片',
  videoText: '文生视频',
  videoKeyframe: '图生视频（首尾帧）',
  videoReference: '参考生视频',
  videoRemake: '视频编辑（Remake）',
  videoRemix: 'Remix 二创',
  videoUpscale: '视频高清化',
  render: '旧渲染通道（render）',
  video: '视频生成',
}

const BLOCKED_OPTION_KEYS = new Set([
  'quant', 'reset', 'preset', 'models', 'text-encoder', 'tokenizer', 'act-scales',
  'hessians', 'capture-hessians', 'format', 'hadamard', 'device', 'encode-cache',
  'preload-codecs', 'strict-fastpath', 'one-shot', 'decode', 'vram-budget',
  'ram-budget', 'spill-dir', 'gpu-limit', 'preview', 'residency', 'cuda-graph',
  'vae', 'video-vae', 'video-vae-decode', 'image-vae', 'audio-vae', 'dwd-adapter',
  'plato-key', 'prompt-refs', 'stop-after-step', 'stop-preview', 'save-request',
  'av-lambda', 'keep-int8-blocks', 'refiner-residency', 'qkv-chunk',
])

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp'])

const MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
}

export class AgentError extends Error {
  constructor(code, message, hint = '', { exitCode = 2, details } = {}) {
    super(message)
    this.name = 'AgentError'
    this.code = code
    this.hint = hint
    this.exitCode = exitCode
    this.details = details
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function parseOptions(args, spec) {
  try {
    return parseArgs({ args, options: spec, allowPositionals: true, strict: true })
  } catch (error) {
    throw new AgentError('invalid_option', `参数格式有误：${error.message}`, '可运行 tela-core --help 或 tela-core guide 查看子命令参数。')
  }
}

function commonSpec(extra = {}) {
  return {
    config: { type: 'string' },
    root: { type: 'string' },
    profile: { type: 'string' },
    out: { type: 'string' },
    'out-dir': { type: 'string' },
    overwrite: { type: 'boolean' },
    'local-paths': { type: 'boolean' },
    json: { type: 'boolean' },
    lang: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
    ...extra,
  }
}

function numberOption(value, label, { integer = false, min = -Infinity, max = Infinity, fallback } = {}) {
  if (value === undefined || value === null || value === '') return fallback
  const num = Number(value)
  if (!Number.isFinite(num) || (integer && !Number.isInteger(num)) || num < min || num > max) {
    throw new AgentError('invalid_option', `--${label} 的值「${value}」无效（需为${integer ? '整数' : '数字'}，范围 ${min}..${max}）。`)
  }
  return num
}

export function resolveCoreRoot(values = {}) {
  const override = values.root || process.env.TELA_CORE_ROOT_DIR
  if (override && override.trim()) return path.resolve(override.trim())
  const execName = path.basename(process.execPath).toLowerCase()
  if (execName.startsWith('tela-core')) {
    const execDir = path.dirname(process.execPath)
    return path.basename(execDir).toLowerCase() === 'core' ? path.dirname(execDir) : execDir
  }
  let dir = path.dirname(path.resolve(process.argv[1] || process.cwd()))
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(path.join(dir, 'src', 'v2', 'cli.js')) && existsSync(path.join(dir, 'package.json'))) {
      return dir
    }
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}

function currentCliInvocation() {
  const execName = path.basename(process.execPath).toLowerCase()
  const quote = (part) => `"${String(part).replaceAll('"', '\\"')}"`
  if (execName.startsWith('tela-core')) return quote(process.execPath)
  const script = process.argv[1] ? path.resolve(process.argv[1]) : 'src/v2/cli.js'
  return `${quote(process.execPath)} ${quote(script)}`
}

async function createContext(values) {
  const configPath = values.config ? path.resolve(values.config) : defaultConfigPath()
  let config
  try {
    config = await loadV2Config(configPath)
  } catch (error) {
    throw new AgentError(
      'config_not_found',
      `读不到 Tela Core 的配置文件：${configPath}（${error.message}）`,
      '请先启动 Tela Core 桌面应用完成初始化，或用 --config <配置文件路径> 指定当前实例的 config.json。',
    )
  }
  const host = !config.server.host || config.server.host === '0.0.0.0' || config.server.host === '::'
    ? '127.0.0.1'
    : config.server.host
  const baseUrl = `http://${host}:${config.server.port}`
  const rootDir = resolveCoreRoot(values)
  return {
    config,
    configPath,
    baseUrl,
    token: config.server.token,
    rootDir,
    inputDir: config.core?.inputDir ? path.resolve(config.core.inputDir) : path.join(rootDir, 'input'),
    outputDir: values['out-dir']
      ? path.resolve(values['out-dir'])
      : (config.core?.outputDir
          ? path.resolve(config.core.outputDir)
          : (config.tela?.outputDir ? path.resolve(config.tela.outputDir) : path.join(rootDir, 'output'))),
    cli: currentCliInvocation(),
  }
}

async function ensureDirs(ctx) {
  await mkdir(ctx.inputDir, { recursive: true })
  await mkdir(ctx.outputDir, { recursive: true })
}

function fillTemplate(template, ctx) {
  return template
    .trim()
    .replaceAll('{cli}', ctx ? ctx.cli : currentCliInvocation())
    .replaceAll('{baseUrl}', ctx ? ctx.baseUrl : '')
    .replaceAll('{configPath}', ctx ? ctx.configPath : '')
    .replaceAll('{inputDir}', ctx ? ctx.inputDir : '')
    .replaceAll('{outputDir}', ctx ? ctx.outputDir : '')
}

function headersFor(ctx, extra = {}) {
  const clientName = String(process.env.TELACORE_CLIENT_NAME || 'tela-core-cli').trim() || 'tela-core-cli'
  return { Authorization: `Bearer ${ctx.token}`, 'X-Tela-Core-Client': clientName, ...extra }
}

async function rawFetch(ctx, pathnameOrUrl, { method = 'GET', body, extraHeaders = {}, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  let url = pathnameOrUrl
  if (/^https?:\/\//i.test(pathnameOrUrl)) {
    // Never leak the Core token to another host: re-anchor same-origin paths onto Core.
    const parsed = new URL(pathnameOrUrl)
    url = `${ctx.baseUrl}${parsed.pathname}${parsed.search}`
  } else if (!pathnameOrUrl.startsWith('/')) {
    url = `${ctx.baseUrl}/${pathnameOrUrl}`
  } else {
    url = `${ctx.baseUrl}${pathnameOrUrl}`
  }
  let response
  try {
    response = await fetch(url, {
      method,
      headers: headersFor(ctx, body !== undefined ? { 'Content-Type': 'application/json', ...extraHeaders } : extraHeaders),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (error && error.name === 'TimeoutError') {
      throw new AgentError(
        'request_timeout',
        `等待 Tela Core 响应超时（超过 ${Math.round(timeoutMs / 1000)} 秒）。`,
        '检查 Tela Core 是否卡死或引擎负载过高；视频任务建议用 --timeout 加长等待时间，或先 --no-wait 再续等。',
        { exitCode: 3 },
      )
    }
    throw new AgentError(
      'core_unreachable',
      `连不上 Tela Core（${ctx.baseUrl}）。`,
      '请先打开 Tela Core 桌面应用并确认 Core 服务已启动，再重试本命令。',
    )
  }
  const buffer = Buffer.from(await response.arrayBuffer())
  return { response, buffer }
}

async function requestJson(ctx, pathname, { method = 'GET', body, extraHeaders = {}, timeoutMs = REQUEST_TIMEOUT_MS, context = {}, metaOut = null } = {}) {
  const { response, buffer } = await rawFetch(ctx, pathname, { method, body, extraHeaders, timeoutMs })
  if (metaOut && typeof metaOut === 'object') {
    metaOut.activityId = response.headers.get('x-tela-core-activity-id') || metaOut.activityId || null
    metaOut.profileId = response.headers.get('x-tela-core-profile-id') || metaOut.profileId || null
  }
  const text = buffer.toString('utf8')
  let payload = null
  try { payload = text ? JSON.parse(text) : null } catch { payload = null }
  if (!response.ok) {
    const errObj = payload && payload.error ? payload.error : null
    const code = (errObj && errObj.code) || `http_${response.status}`
    const rawMessage = (errObj && errObj.message) || text.slice(0, 300) || `HTTP ${response.status}`
    throw await translateHttpError(ctx, { code, rawMessage, status: response.status, context })
  }
  return payload
}

async function buildProfileContextNote(ctx, use) {
  try {
    const data = await requestJson(ctx, '/v1/core/profiles')
    const profiles = data.profiles || []
    const candidates = profiles.filter((p) => Array.isArray(p.uses) && p.uses.includes(use))
    if (candidates.length) {
      return `支持该用途的现有配置有：${candidates.map((p) => `${p.name}(${p.id})`).join('、')}。`
    }
    return profiles.length
      ? '现有配置都没有声明支持这个用途（可到模型配置里给配置勾选该用途）。'
      : '当前还没有任何模型配置，需要先在界面「模型配置」里新建。'
  } catch {
    return ''
  }
}

async function translateHttpError(ctx, { code, rawMessage, status, context }) {
  const use = context.use
  if (status === 401 || code === 'invalid_api_key' || code === 'unauthorized') {
    return new AgentError('auth_failed', 'Core 令牌校验失败（401）：CLI 读到的 token 与正在运行的 Core 不一致。', `请确认加了 --config "${ctx.configPath}"，或重启一次 Tela Core 应用后重试。`)
  }
  if (code === 'profile_not_configured') {
    const label = USE_LABELS[use] || (rawMessage.match(/for (\S+)/)?.[1] || use || '该用途')
    const note = use ? await buildProfileContextNote(ctx, use) : ''
    return new AgentError(
      code,
      `用途「${label}」还没有绑定默认模型配置。`,
      `${note}两种解法：1) 在 Tela Core 界面「默认模型」为该用途选上配置；2) 本次命令加 --profile <配置名> 指定。也可先跑 status --pretty 查看绑定。`,
    )
  }
  if (code === 'profile_use_mismatch') {
    return new AgentError(code, `指定的模型配置不支持当前用途：${rawMessage}`, `换一个声明了该用途的配置（--profile <配置名>），或去掉 --profile 使用界面绑定的默认模型。`)
  }
  if (code === 'profile_not_found') {
    return new AgentError(code, `找不到指定的模型配置：${rawMessage}`, '运行 status --pretty 查看现有配置的名称和 id。')
  }
  if (code === 'feature_disabled') {
    const keyMatch = rawMessage.match(/"([^"]+)"/)
    const key = keyMatch ? keyMatch[1] : ''
    const friendlyKey = FEATURE_LABELS[key] || USE_LABELS[key] || FEATURE_LABELS[context.use] || key || '该能力'
    return new AgentError(code, `「${friendlyKey}」在 Tela Core 界面里被开关关闭了。`, '请到仪表盘「默认模型」卡片的对应用途处打开能力开关（或改用其他用途），开关关闭期间 Core 不会执行该能力。')
  }
  if (code === 'render_profile_required') {
    return new AgentError(code, '旧的裸渲染通道已停用，不能不带模型配置直接调用。', '请使用具体的语义子命令（例如 video upscale），或去界面为对应用途绑定模型。')
  }
  if (code === 'use_required' || code === 'invalid_use') {
    return new AgentError(code, `用途标识有误：${rawMessage}`, '视频子命令会自动带上正确用途；如用 --use 覆盖过，请检查拼写（如 video.keyframe）。')
  }
  if (code === 'source_runtime_mismatch') {
    return new AgentError(
      code,
      `源视频所在模型配置与本次 Remix 目标配置不同，切配置会让引擎里的源任务失效。${rawMessage}`,
      '请把 video.remix 的默认模型或 --profile 指定成与源视频一致的配置；若源视频已另存为本地文件，改用支持文件输入的命令（如 video remake）处理。',
    )
  }
  if (status === 404 && context.isRemix) {
    return new AgentError('remix_source_missing', '找不到源视频，或者源视频已不在当前常驻引擎保留的任务里（例如引擎重启/切换过配置）。', '先用 video text / video frame 重新生成源视频，拿到新的 vid_... 后紧接着运行 video remix。')
  }
  if (status === 404 && (context.videoJob || /video job not found/i.test(rawMessage))) {
    return new AgentError(
      'video_job_lost',
      `当前引擎里已找不到该视频任务（通常是引擎中途重启、切换了模型配置或被内部清理）：${rawMessage}`,
      '内存中的原任务已无法恢复，请直接重新提交原生成命令（不是核对 id 就能找回）；可用 video list 确认引擎当前保留的任务。',
      { exitCode: 1 },
    )
  }
  if (status === 404) {
    return new AgentError('not_found', `资源不存在（404）：${rawMessage}`, '核对任务 id 是否正确（可用 video list 查看当前引擎保留的视频任务）。')
  }
  if (status === 409 && code === 'profile_in_use') {
    return new AgentError(code, `操作冲突：${rawMessage}`, '该配置仍被默认模型绑定引用，请先在界面更换默认绑定。')
  }
  if (/(ffprobe|ffmpeg)/i.test(rawMessage) && /not found/i.test(rawMessage)) {
    return new AgentError(
      'media_tool_missing',
      `引擎处理图片/视频素材需要 ffmpeg / ffprobe，当前未找到：${rawMessage}`,
      '请把 ffmpeg.exe 和 ffprobe.exe 放到引擎 tela.exe 所在目录（或加入系统 PATH），也可设置 TELA_FFMPEG / TELA_FFPROBE 环境变量指向它们；若修改环境变量需重启引擎后重试。',
      { exitCode: 2 },
    )
  }
  if (/unsupported .* option/i.test(rawMessage)) {
    return new AgentError(
      'unsupported_profile_option',
      `当前模型配置含有该模型不支持的启动参数：${rawMessage}`,
      '请到界面「模型配置」页编辑当前用途所用的配置，在启动参数里去掉或替换上面提示的不支持选项（各模型支持的选项白名单不同），保存后重试。',
      { exitCode: 2 },
    )
  }
  if (status === 400 || status === 422) {
    let tip = ''
    if (/17k|multiple of 17|frames/i.test(rawMessage)) tip = '提示：帧数通常需满足 17k+5（如 73、90→90 不符可用 73/107/124），或改用 --seconds。'
    else if (/size|multiple of 32|multiple of 16|dimension/i.test(rawMessage)) tip = '提示：尺寸需满足模型倍数要求（H3 一般为 32 的倍数），或写 "0.92mp" 这类 mp 值。'
    else if (/shots/i.test(rawMessage)) tip = '提示：shots（多镜头剧本）与顶层 prompt 不能同时传。'
    else if (/remake/i.test(rawMessage)) tip = '提示：Remake 需要恰好 1 个引导视频和至少 1 张参考图（或 RefMod），并确认模型配置里配的是 viggle-remake 模型。'
    return new AgentError(code, `请求参数被引擎拒绝：${rawMessage}`, `${tip} 可运行 status --pretty 确认当前用途绑定的模型是否匹配本命令。`)
  }
  return new AgentError(code, `Tela Core 返回错误（HTTP ${status}）：${rawMessage}`, '可查看 Tela Core 界面「日志」页排查。', { exitCode: status >= 500 ? 1 : 2 })
}

async function resolveProfileSelector(ctx, selector, requiredUse) {
  const data = await requestJson(ctx, '/v1/core/profiles')
  const profiles = data.profiles || []
  const listText = profiles.length
    ? profiles.map((p) => `${p.name}(${p.id})`).join('、')
    : '（当前没有任何配置）'
  if (!selector) return null
  let matches = profiles.filter((p) => p.id === selector)
  if (!matches.length) matches = profiles.filter((p) => p.name === selector)
  if (!matches.length) {
    const lower = selector.toLowerCase()
    matches = profiles.filter((p) => String(p.name || '').toLowerCase() === lower)
  }
  if (!matches.length) {
    throw new AgentError('profile_not_found', `--profile 找不到配置「${selector}」。`, `现有配置：${listText}。`)
  }
  if (matches.length > 1) {
    throw new AgentError('ambiguous_profile', `配置名「${selector}」对应多个配置，无法确定用哪个。`, `请改用配置 id：${matches.map((p) => p.id).join('、')}。`)
  }
  const profile = matches[0]
  if (requiredUse && !(Array.isArray(profile.uses) && profile.uses.includes(requiredUse))) {
    const okOthers = profiles.filter((p) => p.id !== profile.id && Array.isArray(p.uses) && p.uses.includes(requiredUse))
    throw new AgentError(
      'profile_use_mismatch',
      `配置「${profile.name}」的用途标签为 [${(profile.uses || []).join(', ')}]，不包含本命令需要的「${requiredUse}」。`,
      okOthers.length
        ? `支持该用途的现有配置有：${okOthers.map((p) => `${p.name}(${p.id})`).join('、')}。`
        : '请去掉 --profile 使用界面默认绑定，或到模型配置里为该配置勾选对应用途。',
    )
  }
  return profile
}

function resolveInputFile(fileSpec, ctx, label = '文件') {
  if (!fileSpec || typeof fileSpec !== 'string') {
    throw new AgentError('invalid_option', `缺少${label}路径。`)
  }
  const candidates = path.isAbsolute(fileSpec)
    ? [fileSpec]
    : [path.resolve(process.cwd(), fileSpec), path.join(ctx.inputDir, fileSpec)]
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return path.resolve(candidate)
  }
  throw new AgentError(
    'file_not_found',
    `找不到${label}：${fileSpec}`,
    `查找过的位置：${candidates.join('；')}。可把素材放进输入素材目录（${ctx.inputDir}）后只写文件名，或写完整路径。`,
  )
}

function fileToDataUri(absPath) {
  const size = statSync(absPath).size
  if (size > MAX_EMBED_FILE_BYTES) {
    throw new AgentError(
      'file_too_large',
      `文件过大（${Math.round(size / 1024 / 1024)}MB）：${absPath}`,
      '请先把素材压缩或剪短（单文件建议不超过 160MB），或加 --local-paths 直传本机路径（需引擎开启允许本地路径）。',
    )
  }
  const ext = path.extname(absPath).toLowerCase()
  const mime = MIME_TYPES[ext] || 'application/octet-stream'
  const b64 = readFileSync(absPath).toString('base64')
  return `data:${mime};base64,${b64}`
}

function splitRefModifier(spec) {
  const str = String(spec)
  const colonIdx = str.indexOf(':', /^[A-Za-z]:[\\/]/.test(str) ? 2 : 0)
  if (colonIdx < 0) return { filePart: str, suffixParts: [] }
  const filePart = str.slice(0, colonIdx)
  const suffixParts = str.slice(colonIdx + 1).split(':').filter(Boolean)
  return { filePart, suffixParts }
}

function mediaValue(fileSpec, ctx, localPaths) {
  const absPath = resolveInputFile(fileSpec, ctx)
  return localPaths ? absPath : fileToDataUri(absPath)
}

function refValue(refSpec, ctx, localPaths) {
  const { filePart, suffixParts } = splitRefModifier(refSpec)
  if (!suffixParts.length) return mediaValue(filePart, ctx, localPaths)
  const obj = { data: mediaValue(filePart, ctx, localPaths) }
  for (const part of suffixParts) {
    if (part === 'prompt') {
      obj.prompt_only = true
    } else if (/^(\d*\.?\d+mp|\d+x\d+|w[\d.,-]*)$/i.test(part) && !/^w/i.test(part)) {
      obj.size = part
    } else if (/^w[\d.,-]+$/i.test(part)) {
      if (localPaths) {
        // Local path strings support suffix modifiers directly; rebuild below.
        return `${resolveInputFile(filePart, ctx)}:${suffixParts.join(':')}`
      }
      throw new AgentError(
        'unsupported_ref_modifier',
        `--ref 的窗口修饰符 :${part} 需要配合本地路径使用。`,
        '加 --local-paths（需引擎开启允许本地路径），或改用 --extra 传 refs。',
      )
    } else {
      if (localPaths) return `${resolveInputFile(filePart, ctx)}:${suffixParts.join(':')}`
      throw new AgentError('unsupported_ref_modifier', `--ref 修饰符 :${part} 无法与内嵌上传同时使用，请加 --local-paths 或去掉该修饰符。`)
    }
  }
  return obj
}

function readPrompt(value, ctx) {
  if (value === undefined || value === null) return undefined
  if (value.startsWith('@')) {
    const promptPath = resolveInputFile(value.slice(1), ctx, '提示词文件')
    return readFileSync(promptPath).toString('utf8').trim()
  }
  return value
}

function buildOptionsList(values) {
  const options = []
  for (const item of values.option || []) {
    const eq = item.indexOf('=')
    if (eq <= 0) {
      throw new AgentError('invalid_option', `--option 需要 key=value 格式：「${item}」。`)
    }
    const key = item.slice(0, eq).trim()
    if (BLOCKED_OPTION_KEYS.has(key)) {
      throw new AgentError(
        'blocked_option',
        `--option 不能传启动级参数「${key}」。`,
        '该参数属于模型启动配置，请写到界面「模型配置」的启动参数里（预览请改用 --preview / --preview-mode）。',
      )
    }
    options.push(item)
  }
  for (const refmod of values.refmod || []) {
    options.push(`refmod=${refmod}`)
  }
  return options
}

function mergeExtra(body, values) {
  if (values.extra === undefined) return body
  let parsed
  try { parsed = JSON.parse(values.extra) } catch (error) {
    throw new AgentError('invalid_option', `--extra 不是合法 JSON：${error.message}`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AgentError('invalid_option', '--extra 必须是 JSON 对象，例如 \'{"cfg":1.0}\'。')
  }
  return { ...body, ...parsed }
}

async function uniquePath(targetPath, overwrite) {
  await mkdir(path.dirname(targetPath), { recursive: true })
  if (overwrite || !existsSync(targetPath)) return targetPath
  const ext = path.extname(targetPath)
  const stem = path.basename(targetPath, ext)
  for (let i = 1; i < 100000; i += 1) {
    const candidate = path.join(path.dirname(targetPath), `${stem}_${i}${ext}`)
    if (!existsSync(candidate)) return candidate
  }
  throw new AgentError('output_conflict', `无法为输出路径找到不重名的文件名：${targetPath}`)
}

function defaultOutBase(prefix, idPart, ext = '.png') {
  const safe = String(idPart || Date.now()).replace(/[^A-Za-z0-9._-]/g, '_')
  return `${prefix}-${safe}${ext}`
}

function resolveOutTarget(values, ctx, defaultName, ext = '.png') {
  if (values.out) {
    const resolved = path.resolve(values.out)
    if (/[\\/]$/.test(values.out) || (existsSync(resolved) && statSync(resolved).isDirectory())) {
      return path.join(resolved, defaultName)
    }
    return resolved
  }
  return path.join(values['out-dir'] ? path.resolve(values['out-dir']) : ctx.outputDir, defaultName)
}

function emitResult(values, stdout, jsonValue, textLines) {
  if (values.json) stdout.write(`${JSON.stringify(jsonValue, null, 2)}\n`)
  else stdout.write(`${textLines.join('\n')}\n`)
}

function progressLog(stderr, line) {
  stderr.write(`${line}\n`)
}

function profileHeaders(profileId) {
  return profileId ? { 'X-Tela-Core-Profile': profileId } : {}
}

async function extractImageBuffers(ctx, payload) {
  const items = Array.isArray(payload && payload.data) ? payload.data : []
  if (!items.length) {
    throw new AgentError('unexpected_response', '引擎没有返回图片数据。', '可查看引擎日志确认模型是否正常执行。', { exitCode: 1 })
  }
  const results = []
  for (const item of items) {
    if (item && item.b64_json) {
      results.push({ buffer: Buffer.from(item.b64_json, 'base64'), id: item.id })
    } else if (item && item.url) {
      if (String(item.url).startsWith('data:')) {
        const idx = String(item.url).indexOf('base64,')
        results.push({ buffer: Buffer.from(String(item.url).slice(idx + 7), 'base64'), id: item.id })
      } else {
        const parsed = new URL(item.url, ctx.baseUrl)
        const { response, buffer } = await rawFetch(ctx, `${parsed.pathname}${parsed.search}`, { timeoutMs: 60000 })
        if (!response.ok) {
          throw new AgentError('download_failed', `图片已生成但下载失败（HTTP ${response.status}）：${item.url}`, '引擎可能已淘汰该临时图片，请重新生成并缩短两次操作的间隔。', { exitCode: 1 })
        }
        const idMatch = parsed.pathname.match(/\/v1\/images\/([^/]+)\/content/)
        results.push({ buffer, id: item.id || (idMatch ? idMatch[1] : null) })
      }
    }
  }
  return results
}

async function cmdImageGen(ctx, args, { stdout, stderr }) {
  const { values } = parseOptions(args, commonSpec({
    prompt: { type: 'string' },
    size: { type: 'string' },
    seed: { type: 'string' },
    n: { type: 'string' },
    model: { type: 'string' },
    ref: { type: 'string', multiple: true },
    refmod: { type: 'string', multiple: true },
    option: { type: 'string', multiple: true },
    extra: { type: 'string' },
    timeout: { type: 'string' },
  }))
  if (values.help) return printCommandHelp('image gen', stdout)
  const prompt = readPrompt(values.prompt, ctx)
  if (!prompt) throw new AgentError('invalid_option', 'image gen 必须提供 --prompt。', '例如 --prompt "一只猫坐在窗台"（也支持 --prompt @提示词.txt）。')
  await ensureDirs(ctx)
  const profile = await resolveProfileSelector(ctx, values.profile, 'image.generate')
  const use = 'image.generate'
  let body = {
    prompt,
    response_format: 'url',
  }
  if (values.size) body.size = values.size
  const seed = numberOption(values.seed, 'seed', { integer: true })
  if (seed !== undefined) body.seed = seed
  const n = numberOption(values.n, 'n', { integer: true, min: 1, max: 16 })
  if (n !== undefined) body.n = n
  if (values.model) body.model = values.model
  if (values.ref && values.ref.length) body.refs = values.ref.map((r) => refValue(r, ctx, values['local-paths']))
  const options = buildOptionsList(values)
  if (options.length) body.options = options
  body = mergeExtra(body, values)
  const timeoutMs = numberOption(values.timeout, 'timeout', { min: 0.05, fallback: DEFAULT_IMAGE_TIMEOUT_S }) * 1000
  progressLog(stderr, `[image gen] 已提交到用途「生成图片」，等待出图（超时 ${Math.round(timeoutMs / 1000)} 秒）…`)
  const metaOut = {}
  const payload = await requestJson(ctx, '/v1/images/generations', {
    method: 'POST',
    body,
    extraHeaders: profileHeaders(profile && profile.id),
    timeoutMs,
    context: { use },
    metaOut,
  })
  const images = await extractImageBuffers(ctx, payload)
  const files = []
  const baseTarget = path.resolve(resolveOutTarget(values, ctx, defaultOutBase('image', images[0].id || `${Date.now()}`)))
  for (let i = 0; i < images.length; i += 1) {
    const target = multiTarget(baseTarget, i)
    const finalPath = await uniquePath(target, values.overwrite)
    await writeFile(finalPath, images[i].buffer)
    files.push(finalPath)
  }
  await reportActivity(ctx, { activityId: metaOut.activityId, file: files[0] })
  emitResult(values, stdout, { ok: true, files }, files)
}

function multiTarget(baseTarget, index) {
  if (index === 0) return baseTarget
  const ext = path.extname(baseTarget)
  const stem = path.basename(baseTarget, ext)
  return path.join(path.dirname(baseTarget), `${stem}_${index + 1}${ext}`)
}

async function cmdImageEdit(ctx, args, { stdout, stderr }) {
  const { values } = parseOptions(args, commonSpec({
    image: { type: 'string', multiple: true },
    prompt: { type: 'string' },
    mask: { type: 'string' },
    'mask-invert': { type: 'boolean' },
    'mask-grow': { type: 'string' },
    'mask-feather': { type: 'string' },
    denoise: { type: 'string' },
    size: { type: 'string' },
    seed: { type: 'string' },
    n: { type: 'string' },
    model: { type: 'string' },
    ref: { type: 'string', multiple: true },
    refmod: { type: 'string', multiple: true },
    option: { type: 'string', multiple: true },
    extra: { type: 'string' },
    timeout: { type: 'string' },
  }))
  if (values.help) return printCommandHelp('image edit', stdout)
  if (!values.image || !values.image.length) {
    throw new AgentError('invalid_option', 'image edit 必须至少提供一张 --image。', '可多次传 --image 上传多张参考图。')
  }
  const prompt = readPrompt(values.prompt, ctx)
  if (!prompt) throw new AgentError('invalid_option', 'image edit 必须提供 --prompt（描述要改成什么样）。')
  await ensureDirs(ctx)
  const profile = await resolveProfileSelector(ctx, values.profile, 'image.edit')
  let body = { prompt }
  const imageValues = values.image.map((p) => mediaValue(p, ctx, values['local-paths']))
  if (imageValues.length === 1) body.image = imageValues[0]
  else body.images = imageValues
  if (values.mask) {
    body.mask = mediaValue(values.mask, ctx, values['local-paths'])
  } else if (values['mask-invert'] || values['mask-grow'] !== undefined || values['mask-feather'] !== undefined) {
    throw new AgentError('invalid_option', '使用了 --mask-invert / --mask-grow / --mask-feather 时必须同时传 --mask。')
  }
  if (values['mask-invert']) body.mask_invert = true
  const maskGrow = numberOption(values['mask-grow'], 'mask-grow', { integer: true, min: 0, max: 256 })
  if (maskGrow !== undefined) body.mask_grow = maskGrow
  const maskFeather = numberOption(values['mask-feather'], 'mask-feather', { integer: true, min: 0, max: 256 })
  if (maskFeather !== undefined) body.mask_feather = maskFeather
  const options = buildOptionsList(values)
  if (values.denoise !== undefined) {
    const denoise = numberOption(values.denoise, 'denoise', { min: 0.01, max: 1 })
    options.push(`denoise=${denoise}`)
  }
  if (options.length) body.options = options
  if (values.size) body.size = values.size
  const seed = numberOption(values.seed, 'seed', { integer: true })
  if (seed !== undefined) body.seed = seed
  const n = numberOption(values.n, 'n', { integer: true, min: 1, max: 16 })
  if (n !== undefined) body.n = n
  if (values.model) body.model = values.model
  if (values.ref && values.ref.length) body.refs = values.ref.map((r) => refValue(r, ctx, values['local-paths']))
  body = mergeExtra(body, values)
  const timeoutMs = numberOption(values.timeout, 'timeout', { min: 0.05, fallback: DEFAULT_IMAGE_TIMEOUT_S }) * 1000
  progressLog(stderr, `[image edit] 已提交到用途「编辑图片」，等待出图（超时 ${Math.round(timeoutMs / 1000)} 秒）…`)
  const metaOut = {}
  const payload = await requestJson(ctx, '/v1/images/edits', {
    method: 'POST',
    body,
    extraHeaders: profileHeaders(profile && profile.id),
    timeoutMs,
    context: { use: 'image.edit' },
    metaOut,
  })
  const images = await extractImageBuffers(ctx, payload)
  const files = []
  const baseTarget = path.resolve(resolveOutTarget(values, ctx, defaultOutBase('edit', images[0].id || `${Date.now()}`)))
  for (let i = 0; i < images.length; i += 1) {
    const target = multiTarget(baseTarget, i)
    const finalPath = await uniquePath(target, values.overwrite)
    await writeFile(finalPath, images[i].buffer)
    files.push(finalPath)
  }
  await reportActivity(ctx, { activityId: metaOut.activityId, file: files[0] })
  emitResult(values, stdout, { ok: true, files }, files)
}

function videoCommonSpec(extra = {}) {
  return commonSpec({
    prompt: { type: 'string' },
    size: { type: 'string' },
    seconds: { type: 'string' },
    frames: { type: 'string' },
    seed: { type: 'string' },
    audio: { type: 'string' },
    model: { type: 'string' },
    ref: { type: 'string', multiple: true },
    refmod: { type: 'string', multiple: true },
    option: { type: 'string', multiple: true },
    'window-frames': { type: 'string' },
    'window-overlap': { type: 'string' },
    'window-blend': { type: 'string' },
    'window-rope': { type: 'string' },
    preview: { type: 'boolean' },
    'preview-mode': { type: 'string' },
    timeout: { type: 'string' },
    'poll-interval': { type: 'string' },
    'no-wait': { type: 'boolean' },
    extra: { type: 'string' },
    ...extra,
  })
}

function buildVideoBody(ctx, values, { requirePrompt = true } = {}) {
  const body = {}
  const prompt = readPrompt(values.prompt, ctx)
  if (prompt) body.prompt = prompt
  else if (requirePrompt) throw new AgentError('invalid_option', '该视频子命令必须提供 --prompt（可用 @文件.txt 读取提示词文件）。')
  if (values.size) body.size = values.size
  const seconds = numberOption(values.seconds, 'seconds', { min: 0.1 })
  if (seconds !== undefined) body.seconds = seconds
  const frames = numberOption(values.frames, 'frames', { integer: true, min: 1 })
  if (frames !== undefined) body.frames = frames
  const seed = numberOption(values.seed, 'seed', { integer: true })
  if (seed !== undefined) body.seed = seed
  if (values.audio) body.audio = values.audio
  if (values.model) body.model = values.model
  if (values.ref && values.ref.length) body.refs = values.ref.map((r) => refValue(r, ctx, values['local-paths']))
  if (values['window-frames'] !== undefined) body.window_frames = numberOption(values['window-frames'], 'window-frames', { integer: true, min: 39 })
  if (values['window-overlap'] !== undefined) body.window_overlap = numberOption(values['window-overlap'], 'window-overlap', { integer: true, min: 0 })
  if (values['window-blend']) body.window_blend = values['window-blend']
  if (values['window-rope']) body.window_rope = values['window-rope']
  body.preview = values['preview-mode'] || (values.preview ? 'auto' : 'off')
  const options = buildOptionsList(values)
  if (options.length) body.options = options
  return mergeExtra(body, values)
}

function previewEnabled(values) {
  const mode = values['preview-mode'] || (values.preview ? 'auto' : 'off')
  return mode !== 'off' && mode !== 'none' && mode !== false
}

function previewPathFor(targetOut) {
  const ext = path.extname(targetOut)
  return `${targetOut.slice(0, targetOut.length - ext.length)}_preview.png`
}

async function recordJob(ctx, record) {
  try {
    const jobsDir = path.join(ctx.outputDir, '.jobs')
    await mkdir(jobsDir, { recursive: true })
    const targetFile = path.join(jobsDir, `${record.jobId}.json`)
    let previous = {}
    try {
      const existing = JSON.parse(await readFile(targetFile, 'utf8'))
      if (existing && typeof existing === 'object') previous = existing
    } catch { /* first write or unreadable old record */ }
    // Merge so completion/timeout updates never erase use, previewFile, etc.
    await writeFile(targetFile, `${JSON.stringify({ ...previous, ...record }, null, 2)}\n`, 'utf8')
  } catch {
    // Best-effort recovery record; never fail generation over it.
  }
}

async function reportActivity(ctx, { activityId = null, jobId = null, file = '' } = {}) {
  if (!file || (!activityId && !jobId)) return
  try {
    await requestJson(ctx, '/v1/core/activity/report', {
      method: 'POST',
      body: { activityId, jobId, file: path.resolve(file) },
      timeoutMs: 10000,
    })
  } catch {
    // Best-effort ledger enrichment; never fail generation over it.
  }
}

async function fetchVideoJob(ctx, id) {
  const payload = await requestJson(ctx, `/v1/videos/${encodeURIComponent(id)}`, { context: { videoJob: true } })
  return payload && payload.video ? payload.video : payload
}

async function waitVideoJob(ctx, values, id, { stdout, stderr, previewOutPath, outTarget, activityId = null }) {
  const timeoutMs = numberOption(values.timeout, 'timeout', { min: 0.05, fallback: DEFAULT_VIDEO_TIMEOUT_S }) * 1000
  const pollMs = numberOption(values['poll-interval'], 'poll-interval', { min: 0.05, fallback: 2 }) * 1000
  const started = Date.now()
  let lastLine = ''
  let previewRequested = Boolean(previewOutPath)
  let previewWritten = ''
  for (;;) {
    const job = await fetchVideoJob(ctx, id)
    const status = job.status || 'unknown'
    const progress = job.progress !== undefined && job.progress !== null ? ` ${job.progress}%` : ''
    const line = `[video ${id}] ${status}${progress}`
    if (line !== lastLine) {
      progressLog(stderr, line)
      lastLine = line
    }
    if (previewRequested && job.preview_available && status === 'in_progress') {
      try {
        const { response, buffer } = await rawFetch(ctx, `/v1/videos/${encodeURIComponent(id)}/preview`, { timeoutMs: 20000 })
        if (response.ok && buffer.length > 0) {
          await mkdir(path.dirname(previewOutPath), { recursive: true })
          await writeFile(previewOutPath, buffer)
          previewWritten = previewOutPath
        }
      } catch {
        // Preview is best-effort while in_progress.
      }
    }
    if (status === 'completed') {
      const { response, buffer } = await rawFetch(ctx, `/v1/videos/${encodeURIComponent(id)}/content`, { timeoutMs: 120000 })
      if (!response.ok) {
        throw new AgentError('download_failed', `视频已完成但下载 MP4 失败（HTTP ${response.status}）。`, `稍后执行 video wait ${id} --out <路径> 重试下载。`, { exitCode: 1 })
      }
      await mkdir(path.dirname(outTarget), { recursive: true })
      await writeFile(outTarget, buffer)
      await recordJob(ctx, { kind: 'video', jobId: id, status, file: outTarget, updatedAt: new Date().toISOString() })
      await reportActivity(ctx, { activityId, jobId: id, file: outTarget })
      return { jobId: id, file: outTarget, previewFile: previewWritten || undefined, job }
    }
    if (status === 'failed' || status === 'canceled') {
      await recordJob(ctx, { kind: 'video', jobId: id, status, updatedAt: new Date().toISOString() })
      const errText = job.error
        ? (typeof job.error === 'string' ? job.error : (job.error.message || JSON.stringify(job.error)))
        : '引擎未给出具体原因'
      throw new AgentError(
        'video_failed',
        `视频生成${status === 'canceled' ? '被取消' : '失败'}（${id}）：${errText}`,
        '可对照官方模型要求检查提示词、尺寸和参考图格式；引擎详细日志见 Tela Core 界面「日志」页。',
        { exitCode: 1, details: { jobId: id } },
      )
    }
    if (Date.now() - started > timeoutMs) {
      await recordJob(ctx, { kind: 'video', jobId: id, status, updatedAt: new Date().toISOString() })
      throw new AgentError(
        'video_timeout',
        `已等待 ${Math.round(timeoutMs / 1000)} 秒，视频任务尚未完成（引擎内仍在运行，未被取消）：${id}`,
        `稍后用 ${ctx.cli} video wait ${id} --out "${outTarget}" 继续等并下载（加 --timeout <秒> 可延长单次等待）。`,
        { exitCode: 3, details: { jobId: id } },
      )
    }
    await sleep(pollMs)
  }
}

async function submitVideo(ctx, values, body, use, { stdout, stderr }) {
  await ensureDirs(ctx)
  const profile = await resolveProfileSelector(ctx, values.profile, use)
  const headers = { ...profileHeaders(profile && profile.id), 'X-Tela-Core-Use': use }
  const metaOut = {}
  const payload = await requestJson(ctx, '/v1/videos', {
    method: 'POST',
    body,
    extraHeaders: headers,
    timeoutMs: 120000,
    context: { use },
    metaOut,
  })
  const id = payload && (payload.id || (payload.video && payload.video.id))
  if (!id) {
    throw new AgentError('unexpected_response', '提交视频成功但未拿到任务 id。', `返回内容：${JSON.stringify(payload).slice(0, 300)}`, { exitCode: 1 })
  }
  const defaultName = `${id}.mp4`
  const outTarget = values.noWait ? path.resolve(values.out || path.join(ctx.outputDir, defaultName)) : path.resolve(resolveOutTarget(values, ctx, defaultName, '.mp4'))
  // Preview path is tied to the final non-colliding output path, so resolve it up front.
  const reservedOut = values.noWait ? outTarget : await uniquePath(outTarget, values.overwrite)
  const previewOutPath = previewEnabled(values) ? previewPathFor(reservedOut) : null
  await recordJob(ctx, {
    kind: 'video',
    jobId: id,
    use,
    status: 'queued',
    intendedFile: reservedOut,
    previewFile: previewOutPath || undefined,
    activityId: metaOut.activityId || undefined,
    createdAt: new Date().toISOString(),
  })
  progressLog(stderr, `JOB_ID=${id}`)
  progressLog(stderr, `[video] 已提交到「${USE_LABELS[use] || use}」，jobId=${id}，防丢记录已写入 ${path.join(ctx.outputDir, '.jobs', `${id}.json`)}`)
  if (values['no-wait']) {
    emitResult(values, stdout, {
      ok: true,
      jobId: id,
      status: payload.status || 'queued',
      resumeCommand: `${ctx.cli} video wait ${id}`,
    }, [id])
    return
  }
  const done = await waitVideoJob(ctx, values, id, { stdout, stderr, previewOutPath, outTarget: reservedOut, activityId: metaOut.activityId })
  emitResult(values, stdout, { ok: true, jobId: id, file: done.file, ...(done.previewFile ? { previewFile: done.previewFile } : {}) }, [done.file])
}

async function cmdVideo(ctx, sub, args, io) {
  const { stdout, stderr } = io
  if (sub === 'list') {
    const { values } = parseOptions(args, commonSpec())
    const payload = await requestJson(ctx, '/v1/videos?limit=30&order=desc')
    const list = payload && Array.isArray(payload.data) ? payload.data : (Array.isArray(payload) ? payload : [])
    if (values.json) emitResult(values, stdout, payload, [])
    else emitResult(values, stdout, list, list.length
      ? list.map((j) => `${j.id}  ${j.status}${j.progress !== undefined ? ` (${j.progress}%)` : ''}`)
      : ['当前引擎没有保留的视频任务。'])
    return
  }
  if (['wait', 'status', 'preview'].includes(sub)) {
    const { values, positionals } = parseOptions(args, commonSpec({
      timeout: { type: 'string' },
      'poll-interval': { type: 'string' },
      preview: { type: 'boolean' },
      'preview-mode': { type: 'string' },
    }))
    const id = positionals[0]
    if (!id) throw new AgentError('invalid_option', `video ${sub} 需要视频任务 id（vid_...）。`, '可运行 video list 查看当前引擎保留的任务。')
    await ensureDirs(ctx)
    if (sub === 'status') {
      const job = await fetchVideoJob(ctx, id)
      stdout.write(`${JSON.stringify(job, null, 2)}\n`)
      return
    }
    if (sub === 'preview') {
      const target = resolveOutTarget(values, ctx, `${id}_preview.png`)
      const finalPath = await uniquePath(target, values.overwrite)
      const { response, buffer } = await rawFetch(ctx, `/v1/videos/${encodeURIComponent(id)}/preview`, { timeoutMs: 30000 })
      if (response.status === 404) {
        throw new AgentError('preview_unavailable', `任务 ${id} 当前没有可拉的预览帧（尚未生成出第一帧预览，或任务已结束）。`, '生成中稍等片刻再拉；若已结束，请用 video wait 或直接下载成品 MP4。', { exitCode: 1 })
      }
      if (!response.ok) {
        throw new AgentError('preview_failed', `拉取预览帧失败（HTTP ${response.status}）。`, '确认任务仍在引擎中且未重启过引擎。', { exitCode: 1 })
      }
      await writeFile(finalPath, buffer)
      emitResult(values, stdout, { ok: true, file: finalPath }, [finalPath])
      return
    }
    // wait
    const defaultName = `${id}.mp4`
    const outTarget = await uniquePath(resolveOutTarget(values, ctx, defaultName, '.mp4'), values.overwrite)
    const previewOut = previewEnabled(values) ? previewPathFor(outTarget) : null
    const done = await waitVideoJob(ctx, values, id, { stdout, stderr, previewOutPath: previewOut, outTarget })
    emitResult(values, stdout, { ok: true, jobId: id, file: done.file }, [done.file])
    return
  }
  if (sub === 'remix') {
    const { values, positionals } = parseOptions(args, videoCommonSpec())
    const id = positionals[0]
    if (!id) throw new AgentError('invalid_option', 'video remix 需要在子命令后写源视频任务 id（vid_...）。', '例如 video remix vid_abc123 --prompt "把场景改成夜晚"。')
    const prompt = readPrompt(values.prompt, ctx)
    if (!prompt) throw new AgentError('invalid_option', 'video remix 必须提供 --prompt（要在原视频基础上改什么）。')
    await ensureDirs(ctx)
    const body = { prompt }
    if (values.size) body.size = values.size
    const seed = numberOption(values.seed, 'seed', { integer: true })
    if (seed !== undefined) body.seed = seed
    const mergedBody = mergeExtra(body, values)
    const profile = await resolveProfileSelector(ctx, values.profile, 'video.remix')
    progressLog(stderr, `[video remix] 基于源任务 ${id} 提交二创…`)
    const metaOut = {}
    const payload = await requestJson(ctx, `/v1/videos/${encodeURIComponent(id)}/remix`, {
      method: 'POST',
      body: mergedBody,
      extraHeaders: profileHeaders(profile && profile.id),
      timeoutMs: 120000,
      context: { use: 'video.remix', isRemix: true },
      metaOut,
    })
    const newId = payload && payload.id
    if (!newId) throw new AgentError('unexpected_response', 'Remix 已提交但未返回新任务 id。', JSON.stringify(payload).slice(0, 300), { exitCode: 1 })
    const outTarget = await uniquePath(resolveOutTarget(values, ctx, `${newId}.mp4`, '.mp4'), values.overwrite)
    await recordJob(ctx, { kind: 'video', jobId: newId, remixedFrom: id, activityId: metaOut.activityId || undefined, status: 'queued', createdAt: new Date().toISOString() })
    progressLog(stderr, `JOB_ID=${newId}`)
    if (values['no-wait']) {
      emitResult(values, stdout, { ok: true, jobId: newId, resumeCommand: `${ctx.cli} video wait ${newId}` }, [newId])
      return
    }
    const done = await waitVideoJob(ctx, values, newId, { stdout, stderr, previewOutPath: null, outTarget, activityId: metaOut.activityId })
    emitResult(values, stdout, { ok: true, jobId: newId, file: done.file }, [done.file])
    return
  }
  if (sub === 'upscale') {
    return cmdVideoUpscale(ctx, args, io)
  }
  const specs = {
    text: { use: 'video.text', label: 'video text' },
    frame: { use: 'video.keyframe', label: 'video frame' },
    ref: { use: 'video.reference', label: 'video ref' },
    remake: { use: 'video.remake', label: 'video remake' },
    shots: { use: 'video.text', label: 'video shots' },
  }
  const meta = specs[sub]
  if (!meta) {
    throw new AgentError('invalid_command', `未知视频子命令「${sub || ''}」。`, '可用：text、frame、ref、remake、remix、shots、upscale、wait、status、preview、list。')
  }
  if (sub === 'shots') return cmdVideoShots(ctx, meta, args, io)

  const extraSpec = sub === 'frame'
    ? { 'first-frame': { type: 'string' }, 'last-frame': { type: 'string' } }
    : sub === 'remake'
      ? { guide: { type: 'string' }, pins: { type: 'string' } }
      : {}
  const { values } = parseOptions(args, videoCommonSpec(extraSpec))
  const body = buildVideoBody(ctx, values, { requirePrompt: sub !== 'frame' })

  if (sub === 'frame') {
    if (!values['first-frame']) throw new AgentError('invalid_option', 'video frame 必须提供 --first-frame <首帧图片>。')
    body.first_frame = mediaValue(values['first-frame'], ctx, values['local-paths'])
    if (values['last-frame']) body.last_frame = mediaValue(values['last-frame'], ctx, values['local-paths'])
  } else if (sub === 'ref') {
    if (!body.refs || !body.refs.length) {
      throw new AgentError('invalid_option', 'video ref 至少需要传一个 --ref（参考图 / 参考视频 / 参考音频）。')
    }
  } else if (sub === 'remake') {
    if (!values.guide) throw new AgentError('invalid_option', 'video remake 必须提供 --guide <引导视频路径>（恰好一个）。')
    const guideValue = mediaValue(values.guide, ctx, values['local-paths'])
    const existingRefs = body.refs || []
    body.refs = [guideValue, ...existingRefs]
    if (!existingRefs.length && !body.options?.some((o) => o.startsWith('refmod='))) {
      throw new AgentError('invalid_option', 'video remake 除了 --guide 引导视频外，还需要至少一个 --ref 参考图或 --refmod。', '例如 --ref person.png，或 --refmod hero:0.85。')
    }
    if (values.pins) body.pins = values.pins
  }
  await submitVideo(ctx, values, body, meta.use, io)
}

async function cmdVideoShots(ctx, meta, args, io) {
  const { values } = parseOptions(args, videoCommonSpec({
    file: { type: 'string' },
    shots: { type: 'string' },
    use: { type: 'string' },
  }))
  if (values.prompt !== undefined) {
    throw new AgentError('invalid_option', 'video shots 不能同时传顶层 --prompt。', '请把每个镜头的提示词写在 board.json 的每个 shot 对象里的 "prompt" 字段中。')
  }
  const raw = values.shots !== undefined
    ? values.shots
    : (values.file ? (await readFile(resolveInputFile(values.file, ctx, '分镜 JSON 文件'))).toString('utf8') : null)
  if (!raw) throw new AgentError('invalid_option', 'video shots 需要提供 --file <board.json>（也可放在 input 目录）或 --shots <JSON>。')
  let parsed
  try { parsed = JSON.parse(raw) } catch (error) {
    throw new AgentError('invalid_option', `分镜 JSON 解析失败：${error.message}`)
  }
  const shots = Array.isArray(parsed) ? parsed : parsed && parsed.shots
  if (!Array.isArray(shots) || !shots.length) {
    throw new AgentError('invalid_option', '分镜内容必须是非空数组，或形如 {"shots":[...]}。')
  }
  if (shots.length > 64) {
    throw new AgentError('invalid_option', `分镜最多支持 64 个镜头，当前有 ${shots.length} 个。`, '请拆成多次提交。')
  }
  const cleanShots = shots.map((shot, index) => {
    if (!shot || typeof shot !== 'object' || Array.isArray(shot)) {
      throw new AgentError('invalid_option', `第 ${index + 1} 个镜头不是 JSON 对象。`)
    }
    if (typeof shot.prompt !== 'string' || !shot.prompt.trim()) {
      throw new AgentError('invalid_option', `第 ${index + 1} 个镜头缺少 "prompt" 文本。`)
    }
    const item = { ...shot }
    if (item.ref !== undefined) {
      const refs = Array.isArray(item.ref) ? item.ref : [item.ref]
      item.ref = refs.map((r) => (typeof r === 'string' ? refValue(r, ctx, values['local-paths']) : r))
    }
    for (const key of ['first_frame', 'last_frame']) {
      if (typeof item[key] === 'string' && !['prev', 'chain', 'none', 'off'].includes(item[key])) {
        item[key] = mediaValue(item[key], ctx, values['local-paths'])
      }
    }
    return item
  })
  let body = buildVideoBody(ctx, values, { requirePrompt: false })
  delete body.prompt
  body = { ...body, shots: cleanShots }
  const use = values.use || meta.use
  await submitVideo(ctx, values, body, use, io)
}

async function cmdVideoUpscale(ctx, args, io) {
  const { values, positionals } = parseOptions(args, commonSpec({
    input: { type: 'string' },
    upscaler: { type: 'string' },
    prompt: { type: 'string' },
    ref: { type: 'string', multiple: true },
    size: { type: 'string' },
    seed: { type: 'string' },
    timeout: { type: 'string' },
    'poll-interval': { type: 'string' },
    'no-wait': { type: 'boolean' },
  }))
  const inputSpec = values.input || positionals[0]
  if (!inputSpec) {
    throw new AgentError('invalid_option', 'video upscale 需要 --input <待超分视频或图片路径>。', '也可以把素材放进 input 目录后只写文件名。')
  }
  await ensureDirs(ctx)
  const absInput = resolveInputFile(inputSpec, ctx, '待超分素材')
  const inputExt = path.extname(absInput).toLowerCase()
  const defaultExt = IMAGE_EXTENSIONS.has(inputExt) ? '.png' : '.mp4'
  const profile = await resolveProfileSelector(ctx, values.profile, 'video.upscale')
  const cliArgs = ['-i', absInput]
  if (values.upscaler) cliArgs.push('--upscaler', values.upscaler)
  const prompt = readPrompt(values.prompt, ctx)
  if (prompt) cliArgs.push('--prompt', prompt)
  for (const r of values.ref || []) {
    const { filePart, suffixParts } = splitRefModifier(r)
    cliArgs.push('--ref', `${resolveInputFile(filePart, ctx)}${suffixParts.length ? `:${suffixParts.join(':')}` : ''}`)
  }
  if (values.size) cliArgs.push('--size', values.size)
  const seed = numberOption(values.seed, 'seed', { integer: true })
  if (seed !== undefined) cliArgs.push('--seed', String(seed))

  const defaultName = defaultOutBase('upscale', path.basename(absInput, inputExt), defaultExt)
  const outTarget = values.noWait
    ? path.resolve(values.out || path.join(ctx.outputDir, defaultName))
    : path.resolve(resolveOutTarget(values, ctx, defaultName, defaultExt))
  const targetOut = values.noWait ? outTarget : await uniquePath(outTarget, values.overwrite)
  cliArgs.push('-o', targetOut)

  const body = {
    command: 'render',
    use: 'video.upscale',
    args: cliArgs,
    ...(profile ? { profileId: profile.id } : {}),
  }
  const created = await requestJson(ctx, '/v1/tasks', {
    method: 'POST',
    body,
    context: { use: 'video.upscale' },
  })
  const task = created && created.task
  if (!task || !task.id) throw new AgentError('unexpected_response', '提交高清化任务失败。', JSON.stringify(created).slice(0, 300), { exitCode: 1 })
  await recordJob(ctx, { kind: 'task', jobId: task.id, use: 'video.upscale', status: 'queued', intendedFile: targetOut, createdAt: new Date().toISOString() })
  progressLog(io.stderr, `TASK_ID=${task.id}`)
  progressLog(io.stderr, `[video upscale] 高清化已提交（按界面「视频高清化」模型配置执行），taskId=${task.id}`)
  if (values['no-wait']) {
    emitResult(values, io.stdout, { ok: true, taskId: task.id, resumeCommand: `${ctx.cli} task wait ${task.id}` }, [task.id])
    return
  }
  const finished = await waitTaskRecord(ctx, values, task.id, io.stderr)
  const produced = await locateTaskOutput(finished, targetOut)
  await recordJob(ctx, { kind: 'task', jobId: task.id, status: finished.status, file: produced, updatedAt: new Date().toISOString() })
  emitResult(values, io.stdout, { ok: true, taskId: task.id, file: produced }, [produced])
}

async function locateTaskOutput(task, expectedOut) {
  if (existsSync(expectedOut)) return path.resolve(expectedOut)
  // Official Tela auto-bumps "-o" with _00001 when a file appears concurrently.
  const ext = path.extname(expectedOut)
  const stem = path.basename(expectedOut, ext)
  for (let i = 1; i < 50; i += 1) {
    const candidate = path.join(path.dirname(expectedOut), `${stem}_${String(i).padStart(5, '0')}${ext}`)
    if (existsSync(candidate)) return candidate
  }
  const combined = `${task.stdout || ''}\n${task.stderr || ''}`
  const lines = combined.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const match = lines[i].match(/([A-Za-z]:[\\/][^\s"']+\.(?:mp4|png|jpg|jpeg|webp))/i)
    if (match && existsSync(match[1])) return path.resolve(match[1])
  }
  throw new AgentError(
    'output_missing',
    `高清化进程已结束，但在预期位置没找到输出文件：${expectedOut}`,
    '请运行 task-status 或查看该任务输出日志，确认模型是否实际执行了超分（而不是因缺少参数提前退出）。',
    { exitCode: 1, details: { stdoutTail: (task.stdout || '').slice(-1500), stderrTail: (task.stderr || '').slice(-1500) } },
  )
}

function sanitizeLogLines(text, maxLines = 6) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l
      .replace(/(--api-key(?:\s+|=))\S+/gi, '$1***')
      .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***'))
    .slice(-maxLines)
    .join('\n')
}

async function waitTaskRecord(ctx, values, id, stderr = process.stderr) {
  const timeoutMs = numberOption(values.timeout, 'timeout', { min: 0.05, fallback: DEFAULT_VIDEO_TIMEOUT_S }) * 1000
  const pollMs = numberOption(values['poll-interval'], 'poll-interval', { min: 0.05, fallback: 2 }) * 1000
  const started = Date.now()
  let lastLine = ''
  for (;;) {
    const payload = await requestJson(ctx, `/v1/tasks/${encodeURIComponent(id)}`)
    const task = payload && payload.task
    if (!task) throw new AgentError('task_not_found', `找不到任务 ${id}。`, '核对任务 id。')
    const line = `[task ${id}] ${task.status}`
    if (line !== lastLine) {
      progressLog(stderr, line)
      lastLine = line
    }
    if (['succeeded', 'failed', 'canceled'].includes(task.status)) {
      if (task.status !== 'succeeded') {
        const detail = (task.error && task.error.message) || `exitCode=${task.exitCode}`
        const logTail = sanitizeLogLines(task.stderr || task.stdout)
        throw new AgentError(
          'task_failed',
          `任务执行${task.status === 'canceled' ? '被取消' : '失败'}（${id}）：${detail}`,
          logTail ? `最近日志摘要：\n${logTail}` : '可到 Tela Core「任务」页查看该任务的完整日志。',
          { exitCode: 1, details: { taskId: id } },
        )
      }
      return task
    }
    if (Date.now() - started > timeoutMs) {
      throw new AgentError(
        'task_timeout',
        `已等待 ${Math.round(timeoutMs / 1000)} 秒任务仍未完成（后台任务未被取消）：${id}`,
        `稍后用 ${ctx.cli} task wait ${id} 继续等。`,
        { exitCode: 3, details: { taskId: id } },
      )
    }
    await sleep(pollMs)
  }
}

async function cmdTaskWait(ctx, args, { stdout, stderr }) {
  const { values, positionals } = parseOptions(args, commonSpec({
    timeout: { type: 'string' },
    'poll-interval': { type: 'string' },
  }))
  const id = positionals[0]
  if (!id) throw new AgentError('invalid_option', 'task wait 需要任务 id（task_...）。')
  await ensureDirs(ctx)
  const task = await waitTaskRecord(ctx, values, id, io.stderr)
  const argsList = Array.isArray(task.args) ? task.args : []
  const oIdx = argsList.lastIndexOf('-o')
  const outFromArgs = oIdx >= 0 ? argsList[oIdx + 1] : null
  const file = values.out
    ? path.resolve(values.out)
    : (outFromArgs && existsSync(outFromArgs) ? path.resolve(outFromArgs) : outFromArgs)
  if (values.out && outFromArgs && path.resolve(outFromArgs) !== path.resolve(values.out) && existsSync(outFromArgs)) {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, await readFile(outFromArgs))
  }
  emitResult(values, stdout, { ok: true, taskId: id, file: file || undefined, exitCode: task.exitCode }, file ? [file] : [task.stdout.trim()])
}

async function cmdRefmod(ctx, sub, args, { stdout, stderr }) {
  if (sub === 'list') {
    const { values } = parseOptions(args, commonSpec())
    const payload = await requestJson(ctx, '/v1/refmods')
    const items = payload && Array.isArray(payload.data) ? payload.data : []
    if (values.json) emitResult(values, stdout, payload, [])
    else emitResult(values, stdout, items, items.map((item) => item.id || String(item)))
    return
  }
  if (sub !== 'build') {
    throw new AgentError('invalid_command', `未知 refmod 子命令「${sub || ''}」。`, '可用：refmod build、refmod list。')
  }
  const { values } = parseOptions(args, commonSpec({
    name: { type: 'string' },
    ref: { type: 'string', multiple: true },
    concept: { type: 'string' },
    retention: { type: 'string' },
    dtype: { type: 'string' },
    mask: { type: 'string' },
    description: { type: 'string' },
    frames: { type: 'string' },
    'max-seconds': { type: 'string' },
    size: { type: 'string' },
    timeout: { type: 'string' },
    'poll-interval': { type: 'string' },
    'no-wait': { type: 'boolean' },
  }))
  if (!values.name || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(values.name)) {
    throw new AgentError('invalid_option', '--name 需要合法的英文/数字名（字母数字开头，可含 . _ -）。', '例如 --name hero_face。')
  }
  if (!values.ref || !values.ref.length) {
    throw new AgentError('invalid_option', 'refmod build 至少需要一张参考 --ref（图片 :1mp 或音频/视频）。', '例如 --ref face.png:1mp，可重复传多个 --ref 组成组合包。')
  }
  await ensureDirs(ctx)
  const cliArgs = ['-o', values.name]
  for (const refSpec of values.ref) {
    const { filePart, suffixParts } = splitRefModifier(refSpec)
    const absPath = resolveInputFile(filePart, ctx, '参考素材')
    cliArgs.push('--ref', `${absPath}${suffixParts.length ? `:${suffixParts.join(':')}` : ''}`)
  }
  if (values.concept) cliArgs.push('--concept', values.concept)
  if (values.retention) cliArgs.push('--retention', values.retention)
  if (values.dtype) cliArgs.push('--dtype', values.dtype)
  if (values.mask) cliArgs.push('--mask', resolveInputFile(values.mask, ctx, '遮罩图'))
  if (values.description) cliArgs.push('--description', values.description)
  if (values.frames) cliArgs.push('--frames', String(numberOption(values.frames, 'frames', { integer: true, min: 1 })))
  if (values['max-seconds']) cliArgs.push('--max-seconds', String(numberOption(values['max-seconds'], 'max-seconds', { min: 0.1 })))
  if (values.size) cliArgs.push('--size', values.size)

  progressLog(stderr, `[refmod] 开始预编码 RefMod「${values.name}」（期间 Core 会协调常驻引擎释放显存）…`)
  const created = await requestJson(ctx, '/v1/tasks', { method: 'POST', body: { command: 'refmod', args: cliArgs } })
  const task = created && created.task
  if (!task || !task.id) throw new AgentError('unexpected_response', '创建 refmod 任务失败。', JSON.stringify(created).slice(0, 300), { exitCode: 1 })
  progressLog(stderr, `TASK_ID=${task.id}`)
  if (values['no-wait']) {
    emitResult(values, stdout, { ok: true, taskId: task.id, name: values.name, resumeCommand: `${ctx.cli} task wait ${task.id}` }, [task.id])
    return
  }
  await waitTaskRecord(ctx, values, task.id, stderr)
  let verified = false
  try {
    const list = await requestJson(ctx, '/v1/refmods')
    const items = list && Array.isArray(list.data) ? list.data : []
    verified = items.some((item) => item && item.id === values.name)
  } catch {
    // Keep success if listing endpoint is unavailable.
  }
  emitResult(
    values,
    stdout,
    { ok: true, name: values.name, verified, usageOption: `refmod=${values.name}:0.85` },
    [
      `RefMod 已生成：${values.name}${verified ? '（已在引擎 RefMod 列表确认）' : ''}`,
      `在 image / video 子命令里用 --refmod ${values.name}:0.85 引用（强度建议 1.0 / 0.7 / 0.4）。`,
    ],
  )
}

async function cmdStatusPretty(ctx, values, { stdout }) {
  await ensureDirs(ctx)
  const [status, profilesData, featuresData] = await Promise.all([
    requestJson(ctx, '/v1/core/status'),
    requestJson(ctx, '/v1/core/profiles'),
    requestJson(ctx, '/v1/core/features'),
  ])
  const byId = new Map((profilesData.profiles || []).map((p) => [p.id, p]))
  const defaults = profilesData.defaults || {}
  const flags = featuresData.features || {}
  const lines = [
    `Tela Core 状态：引擎=${status.engine?.status || 'unknown'}，模式=${status.engine?.mode || 'unknown'}，当前运行配置=${status.engine?.profile?.name || '未加载/空闲'}`,
    '',
    '用途（开关 | 当前默认绑定）：',
  ]
  for (const use of Object.keys(USE_LABELS)) {
    const flagKey = USE_FEATURE_KEYS[use]
    const enabled = flags[flagKey] !== false
    const profileId = defaults[use]
    const profile = profileId ? byId.get(profileId) : null
    const binding = !profileId ? '未设置' : `${profile ? profile.name : profileId}${profile ? ` (${profileId})` : ''}`
    lines.push(`- ${USE_LABELS[use]}：${enabled ? '开启' : '关闭'} | ${binding}`)
  }
  lines.push('', '全部模型配置（--profile 可用名称或 id）：')
  if (!(profilesData.profiles || []).length) lines.push('- （暂无配置）')
  for (const p of profilesData.profiles || []) {
    lines.push(`- ${p.name} (id: ${p.id})：用途 [${(p.uses || []).join(', ')}]`)
  }
  if (values.json) {
    emitResult(values, stdout, { ok: true, status, profiles: profilesData, features: featuresData }, [])
  } else {
    stdout.write(`${lines.join('\n')}\n`)
  }
}

function printCommandHelp(name, stdout) {
  stdout.write(`tela-core ${name} — 详见 ${currentCliInvocation()} guide（完整用法与示例）\n`)
}

export async function runAgentCommand(command, args, io = { stdout: process.stdout, stderr: process.stderr }) {
  const { stdout, stderr } = io
  try {
    if (command === 'guide') {
      const { values } = parseOptions(args, { config: { type: 'string' }, root: { type: 'string' }, lang: { type: 'string' } })
      const ctx = await createContext(values)
      const zh = values.lang !== 'en'
      const guide = fillTemplate(zh ? AGENT_GUIDE_ZH : AGENT_GUIDE_EN, ctx)
      stdout.write(`${guide}\n`)
      return 0
    }
    if (command === 'status') {
      if (args.includes('--pretty')) {
        const { values } = parseOptions(args, commonSpec({ pretty: { type: 'boolean' } }))
        const ctx = await createContext(values)
        await cmdStatusPretty(ctx, values, { stdout })
        return 0
      }
      return null // fall through to legacy JSON status in cli.js
    }
    if (command === 'task') {
      if (args[0] !== 'wait') return null
      const ctx = await createContext({ config: args.includes('--config') ? args[args.indexOf('--config') + 1] : undefined })
      await cmdTaskWait(ctx, args.slice(1), { stdout, stderr })
      return 0
    }
    const ctx = await createContext(extractCommonValues(args))
    if (command === 'image') {
      const [sub, ...rest] = args
      if (sub === 'gen') await cmdImageGen(ctx, rest, io)
      else if (sub === 'edit') await cmdImageEdit(ctx, rest, io)
      else throw new AgentError('invalid_command', `未知 image 子命令「${sub || ''}」。`, '可用：image gen、image edit。')
      return 0
    }
    if (command === 'video') {
      const [sub, ...rest] = args
      await cmdVideo(ctx, sub, rest, io)
      return 0
    }
    if (command === 'refmod') {
      const [sub, ...rest] = args
      await cmdRefmod(ctx, sub, rest, { stdout, stderr })
      return 0
    }
    return null
  } catch (error) {
    const agentErr = error instanceof AgentError
      ? error
      : new AgentError('unexpected_error', `发生意外错误：${error && error.message ? error.message : String(error)}`, '可检查 Tela Core 是否正在运行。', { exitCode: 1 })
    const wantsJson = args.includes('--json')
    if (wantsJson) {
      stdout.write(`${JSON.stringify({
        ok: false,
        code: agentErr.code,
        message: agentErr.message,
        hint: agentErr.hint,
        ...(agentErr.details || {}),
      }, null, 2)}\n`)
    } else {
      stderr.write(`错误 [${agentErr.code}] ${agentErr.message}\n下一步：${agentErr.hint || '请检查参数后重试。'}\n`)
    }
    return agentErr.exitCode
  }
}

function extractCommonValues(args) {
  const out = {}
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]
    if (token === '--config' || token === '--root' || token === '--out-dir') {
      const key = token === '--out-dir' ? 'out-dir' : token.slice(2)
      out[key] = args[i + 1]
      i += 1
    }
  }
  return out
}
