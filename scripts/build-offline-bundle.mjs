#!/usr/bin/env node
/// Builds the offline full Windows bundle that embeds the official Tela engine
/// (green binary release) alongside Core sidecar and the Flutter desktop app.
///
/// Usage:
///   node scripts/build-offline-bundle.mjs [--variant cu134|cu128] [--tela-version 0.6.1]
///     [--engine-zip <path>] [--ffmpeg-dir <path>] [--skip-build] [--skip-zip] [--keep-staging]
///
/// Model weights are NEVER bundled. Tela engine is BUSL-1.1 (redistribution
/// permitted with license & third-party notices, which are preserved in
/// engine/tela/LICENSE* and THIRD_PARTY_NOTICES.txt).
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TAR_EXE = fs.existsSync('C:\\Windows\\System32\\tar.exe')
  ? 'C:\\Windows\\System32\\tar.exe'
  : 'tar'
const CURL_EXE = fs.existsSync('C:\\Windows\\System32\\curl.exe')
  ? 'C:\\Windows\\System32\\curl.exe'
  : 'curl'

export function parseCudaVersionFromSmi(text) {
  const match = /CUDA Version:\s*(\d+(?:\.\d+)?)/i.exec(String(text || ''))
  return match ? match[1] : null
}

export function chooseVariantForCuda(cudaVersion) {
  if (!cudaVersion) return 'cu128'
  const major = Number.parseInt(String(cudaVersion).split('.')[0], 10)
  return Number.isFinite(major) && major >= 13 ? 'cu134' : 'cu128'
}

export function detectCudaVersion() {
  const result = spawnSync('nvidia-smi', [], { encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) return null
  return parseCudaVersionFromSmi(`${result.stdout || ''}\n${result.stderr || ''}`)
}

export function engineAssetName(variant) {
  return `tela-windows-x86_64-${variant}.zip`
}

export function engineReleaseUrl(version, assetName) {
  return `https://github.com/sfumato-ai/tela/releases/download/v${version}/${assetName}`
}

export async function sha256File(filePath) {
  const hash = crypto.createHash('sha256')
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', resolve)
    stream.on('error', reject)
  })
  return hash.digest('hex')
}

function runOrThrow(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    windowsHide: true,
    ...options,
  })
  if (result.error || result.status !== 0) {
    throw new Error(
      `Command failed (${result.status ?? result.error?.message}): ${command} ${args.join(' ')}`,
    )
  }
}

function readBomText(content) {
  return `﻿${content}`
}

export const ENGINE_LICENSE_FILES = ['LICENSE', 'LICENSE.LGPL-2.1', 'THIRD_PARTY_NOTICES.txt']

async function findEngineSourceRoot(extractDir) {
  if (fs.existsSync(path.join(extractDir, 'bin', 'tela.exe'))) return extractDir
  for (const entry of await fsp.readdir(extractDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const candidate = path.join(extractDir, entry.name)
    if (fs.existsSync(path.join(candidate, 'bin', 'tela.exe'))) return candidate
  }
  throw new Error(`Official Tela archive did not contain bin/tela.exe under ${extractDir}`)
}

const EXCLUDED_ENGINE_DIRS = new Set(['cache', 'model', 'models', 'input', 'output', 'tela-output'])

async function copyEngineClean(sourceDir, destDir) {
  await fsp.mkdir(destDir, { recursive: true })
  for (const entry of await fsp.readdir(sourceDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (EXCLUDED_ENGINE_DIRS.has(entry.name.toLowerCase())) continue
      await fsp.cp(path.join(sourceDir, entry.name), path.join(destDir, entry.name), { recursive: true })
    } else {
      await fsp.copyFile(path.join(sourceDir, entry.name), path.join(destDir, entry.name))
    }
  }
}

function writePortableReadme(stagingDir, { variant, telaVersion }) {
  const text = [
    'Tela Core 离线便携完整版（已内置 Tela 引擎）',
    '================================================',
    '',
    `本包内置官方 Sfumato Tela v${telaVersion}（${variant}，Windows x86_64 原生引擎，无需安装 Python）。`,
    '模型权重不随本包分发：首次打开后，点击仪表盘右上角「AI 说明书」左侧的「模型下载」按钮即可查看每个模型文件的',
    '国内（hf-mirror）和国外（Hugging Face）下载地址、显存档位选择与存放子目录。',
    '',
    '一、快速开始',
    '1. 把整个压缩包解压到可写目录，例如 D:\\TelaCore（请勿放在 C:\\Program Files 等需要管理员权限的目录）。',
    '2. 双击根目录的「Tela Core.exe」。',
    '3. 首次配置向导默认勾选「使用内置 Tela 引擎」。如果你电脑上已经装过 Tela 或已有 ComfyUI 模型目录，',
    '   也可以一键切换为已有引擎，或直接沿用已有的模型文件夹（权重绝不重复下载）。',
    '4. Tela 服务默认端口 8765 若被旧 Tela 占用，本应用会自动改用空闲端口启动；也可在「设置」里一键',
    '   切换为「直接连接已有 Tela 服务」或「使用电脑上已有的 Tela」。',
    '',
    '二、便携模式：不往 C 盘用户目录写文件',
    '- 默认配置：本目录 config.json',
    '- 模型配置 / 功能开关 / 任务记录：本目录 core-data\\（与桌面程序自带运行库目录 data\\ 分开）',
    '- 引擎缓存 / 显存溢出 spill / 下载临时文件 / HF 缓存：本目录 cache\\',
    '- 引擎临时工作目录（上传与中间文件）：本目录 cache\\work',
    '- 默认模型目录：本目录 model\\（子目录 diffusion_models、text_encoders、vae、upscale_models、loras）',
    '- Agent 素材查找目录（input\\）与成品保存目录（output\\）：可在「设置」里改为任意文件夹，改动下次命令立即生效。',
    '- 配置内的内置引擎与目录以相对路径保存，整个文件夹拷到别的盘或别的电脑也能直接识别。',
    '- 例外：如果你主动在「模型配置 / 设置」里选择了外部文件夹（如 D:\\ComfyUI\\models），该路径仍按你选的绝对路径使用。',
    '',
    '三、给 AI Agent 调用',
    '- Core CLI 位于 core\\tela-core.exe，说明书与界面右上角「AI 说明书」内容一致：',
    '  core\\tela-core.exe guide',
    '  core\\tela-core.exe status --pretty',
    '',
    '四、许可证与媒体组件',
    '- Tela Core 本体：GPL-3.0（见根目录 LICENSE）。',
    '- 内置 Tela 引擎：Business Source License 1.1（BUSL 1.1，版权归 ScrapeGraphAI Inc. / Sfumato AI），',
    '  许可文本与第三方声明已完整保留在 engine\\tela\\LICENSE 与 engine\\tela\\THIRD_PARTY_NOTICES.txt。',
    '  非商业/个人/学术或年营收融资低于 100 万美元主体可免费生产使用；超过该门槛请向 Tela 官方购买商业授权。',
    '- 内置媒体工具：engine\\tela\\bin\\ffmpeg.exe 与 ffprobe.exe（gyan.dev 9.1 essentials 静态构建，GPL-3.0），',
    '  放在 tela.exe 同目录实现开箱即用；许可全文与源码出处见 engine\\tela\\FFMPEG-LICENSE-GPLv3.txt',
    '  与 engine\\tela\\FFMPEG-SOURCE-NOTICE.txt。若你改用电脑上的外部 Tela 引擎，外部引擎需自备这两个文件。',
    '',
  ].join('\r\n')
  fs.writeFileSync(path.join(stagingDir, 'PORTABLE-README.txt'), readBomText(text), 'utf8')
}

async function writeModelFolderSkeleton(modelDir) {
  for (const sub of ['diffusion_models', 'text_encoders', 'vae', 'upscale_models', 'loras']) {
    await fsp.mkdir(path.join(modelDir, sub), { recursive: true })
  }
  const note = readBomText(
    [
      '把下载好的 .safetensors 放进对应子文件夹（文件名不要改）：',
      '  diffusion_models\\   主模型（FL2VA / Ref2VA / H3-Image / Ideogram / Viggle）',
      '  text_encoders\\      32B 或 Qwen3-VL 8B 文本编码器',
      '  vae\\                视频 VAE / 音频 VAE / 图片 VAE / Flux.2 VAE',
      '  upscale_models\\     RelayVSR 超分模型',
      '  loras\\              LoRA 与 DWD 适配器',
      '',
      '打开 Tela Core 首页右上角「AI 说明书」左侧的「模型下载」按钮，每个文件都有国内 / 国外两个下载链接。',
      '如果你已有 ComfyUI 的 models 目录，也可以不在此重复存放，在「设置 / 模型目录」里直接选那个目录即可。',
      '',
    ].join('\r\n'),
  )
  await fsp.writeFile(path.join(modelDir, 'README.txt'), note, 'utf8')
}

function parseArgs(argv) {
  const options = {
    variant: '',
    telaVersion: '0.6.1',
    engineZip: '',
    ffmpegDir: process.env.TELA_FFMPEG_DIR || '',
    skipBuild: false,
    skipZip: false,
    keepStaging: true,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--variant') options.variant = argv[++i]
    else if (token === '--tela-version') options.telaVersion = argv[++i]
    else if (token === '--engine-zip') options.engineZip = path.resolve(argv[++i])
    else if (token === '--ffmpeg-dir') options.ffmpegDir = path.resolve(argv[++i])
    else if (token === '--skip-build') options.skipBuild = true
    else if (token === '--skip-zip') options.skipZip = true
    else if (token === '--keep-staging') options.keepStaging = true
    else if (token === '--clean-staging') options.keepStaging = false
    else throw new Error(`Unknown option: ${token}`)
  }
  if (!options.variant) options.variant = chooseVariantForCuda(detectCudaVersion())
  if (!['cu134', 'cu128'].includes(options.variant)) {
    throw new Error(`Unsupported variant: ${options.variant}`)
  }
  return options
}

export async function ensureMediaTools({ ffmpegDir = '', rootDir = root } = {}) {
  const cacheDir = path.join(rootDir, 'build', 'ffmpeg')
  const exeOk = (dir) => fs.existsSync(path.join(dir, 'ffmpeg.exe')) && fs.existsSync(path.join(dir, 'ffprobe.exe'))
  if (!exeOk(cacheDir)) {
    const candidates = []
    if (ffmpegDir) candidates.push(ffmpegDir)
    if (process.env.TELA_FFMPEG_DIR) candidates.push(process.env.TELA_FFMPEG_DIR)
    for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
      if (dir && dir.trim()) candidates.push(dir.trim())
    }
    const found = candidates.find((dir) => exeOk(dir))
    if (!found) {
      throw new Error(
        `Bundled ffmpeg.exe / ffprobe.exe not found. Put both binaries in ${cacheDir} `
        + 'or pass --ffmpeg-dir <dir> / set TELA_FFMPEG_DIR (e.g. an existing Tela installation bin folder).',
      )
    }
    await fsp.mkdir(cacheDir, { recursive: true })
    await fsp.copyFile(path.join(found, 'ffmpeg.exe'), path.join(cacheDir, 'ffmpeg.exe'))
    await fsp.copyFile(path.join(found, 'ffprobe.exe'), path.join(cacheDir, 'ffprobe.exe'))
  }
  const licensePath = path.join(cacheDir, 'LICENSE-ffmpeg-GPLv3.txt')
  const noticePath = path.join(cacheDir, 'FFMPEG-SOURCE-NOTICE.txt')
  if (!fs.existsSync(licensePath)) await fsp.copyFile(path.join(rootDir, 'LICENSE'), licensePath)
  if (!fs.existsSync(noticePath)) {
    await fsp.writeFile(noticePath, [
      'FFmpeg Media Tools Notice (bundled for Tela engine media probing/muxing)',
      'ffmpeg.exe and ffprobe.exe are distributed under GPL-3.0 (see LICENSE-ffmpeg-GPLv3.txt).',
      'Build source: https://www.gyan.dev/ffmpeg/builds/ (https://github.com/GyanD/codexffmpeg).',
      'Upstream source: https://github.com/FFmpeg/FFmpeg',
      '',
    ].join('\r\n'), 'utf8')
  }
  return cacheDir
}

async function downloadFile(url, destPath) {
  await fsp.mkdir(path.dirname(destPath), { recursive: true })
  runOrThrow(CURL_EXE, ['-L', '--fail', '--retry', '3', '-C', '-', '-o', destPath, url], { cwd: root })
}

export async function main() {
  const options = parseArgs(process.argv.slice(2))
  const releaseTag = `v${options.telaVersion}`
  const assetName = engineAssetName(options.variant)
  const workDir = path.join(root, 'build', 'offline-engine')
  const stagingDir = path.join(root, 'build', 'offline-staging')
  const extractDir = path.join(workDir, `extract-${options.telaVersion}-${options.variant}`)
  await fsp.mkdir(workDir, { recursive: true })

  console.log(`Building offline bundle (Tela v${options.telaVersion} ${options.variant})`)

  if (!options.skipBuild) {
    console.log('==> Building Core SEA sidecar')
    runOrThrow(process.execPath, [path.join(root, 'scripts', 'build-sidecar.mjs')], { cwd: root })
    console.log('==> Building Flutter Windows Release')
    const flutter = process.env.FLUTTER_BIN || 'D:\\Tools\\flutter\\bin\\flutter.bat'
    const flutterExe = fs.existsSync(flutter) ? flutter : 'flutter.bat'
    runOrThrow(flutterExe, ['build', 'windows', '--release', '--no-pub'], {
      cwd: path.join(root, 'ui'),
      shell: process.platform === 'win32',
      env: {
        ...process.env,
        HTTP_PROXY: '',
        HTTPS_PROXY: '',
        http_proxy: '',
        https_proxy: '',
        NO_PROXY: 'localhost,127.0.0.1',
        FLUTTER_SUPPRESS_ANALYTICS: 'true',
      },
    })
  }

  const flutterRelease = path.join(root, 'ui', 'build', 'windows', 'x64', 'runner', 'Release')
  const sidecarExe = path.join(root, 'dist', 'tela-core.exe')
  if (!fs.existsSync(path.join(flutterRelease, 'TelaCore.exe')) && !fs.existsSync(path.join(flutterRelease, 'Tela Core.exe'))) {
    throw new Error(`Flutter Release build not found in ${flutterRelease}`)
  }
  if (!fs.existsSync(sidecarExe)) {
    throw new Error(`Core sidecar not found: ${sidecarExe}. Run npm run build:sidecar first.`)
  }

  // 1. Download official Tela archive + verify official SHA256SUMS.txt.
  const versionedAssetName = assetName.replace(/^tela-/, `tela-${options.telaVersion}-`)
  const localZip = options.engineZip || path.join(workDir, versionedAssetName)
  if (!options.engineZip && (!fs.existsSync(localZip) || fs.statSync(localZip).size < 100 * 1024 * 1024)) {
    console.log(`==> Downloading ${assetName} (~485 MB)`)
    await downloadFile(engineReleaseUrl(options.telaVersion, assetName), localZip)
  } else {
    console.log(`Using engine archive: ${localZip}`)
  }

  // Fetch official SHA256SUMS.txt from the pinned release tag (atomically via a
  // temp file so a failed download never truncates a good cache; fall back to
  // the previously verified cached sums file if GitHub is temporarily flaky).
  const sumsPath = path.join(workDir, `SHA256SUMS-${options.telaVersion}.txt`)
  const sumsTmp = `${sumsPath}.part-${Date.now()}`
  const findSumLine = (text) => text.split(/\r?\n/).find((line) => line.includes(assetName))
  let sumLine = null
  const dl = spawnSync(CURL_EXE, [
    '-sL', '--fail', '--retry', '2',
    '-o', sumsTmp,
    `https://github.com/sfumato-ai/tela/releases/download/${releaseTag}/SHA256SUMS.txt`,
  ], { cwd: root, stdio: 'pipe', shell: false })
  if (dl.status === 0 && fs.existsSync(sumsTmp)) {
    const fetched = await fsp.readFile(sumsTmp, 'utf8')
    sumLine = findSumLine(fetched)
    if (sumLine) await fsp.rename(sumsTmp, sumsPath)
  }
  await fsp.rm(sumsTmp, { force: true }).catch(() => {})
  if (!sumLine && fs.existsSync(sumsPath)) {
    sumLine = findSumLine(await fsp.readFile(sumsPath, 'utf8'))
    if (sumLine) console.log(`Using cached official SHA256SUMS for ${assetName} (network fetch unavailable)`)
  }
  if (!sumLine) throw new Error(`Could not obtain SHA256SUMS.txt entry for ${assetName}`)
  const expectedSha = sumLine.trim().split(/\s+/)[0].toLowerCase()
  const actualSha = await sha256File(localZip)
  if (expectedSha !== actualSha) {
    throw new Error(`SHA-256 mismatch for ${assetName}: expected ${expectedSha}, got ${actualSha}`)
  }
  console.log(`==> SHA-256 verified: ${actualSha.slice(0, 16)}...`)

  // 2. Extract official engine and prune runtime caches/models.
  if (!fs.existsSync(path.join(extractDir, 'bin', 'tela.exe'))) {
    console.log('==> Extracting Tela engine archive')
    if (fs.existsSync(extractDir)) {
      await fsp.rename(extractDir, `${extractDir}.prev-${Date.now()}`)
    }
    await fsp.mkdir(extractDir, { recursive: true })
    runOrThrow(TAR_EXE, [
      '-xf',
      path.basename(localZip),
      '-C',
      path.relative(path.dirname(localZip), extractDir),
    ], {
      cwd: path.dirname(localZip),
    })
  }
  const engineSource = await findEngineSourceRoot(extractDir)

  // 3. Assemble portable directory layout.
  console.log('==> Assembling offline portable folder')
  if (fs.existsSync(stagingDir)) {
    await fsp.rename(stagingDir, `${stagingDir}.prev-${Date.now()}`)
  }
  await fsp.cp(flutterRelease, stagingDir, { recursive: true })
  // Strip any local runtime state left in Release from running the built app
  // directly. Never touch `data/` — that is Flutter's own AOT bundle.
  for (const runtimeEntry of ['cache', 'core-data', 'config.json', 'logs']) {
    await fsp.rm(path.join(stagingDir, runtimeEntry), { recursive: true, force: true })
  }
  for (const ioDir of ['input', 'output']) {
    await fsp.rm(path.join(stagingDir, ioDir), { recursive: true, force: true })
  }
  const buildExe = path.join(stagingDir, 'TelaCore.exe')
  const appExe = path.join(stagingDir, 'Tela Core.exe')
  if (fs.existsSync(buildExe)) {
    await fsp.rm(appExe, { force: true })
    await fsp.rename(buildExe, appExe)
  }
  const legacyUiExe = path.join(stagingDir, 'tela_core_ui.exe')
  if (fs.existsSync(legacyUiExe)) await fsp.rm(legacyUiExe, { force: true })

  await fsp.mkdir(path.join(stagingDir, 'core'), { recursive: true })
  await fsp.copyFile(sidecarExe, path.join(stagingDir, 'core', 'tela-core.exe'))
  await fsp.cp(path.join(root, 'README.md'), path.join(stagingDir, 'README.md'))
  await fsp.cp(path.join(root, 'README.md'), path.join(stagingDir, 'README-core.md'))
  await fsp.cp(path.join(root, 'docs'), path.join(stagingDir, 'docs'), { recursive: true })
  await fsp.copyFile(path.join(root, 'LICENSE'), path.join(stagingDir, 'LICENSE'))
  await fsp.copyFile(path.join(root, 'ui', 'THIRD_PARTY_NOTICES.md'), path.join(stagingDir, 'THIRD_PARTY_NOTICES.md'))
  const uiThirdParty = path.join(root, 'ui', 'third_party')
  if (fs.existsSync(uiThirdParty)) {
    await fsp.cp(uiThirdParty, path.join(stagingDir, 'third_party'), { recursive: true })
  }

  const engineDest = path.join(stagingDir, 'engine', 'tela')
  await copyEngineClean(engineSource, engineDest)
  const mediaToolsDir = await ensureMediaTools({ ffmpegDir: options.ffmpegDir })
  await fsp.copyFile(path.join(mediaToolsDir, 'ffmpeg.exe'), path.join(engineDest, 'bin', 'ffmpeg.exe'))
  await fsp.copyFile(path.join(mediaToolsDir, 'ffprobe.exe'), path.join(engineDest, 'bin', 'ffprobe.exe'))
  await fsp.copyFile(
    path.join(mediaToolsDir, 'LICENSE-ffmpeg-GPLv3.txt'),
    path.join(engineDest, 'FFMPEG-LICENSE-GPLv3.txt'),
  )
  await fsp.copyFile(
    path.join(mediaToolsDir, 'FFMPEG-SOURCE-NOTICE.txt'),
    path.join(engineDest, 'FFMPEG-SOURCE-NOTICE.txt'),
  )
  console.log('==> Bundled ffmpeg.exe and ffprobe.exe beside tela.exe')
  for (const licenseName of ENGINE_LICENSE_FILES) {
    const p = path.join(engineSource, licenseName)
    if (!fs.existsSync(p)) throw new Error(`Bundled engine is missing required license file: ${licenseName}`)
  }

  await writeModelFolderSkeleton(path.join(stagingDir, 'model'))
  await fsp.mkdir(path.join(stagingDir, 'input'), { recursive: true })
  await fsp.mkdir(path.join(stagingDir, 'output'), { recursive: true })
  writePortableReadme(stagingDir, { variant: options.variant, telaVersion: options.telaVersion })
  fs.writeFileSync(
    path.join(stagingDir, 'engine', 'BUNDLE-INFO.json'),
    `${JSON.stringify({ telaVersion: options.telaVersion, variant: options.variant, archive: assetName, sha256: actualSha, source: engineReleaseUrl(options.telaVersion, assetName) }, null, 2)}\n`,
    'utf8',
  )

  if (options.skipZip) {
    console.log(`==> Offline directory ready: ${stagingDir}`)
    return stagingDir
  }

  // 4. Pack zip (relative paths only, avoids drive-letter colon parsing in tar).
  const distDir = path.join(root, 'dist')
  await fsp.mkdir(distDir, { recursive: true })
  const zipName = `TelaCore-offline-${options.variant}-v${options.telaVersion}.zip`
  const zipPath = path.join(distDir, zipName)
  await fsp.rm(zipPath, { force: true })
  console.log('==> Creating offline zip archive')
  runOrThrow(TAR_EXE, ['-a', '-c', '-f', zipName, '-C', stagingDir, '.'], { cwd: distDir })
  const zipHash = await sha256File(zipPath)
  await fsp.writeFile(`${zipPath}.sha256`, `${zipHash}  ${zipName}\n`, 'utf8')
  const sizeMb = (fs.statSync(zipPath).size / (1024 * 1024)).toFixed(1)
  console.log(`==> Offline bundle ready: ${zipPath} (${sizeMb} MB, sha256 ${zipHash.slice(0, 16)}...)`)

  if (!options.keepStaging) {
    // Opt-in only (--clean-staging); kept by default for direct smoke testing.
    await fsp.rm(stagingDir, { recursive: true, force: true })
  }
  return zipPath
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`Offline bundle build failed: ${error.message || error}`)
    process.exitCode = 1
  })
}
