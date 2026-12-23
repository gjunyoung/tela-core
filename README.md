# Tela Core

**Tela Core 0.3.0** is an unofficial community control plane and desktop management app for [`sfumato-ai/tela`](https://github.com/sfumato-ai/tela). It wraps Tela's public CLI and HTTP APIs; it is not a Tela fork and does not ship the Tela engine.

> **Unofficial project.** Tela is a project of ScrapeGraphAI Inc. (Sfumato AI). Tela Core is not affiliated with, sponsored by, or endorsed by Sfumato AI or the Tela project. The Tela name and T mark are used only to identify the upstream engine and do not imply endorsement. Tela is licensed separately under BUSL-1.1; Tela Core does not redistribute Tela or its model weights.

Core exposes two official capability layers:

- **A — Tela serve HTTP API**: official paths, request schemas, status codes and streaming semantics.
- **B — Tela CLI-only tasks**: `render`, `refmod`, `pull`, `quantize` and `doctor`.

Core does not import Tela Workbench pages, versions, model combinations or settings. `dsh-tela-workbench` remains untouched and can adapt as a client later.

## Relationship to Tela

Tela Core is a control and management layer, not a Tela fork. It starts or attaches to an official Tela executable and uses Tela's public CLI and HTTP server. Tela handles model loading and inference; Tela Core adds the local HTTP control plane, profile registry, runtime switching, resource limits, task queue, logging and the desktop UI.

Tela is released by Sfumato AI under the Business Source License 1.1 (BUSL-1.1), not under this project's license. Tela Core does not bundle Tela. Review the [Tela license](https://github.com/sfumato-ai/tela/blob/main/LICENSE) and [commercial licensing terms](https://github.com/sfumato-ai/tela#license) before using Tela; the free production-use grant has financial thresholds and conditions. This is not legal advice.

Generation-focused community UIs listed by the Tela project include [Tela Workspace](https://github.com/mangfufu/tela-workspace) and [Tela WebUI](https://github.com/MarsSovereign/Tela-WebUI). Tela Core focuses on engine and model-profile administration instead: per-use default profiles, fine-tuned checkpoint and LoRA stacks, engine lifecycle, resource budgets, task history, logs and an HTTP control surface for other clients.

## Product shape

- **Core service** — local HTTP control plane with one managed/external Tela serve engine, official A proxy, B task queue, runtime profiles, config management and shutdown.
- **Desktop UI** — a Flutter + `prism_ui` management app, styled as a local control center, with profiles, engine control, config editing, tasks, logs, a first-run setup wizard with native Windows file/folder pickers, and a copyable AI guide on the dashboard that explains the local API and safe usage.
- **Works with other clients** — the HTTP API remains the primary integration surface for agents, scripts and other clients.

The desktop app owns Core when it launches it: opening the app starts Core and Tela, and closing the app shuts them down. An independently running Core is treated as external and is not stopped by the app.

## Language

The desktop UI follows the operating system language. Simplified Chinese and English are supported; other system languages fall back to English.

See [docs/DESKTOP.md](docs/DESKTOP.md) for the desktop architecture, first-run flow, environment variables and build instructions.

## Requirements

For the Tela engine and Core service:

- Tela **≥ 0.5.26**
- Tela must be installed and used under its own license; it is not bundled with Tela Core.
- Node.js **≥ 22** for headless Core and development
- `ffmpeg` / `ffprobe` for Tela media features

For the desktop UI build:

- Flutter **3.50.3** (Dart 3.14.x)
- Visual Studio Build Tools 2022 with **Desktop development with C++** for Windows
- The sidecar script requires Node's SEA support (verified with Node **24.18.0**)

End users of a packaged desktop app do not need Node.js: the standalone `tela-core.exe` sidecar is built in advance.

If PowerShell blocks the `npm.ps1` shim, use `npm.cmd` for the commands below.

## Quick Start — desktop

Build requirements and commands are in [docs/DESKTOP.md](docs/DESKTOP.md). In short:

```powershell
cd path\to\tela-core
npm install
npm run build:sidecar

cd ui
flutter pub get
flutter build windows --release
```

The packaging wrapper `ui\tool\package_windows.cmd` adds the sidecar, copies docs/licenses and creates `dist\TelaCore-win64.zip` with `Tela Core.exe` at its root. For a manual build, copy `dist\tela-core.exe` to `ui\build\windows\x64\runner\Release\core\tela-core.exe` and rename the Flutter output `TelaCore.exe` to `Tela Core.exe`.

On first launch with no config, the app opens the setup wizard. It requires a Tela executable and can discover/create the Core config via Core's own `init` command. The app then starts Core and opens the main window.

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

If the requested runtime differs from the active managed engine, Core:

1. waits for the exclusive request gate,
2. drains Tela's serve queues,
3. stops the old serve process,
4. starts Tela with the new runtime,
5. continues the request.

A runtime switch creates a new Tela serve process, so Tela video jobs, image URL artifacts and other process-local state from the previous runtime are not preserved. Model changes within the same runtime continue to use official per-request model switching without restarting the engine.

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

CLI-only official capabilities are submitted as Core tasks:

```powershell
node src/v2/cli.js task render -- --checkpoint model.safetensors --prompt "a quiet canal" -o out.png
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

Configuration responses redact `server.token` and `tela.apiKey`; their presence is reported separately. `PUT /v1/core/config` accepts partial updates, validates them and writes the config file. Changes that affect the running service or engine report `restartRequired: true` and take effect after Core restarts; the desktop UI can restart an app-owned Core.

See [docs/API.md](docs/API.md) for request and response contracts.

## Configuration and data

`init` writes a schemaVersion 2 config. The desktop setup wizard creates the same format through Core's `init` command.

Default paths:

- Config: `%USERPROFILE%\.tela\core\config.json` (or `TELACORE_CONFIG`)
- Data: `core.dataDir`, default `%USERPROFILE%\.tela\core\data`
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

- Core: **55 tests** — official A surface, auth, streaming, CORS; engine startup/reuse/version checks with and without profiles; use-tagged profile routing and managed engine switching; request-level runtime and video use headers; legacy profile migration and seed cleanup; model asset scanning; current LoRA storage and per-request LoRA injection; defaults CRUD; B tasks and output limitations; render profile merging; config API and redaction; shutdown; sidecar/CLI lifecycle.
- Flutter: **33 tests** — Core API client and error parsing, profile use tags and editor behavior, profile startup-argument parsing for LoRA/custom sigma, dashboard layout, config-based connection, app-owned Core process launch/restart/stop, first-run config creation, native path-picker behavior, real-data shell, navigation, task/log rendering, system-locale Chinese/English switching, and the copyable AI guide.

The installed Tela 0.5.26 engine has also been smoke-tested against Core:

- managed `--start-free` engine through Core,
- `/v1/models` returned the official model list,
- `POST /v1/images/generations` through Core returned a valid PNG,
- `POST /v1/tasks` ran a real `tela render` after the engine was drained and `/free`d and produced a valid PNG,
- the engine was stopped and temporary files removed.

The Node SEA sidecar has been smoke-tested as a standalone process: it serves Core HTTP and exits with code 0 after `/v1/core/shutdown`.

The native Windows build was verified on Windows 11 25H2 with Flutter 3.50.3 and Visual Studio Build Tools 2022 17.14.47. `flutter build windows --release` and the packaging wrapper produced `ui\build\windows\x64\runner\Release` and `dist\TelaCore-win64.zip`. Launching the desktop app rendered the first-run wizard and management shell, started the bundled Core sidecar, started a real managed Tela 0.5.26 engine through Core, and closing the window stopped both Core and Tela with no leftover processes.

## Build and packaging

The Core sidecar is a standalone `tela-core.exe` built with Node SEA. The desktop UI looks for it at `core\tela-core.exe` or beside the app executable. Development builds can instead use a Node CLI via environment variables.

See [docs/DESKTOP.md](docs/DESKTOP.md) for build, packaging, lifecycle and UI details and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the implementation map.

## License

Tela Core is licensed under **GPL-3.0-only**; see [LICENSE](LICENSE). Third-party components and the Flutter desktop UI's notices are documented in [ui/THIRD_PARTY_NOTICES.md](ui/THIRD_PARTY_NOTICES.md) and their own license files. Tela is a separate project with its own license and is not covered by this repository's license.

## Current boundaries

- A stays a gateway to Tela's official serve semantics; it does not introduce a second async image/video job API.
- Profile/runtime switching can restart the managed serve process. Tela process-local video jobs and URL artifacts from the previous runtime are not carried over.
- B tasks take the exclusive gate and are serialized; `pull` and `doctor` also use that gate.
- B task artifacts are whatever the official CLI produces; Core records logs/exit status only.
- The Flutter UI is a management client. The full creative generation UI and deeper window chrome/tray integration are not part of the current phase.
- The current desktop release is a portable ZIP; an installer with automatic Start Menu/desktop shortcuts is not included yet.
- FlClash branding/assets are not used.
