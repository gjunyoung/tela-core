# Tela Core API

Core exposes two API groups on `http://127.0.0.1:17870` by default:

1. **Official Tela compatibility routes** under `/v1/*` and `/free`, plus `/health`, `/livez`, `/readyz`, `/metrics`.
2. **Core control routes** under `/v1/core/*` and `/v1/tasks*`.

The desktop UI and the Core CLI both use these same HTTP routes. The UI adds no private API surface.

## Authentication

Protected routes require either:

```http
Authorization: Bearer <core-token>
```

or:

```http
x-api-key: <core-token>
```

Only the service health probes (`GET /health`, `/livez`, `/readyz`, `/metrics`) are public. Official CORS preflights for `/v1/*` and `/free` are answered by Tela without Core auth when the managed engine is configured with Tela's `--cors-origin`.

Core validates its token and replaces it with the engine API key before forwarding. For external engines, `tela.apiKey` is used upstream.

Errors are JSON:

```json
{
  "error": {
    "code": "invalid_api_key",
    "message": "Invalid API key"
  }
}
```

Official Tela route errors use Tela's own `error.code`/`error.message`/`error.type` shape. Core control errors use `error.code`, `error.message` and optional `error.details`.

## Official A routes

These paths have the same request and response semantics as the upstream Tela engine (bundled 0.6.2; external >= 0.5.26). Core does not wrap them in a Core job.

| Method and path | Notes |
|---|---|
| `GET /health` | Public; Tela health, version, queues, VRAM residency |
| `GET /livez` | Public liveness |
| `GET /readyz` | Public readiness |
| `GET /metrics` | Public Tela Prometheus text |
| `POST /free` | Protected; unload Tela serve VRAM |
| `GET /v1/models` | Protected; official probed model list |
| `GET /v1/models/{id}` | Protected; one model card |
| `GET /v1/refmods` | Protected; available refmods |
| `POST /v1/images/generations` | Protected; official image generation |
| `POST /v1/images/edits` | Protected; official image edit/inpaint, multipart or JSON |
| `GET /v1/images/{id}/content` | Protected; URL-format image artifact |
| `POST /v1/videos` | Protected; official video job creation, JSON or multipart |
| `GET /v1/videos` | Protected; paginated video job list |
| `POST /v1/videos/{id}/remix` | Protected; remix a completed Tela video job |
| `GET /v1/videos/{id}` | Protected; official job status |
| `GET /v1/videos/{id}/events` | Protected; SSE streamed through |
| `GET /v1/videos/{id}/preview` | Protected; live preview PNG |
| `GET /v1/videos/{id}/content` | Protected; completed MP4 |
| `DELETE /v1/videos/{id}` | Protected; delete a Tela video job |

Core forwards the request body after buffering it, so the upstream request always has `Content-Length` (Tela requires this). The limit is `server.maxBodyBytes` (default 256 MiB). Response bodies are streamed, including SSE and MP4/image content. Core does not automatically delete Tela video jobs; remix and DELETE semantics belong to the official API.

The official image/video/remix schema passes through: structured refs, `input_reference`, `shots`, `preview`, masks and modifiers, per-request `model`, `n`, `response_format`, `output_format`, `output_compression`, `options`, remix overrides and multipart uploads.

For the four generation POST routes (`/v1/images/generations`, `/v1/images/edits`, `/v1/videos` and `/v1/videos/{id}/remix`), Core appends `lora=none` plus the current LoRA stack to the request's `options` (a JSON array or repeated multipart `options` fields), after any client-supplied options. The current stack therefore takes precedence over a client's request-level `lora=` options and over startup-level LoRA defaults on these routes. With an empty stack Core still sends `lora=none`. B `render` tasks are not affected.

### A runtime selection and video use headers

The official A request fields are unchanged. Core adds extension headers for startup-level runtime selection and, for managed `POST /v1/videos`, the requested use:

- `X-Tela-Core-Profile: <profile-id>`
- `X-Tela-Core-Runtime: <base64url JSON object>`
- `X-Tela-Core-Use: <use>` (managed `POST /v1/videos` only)

The runtime JSON object has:

```json
{
  "startupArgs": ["--checkpoint", "custom.safetensors", "--image-vae", "custom-vae.safetensors"],
  "name": "one-off"
}
```

`name` is optional. A bare JSON array of arguments is also accepted for convenience. All Core extension headers are stripped before forwarding to Tela. Sending both profile and runtime headers returns `400 invalid_runtime`.

Selection rules for official requests:

- Explicit `X-Tela-Core-Profile` or `X-Tela-Core-Runtime` wins for that request. A one-off runtime does not need to be saved as a profile.
- Without an explicit profile/runtime header, generation routes use the current profile for the matching use:
  - `POST /v1/images/generations` → `image.generate`
  - `POST /v1/images/edits` → `image.edit`
  - `POST /v1/videos` → the caller-supplied `X-Tela-Core-Use` (`video.text`, `video.keyframe`, `video.reference` or `video.remake`)
  - `POST /v1/videos/{id}/remix` → `video.remix`
- Managed `POST /v1/videos` requires either `X-Tela-Core-Use` (`video.text`, `video.keyframe`, `video.reference`, `video.remake` — uses the default profile bound to that use in the UI) or `X-Tela-Core-Profile` (a specific profile id — direct profile passthrough). Core never guesses the use from uploaded media. A missing use returns `400 use_required` explaining both options; an unsupported use returns `400 invalid_use`. The `tela-core` CLI sets these headers automatically.
- Other A routes use the currently active managed runtime if one exists; otherwise Core uses a current profile when available, and finally its config-level default engine runtime.
- With no current profile for a use, Core returns `409 profile_not_configured`. A current profile is required to include that use in its `uses` array.
- For external Tela mode, Core cannot change the external serve startup configuration. Runtime selection headers are validated but ignored for that engine, and `X-Tela-Core-Use` is ignored; the profile registry remains available for B `render`.

Example managed video request:

```bash
curl -H "Authorization: Bearer <core-token>" \
  -H "Content-Type: application/json" \
  -H "X-Tela-Core-Use: video.keyframe" \
  -d '{"prompt":"a quiet canal","first_frame":"C:/frames/first.png"}' \
  http://127.0.0.1:17870/v1/videos
```

When the selected managed runtime's startup fingerprint differs from the currently active engine fingerprint, Core waits for the exclusive request gate, drains Tela's queues, stops the old serve process and starts the new one before forwarding the request. Profiles whose only difference is `--checkpoint` for a file directly under `<tela.modelsDir>/diffusion_models/` share the same fingerprint: Core injects that profile's checkpoint as the top-level `model` field on fresh generation `POST`s (`/v1/images/generations`, `/v1/images/edits`, `/v1/videos`, JSON and multipart), so switching between them does **not** restart the engine process — Tela reloads weights in-process. A non-empty caller-supplied `model` (JSON field or multipart field) always wins; `remix` is never injected with the profile checkpoint so it inherits the source job's model. Checkpoints in other folders or nested subdirectories stay in `startupArgs` and use the process-switch fallback below.

> A process-level runtime switch creates a new serve process. Before stopping the old process, Core harvests its completed videos and generated URL images into Core's local cache (`<dataDir>/artifacts`); `GET /v1/videos/{id}`, `GET /v1/videos/{id}/content` and `GET /v1/images/{id}/content` continue to serve cached finished outputs from Core even after the old process is gone (including while the gate is busy with CLI tasks). Remix source jobs are not portable across engines: a remix that would switch away from a live source runtime is rejected with `409 source_runtime_mismatch` instead of destroying the source video. Model changes inside the same process runtime (including profile checkpoints hot-swapped through `model`) do not restart Tela.
>
> **Tela 0.6.2 (Server v2) compatibility notes**: upstream `tela serve` 0.6.2 no longer matches `HEAD` requests; Core answers `HEAD` by probing upstream with `GET` and returning status plus exact `Content-Length` with no body. Downstream client disconnects now cancel an active upstream image render (Server v2 `SyncCancelToken`); Core forwards that cancellation and records `canceled` (`client_aborted`) in the activity ledger. Core's streaming proxy cancels upstream readers immediately on client disconnect so non-blocking `/content` streams and `/events` SSE connections do not leak. Media upload routes (`images/generations`, `images/edits`, `videos`, `videos/{id}/remix`) keep the full `--max-body-mb` limit upstream, so base64/data-URI payloads are unaffected by Server v2's 64 KiB control-route body cap.

## Core control routes

All routes below require the Core token.

### `GET /v1/core/status`

Returns Core version and current engine state. This endpoint does **not** start the engine.

```json
{
  "service": "tela-core",
  "version": "0.3.0",
  "engine": {
    "mode": "managed",
    "status": "ready",
    "exe": "D:\\Tela\\bin\\tela.exe",
    "args": ["serve", "--listen", "127.0.0.1:8765", "--start-free"],
    "profile": {
      "id": "h3-image",
      "name": "H3 Image NVFP4",
      "inline": false
    },
    "lastError": null
  },
  "models": { "cached": 0, "loadedAt": null },
  "profiles": {
    "count": 2,
    "defaults": {
      "image.generate": "h3-image",
      "image.edit": "h3-image",
      "render": "h3-image"
    }
  }
}
```

`engine.profile` is `null` when no runtime has been activated (or in external mode). A one-off runtime has `id: null` and `inline: true`.

Managed snapshots also include `port` (actual bound port) and `configuredPort`. If port fallback is active, `portFallback` is `{ "configuredPort": 8765, "usedPort": <free> }`; on an unresolved port conflict (`tela.portFallback: "error"`), `portConflict` is `{ "host": "127.0.0.1", "port": 8765 }`. When a bundled engine is present on disk, `bundledExe` gives its absolute path.

### `GET /v1/core/config`

Returns the persisted configuration view when a config file is available, otherwise the effective startup config:

```json
{
  "config": {
    "schemaVersion": 2,
    "server": { "host": "127.0.0.1", "port": 17870, "token": null, "maxBodyBytes": 268435456 },
    "tela": {
      "mode": "managed",
      "exe": "D:\\Tela\\bin\\tela.exe",
      "cacheDir": "D:\\Tela\\cache",
      "apiKey": null
    },
    "core": { "dataDir": "C:\\Users\\user\\.tela\\core\\data" }
  },
  "secrets": { "serverToken": true, "telaApiKey": false },
  "configPath": "C:\\Users\\user\\.tela\\core\\config.json",
  "restartRequired": false
}
```

`server.token` and `tela.apiKey` are never returned in clear text. `restartRequired` is true when the stored config differs from the running Core config.

### `PUT /v1/core/config`

Partial update. The body may contain any of `schemaVersion`, `server`, `tela`, `core`; unknown nested fields are rejected.

- Partial update is merged into the latest stored config.
- `server.token` and `tela.apiKey` are preserved when omitted or sent as `null`; an empty `tela.apiKey` clears it.
- `schemaVersion` cannot be changed through this API.
- All other fields use the regular schemaVersion 2 validation, including protected lifecycle flags and `startupArgs`.
- `tela.cacheDir` selects the cache root for Core-spawned Tela processes. Tela Core injects it as `TELA_CACHE` and injects `<cacheDir>/spill` as `TELA_SPILL_DIR`. If it is omitted or empty in a legacy config, Core uses `<Tela install dir>/cache`. The full child environment envelope (`telaChildEnv`) also sets `TMP`/`TEMP` to `<cacheDir>/tmp`, `HF_HOME`/`HF_HUB_CACHE` to `<cacheDir>/hf`, `XDG_CACHE_HOME` to `<cacheDir>/xdg`, and `TELA_MODELS`, `TELA_WORK_DIR` and `TELA_OUTPUT_DIR` when `tela.modelsDir`, `tela.workDir` and `tela.outputDir` are non-empty — applied identically to `tela serve` and CLI tasks (`render`, `pull`, `refmod`, `quantize`, `doctor`).
- `tela.portFallback` (`'error' | 'pick-free'`): managed startup port conflict policy. Default is `'pick-free'` for portable configs and `'error'` otherwise.
- **Portable configs and relative paths**: config lookup order is `--config`/`TELACORE_CONFIG` → `<portableRoot>/config.json` (if present) → legacy `%USERPROFILE%\.tela\core\config.json` (if present, keeping legacy defaults so existing installs are untouched) → `<portableRoot>/config.json` (created on fresh init). A config file outside the legacy directory is portable: relative paths in `tela.exe`, `tela.modelsDir`, `tela.workDir`, `tela.cacheDir`, `tela.outputDir`, `core.dataDir`, `core.inputDir`, `core.outputDir` resolve against the directory containing `config.json` (API responses expose resolved absolute paths), and writes persist paths inside that directory back to relative forward-slash strings on disk (paths outside stay absolute). Portable defaults when omitted/empty: `core-data` (`core.dataDir`), `cache` (`tela.cacheDir`), `cache/work` (`tela.workDir`, also the non-portable default inside the package root), `model` (`tela.modelsDir`), `output` (`tela.outputDir`), `input` (`core.inputDir`, agent input lookup) and `output` (`core.outputDir`, default agent save folder; non-portable defaults use `<packageRoot>` rather than the legacy config folder). `external` mode also accepts `modelsDir`/`workDir`/`cacheDir`/`outputDir` for CLI tasks and does not require local `tela.exe` (CLI tasks need `tela.exe` to run).
- On portable startup Core creates `input/`, `output/`, `core-data/`, `cache/` and the default `model/` subfolders and checks write permission on the package root; non-writable roots (e.g. `Program Files`) fail with `portable_dir_not_writable`.
- On success the config file is written and hot-applied into the running process's in-memory config (object identity preserved so `EngineManager` and `TaskManager` see updates immediately). Response has the same shape as `GET /v1/core/config`, plus an `appliedFields` array listing the hot-applied field paths (e.g. `"tela.modelsDir"`).
- Most fields take effect **immediately without restarting Core**: `tela.modelsDir` (next `/v1/core/model-assets` scan and path resolution use the new folder right away), `tela.exe`, `tela.startupArgs` (also refreshes the default runtime spec for the next engine start), `tela.startFree`, `tela.idleUnloadSeconds`, `tela.allowLocalPaths`, `tela.workDir`, `tela.cacheDir`, `tela.outputDir`, `tela.vramBudget`, `tela.gpuLimit`, `tela.healthTimeoutMs`, `tela.startTimeoutMs`, `tela.portFallback`, `tela.baseUrl`/`tela.apiKey` (external-mode client is rebuilt on the fly), `server.maxBodyBytes`, `core.inputDir` and `core.outputDir`. A currently running managed engine is not force-restarted; engine-level startup settings take effect the next time Core launches that engine.
- `restartRequired` is `true` **only** when socket- or topology-bound fields changed and are deferred until Core restart: `server.host`, `server.port`, `server.token`, `core.dataDir`, `tela.mode`, `tela.host`, `tela.port`. Those specific fields are left untouched in the running config while other hot-safe fields in the same patch are still applied immediately; `GET /v1/core/config` also keeps reporting `restartRequired: true` until Core restarts. When Core is app-owned, the desktop UI offers a one-click 「重启服务」 button that restarts Core (and its managed engine) cleanly.
- Instances started without a config file return `503 config_unavailable` for updates.

The desktop UI edits Tela mode/exe/models/work/cache directories, ports, start-free, local-path permission, idle unload, external baseUrl and an optional new API key. Saving applies hot-safe fields immediately (banner 「配置已保存并立即生效」 and refreshes the model-assets list); only topology-bound changes show the restart banner/button.

### `GET /v1/core/model-assets`

Scans the configured `tela.modelsDir` and returns `.safetensors` files available to the desktop model editor. Main-model candidates are scanned recursively (`.safetensors` only; `.gguf` is not an engine-supported format) from `diffusion_models/`, `checkpoints/` and `unet/` (each item's `name` is its path relative to the folder it was found in, deduplicated by full path); other categories scan `text_encoders/`, `loras/`, `vae/`, `upscale_models/` and `latent_upscale_models/`:

```json
{
  "modelsDir": "D:\\Comfy-Desktop\\ComfyUI-Shared\\models",
  "models": [
    {
      "name": "minimax_pic/minimax-h3-image-nvfp4.safetensors",
      "path": "D:\\Comfy-Desktop\\ComfyUI-Shared\\models\\diffusion_models\\minimax_pic\\minimax-h3-image-nvfp4.safetensors"
    }
  ],
  "textEncoders": [],
  "loras": [],
  "vaes": []
}
```

The scanner recursively reads `diffusion_models`, `text_encoders`, `loras` and `vae`. `name` is the path relative to that component directory and `path` is the absolute file path to use in `startupArgs`. If `modelsDir` is empty or a directory is missing, the corresponding arrays are empty. The endpoint is authenticated like the rest of the Core API. The desktop profile editor uses these lists for its dropdowns; it also offers a file picker for files outside the scanned directory.

### `GET|PUT /v1/core/loras`

The current LoRA stack is stored separately from profiles in `core.dataDir/loras.json`. `GET` returns it; `PUT` replaces it. The desktop model-config page uses these routes for its LoRA selector; changes apply to the next image/video request without restarting Tela.

```json
{
  "loras": [
    {
      "file": "D:\\models\\loras\\style.safetensors",
      "strength": "1.0",
      "mode": "branch"
    }
  ]
}
```

`file` is required. `strength` is an optional finite number; `mode` is optional and one of `fold`, `branch` or `ref`. A mode requires an explicit strength. The stack is global in this version (not per use), accepts at most 32 entries, and deduplicates identical files. The desktop selector in this version adds/removes files and uses Tela's default strength and mode; API clients may provide the optional fields.

### Profile registry

Profiles are persisted in `core.dataDir/profiles.json`. A profile is an official Tela serve startup configuration:

```json
{
  "id": "h3-image",
  "name": "H3 Image NVFP4",
  "description": "Default image stack",
  "uses": ["image.generate", "image.edit"],
  "startupArgs": ["--checkpoint", "h3.safetensors", "--quant", "text=auto"]
}
```

Profile IDs must start with a letter or digit and use letters, digits, `.`, `_` or `-` (max 64 characters). `uses` must be a non-empty subset of the Core use list. `startupArgs` is validated with the same rules as `tela.startupArgs`; Core-owned lifecycle flags are rejected.

`startupArgs` may contain official Tela serve startup flags such as repeated `--lora` and `--quant`, `--preset`, `--checkpoint`, model-file flags, `--sampler`, `--steps` or `--knots`, `--cfg` and `--shift`. `--steps` and `--knots` are mutually exclusive; Tela validates their values at engine startup. Per-request Tela options can still override compatible defaults within a runtime. The desktop editor only writes the model (checkpoint), text encoder and Sigma (`--knots`) fields; LoRA is handled by the separate current stack above, and other existing startup flags are preserved when editing.

| Method and path | Behavior |
|---|---|
| `GET /v1/core/capabilities` | Returns the Core use list (`image.generate`, `image.edit`, `video.text`, `video.keyframe`, `video.reference`, `video.remake`, `video.remix`, `render`) |
| `GET /v1/core/profiles` | Returns `{profiles, defaults}`; both may be empty before any model profile is created |
| `POST /v1/core/profiles` | Creates a profile with required `uses`; `id` may be omitted and generated; returns `201 {profile}` |
| `GET /v1/core/profiles/{id}` | Returns `{profile}` |
| `PUT /v1/core/profiles/{id}` | Updates name/description/uses/startupArgs; body id must match if supplied |
| `DELETE /v1/core/profiles/{id}` | Deletes an unused profile; returns `{deleted: {id}}` |
| `GET /v1/core/defaults` | Returns `{defaults}` |
| `PUT /v1/core/defaults` | Merges entries into the defaults map by default; body `{ "defaults": { "image.generate": "h3-image", ... }, "replace": false }`. Pass `"replace": true` to replace the entire map instead. |

Deleting a profile still referenced by defaults, or removing a use that it currently serves, returns `409 profile_in_use`. Deleting the last profile is allowed once no use currently maps to it. A default must reference a profile that declares that use. Invalid or unknown use defaults return `400`; putting a use with a profile that does not declare it returns `400 profile_use_mismatch`. A `null` or `""` value for a use in `PUT /v1/core/defaults` clears that use's current binding while leaving other bindings untouched; uses omitted from the body are left unchanged (unless `replace` is `true`).

Core starts with an empty profile registry and does not pre-create a model profile. Without a current profile for a use, request routing returns `409 profile_not_configured`; the managed Tela engine can still be started with no profile using Core's `tela.startupArgs` and `tela.startFree` settings.

Schema-version 1 and 2 stores migrate to the current schema (version 3). Old image/render/remix defaults map directly and `video.generate` expands to the four video generation uses. An untouched legacy auto-generated default profile (`id: "default"`, name `默认模型配置`, empty startup args and matching timestamps) is discarded together with its use assignments; edited or configured profiles are kept. Persisted unknown use defaults (for example a legacy `refmod` entry) are ignored on load.

### Engine controls

| Method and path | Behavior |
|---|---|
| `POST /v1/core/engine/start` | Activates the requested/default managed runtime and returns `{engine, health}`. External mode verifies reachability. |
| `POST /v1/core/engine/stop` | Stops a managed engine; external engines are not stopped. |
| `POST /v1/core/engine/free` | Calls Tela `/free` and returns `{engine, result}`. |
| `GET /v1/core/engine/logs` | Returns `{logs: [...]}` for the recent Tela engine log ring buffer. |
| `GET /v1/core/activity` | Returns `{items: [...]}` (newest first) from the metadata-only call ledger. Optional query: `limit` (default 200), `status`, `use`. Entries record time, `use`, matched profile, `profileSource` (`default`/`explicit`), `client` (`X-Tela-Core-Client` or CLI default), status, duration, `jobId`, error summary and reported local output file path — never thumbnails or media bytes. |
| `POST /v1/core/activity/report` | Body `{activityId?, jobId?, file}` (`file` must be an absolute path). Lets the CLI attach the delivered local file path to the ledger entry after download. |

`POST /v1/core/engine/start` accepts an optional JSON body with either:

```json
{ "profileId": "h3-image" }
```

or:

```json
{ "startupArgs": ["--checkpoint", "one-off.safetensors"] }
```

Supplying both returns `400 invalid_runtime`. With no body, Core chooses the current profile of `image.generate`, then `image.edit`, then the first configured current use profile. If no current profile is configured, it starts the managed engine from Core's `tela.startupArgs` and startup-free settings without selecting a saved profile. Activation runs under the exclusive gate and drains Tela's queue before replacing a running managed engine.

### `POST /v1/core/shutdown`

Protected. Returns `202`:

```json
{ "ok": true, "stopping": true }
```

Core then closes its HTTP server, stops the task worker, stops the managed Tela engine and lets the Core process exit. External Tela is not stopped. The desktop app uses this route when closing the window.

## Task API

CLI-only official capabilities are submitted as Core tasks. All task routes require auth.

### `POST /v1/tasks`

```json
{
  "command": "render",
  "args": ["--prompt", "a quiet canal", "-o", "out.png"],
  "profileId": "h3-image"
}
```

`command` must be `render`, `refmod`, `pull`, `quantize` or `doctor`. `args` is an array of strings passed to the official Tela CLI. `serve` is not available as a task.

#### render profile selection

Only `render` accepts profile defaults and per-task runtime configuration, because the official Tela `render` CLI supports the serve model-stack flags:

```json
{
  "command": "render",
  "args": ["--prompt", "inline runtime"],
  "runtime": {
    "startupArgs": ["--checkpoint", "inline.safetensors", "--text-encoder", "te.safetensors"]
  }
}
```

Rules:

- An explicit model stack is required: either non-empty `profileId` or non-null `runtime` must be present in the payload. Omitting both, passing `profileId: null`, or passing `runtime: null` returns `400 render_profile_required` — Core never falls back silently to `defaults.render` or bare engine defaults.
- `profileId: "id"` uses a named saved profile. Ordinary `render` tasks are gated by the `render` feature switch (`403 feature_disabled` when off).
- `runtime: { "startupArgs": [...] }` uses a one-off configuration and is not saved.
- Supplying both non-null fields returns `400 invalid_task`.
- For all other commands without `use`, non-null `profileId` or `runtime` returns `400 invalid_task`.

#### video.upscale semantic task channel

Video upscaling runs through the CLI task queue under its own use and feature gate, so agents never have to construct or name a bare `render` profile selection. Set `use: "video.upscale"` in the `POST /v1/tasks` body:

```json
{
  "command": "render",
  "use": "video.upscale",
  "args": ["-i", "D:/clips/in.mp4", "-o", "D:/out/clip_2x.mp4"]
}
```

Rules:

- `command` must be `"render"` (it is the internal official runner) and `use` must be `"video.upscale"`; any other non-empty `use` returns `400 invalid_task`.
- Feature gate: checks the `videoUpscale` switch only (`allowsUse('video.upscale')`), **independent of the `render` switch**.
- Profile resolution: omitted `profileId` resolves `defaults["video.upscale"]` (returns `409 profile_not_configured` if unset); an explicit `profileId` must declare `"video.upscale"` in its `uses` (`409 profile_use_mismatch` otherwise). `runtime` is not accepted here (`400 invalid_task`).
- Profile `startupArgs` and `loras` merge with client `args` using the same override rules as `render` below, plus the global VRAM/GPU resource flags. Before running, Core drains the serve queue and calls `/free` (the resident serve process is parked/unloaded, not killed, and HTTP requests wait on the exclusive gate).

Core merges profile startup arguments with the client `args`:

- Client flags win by flag name. Profile argument groups whose flag appears in `args` are skipped.
- Remaining profile flags are prepended to the client's args.
- For repeatable flags, any client occurrence of the flag suppresses all profile entries with that flag.
- `--flag=value` and `--flag value` forms are both recognized by flag name.

This applies only to `render`; `refmod`, `pull`, `quantize` and `doctor` remain exact raw arg pass-through.

Returns `202`:

```json
{
  "task": {
    "id": "task_...",
    "command": "render",
    "args": ["--prompt", "a quiet canal"],
    "profileId": "h3-image",
    "startupArgs": ["--checkpoint", "h3.safetensors"],
    "status": "queued",
    "createdAt": "2026-12-21T12:00:00.000Z",
    "startedAt": null,
    "finishedAt": null,
    "exitCode": null,
    "signal": null,
    "stdout": "",
    "stderr": "",
    "error": null
  }
}
```

`profileId` and `startupArgs` are `null`/empty when no profile was used. These fields are persisted and returned by task queries.

### `GET /v1/tasks`

Returns `{ "tasks": [...] }`, newest first.

### `GET /v1/tasks/{id}`

Returns `{ "task": ... }`. `status` is one of `queued`, `running`, `succeeded`, `failed`, `canceled`. `stdout`/`stderr` are capped at 64 KiB each.

### `POST /v1/tasks/{id}/cancel`

- Queued tasks become `canceled` immediately.
- Running tasks are killed; the terminal status becomes `canceled` when the process exits.
- Terminal tasks return `409 task_not_cancelable`.

### `GET /v1/tasks/{id}/events`

SSE stream (`Content-Type: text/event-stream`). Each event is:

```text
event: task
data: <task JSON>
```

An initial snapshot is sent, then one event per state change; the stream ends after a terminal event.

## Task execution rules

- One task worker processes tasks in FIFO order.
- A task takes the exclusive request gate before it starts. No new A request reaches Tela while it runs.
- Core waits until Tela's `/health` reports `jobs_in_progress === 0` and `jobs_queued === 0`, then calls `/free` if a serve process is running.
- Managed serve processes are not started just to run a CLI task; external serve processes must be reachable.
- Tasks persist in `core.dataDir/tasks.json`. On restart, persisted `queued`/`running` tasks become `failed` with `core_restarted`.
- Only one `tela.exe` CLI command runs at a time.

## CLI mapping

| CLI command | API |
|---|---|
| `tela-core init` | writes local v2 config |
| `tela-core serve` | starts Core HTTP server |
| `tela-core doctor` | local config/Tela/port/health checks |
| `tela-core status` | `GET /v1/core/status` (JSON); `status --pretty` adds a use/switch/default-profile summary from status + profiles + features |
| `tela-core models` | `GET /v1/models` |
| `tela-core guide [--lang zh\|en]` | prints the embedded AI guide with `{cli}`, `{baseUrl}`, `{configPath}`, `{inputDir}`, `{outputDir}` filled for the current invocation |
| `tela-core image gen\|edit …` | semantic image commands; resolve profile via `X-Tela-Core-Profile` (optional `--profile`) or default binding, send JSON with `data:` URIs, download to `--out` or `<Core>/output` |
| `tela-core video text\|frame\|ref\|remake\|shots\|upscale …` | semantic video commands (`X-Tela-Core-Use` added automatically; `upscale` submits `{command:"render", use:"video.upscale"}`); waits by default and downloads MP4 to `--out` or `<Core>/output` |
| `tela-core video remix\|wait\|status\|preview\|list …` | `/v1/videos/*` lifecycle helpers (`remix` posts `/v1/videos/{id}/remix`) |
| `tela-core refmod build\|list …` | `POST /v1/tasks` `command: "refmod"` (waits and verifies via `GET /v1/refmods`) and `GET /v1/refmods` |
| `tela-core task wait <id>` | polls `GET /v1/tasks/{id}` to completion and reports the `-o` output file |
| `tela-core engine …` | `/v1/core/engine/*` start/stop/free/status |
| `tela-core api METHOD PATH …` | any official/Core HTTP path, including profiles, defaults, config and logs; `--use <use>` adds `X-Tela-Core-Use` |
| `tela-core task [--profile <id>] …` | `POST /v1/tasks` and polling (`render` requires `--profile` or use `api` with `runtime`) |
| `tela-core tasks` | `GET /v1/tasks` |
| `tela-core task-status <id>` | `GET /v1/tasks/{id}` |
| `tela-core task-cancel <id>` | `POST /v1/tasks/{id}/cancel` |
| `tela-core task-events <id>` | `GET /v1/tasks/{id}/events` |

The offline full bundle embeds official Tela 0.6.2; external engines require Tela >= 0.5.26. The official Tela 0.6.2 API reference is in [`docs/cli.md`](https://github.com/sfumato-ai/tela/blob/v0.6.2/docs/cli.md).

For the desktop application and its lifecycle, see [DESKTOP.md](DESKTOP.md).
