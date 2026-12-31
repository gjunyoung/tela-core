# Tela Core architecture

## Position

Core is an independent local control plane and desktop management app for Tela's official capabilities. It is not a Workbench implementation and does not read Workbench model/page/version configuration.

The two capability layers are deliberately different:

- **A — official serve HTTP**: compatibility gateway, no Core-specific job wrapper.
- **B — official CLI-only tasks**: Core-owned serial task queue.

## System shape

```text
Flutter desktop UI (prism_ui)
      │ HTTP + Core token
      ▼
Core HTTP server ── official A proxy ──► managed/external Tela serve
      │
      ├── profile registry / defaults
      ├── current LoRA stack
      ├── RequestGate + TaskManager ──► tela.exe CLI subprocess
      ├── config store / engine control / logs
      └── shutdown ──► Core process exits, managed Tela stops
```

The desktop UI starts Core when the configured local endpoint is not already serving, and stops the Core process it owns when the window closes. Core can also run headless for agents and other clients.

## Runtime profiles

A **runtime profile** is a named official Tela serve startup configuration:

```json
{
  "id": "h3-image",
  "name": "H3 Image NVFP4",
  "description": "...",
  "uses": ["image.generate", "image.edit"],
  "startupArgs": ["--checkpoint", "...", "--image-vae", "..."]
}
```

Profiles have a stable ID and optional name/description. Each profile declares one or more Core **uses**; only tagged profiles are eligible for that use's current profile. `startupArgs` is validated like `tela.startupArgs`; Core-managed lifecycle flags are rejected. Core does not create any profile automatically: a new install starts with an empty registry and the user creates every saved model configuration.

Core uses are finer than Tela's HTTP model capabilities because `/v1/videos` multiplexes several model families and input roles. Sending one image and text can mean keyframe generation or reference generation; Core does not infer this. The full list is:

- `image.generate`
- `image.edit`
- `video.text`
- `video.keyframe`
- `video.reference`
- `video.remake`
- `video.remix`
- `render`

Each use has a current profile (a use → profile map). A profile can serve multiple uses, for example one FL2VA profile can be tagged `video.text` and `video.keyframe`. A profile cannot become the current profile for a use it does not declare.

`refmod` is intentionally not a Core use because the official `refmod` CLI does not accept serve model-stack flags.

Profile registry data is stored in `core.dataDir/profiles.json`. When the file is absent Core initializes an empty registry. Starting Tela serve without a saved profile is still possible through the Core-level `tela.startupArgs` and `tela.startFree` settings; model routing remains unconfigured until the user creates a profile and selects it for a use. Legacy unknown defaults (such as refmod) are ignored when loading. Schema versions 1 and 2 migrate to the current version; an untouched legacy auto-generated default profile is removed together with its use assignments, while edited/configured profiles are kept.

The current LoRA stack is stored separately in `core.dataDir/loras.json`. It is global and edited from the model-config page. For image and video generation POST routes, Core appends `lora=none` and each selected LoRA spec to the request `options`, so the stack applies to the next request without changing the engine's startup configuration.

### Runtime specification

`src/v2/runtime.js` converts a profile or an inline startup-args list into a runtime specification with a SHA-256 fingerprint over its process-level startup flags. When `tela.modelsDir` is set and `--checkpoint` (or `--model`) resolves to an existing `.safetensors` file directly inside `<modelsDir>/diffusion_models/` (top level, bare filename addressable by Tela's HTTP `model` field), `splitHotSwappableCheckpoint` removes it from `runtime.startupArgs`, stores it on `runtime.checkpoint`, and fingerprints the remaining startup flags plus a fixed request-checkpoint marker. Profiles that differ only in such a checkpoint therefore share one fingerprint and the same live `tela serve` process. Startup-level flags (`--quant`, `--text-encoder`, `--preset`, etc., which Tela rejects over HTTP) and checkpoints in non-standard or nested folders (`checkpoints/`, `unet/`, subfolders) stay in `startupArgs` and still drive process switches. Profile `startupArgs` in storage are never mutated, so B `render` tasks re-attach `runtime.checkpoint` in `TaskManager.enqueue`.

### Request-level selection

For official A requests:

- `X-Tela-Core-Profile` selects a saved profile.
- `X-Tela-Core-Runtime` supplies one-off startup configuration encoded as base64url JSON.
- `X-Tela-Core-Use` names the use for managed `POST /v1/videos` (`video.text`, `video.keyframe`, `video.reference` or `video.remake`).
- Without an explicit profile/runtime header, image and remix routes use their route-defined use's current profile; managed `/v1/videos` requires `X-Tela-Core-Use`. Other routes use the current active runtime if present, otherwise default selection.
- All three extension headers are stripped before forwarding to Tela. Sending both profile and runtime headers returns `400 invalid_runtime`.

For managed engines a runtime change is handled under the exclusive request gate:

1. drain existing A requests and Tela serve queues,
2. stop the current serve process,
3. start Tela with the requested `startupArgs`,
4. continue the request.

This means process-local Tela state (video jobs, URL-format image artifacts) does not survive a runtime switch. It also means a frequent alternation between incompatible runtimes causes reloads and should be designed for intentionally. External Tela mode owns its startup config; Core does not switch it.

## Components

Core server modules:

- `src/v2/config.js` — schemaVersion 2 config, validation, `init`
- `src/v2/settings.js` — redacted config view and validated partial config updates
- `src/v2/profiles.js` — profile registry, defaults, persistence
- `src/v2/runtime.js` — runtime specification and fingerprint
- `src/v2/engine.js` — managed/external Tela serve lifecycle, health, free, runtime activation
- `src/v2/models.js` — cache of official `/v1/models`
- `src/v2/gate.js` — reader/exclusive FIFO gate
- `src/v2/server.js` — auth, official A proxy, Core control API, task API, SSE
- `src/v2/loras.js` — current LoRA stack storage and validation
- `src/v2/lora-options.js` — appends the current stack to JSON and multipart generation requests
- `src/v2/tasks.js` — serialized CLI task queue, persistence, cancellation, render arg merging
- `src/v2/artifacts.js` — tracks video/image ownership per runtime, harvests finished outputs into Core cache before an engine stops, serves cached `/content` and completed status, bounds disk usage
- `src/v2/activity.js` — metadata-only call ledger (`activity.json`, newest-first, capped) for the GUI 「任务 → 调用台账」 tab
- `src/v2/core.js` — wiring (including the `engine.onBeforeEngineStop` harvest hook; clean app shutdown skips harvest to preserve fast exit)
- `src/v2/cli.js` — Core CLI
- `src/tela-client.js` — shared HTTP client for Tela endpoints
- `src/tela-version.js` — version parsing/probe (external minimum `>= 0.5.26`; offline bundle embeds `0.6.2`)
- `src/errors.js` — error types
- `scripts/build-sidecar.mjs` — Node SEA sidecar build
- `scripts/smoke-sidecar.mjs` — standalone sidecar serve/shutdown smoke test

Desktop UI (`ui/lib/src`):

- `core_api.dart` — typed HTTP client for Core APIs
- `core_connection.dart` — reads endpoint/token from config file or environment
- `core_controller.dart` — UI state and mutations
- `core_launch.dart` — discovers bundled sidecar or development Node CLI
- `core_process.dart` — starts/waits/stops the Core child process
- `core_setup.dart` — uses Core `init` to create a valid first-run config
- `app_runtime.dart` — owns Core process lifecycle + controller
- `app_bootstrap.dart` — chooses setup wizard vs main shell
- `app_theme.dart` — shared Flutter/prism_ui theme
- `app_shell.dart` — navigation and management pages
- `core_setup_screen.dart` — first-run setup wizard
- `path_picker.dart` — Dart side of the native Windows file/folder picker
- `windows/runner/path_picker_channel.*` — in-runner Windows `IFileOpenDialog` bridge (no Flutter plugin/symlink requirement)
- `tela_glyphs.dart`, `tela_ui_localizations.dart` — navigation glyphs and prism_ui strings

## Engine lifecycle

Engine startup is lazy. For managed mode Core:

1. checks `tela.exe` and probes `--version`,
2. rejects Tela < 0.5.26,
3. rejects an occupied engine port,
4. starts one `tela serve` with Core-managed flags, runtime `startupArgs` and (when `runtime.checkpoint` is set) `--checkpoint <modelsDir>/diffusion_models/<checkpoint>` so the initial weights preload,
5. waits for `/health` and validates the version,
6. reuses the process while the requested runtime fingerprint matches (`engine._desiredRuntime` re-applies current `modelsDir` when normalizing a runtime spec).

Engine startup does not require a saved profile. With no explicit runtime and no current profile selected, Core starts `tela serve` from its config-level `tela.startupArgs` and applies `--start-free` when configured. This lets Tela run idle before any model configuration exists; per-use request routing remains unconfigured until the user assigns a current profile.

Core-managed flags are `--listen`, `--port`, `--api-key`, `--api-key-file`, `--models`, `--start-free`, `--idle-unload-seconds`, `--allow-local-paths` and `--work-dir`. They come from Core config, not profile args.

Managed `serve` and CLI task processes also receive `TELA_CACHE` and `TELA_SPILL_DIR` from `tela.cacheDir`; an empty or omitted cache directory defaults to `<Tela install dir>/cache`, mirroring Tela Workbench. This keeps Tela's derived weights and spill shards off the user-profile drive.

Model changes within one process runtime use the official per-request `model` field (or Core's profile-checkpoint injection on fresh generation POSTs) and do not restart the serve process; Tela 0.6.2 applies `tela_set(reset=on, ...)` internally when effective options change. Changing HTTP-denied startup flags (`quant`, `text-encoder`, `preset`, etc.) or falling back to non-standard checkpoint folders restarts it as described above.

External mode points Core at an existing Tela server. Core never stops an external engine and never changes its startup configuration. B `render` profiles still supply CLI flags because B tasks use `tela.exe` directly.

## A request path

For `/v1/*`, `/free` and service routes:

1. Core handles auth (protected routes only).
2. Core determines the requested runtime from extension headers, endpoint uses, the use header (managed video) or the active engine.
3. The request obtains a shared `RequestGate` slot. If a managed runtime process fingerprint switch is needed, the request releases the shared slot, obtains the exclusive slot, drains/restarts Tela, then retries the shared acquisition. Hot-swappable checkpoint changes have an identical fingerprint and take the shared-slot fast path without exclusive drain.
4. Core buffers the request body within `server.maxBodyBytes`; Tela requires `Content-Length` on POST. On fresh image/video generation routes (`images/generations`, `images/edits`, `videos` — not `remix`) Core injects `runtime.checkpoint` as top-level `model` when the caller did not supply a non-empty `model` (JSON and multipart supported); on generation routes Core also appends the current LoRA stack to `options`.
5. Core ensures the engine is available, replaces Core auth with the engine key and forwards the official path/query.
6. Response status/headers/body are streamed back, including SSE.
7. The shared gate slot is released.

Tela's official CORS preflights (`OPTIONS` on `/v1/*` or `/free`) bypass Core-token auth so Tela can answer them when configured with `--cors-origin`; they still pass through the gate. No A route becomes a Core job. Tela retains video job IDs and artifacts; Core does not delete them automatically.

## B task path

`TaskManager` has one worker and persists tasks to `core.dataDir/tasks.json`. For each task:

1. acquire the exclusive gate; this waits for in-flight A responses and blocks new A requests,
2. wait until Tela `/health` reports `jobs_in_progress === 0` and `jobs_queued === 0`,
3. call `/free` when serve is running,
4. spawn `tela.exe <command> <effective args...>` with piped stdout/stderr,
5. capture capped logs/exit code/signal, persist and emit events,
6. release the exclusive gate.

Managed serve is not started just to run a CLI task. External mode requires the external serve to be reachable for drain/free. The serve process stays alive after a task; it is simply unloaded.

### Render profile merging

Only `render` supports profile defaults/task runtime overrides. The server resolves a runtime specification for the task (default render profile, named profile, or inline runtime) and passes it to `TaskManager`. TaskManager stores `profileId` and `startupArgs`, and computes effective args at execution time:

- group profile args into flag segments;
- if the client `args` contain a flag name, drop all profile segments with that flag name;
- prepend the remaining profile segments to the client args.

Client flags therefore override profile defaults by name. The task's original `args` remain the stored client arguments, and `profileId`/`startupArgs` are persisted separately. Non-render commands reject profile/runtime fields and use exact raw args.

Queued tasks can be canceled immediately. Running tasks receive a kill signal and become `canceled` on process exit. Core restart marks previously queued/running tasks `failed` (`core_restarted`).

## Gate fairness

`RequestGate` is a FIFO reader/exclusive lock:

- A official requests use shared slots.
- B tasks, engine control (`start`/`stop`/`free`) and managed runtime activation use exclusive slots.
- A waiting exclusive request blocks new A requests, preventing starvation.
- Runtime switching is coordinated by the same gate and engine drain, so it cannot race an active A/B operation.

All B commands are exclusive, including `pull` and `doctor`.

## Config and profile persistence

- `profiles.json` is written atomically via the Core config writer.
- `loras.json` stores the current global LoRA stack.
- `tasks.json` stores tasks including `profileId`/`startupArgs` and capped logs.
- Config API merges partial updates into the latest stored config, validates with the same schema, hot-applies non-socket fields in place into the live config object (preserving identity for `EngineManager`/`TaskManager`), and reports `appliedFields` plus `restartRequired` (true only for deferred socket/topology fields such as `server.host/port/token`, `core.dataDir`, `tela.mode/host/port`).
- Config and profile secrets are not returned in clear text; profile startup args are returned because they are model configuration, not credentials.
- First-run desktop setup writes config by invoking Core's own `init`, so the CLI and UI produce the same schema and token rules.

## Desktop architecture and lifecycle

The desktop UI is a Flutter app under `ui/`, using `prism_ui` for the control surface. It is not Tela Workbench and does not copy FlClash branding or assets.

Flow:

1. `TelaCoreRoot` checks the local Core config. If it is missing, it shows the setup wizard and calls Core `init` through the sidecar or Node CLI.
2. After config creation, it builds `AppRuntime`, starts Core and waits for the configured endpoint to answer with a valid Core status.
3. If Core is already running at the configured endpoint, the app attaches instead of starting a second instance. An attached Core is not stopped when the app closes.
4. The main window (`TelaCoreApp`) listens for Flutter's desktop app-exit request, calls `AppRuntime.stop()`, waits for the Core shutdown API and then exits.
5. `CoreProcessManager` uses the shutdown API with a timeout and falls back to killing the process tree.

Environment overrides:

- `TELACORE_CONFIG` — alternate Core config path
- `TELA_CORE_URL` / `TELA_CORE_TOKEN` — attach to an external endpoint and skip local Core startup
- `TELA_CORE_EXE` — explicit Core sidecar executable
- `TELA_CORE_CLI` / `TELA_CORE_NODE` — development Node-based Core CLI
- `TELA_CORE_NODE` — Node executable override

The UI is Linux/Windows-capable Flutter code, but the current build target is Windows-first. The Windows runner uses a 1280×880 logical initial window with a 1180×820 logical minimum so the fixed dashboard grid fits, and hides the stock caption in favour of the app-drawn FlClash-proportioned title bar; native window commands go through the `tela_core/window` method channel. The same runner exposes GPU and host-memory telemetry on `tela_core/gpu`, loading `nvml.dll` dynamically so the dashboard can show GPU utilisation, VRAM, temperature and system RAM without adding a plugin dependency (power draw is sampled by NVML but not shown on the dashboard hardware card).

### Sidecar packaging

`npm run build:sidecar` uses esbuild + Node SEA to generate `dist/tela-core.exe`. `npm run smoke:sidecar` runs it, calls `/v1/core/shutdown`, and verifies exit code 0. The desktop UI searches for `core/tela-core.exe` and `tela-core.exe` next to the app executable.

## Authentication and exposure

- Core listens on `127.0.0.1:17870` by default.
- Core token protects `/v1/*`, `/free`, Core management routes and task routes.
- `/health`, `/livez`, `/readyz` and `/metrics` are public to match Tela's service surface.
- Managed engine API keys are generated at runtime and never exposed to Core clients.
- Clients should not expose the Core port directly to untrusted networks.

## Verification

```text
node --test test/*.test.mjs
cd ui
flutter analyze
flutter test
```

Coverage includes:

- Config init/validation, config API redaction/update/restart flag, shutdown
- Engine managed/external startup, reuse, version preflight, runtime activation/restart
- Profile store uses/current profiles, legacy-data migration, runtime and use headers
- Official A surface and CORS preflight passthrough
- Gate fairness and runtime switching coordination
- B task execution, argument passthrough, cancellation, logs, restart recovery, drain + `/free`
- Render profile default, explicit profile, inline runtime, client flag precedence
- Core CLI and real Core process lifecycle
- Tela SSE parsing
- Flutter Core API client, config connection, first-run config creation, native path-picker widget/channel behavior, app-owned Core process start/restart/stop, data-driven shell, navigation, task/log rendering

Current automated counts: 89 Core tests (`npm test`) and 39 Flutter tests (`flutter test`). The official Tela 0.6.2 engine and the Node SEA sidecar have been smoke-tested on an RTX 5060 Ti 16 GB GPU (real `image gen` and `video text` on 0.6.2, `use_required` diagnostics, explicit-profile passthrough, and finished MP4/image retrieval from Core cache after a profile switch kills the originating engine).

The native Windows build has been verified with Flutter 3.50.3 and Visual Studio Build Tools 2022 17.14.47 on Windows 11 25H2: the release executable launched the first-run/management UI, started the bundled Core sidecar and a real managed Tela 0.5.26 engine, and stopped both when the window closed.

## Current boundaries

- B task artifacts are defined by official CLI arguments; Core records logs/exit status and does not parse arbitrary outputs.
- Only `render` has profile defaults; other B commands are raw official args.
- Runtime switching can lose Tela process-local state.
- A is intentionally not given a second asynchronous job API.
- The UI is a management shell; a full creative generation UI and deeper custom window chrome/tray integration are future work.
- Workbench adaptation is intentionally outside this repository.
