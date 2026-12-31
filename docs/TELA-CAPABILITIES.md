# Tela official capability coverage

Target: Tela **v0.6.2** (`sfumato-ai/tela`) for the offline full bundle; minimum supported external version remains **v0.5.26**. Initially audited against v0.5.26 and smoke-verified against official v0.6.2 (Server v2 replaces cpp-httplib with an async reactor; `/health` fields and media upload limits are unchanged, while `HEAD` is handled by Core via upstream `GET` probes and client disconnects cancel active image renders).

Tela Core covers the two official capability surfaces without Tela Workbench concepts.

## A — Tela serve HTTP

| Official capability | Core |
|---|---|
| `GET /health`, `/livez`, `/readyz`, `/metrics` | Proxied; public |
| `POST /free` | Proxied; Core token required |
| `GET /v1/models`, `/v1/models/{id}` | Proxied through Core; cached in Core registry for status |
| `GET /v1/refmods` | Proxied |
| `POST /v1/images/generations` | Proxied with official schema, including `response_format: url` and model selection |
| `POST /v1/images/edits` | Proxied; multipart/JSON, refs, masks and modifiers |
| `GET /v1/images/{id}/content` | Proxied |
| `POST /v1/videos` | Proxied; JSON/multipart, all official fields; managed runs require `X-Tela-Core-Use` |
| `GET /v1/videos` | Proxied |
| `POST /v1/videos/{id}/remix` | Proxied; relies on Tela's retained source job |
| `GET /v1/videos/{id}` | Proxied |
| `GET /v1/videos/{id}/events` | SSE streamed through |
| `GET /v1/videos/{id}/preview` | Proxied |
| `GET /v1/videos/{id}/content` | Proxied |
| `DELETE /v1/videos/{id}` | Proxied |
| Per-request `model` switching | Passed through; model changes within a runtime do not restart serve |
| Profile runtime switching | Core-managed named profiles and one-off runtime headers. A profile `--checkpoint` pointing directly inside `<modelsDir>/diffusion_models/` is removed from the serve process fingerprint and injected as top-level `model` on fresh generation POSTs (caller `model` wins; `remix` inherits source model), so checkpoint-only switches reuse the same serve process and Tela reloads weights in-process via `tela_set`. Checkpoints in other/nested folders or changes to HTTP-denied startup flags (`quant`, `text-encoder`, `preset`, etc.) keep the process-switch fallback |
| `--start-free`, `--idle-unload-seconds`, `--models`, `--work-dir`, `--allow-local-paths` | Configurable engine lifecycle flags |
| Extra `tela serve` flags | `tela.startupArgs` and profile `startupArgs` (Core-owned lifecycle flags excepted) |
| Engine API authentication | Managed engine key injected by Core |
| `--cors-origin` | Preflight `OPTIONS` proxied to Tela; actual requests keep Core auth |

Official schema details such as structured refs, `input_reference`, storyboard `shots`, `preview` modes, mask modifiers, `n`, output format/compression, `options`, remix overrides and multipart bodies pass through unchanged.

### Added Core runtime configuration

- Named profiles stored in `core.dataDir/profiles.json`.
- No auto-created model profile: new installs start with an empty list; Tela serve can still start idle from Core's startup configuration (including `--start-free`) before any profile is assigned.
- Fine-grained Core uses: `image.generate`, `image.edit`, `video.text`, `video.keyframe`, `video.reference`, `video.remake`, `video.remix`, `video.upscale`, `render` (the legacy `render` use remains in storage/migration for compatibility, but bare `render` tasks are no longer accepted without an explicit profile/runtime).
- Core profile `uses` tags; each use has a current profile selected from profiles that declare it.
- Current profiles are saved as a use → profile map; profiles can serve several uses.
- `X-Tela-Core-Profile` selects a saved profile for an official request.
- `X-Tela-Core-Runtime` supplies a one-off base64url startup args configuration for an official request.
- `X-Tela-Core-Use` names the use for managed `POST /v1/videos`; Core does not infer keyframe vs reference from uploads. Image and remix routes determine the use from the endpoint.
- No profile registration is required for a one-off runtime.
- Profiles/uses/current profiles are editable through Core HTTP APIs and the desktop UI.
- Client runtime headers, use-based selection and profile selection work only for managed engines; external Tela keeps its own startup configuration.
- Core cannot change all serve startup flags per request; Tela HTTP denies `quant`, `text-encoder`, `preset`, etc. (`HttpMode::deny`). Those flags and non-standard checkpoint paths use the process-switch runtime mechanism; top-level `diffusion_models/` checkpoints are hot-swapped per request without restarting serve.
- The profile editor's main form exposes only model, text-encoder and a custom `--knots` Sigma field. Installed model components are scanned from the configured model directory. LoRA is no longer edited inside a profile in the desktop UI: a separate current LoRA selector on the model-config page stores a global LoRA stack and Core injects it into image/video request `options`; no Tela restart is needed. LoRA supports per-request switching in Tela (`--lora`), while text encoder, VAE, quant and preset remain startup-level flags.

## B — Tela CLI-only capabilities

These are exposed as Core tasks through `/v1/tasks` and the Core CLI:

| Official command | Core task |
|---|---|
| `tela render` (image/video/storyboard/long-video/extend, pixel upscaling, latent upscaling, refmod references) | `command: "render"`; supports default/selected/inline runtime profiles |
| `tela refmod` | `command: "refmod"`; raw official args |
| `tela pull` | `command: "pull"`; raw official args |
| `tela quantize` | `command: "quantize"`; raw official args |
| `tela doctor` | `command: "doctor"`; raw official args |

The `args` array is an exact string-array pass-through to the official command. Core does not maintain a second, reduced schema for CLI flags. `tela serve` is intentionally excluded from task commands; it is Core's managed engine.

### render profile support

Official `render` accepts model-stack flags (`--checkpoint`, `--text-encoder`, `--image-vae`, `--quant`, and others). Core therefore supports profile defaults and per-task overrides for `render`:

- omitted `profileId` **and** omitted/null `runtime` (including `profileId: null` bypass) → rejected with `400 render_profile_required` (no silent fallback to `defaults.render` or bare defaults);
- non-empty `profileId` → named profile (also passed by `tela-core task --profile <id>`);
- non-null `runtime` → one-off `startupArgs`;
- supplying both non-null `profileId` and `runtime` → `400 invalid_task`;
- client `args` flags override same-named profile flags; remaining profile flags are prepended.

#### `video.upscale` task channel and agent CLI

- `POST /v1/tasks` with `use: "video.upscale"` resolves `defaults["video.upscale"]` (or an explicit `profileId` declaring `video.upscale`) automatically, merges its `startupArgs` and `loras`, and checks only the `videoUpscale` feature switch (not `render`). Clients never name a raw render profile for upscaling.
- For AI agents, Core ships semantic CLI subcommands in `tela-core` (`guide`, `status --pretty`, `image gen|edit`, `video text|frame|ref|remake|remix|shots|upscale`, `video wait|status|preview|list`, `task wait`, `refmod build|list`) alongside the underlying HTTP API. They embed local files as `data:` URIs (or use local paths with `--local-paths`), resolve `--profile` names to ids with a `uses` precheck, translate Core errors into actionable hints, and default to saving outputs non-overwritten under `<CoreRoot>/input` and `<CoreRoot>/output`. See `docs/agent-guide.zh.md` / `docs/agent-guide.en.md` (the source for both `tela-core guide` and the desktop AI guide).

Official `refmod` does not accept serve model-stack flags, so `refmod` is not a profile capability and accepts only raw args. The same raw-args rule applies to `pull`, `quantize` and `doctor`.

For official CLI reference, see:

- [Tela CLI and serve docs v0.5.26](https://github.com/sfumato-ai/tela/blob/v0.5.26/docs/cli.md)
- [Tela agent skill v0.5.26](https://github.com/sfumato-ai/tela/blob/v0.5.26/skills/tela/SKILL.md)

## What Core adds

- a single managed Tela serve engine with optional external engine mode
- runtime profiles, use tags, current profiles per use and one-off runtime overrides
- per-request model selection and profile-aware engine switching
- model discovery from official `/v1/models`
- Core token authentication and engine key isolation
- an official compatibility gateway for A
- a persistent, cancellable, serialized CLI task queue for B
- engine coordination: exclusive gate, Tela queue drain, `/free`
- Core config/profile/admin HTTP APIs and redacted config handling
- Flutter + `prism_ui` desktop management UI, first-run setup and app-owned Core/Tela lifecycle
- standalone Node SEA `tela-core.exe` sidecar for packaging

## Out of scope

- Tela Workbench pages, model-version configuration and Workbench frontend
- a second image/video job API (the official A routes are the API)
- automatic parsing or storage of arbitrary CLI task artifacts
- full creative generation UI (future phase)
- legacy `/render` route from Tela (`/render` is an official deprecated shim)
