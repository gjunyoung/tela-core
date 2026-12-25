import 'dart:async';
import 'dart:io';
import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:path/path.dart' as p;
import 'package:prism_ui/prism_ui.dart';

import 'tela_glyphs.dart';
import 'tela_localizations.dart';
import 'tela_typography.dart';

class ModelDownloadItem {
  const ModelDownloadItem({
    required this.label,
    required this.repo,
    required this.fileName,
    required this.subdir,
    required this.tier,
    this.family = 'common',
    this.detail = '',
    this.requiresHfLicense = false,
  });

  final String label;
  final String repo;
  final String fileName;

  /// Subfolder under `model/` (diffusion_models, text_encoders, vae, ...).
  final String subdir;

  /// VRAM tier tag: INT8, INT4/W4A8, NVFP4, BF16, or 通用.
  final String tier;
  final String family;

  /// Second line under the filename (size and/or pairing note), verbatim source wording.
  final String detail;
  final bool requiresHfLicense;

  String get mirrorUrl => 'https://hf-mirror.com/$repo/resolve/main/$fileName';
  String get huggingFaceUrl =>
      'https://huggingface.co/$repo/resolve/main/$fileName';
  String get repoUrl => 'https://huggingface.co/$repo';
  String get targetFolder => 'model\\$subdir\\';

  bool matchesTier(String filter) {
    if (filter == 'all') return true;
    if (filter == 'ideogram') return family == 'ideogram';
    if (family == 'ideogram') return false;
    if (tier == '通用') return true;
    if (filter == 'int8') return tier == 'INT8';
    if (filter == 'int4') return tier == 'INT4/W4A8';
    if (filter == 'nvfp4') return tier == 'NVFP4';
    return true;
  }
}

class ModelDownloadSection {
  const ModelDownloadSection({
    required this.group,
    required this.title,
    required this.pathLabel,
    required this.subdir,
    required this.items,
  });

  /// Top-level heading from the source doc: 公共模型 / 主模型 / 超分 / 可选组件.
  final String group;

  /// Sub-group heading, e.g. 文本编码器 or 首尾帧 / 长视频（FL2VA）.
  final String title;

  /// Target folder label shown right-aligned above the table, e.g. `model\text_encoders\`.
  final String pathLabel;
  final String subdir;
  final List<ModelDownloadItem> items;
}

const List<ModelDownloadSection> modelDownloadSections = [
  ModelDownloadSection(
    group: '公共模型',
    title: '文本编码器',
    pathLabel: 'model\\text_encoders\\',
    subdir: 'text_encoders',
    items: [
      ModelDownloadItem(
        label: 'INT8 · 默认',
        repo: 'Comfy-Org/MiniMax-H3',
        fileName: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        subdir: 'text_encoders',
        tier: 'INT8',
        detail: '27.14 GB；配 INT8 主模型。',
      ),
      ModelDownloadItem(
        label: 'INT4 · 低内存',
        repo: 'sfumato-ai/MiniMax-H3-INT4',
        fileName: 'qwen3vl_32b_minimax_h3_int4.safetensors',
        subdir: 'text_encoders',
        tier: 'INT4/W4A8',
        detail: '14.73 GB；配 INT4/W4A8 主模型。',
      ),
      ModelDownloadItem(
        label: 'NVFP4-AWQ · 仅 Blackwell',
        repo: 'Comfy-Org/MiniMax-H3',
        fileName: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
        subdir: 'text_encoders',
        tier: 'NVFP4',
        detail: '15.69 GB；配 NVFP4 主模型。',
      ),
      ModelDownloadItem(
        label: 'Qwen3-VL 8B · Ideogram 4.6',
        repo: 'ideogram-ai/Ideogram-4.6-dev-Comfy',
        fileName: 'qwen3vl_8b_int8_convrot.safetensors',
        subdir: 'text_encoders',
        tier: 'INT8',
        family: 'ideogram',
        detail: '8.8 GB；Ideogram 4.6 专用，需先接受模型许可证。',
        requiresHfLicense: true,
      ),
    ],
  ),
  ModelDownloadSection(
    group: '公共模型',
    title: 'VAE',
    pathLabel: 'model\\vae\\',
    subdir: 'vae',
    items: [
      ModelDownloadItem(
        label: '视频 VAE',
        repo: 'Comfy-Org/MiniMax-H3',
        fileName: 'minimax_h3_video_vae_int8_convrot.safetensors',
        subdir: 'vae',
        tier: '通用',
      ),
      ModelDownloadItem(
        label: '音频 VAE',
        repo: 'Comfy-Org/MiniMax-H3',
        fileName: 'minimax_h3_audio_vae_fp32.safetensors',
        subdir: 'vae',
        tier: '通用',
      ),
      ModelDownloadItem(
        label: '图片 VAE · 推荐（2D）',
        repo: 'ostris/ostris_h3_image_vae',
        fileName: 'ostris_h3_image_vae_fp16.safetensors',
        subdir: 'vae',
        tier: '通用',
      ),
      ModelDownloadItem(
        label: '图片 VAE · 官方备用（2D）',
        repo: 'Comfy-Org/MiniMax-H3-Image',
        fileName: 'minimax_h3_image_vae_fp16.safetensors',
        subdir: 'vae',
        tier: '通用',
      ),
      ModelDownloadItem(
        label: 'Flux.2 VAE · Ideogram 4.6',
        repo: 'ideogram-ai/Ideogram-4.6-dev-Comfy',
        fileName: 'flux2-vae.safetensors',
        subdir: 'vae',
        tier: '通用',
        family: 'ideogram',
        detail: '321 MB；Ideogram 4.6 专用。',
      ),
    ],
  ),
  ModelDownloadSection(
    group: '主模型',
    title: '首尾帧 / 长视频（FL2VA）',
    pathLabel: 'model\\diffusion_models\\',
    subdir: 'diffusion_models',
    items: [
      ModelDownloadItem(
        label: 'INT8',
        repo: 'Comfy-Org/MiniMax-H3',
        fileName: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
        subdir: 'diffusion_models',
        tier: 'INT8',
        detail: '21 GB。',
      ),
      ModelDownloadItem(
        label: 'INT4/W4A8',
        repo: 'sfumato-ai/MiniMax-H3-INT4',
        fileName: 'minimax-h3-fl2va-int4.safetensors',
        subdir: 'diffusion_models',
        tier: 'INT4/W4A8',
        detail: '11.78 GB。',
      ),
      ModelDownloadItem(
        label: 'NVFP4 · 仅 Blackwell',
        repo: 'sfumato-ai/MiniMax-H3-NVFP4',
        fileName: 'minimax-h3-fl2va-nvfp4.safetensors',
        subdir: 'diffusion_models',
        tier: 'NVFP4',
        detail: '12.83 GB。',
      ),
    ],
  ),
  ModelDownloadSection(
    group: '主模型',
    title: '参考图 / 重绘（Ref2VA）',
    pathLabel: 'model\\diffusion_models\\',
    subdir: 'diffusion_models',
    items: [
      ModelDownloadItem(
        label: 'INT8 · 官方基础版',
        repo: 'Comfy-Org/MiniMax-H3',
        fileName: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
        subdir: 'diffusion_models',
        tier: 'INT8',
        detail: '21 GB。',
      ),
      ModelDownloadItem(
        label: 'INT8 · Singularity 社区版（二选一）',
        repo: 'WarmBloodAban/Minimax-h3_Singularity',
        fileName: 'Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors',
        subdir: 'diffusion_models',
        tier: 'INT8',
        detail: '21 GB；旧安装说明沿用这个版本。',
      ),
      ModelDownloadItem(
        label: 'INT4/W4A8',
        repo: 'sfumato-ai/MiniMax-H3-INT4',
        fileName: 'minimax-h3-ref2va-int4.safetensors',
        subdir: 'diffusion_models',
        tier: 'INT4/W4A8',
        detail: '11.77 GB。',
      ),
      ModelDownloadItem(
        label: 'NVFP4 · 仅 Blackwell',
        repo: 'sfumato-ai/MiniMax-H3-NVFP4',
        fileName: 'minimax-h3-ref2va-nvfp4.safetensors',
        subdir: 'diffusion_models',
        tier: 'NVFP4',
        detail: '12.83 GB。',
      ),
    ],
  ),
  ModelDownloadSection(
    group: '主模型',
    title: '文生图 / 图生图（H3-Image）',
    pathLabel: 'model\\diffusion_models\\',
    subdir: 'diffusion_models',
    items: [
      ModelDownloadItem(
        label: 'INT8 · Comfy-Org',
        repo: 'Comfy-Org/MiniMax-H3-Image',
        fileName: 'minimax_h3_image_pruned_int8_convrot.safetensors',
        subdir: 'diffusion_models',
        tier: 'INT8',
        detail: '21 GB；Tela 支持的 Comfy-Org 版本。',
      ),
      ModelDownloadItem(
        label: 'INT4/W4A8 · Sfumato',
        repo: 'sfumato-ai/MiniMax-H3-INT4',
        fileName: 'minimax-h3-image-int4.safetensors',
        subdir: 'diffusion_models',
        tier: 'INT4/W4A8',
        detail: '11.78 GB；Tela 校准版。',
      ),
      ModelDownloadItem(
        label: 'NVFP4 · Sfumato · 仅 Blackwell',
        repo: 'sfumato-ai/MiniMax-H3-NVFP4',
        fileName: 'minimax-h3-image-nvfp4.safetensors',
        subdir: 'diffusion_models',
        tier: 'NVFP4',
        detail: '12.83 GB；Tela 校准版。',
      ),
    ],
  ),
  ModelDownloadSection(
    group: '主模型',
    title: '文生图 / 图生图（Ideogram 4.6）',
    pathLabel: 'model\\diffusion_models\\',
    subdir: 'diffusion_models',
    items: [
      ModelDownloadItem(
        label: 'INT8 ConvRot · 推荐',
        repo: 'ideogram-ai/Ideogram-4.6-dev-Comfy',
        fileName: 'ideogram_4.6_int8_convrot.safetensors',
        subdir: 'diffusion_models',
        tier: 'INT8',
        family: 'ideogram',
        detail: '9.0 GB；需先接受模型许可证。',
        requiresHfLicense: true,
      ),
      ModelDownloadItem(
        label: 'BF16 · 80GB 显存',
        repo: 'ideogram-ai/Ideogram-4.6-dev-Comfy',
        fileName: 'ideogram_4.6_bf16.safetensors',
        subdir: 'diffusion_models',
        tier: 'BF16',
        family: 'ideogram',
        detail: '18 GB；大显存可选。',
        requiresHfLicense: true,
      ),
    ],
  ),
  ModelDownloadSection(
    group: '主模型',
    title: '人物替换 / 场景替换（Viggle Remake）',
    pathLabel: 'model\\diffusion_models\\',
    subdir: 'diffusion_models',
    items: [
      ModelDownloadItem(
        label: '人物替换 · INT8（推荐）',
        repo: 'Viggle/Viggle-Remake',
        fileName: 'viggle_remake_swap_pruned_int8_convrot.safetensors',
        subdir: 'diffusion_models',
        tier: 'INT8',
      ),
      ModelDownloadItem(
        label: '场景替换 · INT8（推荐）',
        repo: 'Viggle/Viggle-Remake',
        fileName: 'viggle_remake_edit_pruned_int8_convrot.safetensors',
        subdir: 'diffusion_models',
        tier: 'INT8',
      ),
      ModelDownloadItem(
        label: '人物替换 · INT4/W4A8',
        repo: 'sfumato-ai/Viggle-Remake-INT4',
        fileName: 'viggle-remake-swap-int4.safetensors',
        subdir: 'diffusion_models',
        tier: 'INT4/W4A8',
      ),
      ModelDownloadItem(
        label: '场景替换 · INT4/W4A8',
        repo: 'sfumato-ai/Viggle-Remake-INT4',
        fileName: 'viggle-remake-edit-int4.safetensors',
        subdir: 'diffusion_models',
        tier: 'INT4/W4A8',
      ),
      ModelDownloadItem(
        label: '人物替换 · NVFP4 · 仅 Blackwell',
        repo: 'sfumato-ai/Viggle-Remake-NVFP4',
        fileName: 'viggle-remake-swap-nvfp4.safetensors',
        subdir: 'diffusion_models',
        tier: 'NVFP4',
      ),
      ModelDownloadItem(
        label: '场景替换 · NVFP4 · 仅 Blackwell',
        repo: 'sfumato-ai/Viggle-Remake-NVFP4',
        fileName: 'viggle-remake-edit-nvfp4.safetensors',
        subdir: 'diffusion_models',
        tier: 'NVFP4',
      ),
    ],
  ),
  ModelDownloadSection(
    group: '超分',
    title: 'RelayVSR 2x（可选）',
    pathLabel: 'model\\upscale_models\\ + model\\vae\\',
    subdir: 'upscale_models',
    items: [
      ModelDownloadItem(
        label: '超分模型',
        repo: 'Comfy-Org/RelayVSR',
        fileName: 'relayvsr_x2_lightx2v_int8_convrot.safetensors',
        subdir: 'upscale_models',
        tier: '通用',
        detail: '放 model\\upscale_models\\。',
      ),
      ModelDownloadItem(
        label: '超分 VAE',
        repo: 'Comfy-Org/RelayVSR',
        fileName: 'relayvsr_flash_vae_x2_fp32.safetensors',
        subdir: 'vae',
        tier: '通用',
        detail: '放 model\\vae\\；必须与 2x 模型匹配。',
      ),
    ],
  ),
  ModelDownloadSection(
    group: '可选组件',
    title: 'LoRA 与 DWD 适配器',
    pathLabel: 'model\\loras\\',
    subdir: 'loras',
    items: [
      ModelDownloadItem(
        label: '首尾帧 6 步 LoRA',
        repo: 'Comfy-Org/MiniMax-H3',
        fileName: 'pika_h3_flex_fl2va_v1_bf16.safetensors',
        subdir: 'loras',
        tier: '通用',
      ),
      ModelDownloadItem(
        label: '参考图 6 步 LoRA',
        repo: 'Comfy-Org/MiniMax-H3',
        fileName: 'pika_h3_flex_ref2va_v1_bf16.safetensors',
        subdir: 'loras',
        tier: '通用',
      ),
      ModelDownloadItem(
        label: 'Pi-H3 1.5 DWD 适配器（4 步）',
        repo: 'Lakonik/pi-H3',
        fileName: 'pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors',
        subdir: 'loras',
        tier: '通用',
      ),
      ModelDownloadItem(
        label: 'Pi-H3 1.5 DWD 适配器（2 步）',
        repo: 'Lakonik/pi-H3',
        fileName: 'pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors',
        subdir: 'loras',
        tier: '通用',
      ),
    ],
  ),
];

List<ModelDownloadItem> get allModelDownloadItems => [
  for (final section in modelDownloadSections) ...section.items,
];

const List<String> _modelGroupOrder = ['公共模型', '主模型', '超分', '可选组件'];

Future<void> defaultOpenModelUrl(String url) async {
  if (Platform.isWindows) {
    await Process.start(
      'cmd',
      ['/c', 'start', '', url],
      mode: ProcessStartMode.detached,
      runInShell: false,
    );
  } else if (Platform.isMacOS) {
    await Process.start('open', [url], mode: ProcessStartMode.detached);
  } else {
    await Process.start('xdg-open', [url], mode: ProcessStartMode.detached);
  }
}

/// Compact header button placed immediately to the left of the AI guide button.
class ModelDownloadGuideButton extends StatelessWidget {
  const ModelDownloadGuideButton({
    super.key,
    required this.modelDir,
    this.onOpenUrl,
  });

  final String modelDir;
  final Future<void> Function(String url)? onOpenUrl;

  Future<void> _open(BuildContext context) async {
    await showFloatingDialog<void>(
      context: context,
      child: ModelDownloadGuideDialog(
        modelDir: modelDir,
        onOpenUrl: onOpenUrl,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      key: const Key('model-guide-button'),
      message: tr('查看模型国内 / 国外下载地址与存放子目录'),
      child: TonalButton(
        key: const Key('model-guide-open'),
        glyph: TelaGlyphs.download,
        label: tr('模型下载'),
        onPressed: () => unawaited(_open(context)),
      ),
    );
  }
}

class ModelDownloadGuideDialog extends StatelessWidget {
  const ModelDownloadGuideDialog({
    super.key,
    required this.modelDir,
    this.onOpenUrl,
  });

  final String modelDir;
  final Future<void> Function(String url)? onOpenUrl;

  Future<void> _download(
    BuildContext context,
    String label,
    String url,
  ) async {
    await Clipboard.setData(ClipboardData(text: url));
    try {
      final opener = onOpenUrl ?? defaultOpenModelUrl;
      await opener(url);
    } catch (_) {
      // The URL was already copied to the clipboard, so the user can paste it.
    }
    if (!context.mounted) return;
    BannerHost.maybeOf(context)?.show(
      tr('已复制{label}链接并尝试在浏览器打开（若未自动打开，直接粘贴链接即可）', {
        'label': label,
      }),
      level: BannerLevel.success,
    );
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return LayoutBuilder(
      builder: (context, constraints) {
        final width = math.min(1080.0, math.max(320.0, constraints.maxWidth - 48));
        final maxHeight = math.min(
          920.0,
          math.max(320.0, constraints.maxHeight - 48),
        );
        return Padding(
          padding: MediaQuery.viewInsetsOf(context),
          child: Center(
            child: SizedBox(
              width: width,
              child: ConstrainedBox(
                constraints: BoxConstraints(maxHeight: maxHeight),
                child: Surface(
                  key: const Key('model-guide-dialog'),
                  color: colors.surfaceContainerLow,
                  shape: AppShape.all(14),
                  clipBehavior: Clip.antiAlias,
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Padding(
                        padding: const EdgeInsets.fromLTRB(22, 14, 18, 12),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(
                                tr('模型下载'),
                                style: AppTextStyle.title3
                                    .of(context, emphasized: true)
                                    .copyWith(color: colors.onSurface),
                              ),
                            ),
                            OutlinedButton(
                              key: const Key('model-guide-close'),
                              onPressed: () => Navigator.of(context).pop(),
                              child: Text(tr('关闭')),
                            ),
                          ],
                        ),
                      ),
                      const Divider(height: 1),
                      Flexible(
                        child: SingleChildScrollView(
                          padding: const EdgeInsets.fromLTRB(22, 16, 22, 22),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              _buildIntro(context),
                              const SizedBox(height: 20),
                              _buildTierSection(context),
                              const SizedBox(height: 20),
                              _buildRulesSection(context),
                              const SizedBox(height: 20),
                              _buildWarningSection(context),
                              for (final group in _modelGroupOrder) ...[
                                const SizedBox(height: 22),
                                Text(
                                  tr(group),
                                  style: AppTextStyle.title3
                                      .of(context, emphasized: true)
                                      .copyWith(color: colors.onSurface),
                                ),
                                for (final section
                                    in modelDownloadSections.where(
                                      (s) => s.group == group,
                                    )) ...[
                                  const SizedBox(height: 14),
                                  _buildSectionTable(context, section),
                                ],
                              ],
                            ],
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }

  Widget _buildIntro(BuildContext context) {
    final colors = context.colorScheme;
    final normalizedModelDir = p.normalize(modelDir);
    return Surface(
      color: colors.surfaceContainerHigh,
      shape: AppShape.all(10),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              tr('模型文件不随插件分发。每个文件都有国内（hf-mirror）和国外（Hugging Face）两个下载链接；文件名不要改。下载后放到「安装目录\\model」对应子目录，也可以在模型配置里选择任意路径。'),
              style: AppTextStyle.footnote
                  .of(context)
                  .copyWith(color: colors.onSurface, height: 1.6),
            ),
            const SizedBox(height: 8),
            SelectableText(
              tr('当前默认模型目录：{path}', {'path': normalizedModelDir}),
              style: AppTextStyle.caption1
                  .of(context)
                  .copyWith(color: colors.onSurfaceVariant),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildTierSection(BuildContext context) {
    final colors = context.colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(tr('先选显存档位（H3 / H3-Image）'), style: telaCardTitleStyle(context)),
        const SizedBox(height: 8),
        _GuideTable(
          flexes: const [4, 3, 6],
          rows: [
            [tr('显存 / 硬件'), tr('推荐档位'), tr('说明')],
            ['RTX 30 / 40 / 50，24GB 左右', 'INT8', tr('画质优先')],
            [tr('16GB 或更低'), 'INT4/W4A8', tr('省显存优先')],
            ['RTX 50 系 / RTX PRO 6000 / GB10', 'NVFP4', tr('仅 Blackwell；必须用本页的 Sfumato Tela 校准版')],
          ],
        ),
        const SizedBox(height: 8),
        Text(
          tr('Ideogram 4.6 不用这张档位表：它固定使用 INT8 ConvRot（推荐）或 BF16，见下方。'),
          style: AppTextStyle.footnote
              .of(context)
              .copyWith(color: colors.onSurface, height: 1.5),
        ),
      ],
    );
  }

  Widget _buildRulesSection(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(tr('配套规则'), style: telaCardTitleStyle(context)),
        const SizedBox(height: 8),
        _GuideTable(
          flexes: const [4, 10],
          rows: [
            [tr('模型族'), tr('固定配套')],
            [
              'H3 / H3-Image',
              tr('主模型 + 同档 32B 文本编码器（INT8 / INT4 / NVFP4-AWQ）+ 对应功能的 VAE（视频 / 音频 / 图片）；LoRA 可选。'),
            ],
            [
              tr('Viggle（人物替换 / 场景替换）'),
              tr('Viggle 主模型 + 32B 文本编码器 + 视频 VAE + 音频 VAE。'),
            ],
            [
              'Ideogram 4.6',
              tr('ideogram_4.6_int8_convrot + qwen3vl_8b_int8_convrot + flux2-vae；不能与 H3 文件混用。'),
            ],
          ],
        ),
      ],
    );
  }

  Widget _buildWarningSection(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(tr('⚠ 配置提醒'), style: telaCardTitleStyle(context)),
        const SizedBox(height: 8),
        _GuideTable(
          flexes: const [3, 11],
          rows: [
            [tr('事项'), tr('说明')],
            [
              'H3-Image',
              tr('不要用普通 ComfyUI / Comfy-Org NVFP4 生图主模型；使用本页列出的 Comfy-Org INT8 convrot、Sfumato INT4/W4A8 或 Sfumato NVFP4（仅 Blackwell）。Comfy-Org 的 NVFP4-AWQ 文本编码器可以用。'),
            ],
            [
              'Ideogram 4.6',
              tr('先在 Hugging Face 接受许可证；主模型、Qwen3-VL 8B、Flux.2 VAE 必须配套，不能换成 H3 文件。'),
            ],
            [
              tr('重绘'),
              tr('使用 Ref2VA + 图片 VAE，不要选成 H3-Image 或 Ideogram。'),
            ],
          ],
        ),
      ],
    );
  }

  Widget _buildSectionTable(
    BuildContext context,
    ModelDownloadSection section,
  ) {
    final colors = context.colorScheme;
    final borderColor = colors.outlineVariant.withValues(alpha: 0.65);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                tr(section.title),
                style: AppTextStyle.body
                    .of(context, emphasized: true)
                    .copyWith(color: colors.onSurface),
              ),
            ),
            const SizedBox(width: 12),
            Text(
              section.pathLabel,
              textAlign: TextAlign.right,
              style: AppTextStyle.caption1
                  .of(context)
                  .copyWith(color: colors.onSurfaceVariant),
            ),
          ],
        ),
        const SizedBox(height: 6),
        Container(
          decoration: BoxDecoration(
            border: Border.all(color: borderColor),
            borderRadius: BorderRadius.circular(8),
          ),
          clipBehavior: Clip.antiAlias,
          child: Table(
            columnWidths: const {
              0: FlexColumnWidth(28),
              1: FlexColumnWidth(52),
              2: FlexColumnWidth(20),
            },
            border: TableBorder.symmetric(
              inside: BorderSide(color: borderColor, width: 1),
            ),
            defaultVerticalAlignment: TableCellVerticalAlignment.middle,
            children: [
              TableRow(
                decoration: BoxDecoration(color: colors.surfaceContainerHigh),
                children: [
                  _headerCell(context, tr('版本 / 来源')),
                  _headerCell(context, tr('文件')),
                  _headerCell(context, tr('下载')),
                ],
              ),
              for (final item in section.items)
                TableRow(
                  key: ValueKey('row-${item.fileName}'),
                  children: [
                    Container(
                      key: Key('model-item-${item.fileName}'),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 9,
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            tr(item.label),
                            style: AppTextStyle.footnote
                                .of(context, emphasized: true)
                                .copyWith(color: colors.onSurface, height: 1.4),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            item.repo,
                            style: AppTextStyle.caption1
                                .of(context)
                                .copyWith(color: colors.onSurfaceVariant, height: 1.35),
                          ),
                        ],
                      ),
                    ),
                    Padding(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 9,
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          SelectableText(
                            item.fileName,
                            style: AppTextStyle.footnote
                                .of(context)
                                .copyWith(color: colors.onSurface, height: 1.4),
                          ),
                          if (item.detail.isNotEmpty) ...[
                            const SizedBox(height: 3),
                            Text(
                              tr(item.detail),
                              style: AppTextStyle.caption1
                                  .of(context)
                                  .copyWith(color: colors.onSurfaceVariant, height: 1.35),
                            ),
                          ],
                        ],
                      ),
                    ),
                    Padding(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 9,
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          _InlineLink(
                            key: Key('dl-mirror-${item.fileName}'),
                            label: tr('国内'),
                            onTap: () => unawaited(
                              _download(
                                context,
                                tr('国内（hf-mirror）'),
                                item.mirrorUrl,
                              ),
                            ),
                          ),
                          Text(
                            ' · ',
                            style: AppTextStyle.footnote
                                .of(context)
                                .copyWith(color: colors.onSurfaceVariant),
                          ),
                          _InlineLink(
                            key: Key('dl-hf-${item.fileName}'),
                            label: tr('国外'),
                            onTap: () => unawaited(
                              _download(
                                context,
                                'Hugging Face',
                                item.huggingFaceUrl,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _headerCell(BuildContext context, String text) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
      child: Text(
        text,
        style: AppTextStyle.caption1
            .of(context, emphasized: true)
            .copyWith(color: context.colorScheme.onSurface),
      ),
    );
  }
}

class _GuideTable extends StatelessWidget {
  const _GuideTable({required this.flexes, required this.rows});

  final List<double> flexes;
  final List<List<String>> rows;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final borderColor = colors.outlineVariant.withValues(alpha: 0.65);
    return Container(
      decoration: BoxDecoration(
        border: Border.all(color: borderColor),
        borderRadius: BorderRadius.circular(8),
      ),
      clipBehavior: Clip.antiAlias,
      child: Table(
        columnWidths: {
          for (var i = 0; i < flexes.length; i++) i: FlexColumnWidth(flexes[i]),
        },
        border: TableBorder.symmetric(
          inside: BorderSide(color: borderColor, width: 1),
        ),
        defaultVerticalAlignment: TableCellVerticalAlignment.top,
        children: [
          for (var r = 0; r < rows.length; r++)
            TableRow(
              decoration: r == 0
                  ? BoxDecoration(color: colors.surfaceContainerHigh)
                  : null,
              children: [
                for (final cell in rows[r])
                  Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 9,
                    ),
                    child: Text(
                      cell,
                      style: r == 0
                          ? AppTextStyle.footnote
                              .of(context, emphasized: true)
                              .copyWith(color: colors.onSurface, height: 1.45)
                          : AppTextStyle.footnote
                              .of(context)
                              .copyWith(color: colors.onSurface, height: 1.45),
                    ),
                  ),
              ],
            ),
        ],
      ),
    );
  }
}

class _InlineLink extends StatelessWidget {
  const _InlineLink({super.key, required this.label, required this.onTap});

  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return MouseRegion(
      cursor: SystemMouseCursors.click,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 4),
          child: Text(
            label,
            style: AppTextStyle.footnote
                .of(context, emphasized: true)
                .copyWith(
                  color: colors.primary,
                  decoration: TextDecoration.underline,
                  decorationColor: colors.primary.withValues(alpha: 0.55),
                ),
          ),
        ),
      ),
    );
  }
}
