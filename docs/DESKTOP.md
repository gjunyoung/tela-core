# Tela Core desktop

The desktop app is a Flutter management shell for Tela Core. Tela Core is an unofficial community project, not affiliated with or endorsed by Sfumato AI. Tela is licensed separately under BUSL-1.1: the standard release (`ui\tool\package_windows.cmd`, `dist\TelaCore-win64.zip`) does not bundle Tela, while the offline full bundle (prebuilt on GitHub Releases, or built locally via `npm run build:offline` → `dist\TelaCore-offline-<variant>-v<ver>.zip`) embeds the official Tela green binary under `engine\tela\` with its `LICENSE*` and `THIRD_PARTY_NOTICES.txt` preserved. Model weights are never bundled. The desktop app's interaction and component style use **Flutter + prism_ui 0.2.0**; it does not use FlClash branding, logos or assets. Tela Core is licensed under GPL-3.0-only; see `LICENSE`, `ui/LICENSE` and `ui/THIRD_PARTY_NOTICES.md`.

The app icon and first-run branding use Tela's own T mark to identify the upstream engine; this implies no affiliation or endorsement. The source image is `ui/assets/branding/tela-logo.png`; the Windows multi-size ICO is regenerated from it at `ui/windows/runner/resources/app_icon.ico`.

## Form factor

- The app is a local desktop process with a background Core service.
- There is no persistent daemon: closing the app stops the Core process it launched.
- Other clients can use the same Core HTTP API while Core is running.
- Core can still be run headlessly with `node src/v2/cli.js serve` or the standalone sidecar; the desktop app then voluntarily attaches to it.

## Desktop architecture

```text
TelaCoreRoot
  ├── no Core config → CoreSetupPage
  │     └── Core init → generated config → AppRuntime.start()
  └── config available → TelaCoreApp
        └── CoreShell
              ├── Dashboard
              ├── Models & profiles
              ├── Tasks
              ├── Logs
              └── Settings

AppRuntime
  ├── CoreConnection (config file / environment)
  ├── CoreApiClient (HTTP)
  ├── CoreController (UI state)
  └── CoreProcessManager (owned child process)
```

Key Dart modules:

| File | Role |
|---|---|
| `ui/lib/src/app_bootstrap.dart` | first-run vs main-shell decision and setup completion |
| `ui/lib/src/app_shell.dart` | desktop management pages and app exit request |
| `ui/lib/src/model_download_guide.dart` | `ModelDownloadGuideBanner` at the very top of Dashboard and `ModelDownloadGuideDialog` with the full 33-file model download list (VRAM tier table & filters, pairing rules, warnings, China hf-mirror / global Hugging Face links per file, target `model\...` subdirectories, copy/open actions) |
| `ui/lib/src/tela_detection.dart` | auto-detects bundled Tela (`engine/tela/bin/tela.exe`), user-installed Tela candidates (LOCALAPPDATA, PATH, common drives), `--version` strings and existing ComfyUI model folders without modifying PATH or external installs |
| `ui/lib/src/app_theme.dart` | shared prism_ui theme |
| `ui/lib/src/tela_ai_guide.dart` | generated AI guide for the current local Core instance (from `docs/agent-guide.zh.md` / `agent-guide.en.md` via `scripts/build-agent-guide.mjs`, also embedded for `tela-core guide`); teaches `tela-core` semantic subcommands only (no raw HTTP or bare render tasks); examples use the portable short command `tela-core` with default `output/` saving, while the auto-detected machine-specific full invocation prefix (`{cli}`) appears once in a top usage section |
| `ui/lib/src/app_runtime.dart` | owns Core process and controller |
| `ui/lib/src/core_api.dart` | typed Core HTTP client |
| `ui/lib/src/core_connection.dart` | reads endpoint/token from config or environment |
| `ui/lib/src/core_controller.dart` | state, refresh and mutations |
| `ui/lib/src/core_launch.dart` | finds sidecar or development Node CLI; `agentCommandPrefix` / `coreRootDirectory` provide the AI guide's runnable CLI prefix and `input/`/`output/` base directory |
| `ui/lib/src/core_process.dart` | starts, waits, stops and force-kills Core |
| `ui/lib/src/core_setup.dart` | runs Core `init` and validates setup input |
| `ui/lib/src/core_setup_screen.dart` | first-run setup wizard |
| `ui/lib/src/engine_toggle.dart` | circular engine start/stop control, state morph and external-connection check button |
| `ui/lib/src/gpu_telemetry.dart` | NVML sample model and native channel |
| `ui/lib/src/tela_glyphs.dart` | Tela navigation glyphs |
| `ui/lib/src/tela_ui_localizations.dart` | prism_ui localization strings |
| `ui/lib/src/tela_localizations.dart` | app locale resources, translation lookup and system-locale handling |
| `ui/lib/src/tela_strings_en.dart` | English translations keyed by the Simplified Chinese source strings |
| `ui/lib/src/telemetry_panel.dart` | live GPU and Tela telemetry cards |
| `ui/lib/src/window_chrome.dart` | custom Windows title bar and window commands |

## First run

If no config exists, `TelaCoreRoot` shows the setup wizard. The wizard:

- selects managed Tela or external Tela (`连接已有 Tela` connects to a running service; local `tela.exe` is optional in external mode and only used for CLI tasks);
- in managed mode, auto-detects engines and defaults to **「使用内置 Tela 引擎（推荐）」** when `engine/tela/bin/tela.exe` exists, otherwise **「使用我电脑上已有的 Tela」** when an existing installation is found (pickable when multiple are found, showing path and probed version); both offer manual path override;
- auto-fills a detected existing model folder when found; bundled engine and directories inside the package root are written to `config.json` as relative paths;
- collects Tela executable (when needed), models directory, Tela port, external baseUrl, optional API key and Core port;
- offers native Windows file and folder dialogs for the Tela executable, models directory and work directory fields;
- validates paths, ports and URLs;
- runs the same Core command (`tela-core.exe init ...` or development Node CLI) that the CLI uses;
- lets Core generate the schemaVersion 2 config and token;
- starts Core and verifies its status before swapping to the management shell.

If Core cannot start after config creation (bad Tela path, port conflict, etc.), the wizard remains visible with the error so the user can correct it and retry. The wizard overwrites the generated config on retry.

### Config lookup order (shared by Dart UI, Node Core and `tela-core` CLI)

`--config` (CLI) or `TELACORE_CONFIG` wins. Otherwise (Dart GUI):
1. `<portableRoot>/config.json` if `<portableRoot>/installed.ini` (written by the Inno Setup installer at install end) exists — installer instances always default to their own private portable config even before the wizard creates it, never falling back to `~/.tela/core/config.json`;
2. `<portableRoot>/config.json` if it exists (`portableRoot` = `TELA_CORE_ROOT_DIR` override, else package root next to `core/tela-core.exe`, else repository root in script mode);
3. legacy `%USERPROFILE%\.tela\core\config.json` if it exists (portable ZIP / dev fallback for existing setups);
4. `<portableRoot>/config.json` (created by the wizard on a fresh install).

The GUI passes the resolved path to sidecar Core via `TELACORE_CONFIG`; `tela-core` CLI also finds `<portableRoot>/config.json` first once the wizard has written it.

### Portable mode (config outside `%USERPROFILE%\.tela\core`)

A config file located outside the legacy `%USERPROFILE%\.tela\core` directory uses portable defaults and resolves relative path fields (`tela.exe`, `tela.modelsDir`, `tela.workDir`, `tela.cacheDir`, `tela.outputDir`, `core.dataDir`, `core.inputDir`, `core.outputDir`) relative to the directory containing `config.json`:

- `core.dataDir` → `<root>\core-data` (kept separate from Flutter's runtime `data/` folder)
- `tela.cacheDir` → `<root>\cache` (plus `cache\spill`, `cache\tmp` for `TMP`/`TEMP`, `cache\hf` for `HF_HOME`/`HF_HUB_CACHE`, `cache\xdg` for `XDG_CACHE_HOME`)
- `tela.workDir` → `<root>\cache\work` (`--work-dir` for serve and `TELA_WORK_DIR` for all Tela child processes; engine temp working area for HTTP uploads and intermediate files, not final outputs)
- `tela.modelsDir` → `<root>\model` (`--models` for serve and `TELA_MODELS` for all child processes; standard subfolders `diffusion_models`, `text_encoders`, `vae`, `upscale_models`, `loras` are auto-created)
- `tela.outputDir` → `<root>\output` (`TELA_OUTPUT_DIR` for all child processes)
- `core.inputDir` → `<root>\input` and `core.outputDir` → `<root>\output` (agent CLI input lookup and default result save folder; `--out`/`--out-dir` per command still overrides)
- `tela.portFallback` defaults to `'pick-free'`.

On **legacy (non-portable)** configs under `%USERPROFILE%\.tela\core\config.json`, `core.dataDir` and `tela.modelsDir`/`tela.cacheDir` keep legacy defaults, while the default engine work folder (`tela.workDir` → `<packageRoot>\cache\work`) and default agent `core.inputDir`/`core.outputDir` (`<packageRoot>\input`, `<packageRoot>\output`) also live inside the Tela Core program/package folder rather than on C: under the user profile. Settings exposes `输入素材目录` (`core.inputDir`) and `输出目录` (`core.outputDir`) for both managed and external engine modes, and moves engine `workDir`/`cacheDir` into a collapsed advanced section; `agent_cli`, `guide` and the GUI AI guide all read these configured directories (agent CLI reloads config per run, so changes apply on the next command without restarting Core).

On every save (`init`, `PUT /v1/core/config`, `PUT /v1/core/resources`) Core re-relativizes any path inside the config folder back to forward-slash relative paths on disk, while user-selected folders outside the package (e.g. an existing ComfyUI `models` folder on another drive) stay absolute. Core verifies the folder is writable at startup and fails with `portable_dir_not_writable` (rather than falling back to C:) if placed somewhere like `Program Files`.

`CoreProcessManager` starts sidecar Core with `workingDirectory` = package root and passes `TELA_CORE_ROOT_DIR` and `TELACORE_CONFIG` so Core, agent CLI and desktop UI always agree on the same root and config file.

## Management pages

| Page | Current capabilities |
|---|---|
| Dashboard | `模型下载` button in the top `_PageHeader` trailing row immediately to the left of `AI 说明书` (no extra banner row); opens the `模型下载` dialog styled as clean source-format tables (tier table + pairing table + warning table + grouped `版本 / 来源` \| `文件` \| `下载` tables with inline `国内 · 国外` links that copy and open each URL); fixed grid below: engine card with an 8:5 information/action split, status chip grouped beside the title and a large start/stop control; GPU usage/VRAM cards; GPU temperature/power and host memory; Tela queue; default models; recent tasks |
| Models & profiles | use categories (生成图片、编辑图片、文生视频 and so on); each category lists supporting saved profiles and selects one as its current default; a LoRA selector above the categories stores the current stack; the profile editor contains installed-model and text-encoder selectors plus the Sigma default |
| Tasks | task queue and selected task detail side by side, readable output/error output, cancel active tasks |
| Logs | recent Tela engine log lines |
| Settings | Tela configuration first (launch mode, quick engine switch between bundled Tela and detected external Tela, port-conflict / port-fallback actions, executable, model directory, input/output directories `core.inputDir`/`core.outputDir`, collapsible engine temp folder section for `workDir`/`cacheDir`, idle unload, start-free/local-file switches, API key), then read-only service connection information |

Core does not pre-create a model profile. The Models page shows the use categories; a category lists the profiles that declare its use, and the user selects one radio row as that category's current default. The page has no separate saved-profile or per-use assignment cards. The managed Tela engine can still be started idle without a profile when start-free or Core-level startup settings are used.

The UI reads secrets only through Core's redacted config API; it never prints the Core token or Tela API key.

## Visual language

The shell follows FlClash's Material You + Apple-style interaction model without using its branding, assets, or code. It uses `prism_ui`'s seeded surface levels with a warm amber-orange accent (`#E87A2E`), a custom `TelaSidebar` (220px expanded / 48px compact, an icon-only 32px collapse button at the top with no text label and its icon aligned with navigation icons, warm-tinted selected capsules, and a bottom Core/engine status block), `TelaCard` containers (26px continuous corners, soft ambient shadow, hairline border), and direction-aware `PageView` transitions between five primary screens. The default window is 1280×880 logical, matching FlClash's `defaultWindowSize`, with a 1180×820 logical minimum so the dashboard grid always fits. Page headers are title-only and use the 24px `pageTitle` role; constraints and examples live in field labels instead of subtitle or helper rows. Navigation rows, buttons, sheets, switches, and cards use `prism_ui` press feedback, and shared motion helpers fall back to no animation when reduced motion is requested.

The Dashboard fills its viewport with a four-row fixed grid (flex `28:9:24:27`) and has no `Scrollable` inside `dashboard-grid`. Row 1 pairs the engine hero card with GPU and VRAM cards (large left-aligned numbers over inset-block charts). Row 2 is a short control strip row for the VRAM/GPU limit buttons on the left (each opens a continuous `prism_ui` `Slider` popover below the button — VRAM in 1G steps up to physical VRAM plus an `auto` (unlimited) chip, GPU in 1% steps from 10–100%; continuous track with a custom 20px circular thumb (`_TelaCircleThumbSliderShape`: warm-white fill, 2px accent ring, soft shadow, press halo — no gapped 4px bar thumb); dragging previews locally and `onChangeEnd` auto-saves one `PUT /v1/core/resources` immediately on release, dismissing via outside tap or `关闭` — saving never requires clicking `关闭`) and release-VRAM action on the right. Row 3 pairs engine queue and hardware status using inner `SurfaceLevel.block` rounded metric blocks (queue: running/queued/model residency; hardware: temperature and system RAM only — power consumption is intentionally omitted). Row 4 shows the default-model summary as a 2×4 grid of feature-toggle inset cells (replacing eight cramped divider-separated rows, with an 11px muted caption `（开启/关闭对应能力）` beside the card title clarifying what the switches do) and recent tasks as left-aligned status rows without dividers. Cards use muted 13px headings with 17px grey icons and 24–26px tabular figures; `TelaInsetBlock` replaces divider lines. The Engine page is intentionally not a sidebar destination: engine status and controls are on the Dashboard, launch configuration is in Settings, and engine output is on Logs. Forms on other pages keep their own scrolling.

The stock Windows caption is hidden (frame and resize edges remain) and replaced with an app-drawn title bar above every route, including setup. It is 32 logical pixels tall, paints the same `chromeSurface` as the sidebar, and separates from the content with `Divider.createBorderSide`. Tela's logo and wordmark sit at the start; three 46×32 window buttons sit at the end, with no pin button. Dragging, double-click maximize, minimize, maximize/restore, close and a top-edge resize strip are backed by the `tela_core/window` channel. The normal Flutter layout still uses `AppTextStyle`'s iOS Dynamic Type scale; page headers use `pageTitle` (24/30), the same role FlClash uses for a non-compact app-bar title.

## Live dashboard

- While the Dashboard is the visible page it polls once per second; leaving the page cancels its timer.
- Core `/v1/core/status` and `/v1/tasks` keep the engine state, task count and recent tasks current. Tela `/health` and `/metrics` are queried only while the engine reports `ready`; they supply queue depth, VRAM residency, requests and renders.
- GPU load, used/total memory, temperature and power come from NVML through the Windows runner's `tela_core/gpu` channel. Host RAM is sampled on the same channel with `GlobalMemoryStatusEx`. The DLL is loaded dynamically, and the first numeric entry of `CUDA_VISIBLE_DEVICES` selects the initial device when present. Without NVML the GPU cards show their unavailable state instead of inventing values.
- Charts keep at most 60 samples and draw only collected samples; they do not backfill a fake 60-second history. The engine card groups its status chip beside the title and shows the Tela version at the top right. Its body shows the current running profile with the task-default hint and mode/residency pills on the left, and anchors a 100–116px circular start/stop control on the right in front of a soft warm 12-lobed cookie backdrop (`TelaCookieBackdrop`) that rotates and tints deeper when running. Resource limits (VRAM budget, GPU %) and release VRAM live in the dedicated short control strip directly below, not inside the hero card. The control uses a 450ms circle-to-cookie morph with an animated play/pause mark and a spinner during transitions. In external mode the action zone uses a matching circular connection-check control.
- The Dashboard shows live engine, GPU and queue data plus the default-model and recent-task summaries. Read-only service details and low-frequency counts live in Settings or the relevant management page.

Keyboard accelerators: `Ctrl+1`…`Ctrl+5` switch primary screens; `F5` refreshes Core data. Settings and setup forms put required/optional markers, examples and constraints in parentheses in the field label.

## Lifecycle

1. `AppRuntime.start()` checks whether Core already answers at the configured endpoint.
2. If it does, Core is attached and not considered app-owned.
3. If not, and a launch spec exists, the bundled sidecar (or development Node CLI) is started and polled for `/v1/core/status`.
4. The app owns that process and uses `/v1/core/shutdown` on window close.
5. Window closing is handled through Flutter's `didRequestAppExit` request. The app waits for Core to stop, then exits. A timeout falls back to killing the process tree.
6. If Core was started outside the app, closing the app leaves it running.

The UI does not install a service, tray icon or background auto-start. Closing the only window closes the app; Core/Tela stop if the app owns them.

## Environment variables

| Variable | Effect |
|---|---|
| `TELACORE_CONFIG` | Config file path read by Core and the UI |
| Core config (`server.token`, `server.host`, `server.port`) | Source for the UI connection when no external env override is set |
| `TELA_CORE_URL` | Attach to an external Core endpoint; local Core launch is skipped |
| `TELA_CORE_TOKEN` | Token for the external endpoint |
| `TELA_CORE_EXE` | Explicit Core sidecar executable |
| `TELA_CORE_CLI` | Development Node CLI entry point |
| `TELA_CORE_NODE` | Node executable used with `TELA_CORE_CLI` |
| `TELA_CORE_ROOT_DIR` | Overrides the portable root directory used for config lookup and agent `input/` / `output/` |
| Tela child environment | Core injects `TELA_CACHE` and `TELA_SPILL_DIR` for managed `tela serve` and CLI tasks from `tela.cacheDir` (portable default `<root>\cache`, legacy `<Tela install dir>\cache`), plus `TMP`/`TEMP` (`<cacheDir>\tmp`), `HF_HOME`/`HF_HUB_CACHE` (`<cacheDir>\hf`), `XDG_CACHE_HOME`, and when set `TELA_MODELS`, `TELA_WORK_DIR`, `TELA_OUTPUT_DIR`. The same envelope applies to CLI tasks (`render`, `pull`, `refmod`, `quantize`, `doctor`). |

If `TELA_CORE_URL`/`TELA_CORE_TOKEN` are present, config-file scanning is skipped and the UI does not launch a local Core.

## Build requirements

- Flutter 3.50.3 / Dart 3.14.x
- Windows build: Visual Studio Build Tools 2022 with **Desktop development with C++**
- Sidecar build: Node 24 is verified (Node SEA support); npm
- The sidecar itself has no end-user Node dependency

On systems where PowerShell blocks `npm.ps1` by execution policy, use `npm.cmd`.

## Development and build

Core sidecar:

```powershell
cd path\to\tela-core
npm install
npm run build:sidecar
npm run smoke:sidecar
```

This produces `dist\tela-core.exe` and verifies a real serve + shutdown round-trip.

Flutter:

```powershell
cd ui
flutter pub get
flutter analyze
flutter test
```

Windows desktop build:

```powershell
cd ui
flutter build windows --release
```

Then place the Core sidecar beside the Flutter release executable:

```powershell
New-Item -ItemType Directory -Force `
  ui\build\windows\x64\runner\Release\core
Copy-Item `
  dist\tela-core.exe `
  ui\build\windows\x64\runner\Release\core\tela-core.exe
```

Run:

```powershell
.\ui\build\windows\x64\runner\Release\Tela Core.exe
```

Or run the packaging wrapper, which builds the sidecar if needed, runs the Flutter Windows release build, assembles `core\tela-core.exe` plus docs/licenses, and creates `dist\TelaCore-win64.zip`:

```powershell
.\ui\tool\package_windows.cmd `
  -Flutter path\to\flutter\bin\flutter.bat
```

Use the `.cmd` wrapper if PowerShell's execution policy blocks `.ps1` scripts. The underlying PowerShell script accepts `-SkipFlutterBuild` and `-SkipZip` for assembly-only work.

### Offline full bundle with bundled Tela engine

A prebuilt full offline bundle is published on [GitHub Releases](https://github.com/gjunyoung/tela-core/releases/latest) (`TelaCore-Setup-v0.6.0-win64-offline.exe` per-user installer and `TelaCore-v0.6.0-win64-offline-full.zip` portable ZIP for v0.6.0 embed Tela 0.6.2 `cu134` and `ffmpeg`/`ffprobe`) so end users can download the complete package directly without building locally.

To build it locally yourself:

```powershell
npm run build:offline
# or explicitly:
node scripts/build-offline-bundle.mjs --variant cu134 --tela-version 0.6.2
```

`scripts/build-offline-bundle.mjs`:
- Auto-selects `cu134` when `nvidia-smi` reports driver CUDA 13.0+ (default on modern RTX 30/40/50 drivers) and `cu128` for CUDA 12.x (override with `--variant`).
- Downloads pinned official archive `tela-windows-x86_64-<variant>.zip` (cached in `build/offline-engine/`, resume supported) and **verifies SHA-256 against the official `SHA256SUMS.txt`** for that release tag.
- Extracts with Windows `tar.exe` and copies into `engine\tela\` **excluding** `cache/`, `model/` and other runtime data, preserving `bin/`, `assets/`, `presets/` and all `LICENSE*` / `THIRD_PARTY_NOTICES.txt` files (fails if license files are missing).
- Bundles `ffmpeg.exe` and `ffprobe.exe` next to `engine\tela\bin\tela.exe` so image editing and video features work out of the box, with `FFMPEG-LICENSE-GPLv3.txt` and `FFMPEG-SOURCE-NOTICE.txt` placed in `engine\tela\`. Binaries are cached in `build\ffmpeg\`; on a fresh machine without that cache, supply them once via `--ffmpeg-dir <dir>` or `TELA_FFMPEG_DIR` (or have them on `PATH`). `telaChildEnv` also sets `TELA_FFMPEG`/`TELA_FFPROBE` automatically when those binaries sit next to the configured `tela.exe`.
- Runs `npm run build:sidecar` and `flutter build windows --release --no-pub` (skip with `--skip-build`), assembles the release tree (`Tela Core.exe`, `core\tela-core.exe`, `engine\tela\`, `model\` skeleton with `model\README.txt`, `input\`, `output\`, licenses, and a root `PORTABLE-README.txt`), and creates `dist\TelaCore-offline-<variant>-v<version>.zip` plus a `.sha256` checksum file via `tar.exe` (relative paths only, empty folders kept).
- Flags: `--engine-zip <path>` to reuse a local official zip, `--ffmpeg-dir <path>` to seed ffmpeg/ffprobe, `--skip-zip` to stop at the assembled `build\offline-staging` folder. `build\offline-staging` is kept by default for direct testing (`--clean-staging` deletes it after zipping); on rebuilds an existing staging/extract folder is renamed aside instead of bulk-deleted.

### Offline full installer (Inno Setup)

`npm run build:installer` (script `scripts/build-installer.mjs`, Inno Setup definition `packaging/tela-core.iss`) builds a per-user Windows installer from the same offline full bundle with Tela 0.6.2 embedded:

- Requires Inno Setup 6 `ISCC.exe` (plus its `Languages\ChineseSimplified.isl` community translation for the Simplified Chinese wizard). Resolution order: `--iscc <path>`, `ISCC_PATH` env, `build/tools/innosetup-6.7.4-runtime/ISCC.exe`, standard per-user/system Inno Setup install paths. To keep Inno portable without a system install, install it per-user into a `build/tools` subfolder with `/VERYSILENT /CURRENTUSER /NOICONS /DIR=<abs path>` and place `ChineseSimplified.isl` (from the official `jrsoftware/issrc` repo) into its `Languages/` folder. `build/tools/` is gitignored.
- Rebuilds sidecar + Flutter Release + offline staging by default (pass `--skip-build` to reuse a fresh `build/offline-staging`). Refuses to package if runtime state (`config.json`, `core-data`, `cache`) leaked into staging.
- Outputs `dist/TelaCore-Setup-v<version>-win64-offline.exe` (~563 MB) and its `.sha256` file.
- Per-user install (`PrivilegesRequired=lowest`, no UAC prompt), default directory `%LOCALAPPDATA%\Programs\Tela Core` (writable, so portable `config.json` / `core-data/` / `model/` checks pass); the install dialog blocks `Program Files` targets because Core's portable root must be writable without elevation.
- Auto-detects wizard language (Chinese Windows → Simplified Chinese, other → English), creates Start Menu shortcut and optional desktop icon, registers uninstall in Windows Apps list, uses Restart Manager (`CloseApplications=yes`) instead of force-killing processes.
- **Private portable config for installed instances**: `ssPostInstall` writes `installed.ini` into `{app}` (excluded from `[Files]` copying). The desktop GUI's `defaultConfigPath()` treats `installed.ini` as an instruction to use `<installDir>\config.json` directly — never silently attaching to a pre-existing `%USERPROFILE%\.tela\core\config.json`. Portable data/model/cache/input/output folders therefore all live inside the install directory; if you want an existing external model library you just point `tela.modelsDir` at it (hot-applied, no Core restart). Portable ZIP and dev runs (no `installed.ini`) keep the legacy fallback order above.
- **Uninstall preserves user data**: only setup-installed files are removed (the uninstaller deletes its own `installed.ini` marker). `config.json`, `core-data/`, `model/` contents, `input/`, `output/` and `cache/` are left untouched (`uninsneveruninstall` / no `[UninstallDelete]`). If an `HKCU\...\Run\TelaCore` startup value points to the uninstalled install's `Tela Core.exe`, the uninstaller removes that stale Run value only. Reinstalling into the same directory recreates `installed.ini` and picks the preserved `config.json` back up.

### Tray, startup and updates in the desktop shell

Implemented natively in the Windows runner (`desktop_shell.cpp/.h` on `tela_core/desktop` channel, no extra pub packages):

- Tray icon is always shown while the app runs. Double-clicking it or picking 「打开 Tela Core」 restores the main window. Right-click menu: 「打开 Tela Core」, checkable 「开机自动启动」, and 「退出 Tela Core（停止托管引擎）」.
- Close-to-tray is **on by default**: clicking the custom X button (or Alt+F4) posts `WM_CLOSE` which hides the window to the tray without stopping Core or Tela, so background agent calls keep working. Toggle 「关闭窗口时最小化到托盘」 in Settings → 「桌面与启动」 to restore exit-on-close (persisted in `%LOCALAPPDATA%\TelaCore\ui-settings.json`). Windows shutdown (`WM_QUERYENDSESSION`) never gets stuck in tray.
- Tray 「退出」 sends `quitRequested` to Dart; `TelaCoreRoot` stops its owned `AppRuntime` (stopping owned Core, which drains/stops managed Tela) before calling `confirmQuit`. A 20-second native safety timer force-closes the window if shutdown stalls.
- Auto-start toggle writes/deletes `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\TelaCore` = `"\"<exe>\" --tray"` (no admin rights needed; default off). `--tray` / `--minimized` starts the window hidden in tray after login without flashing. Toggling from the tray menu notifies the Settings switch live via `autoStartChanged`.
- Single-instance per install folder: a named mutex `Local\TelaCore.Desktop.<hash(exe dir)>` prevents two GUIs for the same install fighting over port 17870. Launching the shortcut again while in tray posts a broadcast focus message that restores the existing window and exits the second process with code 0. Pass `--allow-multiple` to bypass during isolated side-by-side testing. Installs in different folders (different exe paths) get different mutex scopes.
- Settings → 「检查更新」 queries GitHub's latest release endpoint with a 6-second timeout, compares versions numerically, shows release notes when a newer version exists, and opens the release page in the default browser via `ShellExecuteW`. It never replaces running executables silently and shows a manual Releases link when GitHub cannot be reached.

### Engine coexistence and port conflicts

- `tela.portFallback` (`'error' | 'pick-free'`, default `'pick-free'` in portable configs, `'error'` otherwise): when `'pick-free'`, a busy `tela.port` (e.g. 8765 held by an older Tela serve) makes Core pick a free port and start the managed engine there, exposing `engine.portFallback: { configuredPort, usedPort }` and `engine.port` in `/v1/core/status`. When `'error'`, startup fails with `409 engine_port_in_use` and `/v1/core/status` exposes `engine.portConflict: { host, port }`.
- Settings page shows both port states with one-click buttons: 「换用空闲端口启动」 (`portFallback: 'pick-free'`) and 「直接连接已有 Tela 服务」 (switches to `tela.mode: 'external'`, `baseUrl: http://<host>:<port>`), saving and restarting an app-owned Core automatically. A quick-switch card switches between 「使用内置 Tela」 and 「使用电脑上已有的 Tela」 without touching profiles, defaults or model folders.

Development alternative to the sidecar:

```powershell
$env:TELA_CORE_CLI = (Resolve-Path 'src\v2\cli.js').Path
$env:TELA_CORE_NODE = 'path\to\node.exe'
cd ui
flutter run -d windows
```

The launch discovery also walks up from a development build to find `src/v2/cli.js` automatically.

## Native build status

The native Windows build was verified on Windows 11 25H2 with Flutter 3.50.3 and Visual Studio Build Tools 2022 17.14.47:

- `flutter build windows --release` produced `TelaCore.exe`; the packaging wrapper publishes it as `Tela Core.exe`.
- `ui\tool\package_windows.cmd` produced the release directory and `dist\TelaCore-win64.zip`.
- The real desktop app displayed the first-run wizard and management shell.
- The app started the bundled Core sidecar, and Core started a real managed Tela 0.5.26 engine.
- Closing the window stops Core and Tela when close-to-tray is disabled (and on tray Quit / shutdown); with the default close-to-tray enabled, X hides to the tray and leaves Core running by design.

Flutter analysis, widget tests, the Dart Core process lifecycle tests and the standalone sidecar smoke test continue to pass.

The project created by `flutter create` includes a web directory, but current `prism_ui 0.2.0`/Flutter 3.50.3 has a web compiler compatibility issue. Windows is the supported target.

## Current UI boundaries

- Per-user Inno Setup installer, Win32 system tray (close-to-tray, tray menu, auto-start), single-instance-per-folder and a manual check-for-updates button are implemented.
- The installer is not code-signed with an Authenticode certificate yet (Windows SmartScreen may show an unknown-publisher prompt on first run); MSIX / Microsoft Store packaging is not implemented.
- The UI follows the operating system language and ships with Simplified Chinese and English labels; other system languages fall back to English. Theme colors follow prism_ui's Material You-style API with a fixed blue seed.
- The creative generation UI is intentionally deferred.
- The UI controls Tela model configuration through Core profiles; it does not configure Tela model files inside Flutter.
- The Dashboard polls `/v1/tasks` once per second while it is visible; the Tasks page refreshes via its button rather than subscribing to Core SSE events.
