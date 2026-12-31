# Tela Core 命令行指南（CLI 版）

你在协助操作本机的 Tela Core（官方 Tela 推理引擎的本地控制面）。**请只用本文给出的 `tela-core` 子命令来生成图片、视频、超分或构建 RefMod**。不要直接调用官方 `tela` 程序，也不要手工拼 HTTP 请求：CLI 已经替你处理好访问令牌、用途路由、界面默认模型绑定、文件上传编码、任务轮询和结果保存。

## 命令开头的 `tela-core` 怎么写（重要）

下文所有命令示例统一用短命令 `tela-core` 开头。实际执行时二选一：

1. 终端里已经能直接敲 `tela-core`（在 PATH 中，或打包版 `tela-core.exe` 所在目录）：**直接照抄示例运行**。
2. 敲 `tela-core` 提示找不到命令：把每条示例开头的 `tela-core` 整体替换为下面这一行**本机完整调用前缀**（由 Tela Core 根据本机实际的安装/启动位置自动生成；本说明书不含写死的路径）：

   `{cli}`

替换示例（假设本机前缀是上面那行）：示例 `tela-core status --pretty` 实际执行为 `{cli} status --pretty`。注意不要把完整前缀插到子命令后面，它必须放在 `status`、`image` 等子命令的最前面。

## 当前实例的地址与目录

- Core 服务地址：`{baseUrl}`
- 当前实例配置文件：`{configPath}`。如果它与 CLI 默认路径（用户主目录下 `.tela/core/config.json`）不同，请在子命令后加 `--config "{configPath}"`（放在子命令名之后），或先设置环境变量 `TELACORE_CONFIG` 为该路径。CLI 会自动读取地址与令牌，你不需要、也不应该索要或打印令牌。
- 输入素材目录 `input`（推荐把参考图、遮罩、提示词 txt、分镜 json、待处理视频放这里）：`{inputDir}`
- 输出目录 `output`（不传 `--out` 时，成品默认自动命名保存在这里）：`{outputDir}`

## 第一步：先看引擎与默认模型状态

执行：

`tela-core status --pretty`

它会列出：引擎当前状态、8 个用途各自的**开关是否开启**和**当前绑定的默认模型配置**，以及所有可用于 `--profile` 的配置名称和 id。动手前先看一眼，避免调用未绑定模型或被开关关闭的用途。

## 通用约定（所有子命令通用）

1. **默认用界面绑定**：不传 `--profile` 时，Core 自动使用该用途在界面「默认模型」里绑定的配置。传 `--profile <配置名称或id>` 可临时换用某个配置；CLI 会检查该配置的用途标签是否匹配本命令，不匹配会立即提示。
2. **文件参数去哪找**：`--image`、`--mask`、`--ref`、`--guide`、`--input`、`--first-frame`、`--last-frame`、`--file` 支持完整路径或相对当前目录的路径；找不到时自动去上方「输入素材目录」（默认 `input`）找同名文件。
3. **提示词**：`--prompt` 写纯文本，或写 `@提示词.txt`（CLI 会读取文件内容填入）。
4. **保存位置与重名**：默认不传 `--out`，成品会自动命名保存到 `output` 目录。想指定位置再加 `--out <文件路径>`（只写文件名时相对于命令执行时的当前工作目录；写成以 `/` 或 `\` 结尾的目录路径则存进该目录并自动命名）。同名文件默认**不覆盖**，自动加 `_1`、`_2` 后缀（批量出图也会自动编号），stdout 输出的就是真实保存路径。只有加 `--overwrite` 才覆盖。
5. **stdout / `--json`**：不加 `--json` 时，成功后 stdout 只打印成品文件绝对路径（每行一个），进度信息在 stderr。加 `--json` 时 stdout 只输出 JSON（成功 `{"ok":true,...}`，失败 `{"ok":false,"code","message","hint"}`）。
6. **默认等到完成，别被工具超时坑**：生成子命令默认等到完成并落盘。**用命令执行工具运行它们时，务必把该工具的超时时间设大**（建议图片 ≥ 900 秒、视频 ≥ 1800 秒）。提交成功后 stderr 会立刻打印 `JOB_ID=vid_...`（高清化/RefMod 打印 `TASK_ID=task_...`），并在 `output/.jobs/` 写入记录文件。万一 CLI 因超时被杀，引擎里的任务仍在运行，用 `wait` 命令续等即可，**不要重复提交**。
7. **想先发后收**：加 `--no-wait` 立即返回任务 id，稍后用对应的 `video wait` 或 `task wait` 取回文件。
8. **预览默认关闭**：默认带 `preview: "off"`。加 `--preview`（等价 `auto`）或 `--preview-mode linear`（也支持 `vae` 等）才开启；开启后生成中会拉最新预览帧覆盖保存到 `<成品文件名>_preview.png`。
9. **切换模型配置与成品保留**：只要配置的主模型位于模型根目录 `diffusion_models/` 第一级目录、且其他启动参数一致，Core 之间切换配置（或只改 LoRA）**不会重启引擎进程**，Tela 在原进程内直接重载主模型权重，响应更快、已保留的 Remix 源任务也不会丢。只有启动级参数（如 `quant`、`text-encoder`、`preset`）不同，或模型放在其他/嵌套目录需要回退启动参数时，Core 才会先排空旧引擎并把已完成的视频、已生成的图片成品取回 Core 本地缓存再关闭旧进程。因此切换后你依然可以用 `video wait <vid_id>` 或原 `url` 从 Core 下载成品，不会 404；只有尚未完成归档的 **Remix 源任务** 不能跨配置二创（详见 Remix 一节）。每次按用途或指定配置提交的生成请求与成品路径也会记入界面「任务 → 调用台账」供用户查看。内置引擎（Tela 0.6.2）在客户端中途断开时会取消正在进行的图片渲染，所以生图请求请保持连接等待完成；视频任务提交后是后台队列，提交成功即可断开稍后 `video wait` 取成品。

## 子命令速查（按你的意图选）

### 1. 文生图 / 带参考图生成图片（用途：生成图片）
- 示例（不传 `--out` 时成品自动存进 `output` 目录）：`tela-core image gen --prompt "雨后老街区的 35mm 胶片照片" --size 1216x1664`
- 常用参数：`--size`（如 `1216x1664` 或 `0.92mp`）、`--seed`、`--n`（张数）、`--model`、`--ref <图片>`（可重复传多张参考图）、`--refmod name:强度`（可重复）、`--option key=value`（可重复）。

### 2. 改图 / 局部重绘（用途：编辑图片）
- 无遮罩改图（改衣服、改风格、换背景、多参考换装）：`tela-core image edit --image portrait.png --prompt "把外套换成深灰色羊毛大衣，保持人物和构图不变"`
- 遮罩局部重绘：`tela-core image edit --image portrait.png --mask mask.png --prompt "深灰色羊毛大衣，自然光" --mask-grow 4 --mask-feather 10 --denoise 0.85`
- **遮罩规则（重要）**：`--mask` 是黑白/灰度图，读取 RGB 亮度而非透明通道——**白色（255）= 要重绘的区域，黑色（0）= 保留不动的区域**，灰色是柔和过渡。透明 PNG 或随手涂红/涂色的图不是遮罩。
- `--mask-invert`：黑白翻转（适合「涂白保护人、改背景」的反向意图，或反过来）；执行顺序为先 invert，再 grow 扩张、最后 feather 羽化。
- `--denoise`（0–1）：重绘幅度，0.85 左右适合换衣物/背景，越低越贴近原图。
- 多张参考图：重复传 `--image`（或额外用 `--ref` 补充参考图）。

### 3. 文生视频 / 长视频分窗（用途：文生视频）
- 示例：`tela-core video text --prompt "安静的运河边，晨雾散开" --size 960x544 --seconds 5 --audio generate`
- 长视频（一镜到底、分窗融合）参数：`--window-frames <帧数>`、`--window-overlap <重叠帧>`、`--window-blend <warmup:4:5|pin|average>`、`--window-rope <local|global>`。注意：分窗长视频是连续镜头，和多镜头分镜不是一回事。

### 4. 首帧 / 首尾帧图生视频（用途：图生视频）
- 示例：`tela-core video frame --first-frame first.png --prompt "镜头缓慢推进，人物转头看向镜头" --seconds 5`
- 加尾帧：`--last-frame last.png`（首尾帧插值过渡）。`--prompt` 在此子命令可选。

### 5. 参考生视频（用途：参考视频 / Ref2V）
- 用途：用角色图、动作视频、场景或声音做参考生成新视频（角色换动作、多参考融合）。
- 示例：`tela-core video ref --ref sheet.png:0.92mp --ref motion.mp4:0.23mp --prompt "她按照参考动作转身挥手" --audio generate`
- `--ref` 后缀支持 `:尺寸mp` 或 `:WxH`（缩放参考面积上限）和 `:prompt`（仅语义参考）。

### 6. 视频编辑 / Remake（换人、改环境画面；用途：视频编辑 Remake）
- 依据**外部上传的引导视频**驱动画面变化，既可换角色也可改场景/服装/画面内容。
- 示例（换人）：`tela-core video remake --guide source.mp4 --ref sheet.png --prompt "参考图中的角色在引导视频里表演，保持动作节奏"`
- 用 RefMod 代替参考图：`--refmod hero:0.85`（此时 `--ref` 可省略）。
- 钉住参考帧：`--pins none,0`（每个原始参考图对应一个值，`none` 不钉、数字为输出帧号，按 `--ref` 顺序）。也可加 `--size`、`--frames`、`--seed`。
- 硬要求：恰好 1 个 `--guide`，且至少 1 个 `--ref` 或 `--refmod`；模型配置需使用界面「视频编辑」对应的 Viggle Remake 配置。

### 7. Remix 二创（改已生成的源视频；用途：Remix 二创）
- 只能改 **Tela 常驻引擎当前还保留的已生成任务**，不是上传任意本地视频。
- 示例：`tela-core video remix vid_xxxxxxxx --prompt "保持构图和运镜不变，把白天改成雨夜霓虹"`
- **与模型配置的关系**：Remix 必须在源任务所属的模型配置（引擎）上执行。若当前运行的是其他配置，或对源配置传了不同的 `--profile`，Core 会返回 `source_runtime_mismatch` 保护源视频不丢失；请先用 `video wait <vid_id> --out <本地路径>` 把成品 MP4 存到本地，改用 `video remake --guide <本地mp4>` 或 `video ref` 等接受本地文件的命令继续编辑。若报源视频找不到（源引擎已被其他原因关闭），重新生成源视频并紧接着 remix。同样支持 `--profile` 或 `--extra`。

### 8. 多镜头剧本拼接（分镜故事板，默认用「文生视频」绑定，可 `--profile` 指定）
- 多个独立镜头各自写提示词、时长、参考特征，由引擎顺序渲染并拼接成一条 MP4；适合硬切转场与接上一镜头尾帧。
- `board.json` 示例（也可写成纯数组 `[...]`）：
  `{"shots":[{"prompt":"远景，清晨石板院门","seconds":3,"refmod":"hero","chain":false},{"prompt":"近景，她抬头看向镜头","seconds":3,"chain":true}]}`
- 示例：`tela-core video shots --file board.json --size 736x1024 --audio generate`
- 每个镜头字段：`prompt`（必填）、`frames` 或 `seconds`、`seed`、`cfg`、`ref`（单个或数组）、`refmod`（字符串或数组，`"none"` 清除）、`first_frame`（图片，或 `"prev"` 用上一镜头尾帧）、`last_frame`、`chain`（默认首镜后衔接为 true；硬切设 `chain: false` 或 `first_frame: "none"`）。
- 规则：最多 64 个镜头；**不能再传顶层 `--prompt`**（CLI 会直接拒绝）；若镜头里 `ref`/`first_frame` 写本地路径，CLI 会自动转成上传内容。

### 9. 视频高清化 / 超分（用途：视频高清化）
- 直接超分现成视频，按界面「视频高清化」绑定的超分模型配置执行（不会占用其他生图/生视频用途的绑定，只看「视频高清化」开关）。
- 示例：`tela-core video upscale --input clip.mp4`
- 临时换超分器规格：`--upscaler relayvsr:x2`（或配置里配的其他规格；不传就用该模型配置里配好的超分参数）。
- 若配置是 RefVSR 这类需要提示词的潜空间超分，请附上 `--prompt "画面内容描述"`；也可用 `--ref face.png` 补参考图。
- 注意：底层会协调当前常驻引擎先释放显存再执行超分任务，属于正常现象。
- 未加 `--no-wait` 时，完成后 stdout 直接给出超分后的文件绝对路径；加 `--no-wait` 拿到 `task_...` 后用 `tela-core task wait <task_id>` 续等取文件（同样支持 `--out` 指定位置）。

### 10. RefMod 角色/风格特征预编码（只做一次，之后 0ms 复用）
- 构建：`tela-core refmod build --name hero_face --ref face.png:1mp --concept character --retention 1.0 --dtype bf16`
  - 多个 `--ref` 可组成组合包（如角色图 + 声音）；`--concept` 可选 `character`、`style`、`object`、`voice`；`--retention` 常用 `1.0`（完全保留）、`0.7`（部分保留）、`0.4`（属性迁移）。
  - **注意 `refmod build --mask` 与改图遮罩含义相反**：这里白色=保留清晰的前景，黑色=弱化背景。
  - 裸 `--name hero_face` 由官方 Tela 存到模型根目录 `refmods/` 下，构建完成后 CLI 会查询列表验证并提示用法。
- 查看已有 RefMod：`tela-core refmod list`
- 在任意改图/视频子命令中引用：`--refmod hero_face:0.85`（格式为 `名称:强度`，强度建议 1.0、0.7、0.4）。

### 11. 进度、预览、续等、释放显存（以下命令不传 `--out` 也默认存到 `output` 目录）
- 继续等视频并下载：`tela-core video wait <vid_id>`（想改名可加 `--out my_clip.mp4`）
- 查看视频状态 JSON：`tela-core video status <vid_id>`
- 手动拉当前最新预览图 PNG：`tela-core video preview <vid_id>`（预览未就绪或已结束时返回 404 友好提示）
- 查看当前引擎保留的视频任务：`tela-core video list`
- 继续等 CLI 队列任务（如 RefMod、高清化）：`tela-core task wait <task_id>`
- 查看模型列表：`tela-core models`（输出 JSON）
- 释放引擎显存但保持引擎进程：`tela-core engine free`

### 12. 高级透传参数（可选，少用）
- `--option key=value`（可重复）：追加官方 `options` 数组，例如 `--option lora=adapter.safetensors:1.0`。启动级参数（`quant`、`vram-budget`、`preset`、`text-encoder` 等）禁止通过这里传，CLI 会拦截并提醒去模型配置里设置。
- `--extra '{"key":value}'`：合并额外官方 JSON 字段，适合上面没单列的冷门参数；`--local-paths`：大文件不想内嵌上传时直接传本机绝对路径（需引擎开启「允许本地路径」）。

## 报错怎么看

CLI 报错格式为：`错误 [错误码] 一句话原因` 换行 `下一步：具体怎么做`（`--json` 时同字段在 JSON 里）。退出码：0 成功；1 生成/任务执行失败；2 参数、配置、连接或未绑定模型问题；3 等待超时但后台任务仍在跑。遇到「未绑定默认模型」时按提示去界面绑定或加 `--profile`；遇到「开关被关闭」时去界面打开对应能力开关；遇到超时时用提示里的 `video wait` / `task wait` 续等，不要重新提交。

**媒体处理依赖 `ffmpeg` / `ffprobe`**：`image edit`、`video frame`、`video ref`、`video remake`、`video upscale` 等需要读取本地图片/视频素材的功能会调用引擎探测/封装媒体文件。Tela Core 离线完整包已把 `ffmpeg.exe` 和 `ffprobe.exe` 放在内置引擎 `tela.exe` 旁边，开箱即用；只有改用官方原版 zip 或自己指定外部 Tela 引擎时才可能缺失——若报 `ffprobe was not found` / `ffmpeg was not found`，请把这两个 exe 放到对应外部引擎 `tela.exe` 同目录（或加入系统 PATH，或设置 `TELA_FFMPEG` / `TELA_FFPROBE` 环境变量后重启引擎）。若报「模型不支持的启动参数（unsupported ... option）」，请去界面「模型配置」修改该配置的启动参数（例如 Ideogram 配置不要写 `--image-vae`）。
