# Tela Core desktop

The desktop app is a Flutter management shell for Tela Core. Its interaction and component style use **Flutter + prism_ui 0.2.0**; it does not use FlClash branding, logos or assets. The desktop UI is licensed under GPL-3.0; see `ui/LICENSE` and `ui/THIRD_PARTY_NOTICES.md`.

The app icon and first-run branding use Tela's own T mark. The source image is `ui/assets/branding/tela-logo.png`; the Windows multi-size ICO is regenerated from it at `ui/windows/runner/resources/app_icon.ico`.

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
| `ui/lib/src/app_theme.dart` | shared prism_ui theme |
| `ui/lib/src/tela_ai_guide.dart` | copyable AI operating guide for the current local Core instance |
| `ui/lib/src/app_runtime.dart` | owns Core process and controller |
| `ui/lib/src/core_api.dart` | typed Core HTTP client |
| `ui/lib/src/core_connection.dart` | reads endpoint/token from config or environment |
| `ui/lib/src/core_controller.dart` | state, refresh and mutations |
| `ui/lib/src/core_launch.dart` | finds sidecar or development Node CLI |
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

- selects managed Tela or external Tela;
- collects Tela executable, models directory, Tela port, external baseUrl, optional API key and Core port;
- offers native Windows file and folder dialogs for the Tela executable, models directory and work directory fields;
- validates paths, ports and URLs;
- runs the same Core command (`tela-core.exe init ...` or development Node CLI) that the CLI uses;
- lets Core generate the schemaVersion 2 config and token;
- starts Core and verifies its status before swapping to the management shell.

If Core cannot start after config creation (bad Tela path, port conflict, etc.), the wizard remains visible with the error so the user can correct it and retry. The wizard overwrites the generated config on retry.

The default config path is `%USERPROFILE%\.tela\core\config.json` (or `TELACORE_CONFIG`).

## Management pages

| Page | Current capabilities |
|---|---|
| Dashboard | fixed three-row grid: engine card with an 8:5 information/action split, status chip grouped beside the title and a large start/stop control; GPU usage/VRAM cards; GPU temperature/power and host memory; Tela queue; default models; recent tasks |
| Models & profiles | use categories (生成图片、编辑图片、文生视频 and so on); each category lists supporting saved profiles and selects one as its current default; a LoRA selector above the categories stores the current stack; the profile editor contains installed-model and text-encoder selectors plus the Sigma default |
| Tasks | task queue and selected task detail side by side, readable output/error output, cancel active tasks |
| Logs | recent Tela engine log lines |
| Settings | Tela configuration first (launch mode, executable, model/cache directories, idle unload, start-free/local-file switches, API key), then read-only service connection information |

Core does not pre-create a model profile. The Models page shows the use categories; a category lists the profiles that declare its use, and the user selects one radio row as that category's current default. The page has no separate saved-profile or per-use assignment cards. The managed Tela engine can still be started idle without a profile when start-free or Core-level startup settings are used.

The UI reads secrets only through Core's redacted config API; it never prints the Core token or Tela API key.

## Visual language

The shell follows FlClash's Material You + Apple-style interaction model without using its branding, assets, or code. It uses `prism_ui`'s seeded surface levels, a 220 logical-pixel expanded sidebar without a brand overlay, and direction-aware `PageView` transitions between five primary screens. The default window is 1280×880 logical, matching FlClash's `defaultWindowSize`, with a 1180×820 logical minimum so the dashboard grid always fits. Page headers are title-only and use the 24px `pageTitle` role; constraints and examples live in field labels instead of subtitle or helper rows. Navigation rows, buttons, sheets, switches, and cards use `prism_ui` press feedback, and shared motion helpers fall back to no animation when reduced motion is requested.

The Dashboard fills its viewport with a three-row grid and does not have a page-level scroll. The Engine page is intentionally not a sidebar destination: engine status and controls are on the Dashboard, launch configuration is in Settings, and engine output is on Logs. The lower information cards (queue, hardware, defaults and recent tasks) center their headings and distribute rows and readings evenly across the card; the top GPU/VRAM cards keep left-anchored labels alongside their charts. Forms that contain long settings keep their own scrolling.

The stock Windows caption is hidden (frame and resize edges remain) and replaced with an app-drawn title bar above every route, including setup. It is 32 logical pixels tall, paints the same `chromeSurface` as the sidebar, and separates from the content with `Divider.createBorderSide`. Tela's logo and wordmark sit at the start; three 46×32 window buttons sit at the end, with no pin button. Dragging, double-click maximize, minimize, maximize/restore, close and a top-edge resize strip are backed by the `tela_core/window` channel. The normal Flutter layout still uses `AppTextStyle`'s iOS Dynamic Type scale; page headers use `pageTitle` (24/30), the same role FlClash uses for a non-compact app-bar title.

## Live dashboard

- While the Dashboard is the visible page it polls once per second; leaving the page cancels its timer.
- Core `/v1/core/status` and `/v1/tasks` keep the engine state, task count and recent tasks current. Tela `/health` and `/metrics` are queried only while the engine reports `ready`; they supply queue depth, VRAM residency, requests and renders.
- GPU load, used/total memory, temperature and power come from NVML through the Windows runner's `tela_core/gpu` channel. Host RAM is sampled on the same channel with `GlobalMemoryStatusEx`. The DLL is loaded dynamically, and the first numeric entry of `CUDA_VISIBLE_DEVICES` selects the initial device when present. Without NVML the GPU cards show their unavailable state instead of inventing values.
- Charts keep at most 60 samples and draw only collected samples; they do not backfill a fake 60-second history. The engine card groups its status chip beside the title and shows the Tela version at the top right. Its body shows the current running profile with the task-default hint, keeps resource controls at the bottom left, and anchors the circular start/stop control in the right action zone with its release action beneath it. The control uses a 450ms circle-to-cookie morph with an animated play/pause mark and a spinner during transitions, following FlClash 0.9.5's interaction. In external mode the action zone uses a matching circular connection-check control.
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
| Tela child environment | Core injects `TELA_CACHE` and `TELA_SPILL_DIR` for managed `tela serve` and CLI tasks from `tela.cacheDir`; empty defaults to `<Tela install dir>/cache` |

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
cd D:\DeepSeekHarness\Tela\tela-core
npm install
npm run build:sidecar
npm run smoke:sidecar
```

This produces `dist\tela-core.exe` and verifies a real serve + shutdown round-trip.

Flutter:

```powershell
cd D:\DeepSeekHarness\Tela\tela-core\ui
flutter pub get
flutter analyze
flutter test
```

Windows desktop build:

```powershell
cd D:\DeepSeekHarness\Tela\tela-core\ui
flutter build windows --release
```

Then place the Core sidecar beside the Flutter release executable:

```powershell
New-Item -ItemType Directory -Force `
  D:\DeepSeekHarness\Tela\tela-core\ui\build\windows\x64\runner\Release\core
Copy-Item `
  D:\DeepSeekHarness\Tela\tela-core\dist\tela-core.exe `
  D:\DeepSeekHarness\Tela\tela-core\ui\build\windows\x64\runner\Release\core\tela-core.exe
```

Run:

```powershell
D:\DeepSeekHarness\Tela\tela-core\ui\build\windows\x64\runner\Release\Tela Core.exe
```

Or run the packaging wrapper, which builds the sidecar if needed, runs the Flutter Windows release build, assembles `core\tela-core.exe` plus docs/licenses, and creates `dist\TelaCore-win64.zip`:

```powershell
D:\DeepSeekHarness\Tela\tela-core\ui\tool\package_windows.cmd `
  -Flutter D:\Tools\flutter\bin\flutter.bat
```

Use the `.cmd` wrapper if PowerShell's execution policy blocks `.ps1` scripts. The underlying PowerShell script accepts `-SkipFlutterBuild` and `-SkipZip` for assembly-only work.

Development alternative to the sidecar:

```powershell
$env:TELA_CORE_CLI = "D:\DeepSeekHarness\Tela\tela-core\src\v2\cli.js"
$env:TELA_CORE_NODE = "C:\Program Files\nodejs\node.exe"
cd D:\DeepSeekHarness\Tela\tela-core\ui
flutter run -d windows
```

The launch discovery also walks up from a development build to find `src/v2/cli.js` automatically.

## Native build status

The native Windows build was verified on Windows 11 25H2 with Flutter 3.50.3 and Visual Studio Build Tools 2022 17.14.47:

- `flutter build windows --release` produced `TelaCore.exe`; the packaging wrapper publishes it as `Tela Core.exe`.
- `ui\tool\package_windows.cmd` produced the release directory and `dist\TelaCore-win64.zip`.
- The real desktop app displayed the first-run wizard and management shell.
- The app started the bundled Core sidecar, and Core started a real managed Tela 0.5.26 engine.
- Closing the window stopped Core and Tela; no processes were left behind.

Flutter analysis, widget tests, the Dart Core process lifecycle tests and the standalone sidecar smoke test continue to pass.

The project created by `flutter create` includes a web directory, but current `prism_ui 0.2.0`/Flutter 3.50.3 has a web compiler compatibility issue. Windows is the supported target.

## Current UI boundaries

- Tray integration, an installer and packaging metadata are not implemented yet.
- The UI follows the operating system language and ships with Simplified Chinese and English labels; other system languages fall back to English. Theme colors follow prism_ui's Material You-style API with a fixed blue seed.
- The creative generation UI is intentionally deferred.
- The UI controls Tela model configuration through Core profiles; it does not configure Tela model files inside Flutter.
- The Dashboard polls `/v1/tasks` once per second while it is visible; the Tasks page refreshes via its button rather than subscribing to Core SSE events.
