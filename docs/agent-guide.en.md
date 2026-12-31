# Tela Core CLI guide (for AI)

You are helping operate Tela Core on this machine, the local control plane for the official Tela inference engine. **Use only the `tela-core` subcommands below** for image generation, editing, video generation, upscaling, or RefMod building. Do not call the official `tela` binary directly and do not hand-craft HTTP requests: the CLI handles tokens, use routing, default profile bindings, media encoding, polling, and saving outputs for you.

## How to write the leading `tela-core` (read first)

Every example below starts with the short command name `tela-core`. Choose one of two ways to run it:

1. If `tela-core` is directly runnable in your terminal (on PATH, or inside the packaged `tela-core.exe` folder): **copy and run the examples as written**.
2. If typing `tela-core` says command not found: replace the leading `tela-core` of each example with this **machine-specific full command prefix** (generated dynamically by Tela Core from the actual install/launch location on this machine; no paths are hard-coded into this guide):

   `{cli}`

Replacement example: the sample `tela-core status --pretty` becomes `{cli} status --pretty`. The prefix always goes **before** the subcommand (`status`, `image`, ...), never after it.

## Current instance endpoints and folders

- Core API: `{baseUrl}`
- Active config file: `{configPath}`. If this differs from the CLI default (`~/.tela/core/config.json` under the user home directory), append `--config "{configPath}"` after the subcommand name, or set `TELACORE_CONFIG` to that path first. The CLI reads the address and token from the config itself; never ask the user for the token or print it.
- Input folder `input` (place reference images, masks, prompt .txt files, storyboard json, and source videos here): `{inputDir}`
- Output folder `output` (when `--out` is omitted, finished files are auto-named and saved here): `{outputDir}`

## Step 1: Check engine and default model bindings

Run:

`tela-core status --pretty`

It prints engine status, each of the 8 uses with its **feature switch on/off state** and **bound default profile**, and every profile name and id you can pass to `--profile`. Check this first so you do not call a use that has no model bound or is switched off.

## General rules (apply to all subcommands)

1. **Default to UI bindings**: omit `--profile` and Core uses the default profile bound to that use in the desktop UI. Pass `--profile <name-or-id>` to override for one call; the CLI verifies that profile declares the required use and rejects mismatches locally.
2. **Where file flags look**: `--image`, `--mask`, `--ref`, `--guide`, `--input`, `--first-frame`, `--last-frame`, and `--file` accept absolute paths or paths relative to the working directory; if not found, the CLI checks the `input` folder automatically.
3. **Prompts**: `--prompt` takes literal text, or `@prompt.txt` to read prompt text from a file (also looked up in `input`).
4. **Saving and collisions**: omitting `--out` auto-names and saves into `output`. Pass `--out <path>` only to choose a destination (a bare filename is resolved against the current working directory; a trailing-slash directory receives an auto-named file inside it). Existing files are **never overwritten by default**: `_1`, `_2` suffixes are appended (and batch images are numbered). stdout prints the real saved path(s). Pass `--overwrite` only to overwrite intentionally.
5. **stdout vs stderr / `--json`**: without `--json`, stdout on success contains only the absolute output file path(s), one per line; progress goes to stderr. With `--json`, stdout is JSON only (`{"ok":true,...}` or `{"ok":false,"code","message","hint"}`).
6. **Waits by default — avoid tool timeouts**: generation subcommands wait for completion and save the result. **Set your command execution tool's timeout generously** (recommended: ≥ 900 s for images, ≥ 1800 s for video). Right after submission, stderr prints `JOB_ID=vid_...` (or `TASK_ID=task_...` for upscale/RefMod) and writes a record in `output/.jobs/`. If the tool kills the CLI on timeout, the job is still running in the engine: resume with `wait`, **do not submit a duplicate**.
7. **Fire and resume later**: pass `--no-wait` to get the task id immediately and collect later with `video wait` or `task wait`.
8. **Live preview is off by default**: requests use `preview: "off"`. Pass `--preview` (`auto`) or `--preview-mode linear` (or `vae`, etc.) to enable it; while in progress, the latest preview frame is saved over `<output-name>_preview.png`.
9. **Switching profiles and result retention**: when profiles' main models sit directly under `diffusion_models/` (top level) and their other startup flags match, switching profiles (or LoRA only) **does not restart the engine process** — Tela reloads main-model weights in-process, and retained Remix source jobs stay available. Only when startup-level flags (such as `quant`, `text-encoder`, `preset`) differ, or a checkpoint falls back to another/nested folder, does Core drain the old engine, harvest its completed videos and generated images into Core's local cache, and stop the old process. After a switch, `video wait <vid_id>` or the original `url` still downloads the finished output from Core instead of returning 404; only unarchived **Remix source jobs** cannot be remixed across profiles (see the Remix section). Every generation submitted by use or explicit profile is also recorded (metadata only) in the UI "Tasks → Call ledger".On the bundled Tela 0.6.2 engine, a client disconnect cancels an in-flight image render, so keep image requests connected until they finish. Video submissions run in a background queue once accepted, so you may disconnect after submission and fetch the result later with `video wait`.

## Subcommands by intent

### 1. Text-to-image / reference-assisted image generation (use: image.generate)
- Example (auto-saved into `output` when `--out` is omitted): `tela-core image gen --prompt "35mm photo of a quiet canal after rain" --size 1216x1664`
- Common flags: `--size` (e.g. `1216x1664` or `0.92mp`), `--seed`, `--n`, `--model`, `--ref <image>` (repeatable), `--refmod name:strength` (repeatable), `--option key=value` (repeatable).

### 2. Image edit / local inpaint (use: image.edit)
- Prompt-only edit (outfit, style, background, multi-ref transfer): `tela-core image edit --image portrait.png --prompt "Change the jacket to a dark grey wool coat, keep the person and framing unchanged"`
- Masked inpaint: `tela-core image edit --image portrait.png --mask mask.png --prompt "Dark grey wool coat, natural daylight" --mask-grow 4 --mask-feather 10 --denoise 0.85`
- **Mask contract**: `--mask` is a black-and-white / grayscale image read by RGB luminance, not alpha. **White (255) = regenerate, Black (0) = keep untouched**; gray feathers the blend. Transparent PNGs or red paint scribbles are not masks.
- `--mask-invert`: flips black and white (useful when your white region marks the person to protect). Execution order: invert → grow → feather.
- `--denoise` (0–1): strength of regeneration (~0.85 for outfit/background swaps, lower for subtle tweaks).
- Multiple input images: repeat `--image` (and use `--ref` for extra reference images).

### 3. Text-to-video / windowed long video (use: video.text)
- Example: `tela-core video text --prompt "Morning fog lifting over a quiet canal" --size 960x544 --seconds 5 --audio generate`
- Windowed long-video flags (one continuous shot, blended across context windows — not multi-shot cuts): `--window-frames`, `--window-overlap`, `--window-blend` (`warmup:4:5`, `pin`, `average`), `--window-rope` (`local`, `global`).

### 4. First-frame / keyframe video (use: video.keyframe)
- Example: `tela-core video frame --first-frame first.png --prompt "Slow push-in as she turns toward the camera" --seconds 5`
- Add `--last-frame last.png` for first/last frame interpolation. `--prompt` is optional here.

### 5. Reference-to-video (use: video.reference)
- Example: `tela-core video ref --ref sheet.png:0.92mp --ref motion.mp4:0.23mp --prompt "She waves while following the motion reference" --audio generate`
- `--ref` suffixes support `:size` (e.g. `:0.92mp` or `:WxH` area cap) and `:prompt` (prompt-only semantic reference).

### 6. Video edit / Viggle Remake (character or environment changes; use: video.remake)
- Driven by an uploaded guide video; works for swapping the performer or changing outfit/scene/visuals.
- Example (character swap): `tela-core video remake --guide source.mp4 --ref sheet.png --prompt "The character from the reference sheet performs in the guide video, matching motion and timing"`
- Replace reference images with a RefMod: `--refmod hero:0.85` (then `--ref` is optional).
- Pin reference frames: `--pins none,0` (one entry per raw `--ref` in order; `none` leaves a ref unpinned). Also accepts `--size`, `--frames`, `--seed`.
- Hard requirements: exactly one `--guide` plus at least one `--ref` image or `--refmod`. Use the profile bound to "Video remake" in the UI (viggle-remake preset).

### 7. Remix (modify an already-generated source job; use: video.remix)
- Can only remix a completed video job still retained by the current Tela serve engine — not an arbitrary local upload.
- Example: `tela-core video remix vid_xxxxxxxx --prompt "Keep framing and camera motion, change daytime to rainy neon night"`
- **Profile affinity**: a remix must run on the model profile (engine) that owns the source job. If a different profile is active, or you pass a conflicting `--profile`, Core rejects it with `source_runtime_mismatch` to avoid destroying the source video. Download the MP4 first (`video wait <vid_id> --out <path>`) and continue with `video remake --guide <file.mp4>` or `video ref` instead. If the source job is genuinely gone, generate a fresh source video and remix its new `vid_...` id right away. `--profile` and `--extra` are supported.

### 8. Multi-shot storyboard (hard cuts / frame chaining; defaults to `video.text` profile)
- Renders up to 64 independent shots on one warm engine and concatenates them into one MP4. Use `video.text` default binding unless `--profile` overrides it.
- `board.json` example (a plain array `[...]` also works):
  `{"shots":[{"prompt":"Wide shot of a stone courtyard at dawn","seconds":3,"refmod":"hero","chain":false},{"prompt":"Close-up as she looks up and smiles","seconds":3,"chain":true}]}`
- Example: `tela-core video shots --file board.json --size 736x1024 --audio generate`
- Shot fields: `prompt` (required), `frames` or `seconds`, `seed`, `cfg`, `ref` (string or array), `refmod` (string or array; `"none"` clears), `first_frame` (image path or `"prev"`), `last_frame`, `chain` (defaults to true after shot 1; set `chain: false` or `first_frame: "none"` for a hard cut).
- Never pass a top-level `--prompt` together with shots (the CLI rejects it). Local paths in shot `ref`/`first_frame` are embedded automatically.

### 9. Video upscale (use: video.upscale)
- Upscales an existing clip with the model profile bound to "Video upscale" in the UI (gated only by the Video upscale switch).
- Example: `tela-core video upscale --input clip.mp4`
- Optional override: `--upscaler relayvsr:x2` (omit to use the profile's configured upscaler).
- For latent RefVSR-style profiles that require a prompt, pass `--prompt "description of the scene"`; extra reference images via `--ref face.png`.
- Note: Core parks/frees VRAM on the resident serve engine and runs an isolated upscaling task for this step — that is expected.
- Without `--no-wait`, stdout prints the final upscaled file path. With `--no-wait`, collect later via `tela-core task wait <task_id>` (also supports `--out`).

### 10. RefMod pre-encoding (encode once, reuse at 0 ms ref-encode)
- Build: `tela-core refmod build --name hero_face --ref face.png:1mp --concept character --retention 1.0 --dtype bf16`
  - Repeat `--ref` to make a bundle (e.g. image + voice). `--concept`: `character`, `style`, `object`, `voice`. `--retention`: `1.0`, `0.7`, `0.4`, etc.
  - **`--mask` on `refmod build` is the inverse of inpaint**: white = keep foreground sharp, black = attenuate background.
  - Bare `--name` writes under the model root's `refmods/` folder; after completion the CLI verifies it via the RefMod list.
- List available RefMods: `tela-core refmod list`
- Use in image/video subcommands: `--refmod hero_face:0.85` (recommended strengths 1.0, 0.7, 0.4).

### 11. Progress, preview, resume, free VRAM (when `--out` is omitted, files save to `output` too)
- Resume waiting and download: `tela-core video wait <vid_id>` (add `--out my_clip.mp4` to rename)
- Job status JSON: `tela-core video status <vid_id>`
- Fetch latest preview PNG now: `tela-core video preview <vid_id>` (friendly message when no preview frame exists)
- List retained video jobs: `tela-core video list`
- Resume waiting on a CLI-queue task: `tela-core task wait <task_id>`
- List models (JSON): `tela-core models`
- Free VRAM while keeping serve running: `tela-core engine free`

### 12. Advanced pass-throughs (optional)
- `--option key=value` (repeatable) appends to official `options` (e.g. `lora=adapter.safetensors:1.0`). Startup-only keys (`quant`, `vram-budget`, `preset`, `text-encoder`, ...) are rejected with a hint to set them in the profile instead.
- `--extra '{"key":value}'` merges extra official JSON fields. `--local-paths` passes absolute paths on disk instead of embedding media (requires allow-local-paths on the engine).

## Reading errors

Errors print `Error [code] summary` followed by `Next step: what to do` (same fields in JSON with `--json`). Exit codes: 0 success; 1 generation/task failure; 2 invalid parameters, config, connection, or missing profile binding; 3 timed out while the background job is still running. For `profile_not_configured`, bind a default model in the UI or pass `--profile`; for `feature_disabled`, turn on that capability switch in the UI; on timeout, resume with `video wait` / `task wait` instead of resubmitting.

**Media features require `ffmpeg` / `ffprobe`**: features that ingest local images/videos (`image edit`, `video frame`, `video ref`, `video remake`, `video upscale`, etc.) need ffprobe/ffmpeg to probe or mux media. The Tela Core offline full bundle already places `ffmpeg.exe` and `ffprobe.exe` next to the bundled engine's `tela.exe`, so it works out of the box. Only official vanilla Tela zips or self-supplied external Tela engines may lack them: if you see `ffprobe was not found` / `ffmpeg was not found`, place both exes next to that external engine's `tela.exe` (or on system PATH), or set `TELA_FFMPEG` / `TELA_FFPROBE` and restart the engine. For `unsupported ... option`, remove/replace the unsupported startup flag in that profile's startupArgs in the UI (for example, do not pass `--image-vae` to an Ideogram profile).
