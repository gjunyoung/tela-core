# Tela Core

**Tela Core 0.6.0** is an unofficial community control plane, agent CLI and desktop management app for [`sfumato-ai/tela`](https://github.com/sfumato-ai/tela). It wraps Tela's public CLI and HTTP APIs; it is not a Tela fork.

> **Unofficial project.** Tela is a project of ScrapeGraphAI Inc. (Sfumato AI). Tela Core is not affiliated with, sponsored by, or endorsed by Sfumato AI or the Tela project. The Tela name and T mark are used only to identify the upstream engine and do not imply endorsement. Tela is licensed separately under BUSL-1.1; Tela Core never bundles or redistributes model weights. Source checkouts, the npm CLI package and the standard desktop ZIP do not include the Tela engine; the **prebuilt offline full portable ZIP on GitHub Releases** (and the `npm run build:offline` script) bundles the official Tela release with its BUSL-1.1 license files intact, plus `ffmpeg`/`ffprobe`, so you only need to download and configure model weights.

Core exposes two official capability layers:

- **A — Tela serve HTTP API**: official paths, request schemas, status codes and streaming semantics.
- **B — Tela CLI-only tasks**: `render`, `refmod`, `pull`, `quantize` and `doctor`.

Core does not import Tela Workbench pages, versions, model combinations or settings. `dsh-tela-workbench` remains untouched and can adapt as a client later.

## Screenshots

The desktop UI follows the operating system language (Simplified Chinese and English). Shown below with the bundled Tela 0.5.26 engine running in `--start-free` mode:

| Dashboard — engine status, VRAM/GPU limits, per-use default models | Profiles — grouped by use with one-click default binding and LoRA |
|---|---|
| ![Dashboard](docs/screenshots/dashboard.png) | ![Profiles](docs/screenshots/profiles.png) |
| **Model downloads** — clean source tables with China (`hf-mirror`) / global (`Hugging Face`) links | **Settings** — input / output directories for agent materials and results |
| ![Model downloads](docs/screenshots/model-downloads.png) | ![Settings](docs/screenshots/settings.png) |

## Relationship to Tela

Tela Core is a control and management layer, not a Tela fork. It starts or attaches to an official Tela executable and uses Tela's public CLI and HTTP server. Tela handles model loading and inference; Tela Core adds the local HTTP control plane, profile registry, runtime switching, resource limits, task queue, logging and the desktop UI.

Tela is released by Sfumato AI under the Business Source License 1.1 (BUSL-1.1), not under this project's license. Tela Core does not license Tela for you; the prebuilt offline full bundle on GitHub Releases (and the `npm run build:offline` script that fetches official Tela release binaries during build) keeps Tela's BUSL-1.1 license files alongside. Review the [Tela license](https://github.com/sfumato-ai/tela/blob/main/LICENSE) and [commercial licensing terms](https://github.com/sfumato-ai/tela#license) before using Tela; the free production-use grant has financial thresholds and conditions. This is not legal advice.

Generation-focused community UIs listed by the Tela project include [Tela Workspace](https://github.com/mangfufu/tela-workspace) and [Tela WebUI](https://github.com/MarsSovereign/Tela-WebUI). Tela Core focuses on engine and model-profile administration instead: per-use default profiles, fine-tuned checkpoint and LoRA stacks, engine lifecycle, resource budgets, task history, logs and an HTTP control surface for other clients.

## Product shape

- **Core service** — local HTTP control plane with one managed/external Tela serve engine, official A proxy, B task queue, runtime profiles, config management and shutdown.
- **Desktop UI** — a Flutter + `prism_ui` management app, styled as a local control center, with profiles, engine control, config editing, tasks (CLI task queue plus a metadata-only **Call ledger** under 「任务 → 调用台账」 recording time, use, matched profile, default/explicit source, caller, status, duration, failure reason and output file path with "Open containing folder" — no thumbnails or players), logs, a first-run setup wizard with native Windows file/folder pickers, and a copyable AI guide on the dashboard that teaches `tela-core` semantic subcommands for the current instance.
- **Works with other clients and AI agents** — AI agents get semantic `tela-core` CLI subcommands (`image gen|edit`, `video text|frame|ref|remake|remix|shots|upscale`, `refmod build|list`, `status --pretty`, `guide`) that resolve UI-bound default profiles and handle auth, uploads and polling automatically; the HTTP API remains available for scripts and custom integrations.

The desktop app owns Core when it launches it: opening the app starts Core and Tela, and closing the app shuts them down. An independently running Core is treated as external and is not stopped by the app.

## Language

The desktop UI follows the operating system language. Simplified Chinese and English are supported; other system languages fall back to English.

See [docs/DESKTOP.md](docs/DESKTOP.md) for the desktop architecture, first-run flow, environment variables and build instructions.

## Requirements

For the Tela engine and Core service:

- Tela **≥ 0.5.26** for external/self-supplied executables (`src/tela-version.js` minimum); the **offline full bundle embeds official Tela 0.6.2** (`cu134` / `cu128`).
- Tela must be installed and used under its own license (BUSL-1.1). The standard slim ZIP does not bundle Tela; the **offline full bundle on GitHub Releases** (or built locally via `npm run build:offline`) embeds the official Tela binary under `engine/tela/` with its license files preserved. Model weights are never bundled — the **「模型下载」** button immediately left of **「AI 说明书」** on the Dashboard opens clean source-format tables listing all model download links (China hf-mirror / global Hugging Face), VRAM tiers and `model\...` target subfolders.
- Node.js **≥ 22** for headless Core, npm CLI and development
- `ffmpeg` / `ffprobe` for Tela media features (local image/video input probing, muxing and upscaling). The **offline full bundle ships `ffmpeg.exe` and `ffprobe.exe` beside `tela.exe`** (with GPL-3.0 license notices), so it works out of the box. For source checkouts or external engines, place them next to `tela.exe`, put them on `PATH`, or set `TELA_FFMPEG` / `TELA_FFPROBE` (Core also passes bundled tools to its CLI task subprocesses automatically).

For the desktop UI build:

- Flutter **3.50.3** (Dart 3.14.x)
- Visual Studio Build Tools 2022 with **Desktop development with C++** for Windows
- The sidecar script requires Node's SEA support (verified with Node **24.18.0**)

End users of a packaged desktop app do not need Node.js: the standalone `tela-core.exe` sidecar is built in advance.

If PowerShell blocks the `npm.ps1` shim, use `npm.cmd` for the commands below.

## Download — Windows desktop (recommended)

**Just want it working out of the box? Download the Windows Setup installer (or Full Offline ZIP) from GitHub Releases** — both embed the official **Tela 0.6.2 engine (`cu134`)** and **`ffmpeg` / `ffprobe`**, plus the Flutter desktop GUI and the `tela-core` CLI sidecar. You do not need Node.js, Python, or a manual Tela installation — install or extract, run `Tela Core`, and download & configure model weights in the built-in model download table.

- **Windows Setup installer (easiest, ~563 MB)**:
  [`TelaCore-Setup-v0.6.0-win64-offline.exe`](https://github.com/gjunyoung/tela-core/releases/download/v0.6.0/TelaCore-Setup-v0.6.0-win64-offline.exe)
  - SHA-256: `EB6AD5E42690314612FF536BA6D1CA8046D0D98FB347FD32E2BF364AC13BFC45`
  - Per-user install (no admin/UAC, installs to `%LOCALAPPDATA%\Programs\Tela Core`), keeps config/models/outputs on uninstall. Uses its own private `<installDir>\config.json` and data folders. Not code-signed yet, so Windows SmartScreen may show an unknown-publisher prompt.
- **Full offline bundle (portable ZIP, ~604 MiB)**:
  [`TelaCore-v0.6.0-win64-offline-full.zip`](https://github.com/gjunyoung/tela-core/releases/download/v0.6.0/TelaCore-v0.6.0-win64-offline-full.zip)
  - SHA-256: `49C5917CC04967892EA3B808E2526EC606ECB2F2D46C2FA938A33BB46D7061EB`
  - Contains Core v0.6.0 + Tela engine 0.6.2 (`cu134`) + FFmpeg. Model weights are not included (GPU/VRAM tier links for China `hf-mirror` and global Hugging Face are built into the app). Extract to any writable folder and run `Tela Core.exe`.
- **Standard slim desktop ZIP (~65 MB, no Tela engine inside)**:
  [`TelaCore-win64.zip`](https://github.com/gjunyoung/tela-core/releases/download/v0.6.0/TelaCore-win64.zip) — only choose this if you already have an official Tela executable installed.
  - SHA-256: `0677F8448A303FEBF7F114C5022AD1862B841BC4BD9B32DF1815663610389B33`
- **Release page**: https://github.com/gjunyoung/tela-core/releases/latest

## Install from npm (Core CLI & service)

For a lightweight global `tela-core` CLI and headless Core service (Node.js **≥ 22**, no `npm install` build step, zero runtime dependencies):

```powershell
npm install -g tela-core

# Point Core at a Tela engine executable you already have and a model folder
tela-core init --tela-exe D:\tools\tela\bin\tela.exe --models-dir D:\models --cache-dir D:\tela-cache
tela-core doctor

# Start the Core service, then run semantic commands from any working directory
tela-core serve
```

The npm package ships only `src/` (the Core HTTP control plane and the `tela-core` CLI — npm registry size limits and Tela's separate BUSL-1.1 license mean binary engines are not shipped through npm). It does **not** bundle the Tela engine or the Flutter desktop GUI. To get the full prebuilt package with the Tela engine and GUI included, download the **Full Offline Bundle from [GitHub Releases](https://github.com/gjunyoung/tela-core/releases/latest)** above (you can also point the npm CLI at `engine\tela\bin\tela.exe` inside the extracted full bundle via `tela-core init --tela-exe ...` so both share one engine). `tela-core` semantic subcommands (`image gen|edit`, `video text|frame|ref|remake|remix|upscale`, `refmod build|list`, `guide`) automatically read the same config, default profile bindings, and `input`/`output` folders as the desktop app.

## Quick Start — desktop

**Recommended (no build required)**: download and run [`TelaCore-Setup-v0.6.0-win64-offline.exe`](https://github.com/gjunyoung/tela-core/releases/download/v0.6.0/TelaCore-Setup-v0.6.0-win64-offline.exe) from [GitHub Releases](https://github.com/gjunyoung/tela-core/releases/latest) (or extract the portable [`TelaCore-v0.6.0-win64-offline-full.zip`](https://github.com/gjunyoung/tela-core/releases/download/v0.6.0/TelaCore-v0.6.0-win64-offline-full.zip) to any writable folder), then double-click `Tela Core` / `Tela Core.exe`. The setup wizard defaults to **「使用内置 Tela 引擎」** — you only need to download model files (Dashboard → 「模型下载」) and pick a default profile per task.

To build from source instead, build requirements and commands are in [docs/DESKTOP.md](docs/DESKTOP.md). In short:

```powershell
cd path\to\tela-core
npm install
npm run build:sidecar

cd ui
flutter pub get
flutter build windows --release
```

The packaging wrapper `ui\tool\package_windows.cmd` adds the sidecar, copies docs/licenses and creates `dist\TelaCore-win64.zip` with `Tela Core.exe` at its root (no Tela engine inside). To build an **offline full portable package with the Tela engine embedded** yourself (same contents as `TelaCore-v0.6.0-win64-offline-full.zip` on Releases), run:

```powershell
npm run build:offline
```

It downloads the official pinned Tela release (`cu134`/`cu128` auto-selected via `nvidia-smi`, SHA-256 verified against `SHA256SUMS.txt`), embeds it under `engine\tela\` with BUSL-1.1 license files intact, bundles `ffmpeg.exe` / `ffprobe.exe` beside `tela.exe` (cached in `build\ffmpeg\`; seed with `--ffmpeg-dir <dir>` or `TELA_FFMPEG_DIR` on a fresh machine, GPL-3.0 notices included), builds sidecar + Flutter Release, and writes `dist\TelaCore-offline-<variant>-v<version>.zip`. See [docs/DESKTOP.md](docs/DESKTOP.md) for flags and layout.

To build a **per-user Windows installer** (no admin/UAC needed, installs to `%LOCALAPPDATA%\Programs\Tela Core` by default, with Start Menu/desktop shortcuts and safe uninstall that keeps user config, models and outputs) from the same bundle with Tela engine embedded:

```powershell
npm run build:installer
```

It uses Inno Setup 6 (`ISCC.exe` resolved from `ISCC_PATH`, `build/tools/innosetup-6.7.4-runtime/`, or a standard Inno Setup 6 install) and writes `dist/TelaCore-Setup-v<version>-win64-offline.exe` plus `.sha256`. Prebuilt installers are attached to GitHub Releases alongside the portable ZIPs; they are not code-signed yet, so Windows SmartScreen may show an unknown-publisher prompt.

Desktop extras built into the GUI and Core:
- **System tray & startup**: minimize-to-tray on window close by default (toggleable in Settings → 「桌面与启动」), tray context menu with open/auto-start/quit, optional Windows startup launch directly into tray (HKCU Run, no admin), and single-instance-per-install (relaunching restores the existing window).
- **Settings apply immediately**: changing model directory, engine flags or timeouts in Settings saves and hot-applies without restarting Core (model directory changes immediately refresh the dropdown scan; model folders scan `diffusion_models`, `checkpoints` and `unet` recursively for `.safetensors`). Only socket/topology fields (Core host/port/token, dataDir, mode, engine listen host/port) still offer a one-click 「重启服务」.
- **Private config in installer mode**: installer builds drop an `installed.ini` marker so the installed GUI always uses `<installDir>\config.json` and portable data/model folders inside the install directory (never silently reusing `~/.tela/core/config.json`). Uninstall keeps `config.json`, `core-data/` and `model/` so reinstalling resumes where you left off.
- **Restart-free main-model switching**: profiles whose `--checkpoint` is a top-level `.safetensors` directly under `<modelsDir>/diffusion_models/` have their checkpoint injected per request (`model` field on fresh generation POSTs) instead of the serve startup fingerprint, so switching main models or LoRA never restarts `tela serve` — Tela reloads weights in-process. Checkpoints in `checkpoints/`, `unet/` or nested subfolders automatically fall back to startup-argument process switching, and HTTP-restricted flags (`--quant`, `--text-encoder`, `--preset`) still restart serve when changed. Callers passing their own `model` override the profile checkpoint; Remix inherits its source model.
- **Check for updates**: Settings → 「检查更新」 checks GitHub Releases and opens the download page in your browser.

On first launch with no config, the app opens the setup wizard. It auto-detects installed Tela and model directories, defaults to **「使用内置 Tela 引擎」** when bundled, and writes config via Core's own `init` command. The app then starts Core and opens the main window.

## Quick Start — headless

```powershell
# 1. Create a Core config (schemaVersion 2)
node src/v2/cli.js init `
  --tela-exe path\to\tela.exe `
  --models-dir path\to\models `
  --cache-dir path\to\cache

# 2. Print the Core token if a client needs it
node src/v2/cli.js token

# 3. Start Core
node src/v2/cli.js serve
```

Core defaults to `127.0.0.1:17870`; the managed Tela engine defaults to `127.0.0.1:8765`.

## Profiles, uses and runtime overrides

Core manages a **profile registry** in `core.dataDir/profiles.json`. A profile is one Tela serve model stack. Each profile declares one or more **uses**: the kinds of requests it can handle. Core keeps a map of the current profile per use.

Core starts with no saved profiles and never creates a model config on its own. Create your own profiles, then choose a current profile for each use. Until a current profile is chosen, generation requests for that use return `409 profile_not_configured`. The Tela serve engine can still be started without a model profile through Core's normal startup configuration (for example with `--start-free` and no checkpoint); that is separate from model routing.

| Use | Request surface |
|---|---|
| `image.generate`, `image.edit` | `POST /v1/images/generations`, `POST /v1/images/edits` |
| `video.text` | `POST /v1/videos` with text-only generation |
| `video.keyframe` | `POST /v1/videos` with `first_frame`/`last_frame` |
| `video.reference` | `POST /v1/videos` with reference images/videos/audio |
| `video.remake` | `POST /v1/videos` with `remake` instructed video |
| `video.remix` | `POST /v1/videos/{id}/remix` |
| `render` | B task `render` |

`POST /v1/videos` can carry any of those input modes, so managed-engine video generation requires an explicit `X-Tela-Core-Use` header naming the use. A single call cannot infer whether an uploaded image is a first frame or a reference. Other generation routes determine the use from the endpoint. A profile can support several uses; `video.text` and `video.keyframe` commonly share one FL2VA stack, while `video.reference` normally needs a Ref2VA stack in a separate profile.

`refmod` does not accept serve model-stack flags, so it has no profile use.

Profile startup arguments can carry the official Tela model/sampling flags, including repeated `--lora` and `--quant`, `--preset`, `--sampler`, `--steps` or `--knots` for a custom sigma schedule, `--cfg` and `--shift`. The desktop editor keeps only the model, text encoder and Sigma fields in its main form; it scans `<modelsDir>/diffusion_models`, `text_encoders`, `loras` and `vae` for selectable files. When an existing profile is edited, other startup flags already present are preserved.

The desktop UI manages LoRA outside the profile editor. It has a LoRA selector on the model-config page; its current stack is global for this version and is persisted in `core.dataDir/loras.json`. Selecting or removing a LoRA takes effect on the next HTTP image/video generation request without restarting Tela: Core appends `lora=none` plus the selected `lora=<spec>` entries to the request's `options` for `/v1/images/generations`, `/v1/images/edits`, `/v1/videos` and `/v1/videos/{id}/remix`. An empty stack sends `lora=none`, so Tela's startup LoRA defaults do not silently reappear. Because Core appends after any existing request options, the current stack also takes precedence over a client's per-request `lora=` options on these routes. B `render` tasks are not affected by this stack yet.

A profile has an `id`, name, description, **uses**, and official Tela serve startup arguments, for example:

```json
{
  "id": "h3-image",
  "name": "H3 Image NVFP4",
  "description": "Default image generation stack",
  "uses": ["image.generate", "image.edit"],
  "startupArgs": [
    "--checkpoint", "D:\\models\\h3.safetensors",
    "--text-encoder", "D:\\models\\text-encoder.safetensors",
    "--image-vae", "D:\\models\\image-vae.safetensors",
    "--quant", "text=auto"
  ]
}
```

Official clients use the normal request schema. When no runtime is supplied, Core uses the current profile for the request's use. A client can override with:

- **Named profile**: `X-Tela-Core-Profile: h3-image`
- **One-off inline runtime**: `X-Tela-Core-Runtime: <base64url JSON>`, where JSON contains `startupArgs`

Client-supplied runtime configuration does not need to be registered. A one-off runtime is validated, used for that request, and discarded. Core profile/runtime headers and the video use header are stripped before forwarding to Tela. A profile can only be selected as the current profile for a use it declares.

If the requested profile's `--checkpoint` points directly inside `<modelsDir>/diffusion_models/` (top level `.safetensors`), Core separates it from the serve process fingerprint and injects it as the top-level `model` field on fresh image/video generation requests (JSON and multipart). Switching between such checkpoints therefore **does not restart `tela serve`** — Tela reloads weights inside the same process; the caller's explicit `model` always wins, and Remix never gets profile checkpoint injection so it keeps inheriting the source job's model. LoRA already behaves the same way via request `options`.

Only when the remaining process fingerprint changes (for example HTTP-restricted flags such as `--quant`, `--text-encoder` or `--preset`, or a checkpoint in another/nested folder such as `checkpoints/`) does Core switch processes:

1. waits for the exclusive request gate,
2. drains Tela's serve queues,
3. stops the old serve process,
4. starts Tela with the new runtime,
5. continues the request.

A process-level runtime switch creates a new Tela serve process. Before Core stops the old process, it harvests that engine's completed videos and generated URL-format images into Core's local cache (`<core.dataDir>/artifacts`); `GET /v1/videos/{id}`, `/v1/videos/{id}/content` and `/v1/images/{id}/content` keep serving cached finished results from Core afterwards, even while another profile is active or the exclusive gate is busy. Remix source jobs still belong to their owning serve process: a remix that would switch away from a live source runtime is rejected with `409 source_runtime_mismatch` instead of destroying the source video. Model changes within the same process runtime (including hot-swapped profile checkpoints) do not restart the engine. Live preview behavior is unchanged.

For B `render` tasks, Core applies the default `render` profile unless `profileId` or `runtime` is provided in the task. Flags supplied by the client win by flag name; other profile startup flags become defaults. See [docs/API.md](docs/API.md) for the exact merge rule.

The desktop UI organizes profiles by use category: each category lists the profiles that declare that use and sets one of them as the current default. The LoRA selector sits above those categories, outside the profile editor. Profile creation/editing and the first-run setup flow are available there too; the same operations are available over HTTP.

## Official A API

Core mirrors the official Tela serve HTTP surface:

- Models and references: `/v1/models`, `/v1/models/{id}`, `/v1/refmods`
- Images: `/v1/images/generations`, `/v1/images/edits`, `/v1/images/{id}/content`
- Videos: create/list, `/v1/videos/{id}` status, remix, SSE events, preview, content, delete
- Service: `/health`, `/livez`, `/readyz`, `/metrics`, `/free`

Official request fields are forwarded, including structured references, `input_reference`, `shots`, `preview`, masks, `n`, output format/compression, `options`, remix overrides and multipart uploads. Core buffers request bodies to supply the `Content-Length` Tela requires and to append the current LoRA stack on generation routes; responses, preview frames, MP4s and SSE streams are streamed through.

Official CORS preflight is passed through when the managed engine is started with Tela's `--cors-origin` flag via `tela.startupArgs`. Preflight `OPTIONS` is not challenged by Core auth; real requests are.

Protected routes accept:

```http
Authorization: Bearer <core-token>
```

or:

```http
x-api-key: <core-token>
```

The Core token is replaced with the engine API key before forwarding.

## Official B tasks

CLI-only official capabilities are submitted as Core tasks (for daily generation, prefer the semantic commands `image gen|edit`, `video ...` and `refmod build|list`, which handle profile bindings and saving outputs automatically):

```powershell
# Semantic commands (recommended for users and AI agents)
node src/v2/cli.js image gen --prompt "a quiet canal" --size 1024x1024
node src/v2/cli.js video text --prompt "waves at dusk" --seconds 3
node src/v2/cli.js refmod build --ref face.png --concept character -o hero
node src/v2/cli.js guide   # print the full copyable AI-agent guide with live input/output paths

# Raw official CLI passthrough (bare `task render` without --profile is rejected with render_profile_required)
node src/v2/cli.js task render --profile <profile-id> -- --prompt "a quiet canal" -o out.png
node src/v2/cli.js task pull -- ref2va --yes
node src/v2/cli.js task quantize -- --in checkpoint.safetensors -o quantized.safetensors
node src/v2/cli.js task refmod -- --ref face.png --concept character -o hero
node src/v2/cli.js task doctor -- --json

node src/v2/cli.js tasks
node src/v2/cli.js task-status <id>
node src/v2/cli.js task-cancel <id>
node src/v2/cli.js task-events <id>
```

`render` is the universal official render surface and covers images, video, storyboards, long-video/extend and pixel/latent upscaling through official CLI flags.

Before a CLI task runs, Core:

1. acquires the exclusive request gate,
2. waits for in-flight A requests and Tela's queues to drain,
3. calls `/free` when serve is running,
4. runs the official CLI command,
5. records stdout/stderr, exit code and signal,
6. releases the gate.

Tasks are serialized, persisted, cancellable and capped at 64 KiB per output stream. Interrupted queued/running tasks become failed after a Core restart. B artifacts are defined by the official CLI arguments; Core does not parse arbitrary outputs.

Only `render` accepts profile defaults and per-task runtime configuration, because it is the official CLI command whose flag surface includes the serve model-stack flags. `refmod`, `pull`, `quantize` and `doctor` must use raw official args.

## Core management API

Core adds a management surface on top of the official API. All control routes require the Core token:

- `GET /v1/core/status`
- `GET /v1/core/config`
- `PUT /v1/core/config`
- `GET /v1/core/capabilities`
- `GET /v1/core/model-assets`
- `GET|PUT /v1/core/loras`
- `GET /v1/core/profiles`
- `POST /v1/core/profiles`
- `GET|PUT|DELETE /v1/core/profiles/{id}`
- `GET /v1/core/defaults`
- `PUT /v1/core/defaults`
- `POST /v1/core/engine/start`
- `POST /v1/core/engine/stop`
- `POST /v1/core/engine/free`
- `GET /v1/core/engine/logs`
- `POST /v1/core/shutdown`
- Task API: `/v1/tasks`, `/v1/tasks/{id}`, `/v1/tasks/{id}/cancel`, `/v1/tasks/{id}/events`
- Call ledger (metadata only): `GET /v1/core/activity`, `POST /v1/core/activity/report`

Configuration responses redact `server.token` and `tela.apiKey`; their presence is reported separately. `PUT /v1/core/config` accepts partial updates, validates them and writes the config file. Changes that affect the running service or engine report `restartRequired: true` and take effect after Core restarts; the desktop UI can restart an app-owned Core.

See [docs/API.md](docs/API.md) for request and response contracts.

## Configuration and data

`init` writes a schemaVersion 2 config. The desktop setup wizard creates the same format through Core's `init` command.

Config lookup order: `--config` / `TELACORE_CONFIG` → portable `<root>/config.json` (if present) → legacy `%USERPROFILE%\.tela\core\config.json` (if present — existing users are never switched or migrated silently) → portable `<root>/config.json` on first-run creation.

Default paths for a **portable** config (`<root>/config.json`; relative paths resolve against the config folder and are persisted as relative paths on disk):

- Config: `<root>/config.json`
- Data: `<root>/core-data` (`core.dataDir`)
- Cache / spill / temp / HF cache: `<root>/cache` (`TELA_CACHE`, `TELA_SPILL_DIR`, `TMP`/`TEMP`, `HF_HOME` all point here)
- Default model folder: `<root>/model` (subfolders `diffusion_models`, `text_encoders`, `vae`, `upscale_models`, `loras`; `tela.modelsDir` can also point to an existing external ComfyUI models folder)
- Engine work folder: `<root>/cache/work` (`tela.workDir`, temp uploads/intermediate files; also the non-portable default)
- Input / output: `<root>/input` and `<root>/output` (`core.inputDir` / `core.outputDir`, configurable in Settings for agent material lookup and result saving; `TELA_OUTPUT_DIR` defaults to `<root>/output`)

Legacy configs in `%USERPROFILE%\.tela\core\config.json` keep their legacy defaults (`core.dataDir` = `%USERPROFILE%\.tela\core\data`, etc.). For portable configs, `profiles.json`, `loras.json` and `tasks.json` live under `<root>/core-data`.
- Profiles: `core.dataDir\profiles.json`
- Current LoRA stack: `core.dataDir\loras.json`
- Tasks: `core.dataDir\tasks.json`

`tela.startupArgs` passes additional official serve flags. Core owns lifecycle flags (`--listen`, `--port`, `--api-key`, `--api-key-file`, `--models`, `--start-free`, `--idle-unload-seconds`, `--allow-local-paths`, `--work-dir`) and rejects them inside startup args or profile startup args.

## Verification

Core:

```powershell
node --test test/*.test.mjs
```

Flutter UI:

```powershell
cd ui
flutter analyze
flutter test
```

Sidecar:

```powershell
npm run build:sidecar
npm run smoke:sidecar
```

Current automated coverage includes:

- Core: **95 tests** (`npm test`) — official A surface, auth, streaming, CORS; engine startup/reuse/version checks with and without profiles; hot-swappable checkpoint fingerprinting and request `model` injection (including same-PID profile switching, caller-model precedence, remix exemption, fallback for non-standard checkpoint folders, and restart on `quant`/`text-encoder` changes); 3-strike health probing; nested-folder bare model filename resolution; bundled ffmpeg/ffprobe lookup and fallback; merging defaults; task error formatting and exit codes; agent semantic CLI; render profile merging; config API hot-apply and redaction; portable config and first-run paths; shutdown; sidecar/CLI lifecycle; `use_required` diagnostics and explicit-profile passthrough; cross-profile artifact harvest and cache retrieval; call ledger persistence/delivery paths; headerless video-read anti-ping-pong routing.
- Flutter: **44 tests** — Core API client and error parsing, profile use tags and editor behavior, profile startup-argument parsing for LoRA/custom sigma, dashboard layout, config-based connection (including installer `installed.ini` private portable config rule), external-engine health reachability, app-owned Core process launch/restart/stop, first-run config creation, native path-picker behavior, desktop preferences and update checker, real-data shell, navigation, task/log rendering, metadata call ledger tab, system-locale Chinese/English switching, model download tables, and the copyable AI guide.

The installed Tela 0.5.26 engine has also been smoke-tested against Core:

- managed `--start-free` engine through Core,
- `/v1/models` returned the official model list,
- `POST /v1/images/generations` through Core returned a valid PNG,
- `POST /v1/tasks` ran a real `tela render` after the engine was drained and `/free`d and produced a valid PNG,
- the engine was stopped and temporary files removed.

The Node SEA sidecar has been smoke-tested as a standalone process: it serves Core HTTP and exits with code 0 after `/v1/core/shutdown`.

The offline full bundle (`TelaCore-offline-cu134-v0.5.26.zip`) has been extracted to clean, isolated Windows test folders and exercised end-to-end on an RTX 5060 Ti 16 GB GPU: first-run wizard, directory relocation/rename, legacy config compatibility, port fallback alongside an external Tela, model download dialog, input/output directory settings, LoRA profile CRUD, `image gen` (Ideogram 4.6 and H3-Image NVFP4), `image edit` (bundled `ffprobe` without manual setup), `video text`, `video frame`, `video ref`, `video remix`, Viggle `video remake` (sustained through a transient health-check timeout with 0 engine restarts), RelayVSR `video upscale`, `refmod build/list`, running-task cancellation, and process cleanup (GUI, sidecar Core and Tela engine all exit within 2 seconds of closing the window with no orphan processes).

The native Windows build was verified on Windows 11 25H2 with Flutter 3.50.3 and Visual Studio Build Tools 2022 17.14.47. `flutter build windows --release` and the packaging wrapper produced `ui\build\windows\x64\runner\Release` and `dist\TelaCore-win64.zip`. Launching the desktop app rendered the first-run wizard and management shell, started the bundled Core sidecar, started a real managed Tela 0.5.26 engine through Core, and closing the window stopped both Core and Tela with no leftover processes.

## Build and packaging

The Core sidecar is a standalone `tela-core.exe` built with Node SEA. The desktop UI looks for it at `core\tela-core.exe` or beside the app executable. Development builds can instead use a Node CLI via environment variables.

See [docs/DESKTOP.md](docs/DESKTOP.md) for build, packaging, lifecycle and UI details and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the implementation map.

### Publishing to npm (Trusted Publishing / OIDC)

No long-lived npm token is stored in CI or on maintainer machines. Once a **Trusted Publisher** for GitHub Actions is configured in the `tela-core` settings on npmjs.com (repository `gjunyoung/tela-core`, workflow filename `publish.yml`, with `npm publish` allowed), pushing a version tag publishes automatically after tests pass:

```bash
# 1. Bump version in package.json (and src/v2/version.js / ui/pubspec.yaml), test, commit, push main
# 2. Tag the matching version and push the tag
git tag v0.4.1
git push origin v0.4.1
```

The workflow checks that the tag version matches `package.json`, runs `npm test`, and runs `npm publish --access public` using GitHub OIDC with automatic npm provenance.

## License

Tela Core is licensed under **GPL-3.0-only**; see [LICENSE](LICENSE). Third-party components and the Flutter desktop UI's notices are documented in [ui/THIRD_PARTY_NOTICES.md](ui/THIRD_PARTY_NOTICES.md) and their own license files. Tela is a separate project with its own license and is not covered by this repository's license.

## Current boundaries

- A stays a gateway to Tela's official serve semantics; it does not introduce a second async image/video job API.
- Process-level profile/runtime switching (different `quant`/`text-encoder`/`preset` startup flags, or non-standard/nested checkpoint folders) can restart the managed serve process. Finished video/image outputs are harvested into Core's cache before shutdown, but unarchived Remix source jobs and live previews from the previous process runtime are not carried over. Checkpoint-only switches of top-level `diffusion_models/` models stay in one process.
- B tasks take the exclusive gate and are serialized; `pull` and `doctor` also use that gate.
- B task artifacts are whatever the official CLI produces; Core records logs/exit status only.
- The Flutter UI is a management client and does not host a creative prompt/gallery UI.
- Both a portable ZIP and a per-user offline Inno Setup installer are built locally; release installers are unsigned so Windows SmartScreen may prompt.
- FlClash branding/assets are not used.
