/// Builds the copyable AI reference for the current local Tela Core instance.
String buildTelaAiGuide({
  required bool english,
  required String baseUrl,
  required String configPath,
}) {
  final template = english ? _englishGuide : _chineseGuide;
  return template
      .trim()
      .replaceAll('{baseUrl}', baseUrl)
      .replaceAll('{configPath}', configPath);
}

const _chineseGuide = r'''
# Tela Core 使用说明（给 AI）

你在协助操作本机的 Tela Core。Tela Core 是官方 Tela（sfumato-ai/tela）的本地控制面和桌面管理应用：它管理一个本机 Tela serve 引擎（也可以连接已有 Tela），代理官方 HTTP 接口（图片、视频、模型、健康检查等），并把 Tela CLI 的 render、refmod、pull、quantize、doctor 作为任务排队执行。Tela Core 不是模型本身；真正执行推理的是 Tela 引擎。

## 当前实例
- Core API：{baseUrl}
- 配置文件：{configPath}
- 认证：除 /health、/livez、/readyz、/metrics 外，所有请求都需要 `Authorization: Bearer <token>`（或 `x-api-key: <token>`）。
- 本说明不包含访问令牌。请从配置文件的 `server.token` 或环境变量 `TELA_CORE_TOKEN` 读取；不要把它交给无关的第三方。

## 工作方式
- 查看状态：`GET /v1/core/status`（返回 Core 配置、引擎状态、当前运行配置、任务数量）。
- 启动/停止/释放：`POST /v1/core/engine/start`、`POST /v1/core/engine/stop`、`POST /v1/core/engine/free`。
- 模型配置：`GET /v1/core/profiles` 返回 `{profiles, defaults}`；`POST /v1/core/profiles` 创建，`PUT /v1/core/profiles/{id}` 更新，`DELETE /v1/core/profiles/{id}` 删除。每个配置包含 `uses` 和 Tela serve 的 `startupArgs`。
- 默认模型：`GET /v1/core/defaults`、`PUT /v1/core/defaults`。用途 ID：image.generate、image.edit、video.text、video.keyframe、video.reference、video.remake、video.remix、render。
- 官方请求：图片用 `/v1/images/generations`、`/v1/images/edits`；视频用 `/v1/videos`；模型列表用 `/v1/models`。Core 会按用途选择默认配置；如果某个请求需要的运行环境与当前不同，Core 会排空队列并切换 Tela 引擎。
- 托管视频请求：`POST /v1/videos` 必须带 `X-Tela-Core-Use`（如 `video.text`、`video.keyframe`、`video.reference` 或 `video.remake`）。Core 不会根据上传的图片猜测用途；缺省时返回 400 `use_required`。
- 单次覆盖配置：`X-Tela-Core-Profile: <profile-id>` 指定配置；`X-Tela-Core-Runtime: <base64url JSON>` 指定一次性 `startupArgs`。`X-Tela-Core-Use` 只适用于托管 `POST /v1/videos`。
- CLI 任务：`POST /v1/tasks`，请求体如 `{"command":"render","args":["--prompt","a quiet canal","-o","out.png"],"profileId":"..."}`；`command` 只能是 render、refmod、pull、quantize、doctor。用 `GET /v1/tasks`、`GET /v1/tasks/{id}` 查询，`POST /v1/tasks/{id}/cancel` 取消。任务开始前 Core 会等待 Tela serve 队列清空并调用 `/free`。
- 日志：`GET /v1/core/engine/logs` 返回最近的 Tela 引擎日志；任务输出在 `GET /v1/tasks/{id}` 的 `stdout`/`stderr` 中。
- 桌面 UI：侧栏有仪表盘、模型配置、任务、日志、设置；默认模型在仪表盘/模型配置中设置，引擎启停和显存/GPU 上限在仪表盘引擎卡片，Tela 路径、端口和启动参数在设置页。

## 常用示例
- 状态：`GET {baseUrl}/v1/core/status`
- 启动引擎：`POST {baseUrl}/v1/core/engine/start`，`Content-Type: application/json`，请求体 `{}`
- 图生视频：
  `POST {baseUrl}/v1/videos`
  `Content-Type: application/json`
  `X-Tela-Core-Use: video.keyframe`
  请求体：`{"prompt":"a quiet canal","first_frame":"C:/frames/first.png"}`
- 提交 render 任务：
  `POST {baseUrl}/v1/tasks`
  请求体：`{"command":"render","args":["--prompt","a quiet canal","-o","out.png"]}`

## 注意
- 切换运行环境会重启 Tela serve；旧进程的视频任务和进程内产物不会保留。
- 视频生成需要对应 `video.*` 用途已配置默认模型；没有配置时接口返回 409 `profile_not_configured`。
- 显存/GPU 上限通过 `PUT /v1/core/resources` 设置，重启引擎后生效。
- 不要删除仍被 default 引用的配置；删除会返回 409 `profile_in_use`。
- 先查看 `/v1/core/status` 和 `/v1/core/profiles`，再执行生成或变更操作。UI 和 API 面向本机使用；不要把访问令牌暴露到外网。
''';

const _englishGuide = r'''
# Tela Core guide (for AI)

You are helping operate Tela Core on this machine. Tela Core is the local control plane and desktop manager for the official Tela engine (sfumato-ai/tela). It manages a local Tela serve engine (or connects to an existing Tela), proxies the official HTTP API (images, videos, models, health, ...), and queues Tela CLI commands (render, refmod, pull, quantize, doctor) as tasks. Tela Core is not a model; the Tela engine performs inference.

## Current instance
- Core API: {baseUrl}
- Config file: {configPath}
- Auth: every request except /health, /livez, /readyz, and /metrics needs `Authorization: Bearer <token>` (or `x-api-key: <token>`).
- The access token is not included in this guide. Read it from `server.token` in the config file or the `TELA_CORE_TOKEN` environment variable; never share it with unrelated third parties.

## How it works
- Status: `GET /v1/core/status` (Core config, engine status, active runtime profile, task counts).
- Start/stop/free: `POST /v1/core/engine/start`, `POST /v1/core/engine/stop`, `POST /v1/core/engine/free`.
- Profiles: `GET /v1/core/profiles` returns `{profiles, defaults}`; `POST /v1/core/profiles` creates one, `PUT /v1/core/profiles/{id}` updates it, and `DELETE /v1/core/profiles/{id}` deletes it. Each profile contains `uses` and Tela serve `startupArgs`.
- Defaults: `GET /v1/core/defaults`, `PUT /v1/core/defaults`. Use IDs: image.generate, image.edit, video.text, video.keyframe, video.reference, video.remake, video.remix, render.
- Official requests: images use `/v1/images/generations` and `/v1/images/edits`; videos use `/v1/videos`; models use `/v1/models`. Core resolves the default profile for the request's use; when the needed runtime differs from the active one, Core drains the queue and switches the Tela engine.
- Managed video requests: `POST /v1/videos` requires `X-Tela-Core-Use` (for example `video.text`, `video.keyframe`, `video.reference`, or `video.remake`). Core does not guess the use from uploaded media; without the header it returns 400 `use_required`.
- One-off overrides: `X-Tela-Core-Profile: <profile-id>` selects a named profile; `X-Tela-Core-Runtime: <base64url JSON>` supplies one-off `startupArgs`. `X-Tela-Core-Use` applies only to managed `POST /v1/videos`.
- CLI tasks: `POST /v1/tasks`, for example `{"command":"render","args":["--prompt","a quiet canal","-o","out.png"],"profileId":"..."}`; `command` must be render, refmod, pull, quantize, or doctor. Query with `GET /v1/tasks` and `GET /v1/tasks/{id}`; cancel with `POST /v1/tasks/{id}/cancel`. Before a task starts, Core waits for Tela's serve queue to drain and calls `/free`.
- Logs: `GET /v1/core/engine/logs` returns the recent Tela engine logs; task output is in `stdout`/`stderr` from `GET /v1/tasks/{id}`.
- Desktop UI: the sidebar has Dashboard, Profiles, Tasks, Logs, and Settings. Set default models on Dashboard/Profiles; engine start/stop and VRAM/GPU limits are in the Dashboard engine card; Tela path, ports, and startup arguments are in Settings.

## Examples
- Status: `GET {baseUrl}/v1/core/status`
- Start the engine: `POST {baseUrl}/v1/core/engine/start`, `Content-Type: application/json`, body `{}`
- Image-to-video:
  `POST {baseUrl}/v1/videos`
  `Content-Type: application/json`
  `X-Tela-Core-Use: video.keyframe`
  Body: `{"prompt":"a quiet canal","first_frame":"C:/frames/first.png"}`
- Submit a render task:
  `POST {baseUrl}/v1/tasks`
  Body: `{"command":"render","args":["--prompt","a quiet canal","-o","out.png"]}`

## Notes
- Switching runtimes restarts Tela serve; video jobs and in-process artifacts from the old process are not preserved.
- Video generation requires a default profile for the relevant `video.*` use; without one the API returns 409 `profile_not_configured`.
- Set VRAM/GPU limits with `PUT /v1/core/resources`; they apply after the engine restarts.
- Do not delete profiles still referenced by defaults; the API returns 409 `profile_in_use`.
- Check `/v1/core/status` and `/v1/core/profiles` before generating or changing anything. The UI and API are meant for local use; never expose the access token to external networks.
''';
