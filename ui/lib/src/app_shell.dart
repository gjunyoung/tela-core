import 'dart:async';
import 'dart:math' as math;
import 'dart:ui' show AppExitResponse, PathMetric;

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:prism_ui/icons/icons.dart';
import 'package:prism_ui/prism_ui.dart';

import 'app_runtime.dart';
import 'app_theme.dart';
import 'core_api.dart';
import 'core_connection.dart';
import 'core_controller.dart';
import 'engine_toggle.dart';
import 'form_validation.dart';
import 'gpu_telemetry.dart';
import 'path_picker.dart';
import 'profile_startup_args.dart';
import 'tela_glyphs.dart';
import 'tela_ai_guide.dart';
import 'tela_typography.dart';
import 'telemetry_panel.dart';

import 'tela_localizations.dart';

const _pagePadding = EdgeInsets.fromLTRB(24, 24, 24, 24);
const _sectionGap = 16.0;
const _formControlHeight = 54.0;

Map<String, String> get _capabilityNames => {
  'image.generate': tr('生成图片'),
  'image.edit': tr('编辑图片'),
  'video.text': tr('文生视频'),
  'video.keyframe': tr('图生视频'),
  'video.reference': tr('参考生视频'),
  'video.remake': tr('视频编辑'),
  'video.remix': tr('源视频编辑'),
  'video.upscale': tr('视频高清化'),
  'render': tr('通用渲染（CLI）'),
};

const _overviewFeatureUses = <String>[
  'image.generate',
  'image.edit',
  'video.text',
  'video.keyframe',
  'video.reference',
  'video.remake',
  'video.remix',
  'video.upscale',
];

const _samplerOptions = [
  'lcm',
  'euler',
  'piflow',
  'res_multistep',
  'res_2s',
  'er_sde',
  'euler_ancestral',
  'dpmpp_2m',
  'dpmpp_2m_sde',
  'dpmpp_3m_sde',
];

String _defaultValue(String? value, String fallback) {
  final trimmed = value?.trim() ?? '';
  return trimmed.isEmpty ? fallback : trimmed;
}

bool _isDwdAdapterName(String name) {
  final lower = name.toLowerCase();
  return lower.contains('dwd_adapter') || lower.contains('dwd-adapter');
}

String? _remakeModeFromCheckpointName(String value) {
  final name = _fileDisplayName(value).toLowerCase();
  if (name.contains('edit') && !name.contains('swap')) return 'edit';
  if (name.contains('swap') && !name.contains('edit')) return 'swap';
  return null;
}

({String? value, List<String> rest}) _takeStartupOption(
  List<String> tokens,
  String flag,
) {
  String? value;
  final rest = <String>[];
  for (var index = 0; index < tokens.length; index++) {
    final token = tokens[index];
    if (token == flag) {
      if (index + 1 < tokens.length && !tokens[index + 1].startsWith('--')) {
        value = tokens[++index];
      }
      continue;
    }
    if (token.startsWith('$flag=')) {
      value = token.substring(flag.length + 1);
      continue;
    }
    rest.add(token);
  }
  return (value: value, rest: rest);
}

List<String> _removeStartupOptions(
  List<String> tokens,
  Iterable<String> flags,
) {
  var rest = List<String>.from(tokens, growable: false);
  for (final flag in flags) {
    rest = _takeStartupOption(rest, flag).rest;
  }
  return rest;
}

({String value, String? scale}) _takeUpscaleScale(String spec) {
  final match = RegExp(r':x([124])(?=$|:)').firstMatch(spec);
  if (match == null) return (value: spec, scale: null);
  return (
    value: '${spec.substring(0, match.start)}${spec.substring(match.end)}',
    scale: match.group(1),
  );
}

String? _upscaleScaleFromName(String value) {
  final name = _fileDisplayName(value).toLowerCase();
  final match = RegExp(
    r'(?:^|[^a-z0-9])x([124])(?=$|[^a-z0-9])|(?:^|[^a-z0-9])([124])x(?=$|[^a-z0-9])',
  ).firstMatch(name);
  return match?.group(1) ?? match?.group(2);
}

({String model, String split, String scale})? _parseH3LatentUpscalerSpec(
  String spec,
) {
  final match = RegExp(r'^(.+):(\d+\s*\+\s*\d+):x([0-9]+(?:\.[0-9]+)?)$')
      .firstMatch(spec.trim());
  if (match == null) return null;
  return (
    model: match.group(1)!,
    split: match.group(2)!.replaceAll(RegExp(r'\s+'), ''),
    scale: match.group(3)!,
  );
}

({int first, int second})? _parseLatentSplit(String value) {
  final match = RegExp(r'^\s*(\d+)\s*\+\s*(\d+)\s*$').firstMatch(value);
  if (match == null) return null;
  final first = int.tryParse(match.group(1)!);
  final second = int.tryParse(match.group(2)!);
  if (first == null || second == null || first <= 0 || second <= 0) {
    return null;
  }
  return (first: first, second: second);
}

const _dwdVideoUses = {'video.text', 'video.keyframe'};
const _h3LatentVideoUses = {'video.text', 'video.keyframe', 'video.reference'};

Map<String, String> get _taskCommandNames => {
  'render': tr('渲染'),
  'refmod': tr('参考修改'),
  'pull': tr('下载模型'),
  'quantize': tr('量化'),
  'doctor': tr('环境检查'),
};

class TelaCoreApp extends StatefulWidget {
  const TelaCoreApp({super.key, this.controller, this.runtime});

  final CoreController? controller;
  final AppRuntime? runtime;

  @override
  State<TelaCoreApp> createState() => _TelaCoreAppState();
}

class _TelaCoreAppState extends State<TelaCoreApp> with WidgetsBindingObserver {
  late final CoreController _controller;
  late final bool _ownsController;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    if (widget.runtime case final runtime?) {
      _controller = runtime.controller;
      _ownsController = false;
      unawaited(runtime.start());
    } else if (widget.controller case final controller?) {
      _controller = controller;
      _ownsController = false;
      _controller.refresh();
    } else {
      final connection = CoreConnection.load();
      _controller = CoreController(
        api: CoreApiClient(
          baseUrl: connection.baseUrl,
          token: connection.token,
        ),
        configPath: connection.configPath,
        connectionSource: connection.source,
      );
      _ownsController = true;
      _controller.refresh();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    if (_ownsController) _controller.dispose();
    super.dispose();
  }

  @override
  Future<AppExitResponse> didRequestAppExit() async {
    final runtime = widget.runtime;
    if (runtime != null) {
      try {
        await runtime.stop();
      } catch (_) {
        // Exit still proceeds; the process manager falls back to killing Core.
      }
    }
    return AppExitResponse.exit;
  }

  @override
  Widget build(BuildContext context) {
    return buildTelaApp(
      home: CoreShell(controller: _controller, runtime: widget.runtime),
    );
  }
}

class CoreShell extends StatefulWidget {
  const CoreShell({super.key, required this.controller, this.runtime});

  final CoreController controller;
  final AppRuntime? runtime;

  @override
  State<CoreShell> createState() => _CoreShellState();
}

class _CoreShellState extends State<CoreShell> {
  List<SidebarDestination> get _destinations => [
    SidebarDestination(glyph: TelaGlyphs.dashboard, label: tr('仪表盘')),
    SidebarDestination(glyph: TelaGlyphs.profiles, label: tr('模型配置')),
    SidebarDestination(glyph: TelaGlyphs.tasks, label: tr('任务')),
    SidebarDestination(glyph: TelaGlyphs.logs, label: tr('日志')),
    SidebarDestination(glyph: TelaGlyphs.settings, label: tr('设置')),
  ];

  int _selected = 0;
  bool _expanded = true;
  late final PageController _pageController;

  @override
  void initState() {
    super.initState();
    _pageController = PageController();
  }

  @override
  void dispose() {
    _pageController.dispose();
    super.dispose();
  }

  void _selectPage(int index) {
    if (index < 0 || index >= _destinations.length || index == _selected) {
      return;
    }
    setState(() => _selected = index);
    final controller = _pageController;
    if (!controller.hasClients) return;
    controller.animateToPage(
      index,
      duration: context.motionDuration(const Duration(milliseconds: 300)),
      curve: Easing.standard,
    );
  }

  void _refresh() {
    final controller = widget.controller;
    if (controller.loading || controller.actionInProgress) return;
    unawaited(controller.refresh());
  }

  @override
  Widget build(BuildContext context) {
    final _ = TelaStrings.of(context);
    return ListenableBuilder(
      listenable: widget.controller,
      builder: (context, _) {
        final pages = <Widget>[
          _DashboardPage(
            controller: widget.controller,
            active: _selected == 0,
            onOpenProfiles: () => _selectPage(1),
            onOpenTasks: () => _selectPage(2),
          ),
          _ProfilesPage(controller: widget.controller, runtime: widget.runtime),
          _TasksPage(controller: widget.controller),
          _LogsPage(controller: widget.controller),
          _SettingsPage(controller: widget.controller, runtime: widget.runtime),
        ];
        final colors = context.colorScheme;
        return CallbackShortcuts(
          bindings: {
            const SingleActivator(
              LogicalKeyboardKey.digit1,
              control: true,
            ): () =>
                _selectPage(0),
            const SingleActivator(
              LogicalKeyboardKey.digit2,
              control: true,
            ): () =>
                _selectPage(1),
            const SingleActivator(
              LogicalKeyboardKey.digit3,
              control: true,
            ): () =>
                _selectPage(2),
            const SingleActivator(
              LogicalKeyboardKey.digit4,
              control: true,
            ): () =>
                _selectPage(3),
            const SingleActivator(
              LogicalKeyboardKey.digit5,
              control: true,
            ): () =>
                _selectPage(4),
            const SingleActivator(LogicalKeyboardKey.f5): _refresh,
          },
          child: Focus(
            autofocus: true,
            child: Surface(
              color: Theme.of(context).scaffoldBackgroundColor,
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  DecoratedBox(
                    decoration: BoxDecoration(
                      color: colors.chromeSurface,
                      border: Border(right: Divider.createBorderSide(context)),
                    ),
                    child: NavigationSidebar(
                      destinations: _destinations,
                      selectedIndex: _selected,
                      expanded: _expanded,
                      onSelected: (index) {
                        _selectPage(index);
                      },
                      onToggle: () => setState(() => _expanded = !_expanded),
                    ),
                  ),
                  Expanded(
                    child: PageView(
                      controller: _pageController,
                      physics: const NeverScrollableScrollPhysics(),
                      children: pages,
                    ),
                  ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}

class _ProfilesPage extends StatefulWidget {
  const _ProfilesPage({required this.controller, this.runtime});

  final CoreController controller;
  final AppRuntime? runtime;

  @override
  State<_ProfilesPage> createState() => _ProfilesPageState();
}

class _ProfilesPageState extends State<_ProfilesPage> {
  CoreController get controller => widget.controller;
  String? _selectedUseId;

  Future<void> _openEditor({CoreProfile? profile, String? use}) async {
    await controller.refreshModelAssets();
    if (!mounted) return;
    await showFloatingDialog<void>(
      context: context,
      child: _ProfileEditorSheet(
        controller: controller,
        profile: profile,
        initialUse: use,
      ),
    );
  }

  Future<void> _editModelDirectory() async {
    if (controller.actionInProgress) return;
    final initial =
        (_nested(controller.config?.config, ['tela', 'modelsDir']) ?? '')
            .toString();
    final restart = widget.runtime?.canRestart == true;
    final next = await showFloatingDialog<String>(
      context: context,
      child: _ModelDirectoryDialog(
        initialPath: initial,
        restartAfterSave: restart,
      ),
    );
    if (next == null || !mounted) return;
    final value = next.trim();
    if (value == initial.trim()) return;
    final saved = await controller.saveConfig({
      'tela': {'modelsDir': value},
    });
    if (!mounted || !saved) return;
    if (restart) {
      await widget.runtime!.restart();
      if (!mounted) return;
      _showAppBanner(context, tr('模型目录已更新'));
    } else {
      _showAppBanner(context, tr('模型目录已保存，重启服务后生效'));
    }
  }

  CoreProfile? _profileById(String id) {
    for (final profile
        in controller.profiles?.profiles ?? const <CoreProfile>[]) {
      if (profile.id == id) return profile;
    }
    return null;
  }

  Future<void> _addLora(CoreProfile profile) async {
    if (controller.actionInProgress) return;
    await controller.refreshModelAssets();
    if (!mounted) return;
    final current = _profileById(profile.id);
    if (current == null) return;
    final loras = (controller.modelAssets?.loras ?? const <CoreModelAsset>[])
        .where((asset) => !_isDwdAdapterName(asset.name))
        .toList(growable: false);
    final entry = await showFloatingDialog<CoreLoraEntry>(
      context: context,
      child: _AddLoraDialog(profileName: current.name, loras: loras),
    );
    if (entry == null || !mounted) return;
    final latest = _profileById(profile.id);
    if (latest == null) return;
    final saved = await controller.setProfileLoras(latest.id, [
      ...latest.loras,
      entry,
    ]);
    if (!mounted || !saved) return;
    _showAppBanner(context, tr('LoRA 已添加'));
  }

  Future<void> _removeLora(CoreProfile profile, int index) async {
    if (controller.actionInProgress) return;
    final current = _profileById(profile.id);
    if (current == null || index < 0 || index >= current.loras.length) return;
    final lora = current.loras[index];
    final confirmed = await showFloatingDialog<bool>(
      context: context,
      child: AlertDialog(
        title: tr('移除 LoRA'),
        destructive: true,
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: Text(tr('取消')),
          ),
          TextButton(
            key: const Key('remove-lora-confirm'),
            onPressed: () => Navigator.of(context).pop(true),
            child: Text(tr('移除')),
          ),
        ],
        child: Text(
          tr('将从“{name}”中移除 {file}。', {
            'name': current.name,
            'file': _fileDisplayName(lora.file),
          }),
        ),
      ),
    );
    if (confirmed != true || !mounted) return;
    final latest = _profileById(profile.id);
    if (latest == null || index >= latest.loras.length) return;
    final next = [...latest.loras]..removeAt(index);
    final saved = await controller.setProfileLoras(latest.id, next);
    if (!mounted || !saved) return;
    _showAppBanner(context, tr('LoRA 已移除'));
  }

  @override
  Widget build(BuildContext context) {
    final capabilities = controller.capabilities
        .where((capability) => capability.id != 'render')
        .toList(growable: false);
    final profiles = controller.profiles?.profiles ?? const <CoreProfile>[];
    final defaults = controller.profiles?.defaults ?? const <String, String>{};
    final managed =
        _nested(controller.config?.config, ['tela', 'mode']) == 'managed';
    final busy = controller.actionInProgress;
    return SafeArea(
      left: false,
      child: Padding(
        padding: _pagePadding,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _PageHeader(
              title: tr('模型配置'),
              trailing: Wrap(
                spacing: 8,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  OutlinedButton(
                    onPressed: managed && !busy ? _editModelDirectory : null,
                    child: Text(tr('修改模型目录')),
                  ),
                  _RefreshButton(controller: controller),
                ],
              ),
            ),
            if (controller.error case final message?) ...[
              const SizedBox(height: _sectionGap),
              _ErrorBanner(message: message),
            ],
            const SizedBox(height: _sectionGap),
            Expanded(
              child: capabilities.isEmpty
                  ? SingleChildScrollView(
                      child: SizedBox(
                        width: double.infinity,
                        child: Card(
                          inert: true,
                          padding: const EdgeInsets.fromLTRB(18, 14, 18, 14),
                          child: _EmptyState(
                            message: tr('尚未读取用途列表'),
                            detail: tr('点击右上角「刷新」重试。'),
                            glyph: TelaGlyphs.profiles,
                          ),
                        ),
                      ),
                    )
                  : LayoutBuilder(
                      builder: (context, constraints) {
                        if (constraints.maxWidth >= 760) {
                          final selectedCapability = capabilities.firstWhere(
                            (capability) => capability.id == _selectedUseId,
                            orElse: () => capabilities.first,
                          );
                          return Row(
                            key: const Key('use-profiles-workspace'),
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              SizedBox(
                                width: 220,
                                height: constraints.maxHeight.isFinite
                                    ? constraints.maxHeight
                                    : null,
                                child: _UseProfilesNav(
                                  capabilities: capabilities,
                                  profiles: profiles,
                                  selectedId: selectedCapability.id,
                                  onSelected: (id) => setState(() {
                                    _selectedUseId = id;
                                  }),
                                ),
                              ),
                              const SizedBox(width: 24),
                              Expanded(
                                child: SingleChildScrollView(
                                  child: _UseProfilesCard(
                                    controller: controller,
                                    capability: selectedCapability,
                                    profiles: profiles,
                                    defaults: defaults,
                                    onEdit: (profile) =>
                                        _openEditor(profile: profile),
                                    onCreate: () =>
                                        _openEditor(use: selectedCapability.id),
                                    onAddLora: (profile) => _addLora(profile),
                                    onRemoveLora: (profile, index) =>
                                        _removeLora(profile, index),
                                  ),
                                ),
                              ),
                            ],
                          );
                        }
                        return ListView(
                          padding: EdgeInsets.zero,
                          children: [
                            for (final capability in capabilities) ...[
                              _UseProfilesCard(
                                controller: controller,
                                capability: capability,
                                profiles: profiles,
                                defaults: defaults,
                                onEdit: (profile) =>
                                    _openEditor(profile: profile),
                                onCreate: () => _openEditor(use: capability.id),
                                onAddLora: (profile) => _addLora(profile),
                                onRemoveLora: (profile, index) =>
                                    _removeLora(profile, index),
                              ),
                              const SizedBox(height: _sectionGap),
                            ],
                          ],
                        );
                      },
                    ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ModelDirectoryDialog extends StatefulWidget {
  const _ModelDirectoryDialog({
    required this.initialPath,
    required this.restartAfterSave,
  });

  final String initialPath;
  final bool restartAfterSave;

  @override
  State<_ModelDirectoryDialog> createState() => _ModelDirectoryDialogState();
}

class _ModelDirectoryDialogState extends State<_ModelDirectoryDialog> {
  late final TextEditingController _pathController;

  @override
  void initState() {
    super.initState();
    _pathController = TextEditingController(text: widget.initialPath);
  }

  @override
  void dispose() {
    _pathController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: tr('修改模型目录'),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(tr('取消')),
        ),
        FilledButton(
          onPressed: () => Navigator.of(context).pop(_pathController.text),
          child: Text(widget.restartAfterSave ? tr('保存并重启 Core') : tr('保存')),
        ),
      ],
      child: TelaPathField(
        controller: _pathController,
        label: tr('模型目录'),
        hint: '',
        kind: TelaPathPickerKind.directory,
        dialogTitle: tr('选择模型目录'),
        enabled: true,
        bottomSpacing: 0,
      ),
    );
  }
}

class _UseProfilesCard extends StatelessWidget {
  const _UseProfilesCard({
    required this.controller,
    required this.capability,
    required this.profiles,
    required this.defaults,
    required this.onEdit,
    required this.onCreate,
    required this.onAddLora,
    required this.onRemoveLora,
  });

  final CoreController controller;
  final CoreCapability capability;
  final List<CoreProfile> profiles;
  final Map<String, String> defaults;
  final ValueChanged<CoreProfile> onEdit;
  final VoidCallback onCreate;
  final ValueChanged<CoreProfile> onAddLora;
  final void Function(CoreProfile profile, int index) onRemoveLora;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final busy = controller.actionInProgress;
    final candidates = [
      for (final profile in profiles)
        if (profile.uses.contains(capability.id)) profile,
    ];
    final currentId = defaults[capability.id];
    final followsSource = capability.id == 'video.remix';

    Future<void> select(CoreProfile profile) async {
      final saved = await controller.setDefaultProfile(
        capability.id,
        profile.id,
      );
      if (!saved || !context.mounted) return;
      _showAppBanner(context, tr('当前配置已更新'));
    }

    return Card(
      key: Key('use-profiles-${capability.id}'),
      inert: true,
      padding: EdgeInsets.zero,
      child: SizedBox(
        width: double.infinity,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      _capabilityLabel(capability),
                      style: telaCardTitleStyle(context)
                          .copyWith(color: colors.onSurface),
                    ),
                  ),
                  if (!followsSource)
                    TextButton(
                      onPressed: busy ? null : onCreate,
                      child: Text(tr('新建配置')),
                    ),
                ],
              ),
            ),
            const Divider(height: 1),
            if (followsSource)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
                child: Text(
                  tr('无需单独配置；默认跟随源视频运行配置，已有专用配置时优先使用。'),
                  style: AppTextStyle.footnote
                      .of(context)
                      .copyWith(color: colors.onSurfaceVariant),
                ),
              )
            else if (candidates.isEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
                child: Text(
                  tr('还没有配置'),
                  style: AppTextStyle.footnote
                      .of(context)
                      .copyWith(color: colors.onSurfaceVariant),
                ),
              )
            else
              for (final (index, profile) in candidates.indexed) ...[
                _buildProfileEntry(
                  context,
                  profile: profile,
                  currentId: currentId,
                  busy: busy,
                  select: select,
                ),
                if (index != candidates.length - 1) const Divider(),
              ],
          ],
        ),
      ),
    );
  }

  Widget _buildProfileEntry(
    BuildContext context, {
    required CoreProfile profile,
    required String? currentId,
    required bool busy,
    required Future<void> Function(CoreProfile) select,
  }) {
    final colors = context.colorScheme;
    return Padding(
      key: Key('profile-entry-${capability.id}-${profile.id}'),
      padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Semantics(
            checked: currentId == profile.id,
            enabled: !busy,
            label: tr('设为当前配置'),
            onTap: busy || currentId == profile.id
                ? null
                : () => select(profile),
            child: SizedBox.square(
              dimension: 48,
              child: Center(
                child: SizedBox.square(
                  dimension: 40,
                  child: PressRegion(
                    key: Key('profile-select-${capability.id}-${profile.id}'),
                    onTap: busy || currentId == profile.id
                        ? null
                        : () => select(profile),
                    shape: AppShape.circle,
                    excludeFromSemantics: true,
                    child: Center(
                      child: currentId == profile.id
                          ? const SelectionBadge()
                          : Container(
                              width: 22,
                              height: 22,
                              decoration: BoxDecoration(
                                shape: BoxShape.circle,
                                border: Border.all(
                                  color: colors.onSurfaceVariant.withValues(
                                    alpha: 0.65,
                                  ),
                                  width: 1.5,
                                ),
                              ),
                            ),
                    ),
                  ),
                ),
              ),
            ),
          ),
          const SizedBox(width: 4),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        profile.name,
                        style: telaRowTitleStyle(context)
                            .copyWith(color: colors.onSurface),
                      ),
                    ),
                    TextButton(
                      onPressed: busy ? null : () => onEdit(profile),
                      child: Text(tr('编辑')),
                    ),
                  ],
                ),
                Text(
                  _profileSummary(profile),
                  style: AppTextStyle.footnote
                      .of(context)
                      .copyWith(color: colors.onSurfaceVariant),
                ),
                if (!profile.uses.contains('video.remake')) ...[
                  const SizedBox(height: 8),
                  _buildLoraArea(context, profile, busy),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildLoraArea(BuildContext context, CoreProfile profile, bool busy) {
    final entries = profile.loras;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (entries.isNotEmpty) ...[
          for (var index = 0; index < entries.length; index++) ...[
            _buildLoraEntry(context, profile, index, busy),
            if (index != entries.length - 1) const SizedBox(height: 6),
          ],
          const SizedBox(height: 8),
        ],
        _buildLoraAddBox(context, profile, busy),
      ],
    );
  }

  Widget _buildLoraEntry(
    BuildContext context,
    CoreProfile profile,
    int index,
    bool busy,
  ) {
    final colors = context.colorScheme;
    final lora = profile.loras[index];
    final strength = lora.strength.trim();
    final mode = lora.mode.trim();
    final meta = [
      '×${strength.isEmpty ? '1.0' : strength}',
      if (mode.isNotEmpty) mode,
    ].join(' · ');
    return Surface(
      key: Key('profile-lora-entry-${capability.id}-${profile.id}-$index'),
      color: colors.surfaceContainerHighest.withValues(alpha: 0.35),
      shape: AppShape.all(8),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(10, 2, 2, 2),
        child: Row(
          children: [
            Expanded(
              child: HoverTooltip(
                message: lora.file,
                child: Text(
                  _fileDisplayName(lora.file),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyle.footnote
                      .of(context)
                      .copyWith(color: colors.onSurface),
                ),
              ),
            ),
            const SizedBox(width: 8),
            Text(
              meta,
              style: AppTextStyle.caption1
                  .of(context)
                  .copyWith(color: colors.onSurfaceVariant),
            ),
            IconButton(
              key: Key(
                'profile-lora-remove-${capability.id}-${profile.id}-$index',
              ),
              tooltip: tr('移除 LoRA'),
              onPressed: busy ? null : () => onRemoveLora(profile, index),
              icon: GlyphIcon(
                Glyphs.close,
                size: 14,
                color: colors.onSurfaceVariant,
              ),
              padding: const EdgeInsets.all(6),
              style: const ButtonStyle(
                minimumSize: Size(32, 32),
                padding: EdgeInsets.zero,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildLoraAddBox(
    BuildContext context,
    CoreProfile profile,
    bool busy,
  ) {
    final colors = context.colorScheme;
    return SizedBox(
      width: double.infinity,
      child: PressRegion(
        key: Key('profile-lora-add-${capability.id}-${profile.id}'),
        onTap: busy ? null : () => onAddLora(profile),
        fill: colors.surfaceContainerHighest.withValues(alpha: 0.2),
        overlay: PressRegion.hoverOverlay,
        shape: AppShape.all(10),
        child: CustomPaint(
          painter: _DashedRRectPainter(color: colors.outline),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Text(
                  tr('＋ 添加 LoRA'),
                  style: AppTextStyle.footnote
                      .of(context, emphasized: true)
                      .copyWith(color: colors.primary),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _UseProfilesNav extends StatelessWidget {
  const _UseProfilesNav({
    required this.capabilities,
    required this.profiles,
    required this.selectedId,
    required this.onSelected,
  });

  final List<CoreCapability> capabilities;
  final List<CoreProfile> profiles;
  final String selectedId;
  final ValueChanged<String> onSelected;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return Card(
      key: const Key('use-profiles-nav'),
      inert: true,
      padding: const EdgeInsets.all(6),
      child: LayoutBuilder(
        builder: (context, constraints) => SizedBox(
          height: constraints.maxHeight.isFinite ? constraints.maxHeight : null,
          child: SingleChildScrollView(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                for (final capability in capabilities)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 2),
                    child: Builder(
                      builder: (context) {
                        final selected = capability.id == selectedId;
                        final count = profiles
                            .where(
                              (profile) => profile.uses.contains(capability.id),
                            )
                            .length;
                        return Semantics(
                          selected: selected,
                          button: true,
                          child: PressRegion(
                            key: Key('use-nav-${capability.id}'),
                            onTap: () => onSelected(capability.id),
                            fill: selected
                                ? colors.primary.withValues(alpha: 0.16)
                                : const Color(0x00000000),
                            overlay: PressRegion.hoverOverlay,
                            shape: AppShape.all(10),
                            child: Padding(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 12,
                                vertical: 11,
                              ),
                              child: Row(
                                children: [
                                  Expanded(
                                    child: Text(
                                      _capabilityLabel(capability),
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: AppTextStyle.subheadline
                                          .of(context, emphasized: selected)
                                          .copyWith(color: colors.onSurface),
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  Container(
                                    constraints: const BoxConstraints(
                                      minWidth: 24,
                                    ),
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 6,
                                      vertical: 2,
                                    ),
                                    decoration: BoxDecoration(
                                      color: selected
                                          ? colors.primary
                                          : colors.surfaceContainerHighest,
                                      borderRadius: BorderRadius.circular(999),
                                    ),
                                    child: Text(
                                      '$count',
                                      textAlign: TextAlign.center,
                                      style: AppTextStyle.caption1
                                          .of(context, emphasized: selected)
                                          .copyWith(
                                            color: selected
                                                ? colors.onPrimary
                                                : colors.onSurfaceVariant,
                                          ),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        );
                      },
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _AddLoraDialog extends StatefulWidget {
  const _AddLoraDialog({required this.profileName, required this.loras});

  final String profileName;
  final List<CoreModelAsset> loras;

  @override
  State<_AddLoraDialog> createState() => _AddLoraDialogState();
}

class _AddLoraDialogState extends State<_AddLoraDialog> {
  late final TextEditingController _strengthController;
  String _file = '';
  String _mode = '';
  String? _error;

  @override
  void initState() {
    super.initState();
    _strengthController = TextEditingController(text: '1.0');
  }

  @override
  void dispose() {
    _strengthController.dispose();
    super.dispose();
  }

  void _submit() {
    final file = normalizePathInput(_file);
    final strength = _strengthController.text.trim();
    String? error;
    if (file.isEmpty) {
      error = tr('请选择 LoRA 文件');
    } else if (strength.isNotEmpty && num.tryParse(strength) == null) {
      error = tr('LoRA 强度必须是数字');
    } else if (_mode.isNotEmpty && strength.isEmpty) {
      error = tr('填写方式时也必须填写强度');
    }
    if (error != null) {
      setState(() => _error = error);
      return;
    }
    Navigator.of(context)
        .pop(CoreLoraEntry(file: file, strength: strength, mode: _mode));
  }

  Widget _buildModeSelector(BuildContext context) {
    final colors = context.colorScheme;
    return PopupAnchor(
      targetBuilder: (open) => SizedBox(
        height: _formControlHeight,
        child: OutlinedButton(
          onPressed: open,
          child: Row(
            children: [
              Expanded(
                child: Text(
                  _mode.isEmpty ? tr('默认') : _mode,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              GlyphIcon(
                Glyphs.chevronDown,
                size: 16,
                color: colors.onSurfaceVariant,
              ),
            ],
          ),
        ),
      ),
      popupBuilder: (context) => PopupMenu(
        items: [
          for (final option in const ['', 'fold', 'branch', 'ref'])
            PopupMenuItem(
              label: option.isEmpty ? tr('默认') : option,
              checked: _mode == option,
              onPressed: () => setState(() {
                _mode = option;
                _error = null;
              }),
            ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return LayoutBuilder(
      builder: (context, constraints) {
        final width = math.min(
          560.0,
          math.max(320.0, constraints.maxWidth - 64),
        );
        final maxHeight = math.max(260.0, constraints.maxHeight - 64);
        return Padding(
          padding: MediaQuery.viewInsetsOf(context),
          child: Center(
            child: SizedBox(
              width: width,
              child: ConstrainedBox(
                constraints: BoxConstraints(maxHeight: maxHeight),
                child: Surface(
                  color: colors.surfaceContainerLow,
                  shape: AppShape.all(16),
                  clipBehavior: Clip.antiAlias,
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Padding(
                        padding: const EdgeInsets.fromLTRB(20, 12, 8, 10),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(
                                tr('添加 LoRA'),
                                style: AppTextStyle.title3
                                    .of(context, emphasized: true)
                                    .copyWith(color: colors.onSurface),
                              ),
                            ),
                            IconButton(
                              key: const Key('add-lora-close'),
                              tooltip: tr('关闭'),
                              onPressed: () => Navigator.of(context).pop(),
                              icon: GlyphIcon(
                                Glyphs.close,
                                size: 18,
                                color: colors.onSurfaceVariant,
                              ),
                            ),
                          ],
                        ),
                      ),
                      const Divider(height: 1),
                      Flexible(
                        child: SingleChildScrollView(
                          padding: const EdgeInsets.fromLTRB(20, 14, 20, 8),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              Text(
                                tr('配置：{name}', {'name': widget.profileName}),
                                style: AppTextStyle.footnote
                                    .of(context)
                                    .copyWith(color: colors.onSurfaceVariant),
                              ),
                              const SizedBox(height: 12),
                              _AssetSelectField(
                                label: tr('LoRA 文件'),
                                value: _file,
                                assets: widget.loras,
                                emptyLabel: tr('选择 LoRA'),
                                dialogTitle: tr('选择 LoRA 文件'),
                                onChanged: (value) => setState(() {
                                  _file = value ?? '';
                                  _error = null;
                                }),
                              ),
                              Row(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Expanded(
                                    child: _LabeledField(
                                      controller: _strengthController,
                                      label: tr('强度'),
                                      hint: '',
                                      onChanged: (_) => setState(() {
                                        _error = null;
                                      }),
                                    ),
                                  ),
                                  const SizedBox(width: 12),
                                  Expanded(
                                    child: _LabeledControl(
                                      label: tr('方式'),
                                      child: _buildModeSelector(context),
                                    ),
                                  ),
                                ],
                              ),
                              if (_error case final error?)
                                Text(
                                  error,
                                  style: AppTextStyle.footnote
                                      .of(context)
                                      .copyWith(color: colors.error),
                                ),
                            ],
                          ),
                        ),
                      ),
                      const Divider(height: 1),
                      Padding(
                        padding: const EdgeInsets.fromLTRB(20, 12, 20, 16),
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.end,
                          children: [
                            OutlinedButton(
                              onPressed: () => Navigator.of(context).pop(),
                              child: Text(tr('取消')),
                            ),
                            const SizedBox(width: 10),
                            FilledButton(
                              key: const Key('add-lora-submit'),
                              onPressed: _submit,
                              child: Text(tr('添加')),
                            ),
                          ],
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
}

class _ProfileEditorSheet extends StatefulWidget {
  const _ProfileEditorSheet({
    required this.controller,
    required this.profile,
    this.initialUse,
  });

  final CoreController controller;
  final CoreProfile? profile;
  final String? initialUse;

  @override
  State<_ProfileEditorSheet> createState() => _ProfileEditorSheetState();
}

class _ProfileEditorSheetState extends State<_ProfileEditorSheet> {
  late final TextEditingController _nameController;
  late final TextEditingController _descriptionController;
  late final TextEditingController _checkpointController;
  late final TextEditingController _textEncoderController;
  late final TextEditingController _imageVaeController;
  late final TextEditingController _videoVaeController;
  late final TextEditingController _videoVaeDecodeController;
  late final TextEditingController _audioVaeController;
  late final TextEditingController _dwdAdapterController;
  late final TextEditingController _samplerController;
  late final TextEditingController _stepsController;
  late final TextEditingController _knotsController;
  late final TextEditingController _cfgController;
  late final TextEditingController _shiftController;
  late final TextEditingController _extraArgsController;
  late final TextEditingController _upscaleModelController;
  late final TextEditingController _upscaleVaeController;
  late final TextEditingController _taomateUpsamplerController;
  late final TextEditingController _taomateAdapterController;
  late final TextEditingController _latentUpscalerController;
  late final TextEditingController _latentFirstStepController;
  late final TextEditingController _latentSecondStepController;
  late final TextEditingController _latentScaleController;
  late final TextEditingController _windowFramesController;
  late final TextEditingController _windowOverlapController;
  late final TextEditingController _windowBlendController;
  late final TextEditingController _windowRopeController;
  late final List<_LoraDraft> _loraDrafts;
  late final Set<String> _selectedUses;
  Map<String, String> _errors = const {};
  bool _busy = false;
  bool _videoModeDwd = false;
  String _remakeMode = 'swap';
  String _upscaleMode = 'relayvsr';
  String _pixelUpscaleScale = '';
  String _taomateUpscaleScale = '';
  bool _latentUpscalerEnabled = false;
  bool _windowConfigEnabled = false;
  bool _showAdvancedSettings = false;
  bool _showCustomSigma = false;
  String? _serverError;

  bool get _editing => widget.profile != null;
  CoreController get _controller => widget.controller;
  bool get _isVideoRemakeOnly =>
      _selectedUses.length == 1 && _selectedUses.contains('video.remake');
  bool get _isVideoUpscaleOnly =>
      _selectedUses.length == 1 && _selectedUses.contains('video.upscale');
  bool get _showsLatentUpscaler =>
      _showsSamplingParameters &&
      _selectedUses.any(_h3LatentVideoUses.contains);
  bool get _showsSamplingParameters =>
      !_isVideoRemakeOnly &&
      !_isVideoUpscaleOnly &&
      _selectedUses.any(
        (use) =>
            use.startsWith('video.') ||
            use.startsWith('audio.') ||
            use == 'render',
      );
  bool get _showsVideoAudioVae => _showsSamplingParameters;
  bool get _showsVideoMode =>
      !_isVideoRemakeOnly &&
      !_isVideoUpscaleOnly &&
      _selectedUses.any((use) => use.startsWith('video.'));
  bool get _showsImageVae =>
      !_isVideoUpscaleOnly &&
      _selectedUses.any((use) => use.startsWith('image.') || use == 'render');
  bool get _dwdModeEnabled => _showsVideoMode && _videoModeDwd;
  bool get _dwdUseCompatible =>
      _selectedUses.isNotEmpty && _selectedUses.every(_dwdVideoUses.contains);

  @override
  void initState() {
    super.initState();
    final parts = parseProfileStartupArgs(
      widget.profile?.startupArgs ?? const <String>[],
    );
    _nameController = TextEditingController(text: widget.profile?.name ?? '');
    _descriptionController = TextEditingController(
      text: widget.profile?.description ?? '',
    );
    _checkpointController = TextEditingController(
      text: parts.fields['checkpoint'] ?? '',
    );
    _textEncoderController = TextEditingController(
      text: parts.fields['textEncoder'] ?? '',
    );
    _imageVaeController = TextEditingController(
      text: parts.fields['imageVae'] ?? '',
    );
    _videoVaeController = TextEditingController(
      text: parts.fields['videoVae'] ?? '',
    );
    _videoVaeDecodeController = TextEditingController(
      text: parts.fields['videoVaeDecode'] ?? '',
    );
    _audioVaeController = TextEditingController(
      text: parts.fields['audioVae'] ?? '',
    );
    _dwdAdapterController = TextEditingController(
      text: parts.fields['dwdAdapter'] ?? '',
    );
    _videoModeDwd =
        _dwdAdapterController.text.trim().isNotEmpty ||
        parts.extra.any(
          (token) =>
              token == '--dwd-adapter' || token.startsWith('--dwd-adapter='),
        );
    _samplerController = TextEditingController(
      text: _defaultValue(parts.fields['sampler'], 'euler'),
    );
    _stepsController = TextEditingController(text: parts.fields['steps'] ?? '');
    _knotsController = TextEditingController(text: parts.fields['knots'] ?? '');
    _cfgController = TextEditingController(
      text: _defaultValue(parts.fields['cfg'], '1.0'),
    );
    _shiftController = TextEditingController(
      text: _defaultValue(parts.fields['shift'], '12/3'),
    );
    _extraArgsController = TextEditingController(text: parts.extra.join('\n'));
    _upscaleModelController = TextEditingController();
    _upscaleVaeController = TextEditingController();
    _taomateUpsamplerController = TextEditingController();
    _taomateAdapterController = TextEditingController();
    _latentUpscalerController = TextEditingController();
    _latentFirstStepController = TextEditingController();
    _latentSecondStepController = TextEditingController();
    _latentScaleController = TextEditingController();
    _windowFramesController = TextEditingController();
    _windowOverlapController = TextEditingController();
    _windowBlendController = TextEditingController();
    _windowRopeController = TextEditingController();
    final profileLoras = widget.profile?.loras ?? const <CoreLoraEntry>[];
    final initialLoras = profileLoras.isNotEmpty
        ? profileLoras
        : [
            for (final lora in parts.loras)
              CoreLoraEntry(
                file: lora.file,
                strength: lora.strength,
                mode: lora.mode,
              ),
          ];
    _loraDrafts = [
      for (final lora in initialLoras)
        _LoraDraft(
          file: lora.file,
          strength: lora.strength.trim().isEmpty ? '1.0' : lora.strength,
          mode: lora.mode,
        ),
    ];
    _selectedUses = {...?widget.profile?.uses};
    if (widget.profile == null && widget.initialUse != null) {
      _selectedUses.add(widget.initialUse!);
    }
    final profileId = widget.profile?.id;
    if (profileId != null) {
      for (final entry
          in (_controller.profiles?.defaults ?? const <String, String>{})
              .entries) {
        if (entry.value == profileId) _selectedUses.add(entry.key);
      }
    }
    if (_isVideoRemakeOnly) {
      _remakeMode = inferViggleRemakeMode(
        checkpoint: _checkpointController.text,
        knots: _knotsController.text,
      );
      _extraArgsController.text = stripProfilePresetArgs(parts.extra)
          .join('\n');
    }
    if (_isVideoUpscaleOnly) {
      var extra = List<String>.from(parts.extra, growable: false);
      final upscaler = _takeStartupOption(extra, '--upscaler');
      extra = upscaler.rest;
      final latentUpscaler = _takeStartupOption(extra, '--latent-upscaler');
      extra = latentUpscaler.rest;
      var upscalerValue = upscaler.value ?? '';
      final vaeMarker = upscalerValue.indexOf(':vae=');
      if (vaeMarker >= 0) {
        _upscaleVaeController.text = upscalerValue.substring(vaeMarker + 5);
        upscalerValue = upscalerValue.substring(0, vaeMarker);
      }
      final pixelScale = _takeUpscaleScale(upscalerValue);
      upscalerValue = pixelScale.value;
      _upscaleModelController.text = upscalerValue;
      var latentValue = latentUpscaler.value ?? '';
      final latentScale = _takeUpscaleScale(latentValue);
      latentValue = latentScale.value;
      _taomateUpsamplerController.text = latentValue;
      if (latentValue.isNotEmpty) {
        _upscaleMode = 'taomate';
      } else if (upscalerValue.isNotEmpty) {
        _upscaleMode =
            _fileDisplayName(upscalerValue).toLowerCase().contains('seedvr2')
            ? 'seedvr2'
            : 'relayvsr';
      }
      _pixelUpscaleScale =
          pixelScale.scale ??
          _upscaleScaleFromName(_upscaleModelController.text) ??
          _upscaleScaleFromName(_upscaleVaeController.text) ??
          '';
      _taomateUpscaleScale =
          latentScale.scale ??
          _upscaleScaleFromName(_taomateUpsamplerController.text) ??
          '';
      _extraArgsController.text = extra.join('\n');
      if (_loraDrafts.isNotEmpty) {
        _taomateAdapterController.text = _loraDrafts.first.fileController.text;
      }
    }
    if (_showsLatentUpscaler) {
      var extra = List<String>.from(parts.extra, growable: false);
      final windowFrames = _takeStartupOption(extra, '--window-frames');
      extra = windowFrames.rest;
      final windowOverlap = _takeStartupOption(extra, '--window-overlap');
      extra = windowOverlap.rest;
      final windowBlend = _takeStartupOption(extra, '--window-blend');
      extra = windowBlend.rest;
      final windowRope = _takeStartupOption(extra, '--window-rope');
      extra = windowRope.rest;
      _windowFramesController.text = windowFrames.value ?? '';
      _windowOverlapController.text = windowOverlap.value ?? '';
      _windowBlendController.text = windowBlend.value ?? '';
      _windowRopeController.text = windowRope.value ?? '';
      _windowConfigEnabled = [
        windowFrames.value,
        windowOverlap.value,
        windowBlend.value,
        windowRope.value,
      ].any((value) => value != null && value.isNotEmpty);
      final latent = _takeStartupOption(extra, '--latent-upscaler');
      final parsed = latent.value == null
          ? null
          : _parseH3LatentUpscalerSpec(latent.value!);
      if (parsed != null) {
        _latentUpscalerController.text = parsed.model;
        final split = _parseLatentSplit(parsed.split);
        _latentFirstStepController.text = split == null ? '' : '${split.first}';
        _latentSecondStepController.text = split == null
            ? ''
            : '${split.second}';
        _latentScaleController.text = parsed.scale;
        _latentUpscalerEnabled = true;
        extra = latent.rest;
      }
      _extraArgsController.text = extra.join('\n');
    }
  }

  @override
  void dispose() {
    _nameController.dispose();
    _descriptionController.dispose();
    _checkpointController.dispose();
    _textEncoderController.dispose();
    _imageVaeController.dispose();
    _videoVaeController.dispose();
    _videoVaeDecodeController.dispose();
    _audioVaeController.dispose();
    _dwdAdapterController.dispose();
    _samplerController.dispose();
    _stepsController.dispose();
    _knotsController.dispose();
    _cfgController.dispose();
    _shiftController.dispose();
    _extraArgsController.dispose();
    _upscaleModelController.dispose();
    _upscaleVaeController.dispose();
    _taomateUpsamplerController.dispose();
    _taomateAdapterController.dispose();
    _latentUpscalerController.dispose();
    _latentFirstStepController.dispose();
    _latentSecondStepController.dispose();
    _latentScaleController.dispose();
    _windowFramesController.dispose();
    _windowOverlapController.dispose();
    _windowBlendController.dispose();
    _windowRopeController.dispose();
    for (final lora in _loraDrafts) {
      lora.dispose();
    }
    super.dispose();
  }

  void _clearError(String key) {
    if (!_errors.containsKey(key) && _serverError == null) return;
    setState(() {
      _errors = Map<String, String>.from(_errors)..remove(key);
      _serverError = null;
    });
  }

  void _toggleUse(String id) {
    if (_busy) return;
    setState(() {
      if (_selectedUses.contains(id)) {
        _selectedUses.remove(id);
      } else {
        _selectedUses.add(id);
      }
      _errors = Map<String, String>.from(_errors)
        ..remove('uses')
        ..remove('videoMode');
      _serverError = null;
    });
  }

  Widget _useChip(BuildContext context, CoreCapability use) {
    final locked =
        _editing &&
        _controller.profiles?.defaults[use.id] == widget.profile!.id;
    final selected = _selectedUses.contains(use.id) || locked;
    return Chip(
      label: locked
          ? tr('{label}（当前）', {'label': _capabilityLabel(use)})
          : _capabilityLabel(use),
      selected: selected,
      onPressed: _busy || locked ? null : () => _toggleUse(use.id),
    );
  }

  void _setTextValue(TextEditingController controller, String? value) {
    if (_busy) return;
    setState(() {
      controller.text = value ?? '';
      _serverError = null;
    });
  }

  void _setVideoMode({required bool dwd}) {
    if (_busy) return;
    setState(() {
      _videoModeDwd = dwd;
      _errors = Map<String, String>.from(_errors)..remove('videoMode');
      _serverError = null;
    });
  }

  void _setRemakeMode(String mode) {
    if (_busy || _remakeMode == mode) return;
    setState(() {
      _remakeMode = mode;
      final currentMode = _remakeModeFromCheckpointName(
        _checkpointController.text,
      );
      if (currentMode != null && currentMode != mode) {
        _checkpointController.clear();
      }
      _errors = Map<String, String>.from(_errors)
        ..remove('remakeMode')
        ..remove('remakeModel');
      _serverError = null;
    });
  }

  void _setUpscaleMode(String mode) {
    if (_busy || _upscaleMode == mode) return;
    setState(() {
      _upscaleMode = mode;
      if (mode != 'taomate') {
        final name = _fileDisplayName(_upscaleModelController.text)
            .toLowerCase();
        final expected = mode == 'seedvr2' ? 'seedvr2' : 'relayvsr';
        if (name.isNotEmpty && !name.contains(expected)) {
          _upscaleModelController.clear();
          _pixelUpscaleScale = '';
        }
      }
      _errors = Map<String, String>.from(_errors)..remove('upscale');
      _serverError = null;
    });
  }

  void _setUpscaleFile(
    TextEditingController controller,
    String? value, {
    required bool taomate,
  }) {
    if (_busy) return;
    setState(() {
      controller.text = value ?? '';
      final scale = _upscaleScaleFromName(value ?? '');
      if (scale != null) {
        if (taomate) {
          _taomateUpscaleScale = scale;
        } else {
          _pixelUpscaleScale = scale;
        }
      }
      _errors = Map<String, String>.from(_errors)..remove('upscale');
      _serverError = null;
    });
  }

  void _setUpscaleScale({required bool taomate, required String value}) {
    if (_busy) return;
    setState(() {
      if (taomate) {
        _taomateUpscaleScale = value;
      } else {
        _pixelUpscaleScale = value;
      }
      _errors = Map<String, String>.from(_errors)..remove('upscale');
      _serverError = null;
    });
  }

  void _setLatentUpscalerEnabled(bool value) {
    if (_busy || _latentUpscalerEnabled == value) return;
    setState(() {
      _latentUpscalerEnabled = value;
      _errors = Map<String, String>.from(_errors)..remove('latentUpscaler');
      _serverError = null;
    });
  }

  void _setWindowConfigEnabled(bool value) {
    if (_busy || _windowConfigEnabled == value) return;
    setState(() {
      _windowConfigEnabled = value;
      _serverError = null;
    });
  }

  void _setModelValue(String? value) {
    if (_busy) return;
    setState(() {
      _checkpointController.text = value ?? '';
      if (_isVideoRemakeOnly) {
        final mode = _remakeModeFromCheckpointName(value ?? '');
        if (mode != null) _remakeMode = mode;
        _errors = Map<String, String>.from(_errors)
          ..remove('remakeModel')
          ..remove('remakeMode');
      }
      _serverError = null;
    });
  }

  void _setDwdAdapter(String? value) {
    if (_busy) return;
    setState(() {
      _dwdAdapterController.text = value ?? '';
      _errors = Map<String, String>.from(_errors)..remove('videoMode');
      _serverError = null;
    });
  }

  void _clearErrors(Iterable<String> keys) {
    if (_busy) return;
    if (!keys.any(_errors.containsKey) && _serverError == null) return;
    setState(() {
      _errors = Map<String, String>.from(_errors)
        ..removeWhere((key, _) => keys.contains(key));
      _serverError = null;
    });
  }

  void _addLora() {
    if (_busy) return;
    setState(() {
      _loraDrafts.add(_LoraDraft(strength: '1.0'));
      _errors = Map<String, String>.from(_errors)
        ..removeWhere((key, _) => key.startsWith('lora.'));
      _serverError = null;
    });
  }

  void _removeLora(int index) {
    if (_busy) return;
    setState(() {
      final removed = _loraDrafts.removeAt(index);
      removed.dispose();
      _errors = Map<String, String>.from(_errors)
        ..removeWhere((key, _) => key.startsWith('lora.'));
      _serverError = null;
    });
  }

  void _setLoraMode(int index, String mode) {
    if (_busy) return;
    setState(() {
      _loraDrafts[index].mode = mode;
      _errors = Map<String, String>.from(_errors)
        ..remove('lora.strength.$index');
      _serverError = null;
    });
  }

  void _setLoraFile(int index, String? value) {
    if (_busy) return;
    setState(() {
      _loraDrafts[index].fileController.text = value ?? '';
      _errors = Map<String, String>.from(_errors)
        ..remove('lora.strength.$index');
      _serverError = null;
    });
  }

  List<String> _currentExtraArgs() {
    return _extraArgsController.text
        .split(RegExp(r'\r?\n'))
        .map((line) => line.trim())
        .where((line) => line.isNotEmpty)
        .toList(growable: false);
  }

  ProfileStartupParts _currentStartupParts() {
    return ProfileStartupParts(
      fields: {
        'checkpoint': _checkpointController.text,
        'textEncoder': _textEncoderController.text,
        'imageVae': _showsImageVae ? _imageVaeController.text : '',
        'videoVae': _dwdModeEnabled ? '' : _videoVaeController.text,
        'videoVaeDecode': _dwdModeEnabled ? '' : _videoVaeDecodeController.text,
        'audioVae': _audioVaeController.text,
        'dwdAdapter': _dwdModeEnabled ? _dwdAdapterController.text : '',
        'sampler': _showsSamplingParameters ? _samplerController.text : '',
        'steps': _showsSamplingParameters ? _stepsController.text : '',
        'knots': _showsSamplingParameters ? _knotsController.text : '',
        'cfg': _showsSamplingParameters ? _cfgController.text : '',
        'shift': _showsSamplingParameters ? _shiftController.text : '',
      },
      loras: const [],
      extra: _currentExtraArgs(),
    );
  }

  List<CoreLoraEntry> _currentLoras() {
    return [
      for (final lora in _loraDrafts)
        if (normalizePathInput(lora.fileController.text).isNotEmpty)
          CoreLoraEntry(
            file: normalizePathInput(lora.fileController.text),
            strength: lora.strengthController.text.trim(),
            mode: lora.mode,
          ),
    ];
  }

  List<CoreLoraEntry> _currentUpscaleLoras() {
    if (!_isVideoUpscaleOnly || _upscaleMode != 'taomate') {
      return const [];
    }
    final file = normalizePathInput(_taomateAdapterController.text);
    if (file.isEmpty) return const [];
    return [CoreLoraEntry(file: file, strength: '1.0', mode: '')];
  }

  List<String> _composeStartupArgs() {
    if (_isVideoUpscaleOnly) {
      final args = <String>[];
      if (_upscaleMode == 'taomate') {
        final checkpoint = normalizePathInput(_checkpointController.text);
        if (checkpoint.isNotEmpty) {
          args.addAll(['--checkpoint', checkpoint]);
        }
        final textEncoder = normalizePathInput(_textEncoderController.text);
        if (textEncoder.isNotEmpty) {
          args.addAll(['--text-encoder', textEncoder]);
        }
        final videoVae = normalizePathInput(_videoVaeController.text);
        if (videoVae.isNotEmpty) {
          args.addAll(['--video-vae', videoVae]);
        }
        final audioVae = normalizePathInput(_audioVaeController.text);
        if (audioVae.isNotEmpty) {
          args.addAll(['--audio-vae', audioVae]);
        }
        final upsampler = normalizePathInput(_taomateUpsamplerController.text);
        if (upsampler.isNotEmpty) {
          final spec = _taomateUpscaleScale.isEmpty
              ? upsampler
              : '$upsampler:x$_taomateUpscaleScale';
          args.addAll(['--latent-upscaler', spec]);
        }
      } else {
        final model = normalizePathInput(_upscaleModelController.text);
        if (model.isNotEmpty) {
          final vae = normalizePathInput(_upscaleVaeController.text);
          final spec = [
            model,
            if (_pixelUpscaleScale.isNotEmpty) 'x$_pixelUpscaleScale',
            if (vae.isNotEmpty) 'vae=$vae',
          ].join(':');
          args.addAll(['--upscaler', spec]);
        }
      }
      args.addAll(
        _removeStartupOptions(_currentExtraArgs(), const [
          '--upscaler',
          '--latent-upscaler',
          '--checkpoint',
          '--text-encoder',
          '--video-vae',
          '--audio-vae',
          '--lora',
        ]),
      );
      return args;
    }
    if (_isVideoRemakeOnly) {
      return composeViggleRemakeStartupArgs(
        checkpoint: _checkpointController.text,
        mode: _remakeMode,
        extra: _currentExtraArgs(),
      );
    }
    if (_showsLatentUpscaler &&
        (_latentUpscalerEnabled || _windowConfigEnabled)) {
      final parts = _currentStartupParts();
      var extra = parts.extra;
      if (_latentUpscalerEnabled) {
        extra = _removeStartupOptions(extra, const ['--latent-upscaler']);
      }
      if (_windowConfigEnabled) {
        extra = _removeStartupOptions(extra, const [
          '--window-frames',
          '--window-overlap',
          '--window-blend',
          '--window-rope',
        ]);
      }
      final args = composeProfileStartupArgs(
        ProfileStartupParts(
          fields: parts.fields,
          loras: parts.loras,
          extra: extra,
        ),
      );
      if (_latentUpscalerEnabled) {
        final firstStep = int.tryParse(_latentFirstStepController.text.trim());
        final secondStep = int.tryParse(
          _latentSecondStepController.text.trim(),
        );
        if (firstStep != null &&
            secondStep != null &&
            firstStep > 0 &&
            secondStep > 0) {
          args.addAll([
            '--latent-upscaler',
            '${normalizePathInput(_latentUpscalerController.text)}:$firstStep+$secondStep:x${_latentScaleController.text.trim()}',
          ]);
        }
      }
      if (_windowConfigEnabled) {
        final fields = [
          ('--window-frames', _windowFramesController.text.trim()),
          ('--window-overlap', _windowOverlapController.text.trim()),
          ('--window-blend', _windowBlendController.text.trim()),
          ('--window-rope', _windowRopeController.text.trim()),
        ];
        for (final (flag, value) in fields) {
          if (value.isNotEmpty) args.addAll([flag, value]);
        }
      }
      return args;
    }
    return composeProfileStartupArgs(_currentStartupParts());
  }

  Future<void> _save() async {
    if (_busy) return;
    final name = _nameController.text.trim();
    final errors = <String, String>{};
    final nameError = validateProfileName(name);
    if (nameError != null) errors['name'] = nameError;
    if (_selectedUses.isEmpty) errors['uses'] = tr('请至少选择一个用途');
    if (_isVideoRemakeOnly &&
        normalizePathInput(_checkpointController.text).isEmpty) {
      errors['remakeModel'] = tr('请选择 Viggle Remake 主模型');
    }
    if (_isVideoUpscaleOnly) {
      final issues = <String>[];
      if (_upscaleMode == 'taomate') {
        if (normalizePathInput(_checkpointController.text).isEmpty) {
          issues.add(tr('请选择基础模型（H3-Ref2VA）'));
        }
        if (normalizePathInput(_textEncoderController.text).isEmpty) {
          issues.add(tr('请选择文本编码器'));
        }
        if (normalizePathInput(_videoVaeController.text).isEmpty) {
          issues.add(tr('请选择视频 VAE'));
        }
        if (normalizePathInput(_audioVaeController.text).isEmpty) {
          issues.add(tr('请选择音频 VAE'));
        }
        if (normalizePathInput(_taomateUpsamplerController.text).isEmpty) {
          issues.add(tr('请选择 TaoMate 上采样器'));
        }
        if (normalizePathInput(_taomateAdapterController.text).isEmpty) {
          issues.add(tr('请选择适配器'));
        }
        if (_taomateUpscaleScale.isEmpty) {
          issues.add(tr('请选择上采样倍率'));
        } else {
          final hint = _upscaleScaleFromName(_taomateUpsamplerController.text);
          if (hint != null && hint != _taomateUpscaleScale) {
            issues.add(
              tr('上采样器的倍率与所选 {selected}x 不一致（文件名显示 {hint}x）', {
                'selected': _taomateUpscaleScale,
                'hint': hint,
              }),
            );
          }
        }
      } else {
        final model = normalizePathInput(_upscaleModelController.text);
        final vae = normalizePathInput(_upscaleVaeController.text);
        if (model.isEmpty) issues.add(tr('请选择放大模型'));
        if (vae.isEmpty) issues.add(tr('请选择放大 VAE'));
        if (_pixelUpscaleScale.isEmpty) {
          issues.add(tr('请选择放大倍率'));
        } else {
          for (final (label, value) in [
            (tr('放大模型'), model),
            (tr('放大 VAE'), vae),
          ]) {
            if (value.isEmpty) continue;
            final hint = _upscaleScaleFromName(value);
            if (hint != null && hint != _pixelUpscaleScale) {
              issues.add(
                tr('{label} 的倍率与所选 {selected}x 不一致（文件名显示 {hint}x）', {
                  'label': label,
                  'selected': _pixelUpscaleScale,
                  'hint': hint,
                }),
              );
            }
          }
        }
      }
      if (issues.isNotEmpty) {
        errors['upscale'] = issues.join(TelaStrings.current.clauseSeparator);
      }
    }
    if (_showsLatentUpscaler && _latentUpscalerEnabled) {
      final issues = <String>[];
      final model = normalizePathInput(_latentUpscalerController.text);
      if (model.isEmpty) issues.add(tr('请选择潜空间放大器'));
      final firstStep = int.tryParse(_latentFirstStepController.text.trim());
      final secondStep = int.tryParse(_latentSecondStepController.text.trim());
      if (firstStep == null || firstStep <= 0) {
        issues.add(tr('一采步数必须是正整数'));
      }
      if (secondStep == null || secondStep <= 0) {
        issues.add(tr('二采步数必须是正整数'));
      }
      final scale = _latentScaleController.text.trim();
      if (scale.isEmpty) {
        issues.add(tr('请填写二采倍率'));
      } else {
        final parsedScale = num.tryParse(scale);
        if (parsedScale == null ||
            parsedScale <= 0 ||
            !RegExp(r'^\d+(?:\.\d+)?$').hasMatch(scale)) {
          issues.add(tr('二采倍率必须是大于 0 的数字'));
        }
      }
      if (issues.isNotEmpty) {
        errors['latentUpscaler'] = issues.join(
          TelaStrings.current.clauseSeparator,
        );
      }
    }
    if (_dwdModeEnabled) {
      final issues = <String>[];
      if (!_dwdUseCompatible) {
        issues.add(tr('DWD 模式仅支持文生视频、图生视频（FL2VA）'));
      }
      if (_dwdAdapterController.text.trim().isEmpty) {
        issues.add(tr('请选择 DWD 适配器'));
      }
      if (issues.isNotEmpty) {
        errors['videoMode'] = issues.join(TelaStrings.current.clauseSeparator);
      }
    }
    if (_showsSamplingParameters) {
      final knots = _knotsController.text.trim();
      final steps = _stepsController.text.trim();
      if (steps.isNotEmpty && knots.isNotEmpty) {
        errors['steps'] = tr('步数和自定义 Sigma 只能填写一个');
        errors['knots'] = tr('步数和自定义 Sigma 只能填写一个');
      } else {
        final stepsError = validateSteps(steps);
        if (stepsError != null) errors['steps'] = stepsError;
        final sigmaError = validateCustomSigma(knots);
        if (sigmaError != null) errors['knots'] = sigmaError;
      }
      if (_cfgController.text.trim().isNotEmpty &&
          num.tryParse(_cfgController.text.trim()) == null) {
        errors['cfg'] = tr('CFG 必须是数字');
      }
    }
    if (!_isVideoRemakeOnly && !_isVideoUpscaleOnly) {
      for (var index = 0; index < _loraDrafts.length; index++) {
        final lora = _loraDrafts[index];
        if (normalizePathInput(lora.fileController.text).isEmpty) continue;
        final strength = lora.strengthController.text.trim();
        if (strength.isNotEmpty && num.tryParse(strength) == null) {
          errors['lora.strength.$index'] = tr('LoRA 强度必须是数字');
        } else if (lora.mode.isNotEmpty && strength.isEmpty) {
          errors['lora.strength.$index'] = tr('填写 LoRA 方式时也必须填写强度');
        }
      }
    }
    if (errors.isNotEmpty) {
      setState(() {
        _errors = errors;
        _serverError = null;
        if (errors.containsKey('knots')) _showCustomSigma = true;
      });
      return;
    }
    final description = _descriptionController.text.trim();
    setState(() {
      _busy = true;
      _errors = const {};
      _serverError = null;
    });
    final bool saved;
    if (_editing) {
      saved = await _controller.updateProfile(
        widget.profile!.id,
        name: name,
        description: description,
        uses: _selectedUses.toList(growable: false),
        startupArgs: _composeStartupArgs(),
        loras: _isVideoUpscaleOnly
            ? _currentUpscaleLoras()
            : _isVideoRemakeOnly
            ? const []
            : _currentLoras(),
      );
    } else {
      saved = await _controller.createProfile(
        name: name,
        description: description,
        uses: _selectedUses.toList(growable: false),
        startupArgs: _composeStartupArgs(),
        loras: _isVideoUpscaleOnly
            ? _currentUpscaleLoras()
            : _isVideoRemakeOnly
            ? const []
            : _currentLoras(),
      );
    }
    if (!mounted) return;
    if (saved) {
      _showAppBanner(context, _editing ? tr('模型配置已更新') : tr('模型配置已创建'));
      Navigator.of(context).pop();
    } else {
      setState(() {
        _busy = false;
        _serverError = _controller.error ?? tr('保存失败，请重试');
      });
    }
  }

  Future<void> _showAlert(String title, String message) {
    return showFloatingDialog<void>(
      context: context,
      child: AlertDialog(
        title: title,
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: Text(tr('知道了')),
          ),
        ],
        child: Text(message),
      ),
    );
  }

  Future<void> _delete() async {
    final profile = widget.profile;
    if (profile == null || _busy) return;
    final defaults = _controller.profiles?.defaults ?? const <String, String>{};
    final usedBy = [
      for (final entry in defaults.entries)
        if (entry.value == profile.id)
          _capabilityLabelFor(_controller, entry.key),
    ];
    if (usedBy.isNotEmpty) {
      await _showAlert(
        tr('无法删除'),
        tr('“{name}”仍是以下用途的当前配置：{uses}。请先为这些用途切换当前配置。', {
          'name': profile.name,
          'uses': usedBy.join(TelaStrings.current.listSeparator),
        }),
      );
      return;
    }
    final confirmed = await showFloatingDialog<bool>(
      context: context,
      child: AlertDialog(
        title: tr('删除模型配置'),
        destructive: true,
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: Text(tr('取消')),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: Text(tr('删除')),
          ),
        ],
        child: Text(tr('将删除“{name}”，此操作不可撤销。', {'name': profile.name})),
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() {
      _busy = true;
      _serverError = null;
    });
    final removed = await _controller.deleteProfile(profile.id);
    if (!mounted) return;
    if (removed) {
      _showAppBanner(context, tr('模型配置已删除'));
      Navigator.of(context).pop();
    } else {
      setState(() {
        _busy = false;
        _serverError = _controller.error ?? tr('删除失败，请重试');
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return LayoutBuilder(
      builder: (context, constraints) {
        final width = math.min(
          1320.0,
          math.max(360.0, constraints.maxWidth - 64),
        );
        final height = math.min(
          860.0,
          math.max(320.0, constraints.maxHeight - 64),
        );
        return Padding(
          padding: MediaQuery.viewInsetsOf(context),
          child: Center(
            child: SizedBox(
              key: const Key('profile-editor'),
              width: width,
              height: height,
              child: Surface(
                color: colors.surfaceContainerLow,
                shape: AppShape.all(16),
                clipBehavior: Clip.antiAlias,
                child: Column(
                  children: [
                    Padding(
                      padding: const EdgeInsets.fromLTRB(24, 18, 24, 16),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text(
                              _editing ? tr('编辑模型配置') : tr('新建模型配置'),
                              style: AppTextStyle.title2
                                  .of(context)
                                  .copyWith(fontWeight: FontWeight.w600)
                                  .copyWith(color: colors.onSurface),
                            ),
                          ),
                          IconButton(
                            key: const Key('profile-editor-close'),
                            tooltip: tr('关闭'),
                            onPressed: _busy
                                ? null
                                : () => Navigator.of(context).pop(),
                            icon: GlyphIcon(
                              Glyphs.close,
                              size: 18,
                              color: colors.onSurfaceVariant,
                            ),
                          ),
                        ],
                      ),
                    ),
                    const Divider(height: 1),
                    Expanded(
                      child: LayoutBuilder(
                        builder: (context, bodyConstraints) {
                          final twoColumns = bodyConstraints.maxWidth >= 900;
                          final left = _buildLeftColumn(context, colors);
                          final right = _buildRightColumn(context, colors);
                          return SingleChildScrollView(
                            padding: const EdgeInsets.fromLTRB(24, 18, 24, 8),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                if (_serverError case final message?) ...[
                                  _ErrorBanner(message: message),
                                  const SizedBox(height: 14),
                                ],
                                if (_isVideoRemakeOnly || _isVideoUpscaleOnly)
                                  Align(
                                    alignment: Alignment.topLeft,
                                    child: ConstrainedBox(
                                      constraints: const BoxConstraints(
                                        maxWidth: 760,
                                      ),
                                      child: SizedBox(
                                        width: double.infinity,
                                        child: left,
                                      ),
                                    ),
                                  )
                                else if (twoColumns)
                                  Row(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Expanded(child: left),
                                      const SizedBox(width: 28),
                                      Expanded(child: right),
                                    ],
                                  )
                                else ...[
                                  left,
                                  const SizedBox(height: 10),
                                  right,
                                ],
                                const SizedBox(height: 8),
                                TextButton(
                                  onPressed: _busy
                                      ? null
                                      : () => setState(() {
                                          _showAdvancedSettings =
                                              !_showAdvancedSettings;
                                        }),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Text(tr('高级设置')),
                                      const SizedBox(width: 4),
                                      GlyphIcon(
                                        _showAdvancedSettings
                                            ? Glyphs.chevronDown
                                            : Glyphs.chevronForward,
                                        size: 16,
                                        color: colors.onSurfaceVariant,
                                      ),
                                    ],
                                  ),
                                ),
                                if (_showAdvancedSettings) ...[
                                  const SizedBox(height: 4),
                                  if (_showsVideoAudioVae && !_dwdModeEnabled)
                                    _AssetSelectField(
                                      label: tr('视频 VAE 解码器'),
                                      value: _videoVaeDecodeController.text,
                                      assets:
                                          _controller.modelAssets?.vaes ??
                                          const <CoreModelAsset>[],
                                      enabled: !_busy,
                                      emptyLabel: tr('选择视频 VAE 解码器'),
                                      dialogTitle: tr('选择视频 VAE 解码器文件'),
                                      onChanged: (value) => _setTextValue(
                                        _videoVaeDecodeController,
                                        value,
                                      ),
                                    ),
                                  _LabeledField(
                                    controller: _extraArgsController,
                                    label: tr('其他启动参数（可选，每行一个）'),
                                    hint: '',
                                    maxLines: 4,
                                    enabled: !_busy,
                                  ),
                                ],
                              ],
                            ),
                          );
                        },
                      ),
                    ),
                    const Divider(height: 1),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(24, 12, 24, 20),
                      child: Row(
                        children: [
                          if (_editing)
                            OutlinedButton(
                              onPressed: _busy ? null : _delete,
                              child: Text(tr('删除')),
                            ),
                          const Spacer(),
                          OutlinedButton(
                            onPressed: _busy
                                ? null
                                : () => Navigator.of(context).pop(),
                            child: Text(tr('取消')),
                          ),
                          const SizedBox(width: 10),
                          FilledButton(
                            onPressed: _busy ? null : _save,
                            child: Text(_busy ? tr('保存中…') : tr('保存')),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        );
      },
    );
  }

  Widget _videoModeCard(
    BuildContext context, {
    required Key key,
    required Key checkKey,
    required String title,
    required String subtitle,
    required bool selected,
    required VoidCallback onTap,
  }) {
    final colors = context.colorScheme;
    return Semantics(
      selected: selected,
      child: PressRegion(
        key: key,
        onTap: _busy ? null : onTap,
        fill: colors.surfaceContainerHighest.withValues(alpha: 0.25),
        overlay: PressRegion.hoverOverlay,
        shape: AppShape.all(12),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 12, 12, 12),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyle.subheadline
                          .of(context, emphasized: true)
                          .copyWith(color: colors.onSurface),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      subtitle,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyle.footnote
                          .of(context)
                          .copyWith(color: colors.onSurfaceVariant),
                    ),
                  ],
                ),
              ),
              if (selected) ...[
                const SizedBox(width: 8),
                SelectionBadge(key: checkKey),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildLeftColumn(BuildContext context, ColorScheme colors) {
    final sectionStyle = AppTextStyle.subheadline
        .of(context, emphasized: true)
        .copyWith(color: colors.onSurfaceVariant);
    final models = _controller.modelAssets?.models ?? const <CoreModelAsset>[];
    final modelChoices = _isVideoRemakeOnly
        ? _remakeModelChoices(models)
        : models;
    final textEncoders =
        _controller.modelAssets?.textEncoders ?? const <CoreModelAsset>[];
    final vaes = _controller.modelAssets?.vaes ?? const <CoreModelAsset>[];
    final loras = _controller.modelAssets?.loras ?? const <CoreModelAsset>[];
    final upscalers =
        _controller.modelAssets?.upscalers ?? const <CoreModelAsset>[];
    final latentUpscalers =
        _controller.modelAssets?.latentUpscalers ?? const <CoreModelAsset>[];
    final dwdAdapters = <CoreModelAsset>[
      ...models.where((asset) => _isDwdAdapterName(asset.name)),
      ...loras.where((asset) => _isDwdAdapterName(asset.name)),
    ];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _LabeledField(
          controller: _nameController,
          label: tr('名称（必填）'),
          hint: '',
          enabled: !_busy,
          errorText: _errors['name'],
          onChanged: (_) => _clearError('name'),
        ),
        _LabeledField(
          controller: _descriptionController,
          label: tr('说明（可选）'),
          hint: '',
          maxLines: 2,
          enabled: !_busy,
        ),
        if (_showsVideoMode) ...[
          const SizedBox(height: 4),
          Text(tr('视频模式'), style: sectionStyle),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: _videoModeCard(
                  context,
                  key: const Key('video-mode-ordinary'),
                  checkKey: const Key('video-mode-ordinary-check'),
                  title: tr('普通'),
                  subtitle: tr('标准 H3 视频（Video VAE）'),
                  selected: !_videoModeDwd,
                  onTap: () => _setVideoMode(dwd: false),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _videoModeCard(
                  context,
                  key: const Key('video-mode-dwd'),
                  checkKey: const Key('video-mode-dwd-check'),
                  title: 'DWD',
                  subtitle: tr('pi-H3 1.5 · 需 FL2VA 主模型'),
                  selected: _videoModeDwd,
                  onTap: () => _setVideoMode(dwd: true),
                ),
              ),
            ],
          ),
          if (_errors['videoMode'] case final message?) ...[
            const SizedBox(height: 6),
            Text(
              message,
              style: AppTextStyle.footnote
                  .of(context)
                  .copyWith(color: colors.error),
            ),
          ],
        ],
        if (_isVideoRemakeOnly) ...[
          const SizedBox(height: 4),
          Text(tr('用途（固定）'), style: sectionStyle),
          const SizedBox(height: 8),
          Wrap(
            children: [
              Chip(label: tr('视频编辑'), selected: true, onPressed: null),
            ],
          ),
          const SizedBox(height: 18),
          Text(tr('编辑方式'), style: sectionStyle),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: _videoModeCard(
                  context,
                  key: const Key('remake-mode-swap'),
                  checkKey: const Key('remake-mode-swap-check'),
                  title: 'Swap',
                  subtitle: tr('角色 / 主体替换'),
                  selected: _remakeMode == 'swap',
                  onTap: () => _setRemakeMode('swap'),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _videoModeCard(
                  context,
                  key: const Key('remake-mode-edit'),
                  checkKey: const Key('remake-mode-edit-check'),
                  title: 'Edit',
                  subtitle: tr('视频内容编辑'),
                  selected: _remakeMode == 'edit',
                  onTap: () => _setRemakeMode('edit'),
                ),
              ),
            ],
          ),
        ] else if (_isVideoUpscaleOnly) ...[
          const SizedBox(height: 4),
          Text(tr('用途（固定）'), style: sectionStyle),
          const SizedBox(height: 8),
          Wrap(
            children: [
              Chip(label: tr('视频高清化'), selected: true, onPressed: null),
            ],
          ),
          const SizedBox(height: 18),
          Text(tr('高清化方式'), style: sectionStyle),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: _videoModeCard(
                  context,
                  key: const Key('upscale-mode-relayvsr'),
                  checkKey: const Key('upscale-mode-relayvsr-check'),
                  title: 'RelayVSR',
                  subtitle: tr('快速像素放大'),
                  selected: _upscaleMode == 'relayvsr',
                  onTap: () => _setUpscaleMode('relayvsr'),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _videoModeCard(
                  context,
                  key: const Key('upscale-mode-seedvr2'),
                  checkKey: const Key('upscale-mode-seedvr2-check'),
                  title: 'SeedVR2',
                  subtitle: tr('高质量像素放大'),
                  selected: _upscaleMode == 'seedvr2',
                  onTap: () => _setUpscaleMode('seedvr2'),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _videoModeCard(
                  context,
                  key: const Key('upscale-mode-taomate'),
                  checkKey: const Key('upscale-mode-taomate-check'),
                  title: 'TaoMate-RefVSR',
                  subtitle: tr('2K 参考潜空间'),
                  selected: _upscaleMode == 'taomate',
                  onTap: () => _setUpscaleMode('taomate'),
                ),
              ),
            ],
          ),
        ] else ...[
          SizedBox(height: _showsVideoMode ? 18 : 4),
          Text(tr('用途（至少选择一个）'), style: sectionStyle),
          const SizedBox(height: 8),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              for (final use in _controller.capabilities.where(
                (use) => use.id != 'render',
              ))
                _useChip(context, use),
            ],
          ),
          if (_errors['uses'] case final message?) ...[
            const SizedBox(height: 6),
            Text(
              message,
              style: AppTextStyle.footnote
                  .of(context)
                  .copyWith(color: colors.error),
            ),
          ],
        ],
        const SizedBox(height: 18),
        if (!_isVideoUpscaleOnly)
          _AssetSelectField(
            label: tr('模型'),
            value: _checkpointController.text,
            assets: modelChoices,
            enabled: !_busy,
            emptyLabel: tr('选择模型'),
            dialogTitle: tr('选择模型文件'),
            onChanged: _setModelValue,
          ),
        if (_isVideoUpscaleOnly) ...[
          if (_upscaleMode == 'taomate') ...[
            _AssetSelectField(
              label: tr('基础模型（H3-Ref2VA）'),
              value: _checkpointController.text,
              assets: _taomateBaseChoices(models),
              enabled: !_busy,
              emptyLabel: tr('选择基础模型'),
              dialogTitle: tr('选择 H3-Ref2VA 基础模型文件'),
              onChanged: (value) {
                _setTextValue(_checkpointController, value);
                _clearError('upscale');
              },
            ),
            _AssetSelectField(
              label: tr('文本编码器'),
              value: _textEncoderController.text,
              assets: textEncoders,
              enabled: !_busy,
              emptyLabel: tr('选择文本编码器'),
              dialogTitle: tr('选择文本编码器文件'),
              onChanged: (value) {
                _setTextValue(_textEncoderController, value);
                _clearError('upscale');
              },
            ),
            _AssetSelectField(
              label: tr('视频 VAE'),
              value: _videoVaeController.text,
              assets: vaes,
              enabled: !_busy,
              emptyLabel: tr('选择视频 VAE'),
              dialogTitle: tr('选择视频 VAE 文件'),
              onChanged: (value) {
                _setTextValue(_videoVaeController, value);
                _clearError('upscale');
              },
            ),
            _AssetSelectField(
              label: tr('音频 VAE'),
              value: _audioVaeController.text,
              assets: vaes,
              enabled: !_busy,
              emptyLabel: tr('选择音频 VAE'),
              dialogTitle: tr('选择音频 VAE 文件'),
              onChanged: (value) {
                _setTextValue(_audioVaeController, value);
                _clearError('upscale');
              },
            ),
            _AssetSelectField(
              label: tr('TaoMate 上采样器'),
              value: _taomateUpsamplerController.text,
              assets: _taomateUpsamplerChoices(latentUpscalers),
              enabled: !_busy,
              emptyLabel: tr('选择 TaoMate 上采样器'),
              dialogTitle: tr('选择 TaoMate 上采样器文件'),
              onChanged: (value) {
                _setUpscaleFile(
                  _taomateUpsamplerController,
                  value,
                  taomate: true,
                );
              },
            ),
            _buildUpscaleScaleSelect(
              key: const Key('taomate-scale-select'),
              label: tr('上采样倍率'),
              value: _taomateUpscaleScale,
              taomate: true,
            ),
            _AssetSelectField(
              label: tr('适配器'),
              value: _taomateAdapterController.text,
              assets: loras,
              enabled: !_busy,
              emptyLabel: tr('选择适配器'),
              dialogTitle: tr('选择 TaoMate 适配器文件'),
              onChanged: (value) {
                _setTextValue(_taomateAdapterController, value);
                _clearError('upscale');
              },
            ),
          ] else ...[
            _AssetSelectField(
              label: tr('放大模型'),
              value: _upscaleModelController.text,
              assets: _pixelUpscalerChoices(upscalers),
              enabled: !_busy,
              emptyLabel: tr('选择放大模型'),
              dialogTitle: tr('选择放大模型文件'),
              onChanged: (value) {
                _setUpscaleFile(_upscaleModelController, value, taomate: false);
              },
            ),
            _AssetSelectField(
              label: tr('放大 VAE'),
              value: _upscaleVaeController.text,
              assets: vaes,
              enabled: !_busy,
              emptyLabel: tr('选择放大 VAE'),
              dialogTitle: tr('选择放大 VAE 文件'),
              onChanged: (value) {
                _setUpscaleFile(_upscaleVaeController, value, taomate: false);
              },
            ),
            _buildUpscaleScaleSelect(
              key: const Key('upscale-scale-select'),
              label: tr('放大倍率'),
              value: _pixelUpscaleScale,
              taomate: false,
            ),
          ],
          if (_errors['upscale'] case final message?) ...[
            const SizedBox(height: 2),
            Text(
              message,
              style: AppTextStyle.footnote
                  .of(context)
                  .copyWith(color: colors.error),
            ),
          ],
        ],
        if (_isVideoRemakeOnly) ...[
          if (_errors['remakeModel'] case final message?) ...[
            const SizedBox(height: 2),
            Text(
              message,
              style: AppTextStyle.footnote
                  .of(context)
                  .copyWith(color: colors.error),
            ),
          ],
          const SizedBox(height: 6),
          Text(
            tr('采样和重制参数使用 Tela viggle-remake 预设；引导视频、参考图和提示词在生成任务中提供。'),
            style: AppTextStyle.footnote
                .of(context)
                .copyWith(color: colors.onSurfaceVariant),
          ),
        ] else if (!_isVideoUpscaleOnly)
          _AssetSelectField(
            label: tr('文本编码器'),
            value: _textEncoderController.text,
            assets: textEncoders,
            enabled: !_busy,
            emptyLabel: tr('选择文本编码器'),
            dialogTitle: tr('选择文本编码器文件'),
            onChanged: (value) => _setTextValue(_textEncoderController, value),
          ),
        if (_showsImageVae)
          _AssetSelectField(
            label: tr('图像 VAE'),
            value: _imageVaeController.text,
            assets: vaes,
            enabled: !_busy,
            emptyLabel: tr('选择图像 VAE'),
            dialogTitle: tr('选择图像 VAE 文件'),
            onChanged: (value) => _setTextValue(_imageVaeController, value),
          ),
        if (_dwdModeEnabled)
          _AssetSelectField(
            label: tr('DWD 适配器'),
            value: _dwdAdapterController.text,
            assets: dwdAdapters,
            enabled: !_busy,
            emptyLabel: tr('选择 DWD 适配器'),
            dialogTitle: tr('选择 DWD 适配器文件'),
            onChanged: _setDwdAdapter,
          ),
        if (_showsVideoAudioVae) ...[
          if (!_dwdModeEnabled) ...[
            _AssetSelectField(
              label: tr('视频 VAE'),
              value: _videoVaeController.text,
              assets: vaes,
              enabled: !_busy,
              emptyLabel: tr('选择视频 VAE'),
              dialogTitle: tr('选择视频 VAE 文件'),
              onChanged: (value) => _setTextValue(_videoVaeController, value),
            ),
          ],
          _AssetSelectField(
            label: tr('音频 VAE'),
            value: _audioVaeController.text,
            assets: vaes,
            enabled: !_busy,
            emptyLabel: tr('选择音频 VAE'),
            dialogTitle: tr('选择音频 VAE 文件'),
            onChanged: (value) => _setTextValue(_audioVaeController, value),
          ),
        ],
      ],
    );
  }

  List<CoreModelAsset> _remakeModelChoices(List<CoreModelAsset> models) {
    final remake = models
        .where((asset) {
          final name = _fileDisplayName(asset.name).toLowerCase();
          return name.contains('viggle') && name.contains('remake');
        })
        .toList(growable: false);
    final matching = remake
        .where((asset) {
          final name = _fileDisplayName(asset.name).toLowerCase();
          return name.contains(_remakeMode);
        })
        .toList(growable: false);
    if (matching.isNotEmpty) return matching;
    if (remake.isNotEmpty) return remake;
    return models;
  }

  List<CoreModelAsset> _pixelUpscalerChoices(List<CoreModelAsset> upscalers) {
    final expected = _upscaleMode == 'seedvr2' ? 'seedvr2' : 'relayvsr';
    final matching = upscalers
        .where((asset) {
          final name = _fileDisplayName(asset.name).toLowerCase();
          return name.contains(expected);
        })
        .toList(growable: false);
    return matching.isNotEmpty ? matching : upscalers;
  }

  List<CoreModelAsset> _taomateBaseChoices(List<CoreModelAsset> models) {
    final matching = models
        .where((asset) {
          final name = _fileDisplayName(asset.name).toLowerCase();
          return name.contains('ref2va');
        })
        .toList(growable: false);
    return matching.isNotEmpty ? matching : models;
  }

  List<CoreModelAsset> _taomateUpsamplerChoices(
    List<CoreModelAsset> latentUpscalers,
  ) {
    return latentUpscalers
        .where((asset) {
          final name = _fileDisplayName(asset.name).toLowerCase();
          return (name.contains('taomate') ||
                  name.contains('refvsr') ||
                  name.contains('upsampler')) &&
              !name.contains('minimax_h3_latent');
        })
        .toList(growable: false);
  }

  List<CoreModelAsset> _h3LatentUpscalerChoices(
    List<CoreModelAsset> latentUpscalers,
  ) {
    return latentUpscalers
        .where((asset) {
          final name = _fileDisplayName(asset.name).toLowerCase();
          return !name.contains('taomate') &&
              !name.contains('refvsr') &&
              !name.contains('upsampler');
        })
        .toList(growable: false);
  }

  Widget _buildUpscaleScaleSelect({
    required Key key,
    required String label,
    required String value,
    required bool taomate,
  }) {
    return _LabeledControl(
      label: label,
      child: Wrap(
        key: key,
        crossAxisAlignment: WrapCrossAlignment.center,
        spacing: 8,
        runSpacing: 6,
        children: [
          for (final option in const ['2', '4'])
            Chip(
              label: '${option}x',
              selected: value == option,
              onPressed: _busy
                  ? null
                  : () => _setUpscaleScale(taomate: taomate, value: option),
            ),
        ],
      ),
    );
  }

  Widget _buildSamplerSelect(BuildContext context) {
    final colors = context.colorScheme;
    final current = _samplerController.text.trim();
    final options = [
      if (current.isNotEmpty && !_samplerOptions.contains(current)) current,
      ..._samplerOptions,
    ];
    return _LabeledControl(
      label: tr('采样器'),
      child: PopupAnchor(
        targetBuilder: (open) => SizedBox(
          width: double.infinity,
          height: _formControlHeight,
          child: OutlinedButton(
            key: const Key('sampler-select'),
            onPressed: _busy ? null : open,
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    current.isEmpty ? 'euler' : current,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                const SizedBox(width: 4),
                GlyphIcon(
                  Glyphs.chevronDown,
                  size: 16,
                  color: colors.onSurfaceVariant,
                ),
              ],
            ),
          ),
        ),
        popupBuilder: (context) => PopupMenu(
          items: [
            for (final option in options)
              PopupMenuItem(
                label: option,
                checked: option == current,
                onPressed: _busy
                    ? null
                    : () => _setTextValue(_samplerController, option),
              ),
          ],
        ),
      ),
    );
  }

  Widget _buildRightColumn(BuildContext context, ColorScheme colors) {
    final sectionStyle = AppTextStyle.subheadline
        .of(context, emphasized: true)
        .copyWith(color: colors.onSurfaceVariant);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text('LoRA', style: sectionStyle),
        const SizedBox(height: 8),
        if (_loraDrafts.isEmpty)
          _buildAddLoraCard(context, tr('＋ 添加 LoRA'))
        else ...[
          for (var index = 0; index < _loraDrafts.length; index++) ...[
            _buildLoraEditor(context, index, colors),
            if (index != _loraDrafts.length - 1) const SizedBox(height: 8),
          ],
          const SizedBox(height: 8),
          _buildAddLoraCard(context, tr('＋ 继续添加 LoRA')),
        ],
        if (_showsSamplingParameters) ...[
          const SizedBox(height: 16),
          Text(tr('采样参数'), style: sectionStyle),
          const SizedBox(height: 8),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(child: _buildSamplerSelect(context)),
              const SizedBox(width: 12),
              Expanded(
                child: _LabeledField(
                  controller: _cfgController,
                  label: 'CFG',
                  hint: '',
                  enabled: !_busy,
                  errorText: _errors['cfg'],
                  onChanged: (_) => _clearError('cfg'),
                ),
              ),
            ],
          ),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: _LabeledField(
                  controller: _stepsController,
                  label: tr('步数'),
                  hint: '',
                  enabled: !_busy,
                  errorText: _errors['steps'],
                  onChanged: (_) =>
                      _clearErrors(const ['steps', 'knots', 'latentUpscaler']),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: _LabeledField(
                  controller: _shiftController,
                  label: tr('Shift（视频/音频）'),
                  hint: '',
                  enabled: !_busy,
                ),
              ),
            ],
          ),
          TextButton(
            onPressed: _busy
                ? null
                : () => setState(() {
                    _showCustomSigma = !_showCustomSigma;
                    _errors = Map<String, String>.from(_errors)
                      ..remove('latentUpscaler');
                    _serverError = null;
                  }),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(tr('自定义 Sigma')),
                const SizedBox(width: 4),
                GlyphIcon(
                  _showCustomSigma ? Glyphs.chevronDown : Glyphs.chevronForward,
                  size: 16,
                  color: colors.onSurfaceVariant,
                ),
              ],
            ),
          ),
          if (_showCustomSigma)
            _LabeledField(
              controller: _knotsController,
              label: tr('Sigma 序列'),
              hint: '1.0, ..., 0.0',
              enabled: !_busy,
              errorText: _errors['knots'],
              onChanged: (_) =>
                  _clearErrors(const ['steps', 'knots', 'latentUpscaler']),
            ),
          if (_showsLatentUpscaler) ...[
            const SizedBox(height: 8),
            Text(tr('二采'), style: sectionStyle),
            const SizedBox(height: 8),
            Align(
              alignment: Alignment.centerLeft,
              child: Switch(
                key: const Key('latent-upscaler-toggle'),
                value: _latentUpscalerEnabled,
                onChanged: _busy ? null : _setLatentUpscalerEnabled,
                semanticLabel: tr('开启二采'),
              ),
            ),
            if (_latentUpscalerEnabled) ...[
              const SizedBox(height: 12),
              _AssetSelectField(
                label: tr('潜空间放大器'),
                value: _latentUpscalerController.text,
                assets: _h3LatentUpscalerChoices(
                  _controller.modelAssets?.latentUpscalers ??
                      const <CoreModelAsset>[],
                ),
                enabled: !_busy,
                emptyLabel: tr('选择潜空间放大器'),
                dialogTitle: tr('选择 H3 潜空间放大器文件'),
                onChanged: (value) {
                  _setTextValue(_latentUpscalerController, value);
                  _clearError('latentUpscaler');
                },
              ),
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: _LabeledField(
                      controller: _latentFirstStepController,
                      label: tr('一采步数'),
                      hint: '',
                      enabled: !_busy,
                      onChanged: (_) => _clearError('latentUpscaler'),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: _LabeledField(
                      controller: _latentSecondStepController,
                      label: tr('二采步数'),
                      hint: '',
                      enabled: !_busy,
                      onChanged: (_) => _clearError('latentUpscaler'),
                    ),
                  ),
                ],
              ),
              _LabeledField(
                controller: _latentScaleController,
                label: tr('二采倍率'),
                hint: tr('例如 2'),
                enabled: !_busy,
                onChanged: (_) => _clearError('latentUpscaler'),
              ),
              if (_errors['latentUpscaler'] case final message?) ...[
                Text(
                  message,
                  style: AppTextStyle.footnote
                      .of(context)
                      .copyWith(color: colors.error),
                ),
                const SizedBox(height: 8),
              ],
            ],
          ],
          if (_showsLatentUpscaler) ...[
            const SizedBox(height: 20),
            Text(tr('自定义长视频分窗'), style: sectionStyle),
            const SizedBox(height: 8),
            Align(
              alignment: Alignment.centerLeft,
              child: Switch(
                key: const Key('window-config-toggle'),
                value: _windowConfigEnabled,
                onChanged: _busy ? null : _setWindowConfigEnabled,
                semanticLabel: tr('自定义长视频分窗'),
              ),
            ),
            if (_windowConfigEnabled) ...[
              const SizedBox(height: 12),
              _LabeledField(
                controller: _windowFramesController,
                label: tr('窗口帧数'),
                hint: tr('例如 124'),
                enabled: !_busy,
              ),
              _LabeledField(
                controller: _windowOverlapController,
                label: tr('窗口重叠帧数'),
                hint: tr('例如 22'),
                enabled: !_busy,
              ),
              _LabeledField(
                controller: _windowBlendController,
                label: tr('窗口融合方式'),
                hint: tr('例如 warmup:4:5'),
                enabled: !_busy,
              ),
              _LabeledField(
                controller: _windowRopeController,
                label: tr('窗口 RoPE'),
                hint: 'local / global',
                enabled: !_busy,
              ),
            ],
          ],
        ],
      ],
    );
  }

  Widget _buildAddLoraCard(BuildContext context, String label) {
    final colors = context.colorScheme;
    return SizedBox(
      width: double.infinity,
      child: PressRegion(
        key: const Key('lora-add-card'),
        onTap: _busy ? null : _addLora,
        fill: colors.surfaceContainerHighest.withValues(alpha: 0.2),
        overlay: PressRegion.hoverOverlay,
        shape: AppShape.all(12),
        child: CustomPaint(
          painter: _DashedRRectPainter(color: colors.outline),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 14),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Text(
                  label,
                  style: AppTextStyle.subheadline
                      .of(context)
                      .copyWith(color: colors.primary),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildLoraEditor(BuildContext context, int index, ColorScheme colors) {
    final draft = _loraDrafts[index];
    final loras = (_controller.modelAssets?.loras ?? const <CoreModelAsset>[])
        .where((asset) => !_isDwdAdapterName(asset.name))
        .toList(growable: false);
    return Surface(
      color: colors.surfaceContainerHighest.withValues(alpha: 0.35),
      shape: AppShape.all(12),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 6, 12, 4),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Text(
                  'LoRA ${index + 1}',
                  style: AppTextStyle.subheadline.of(context, emphasized: true),
                ),
                const Spacer(),
                TextButton(
                  onPressed: _busy ? null : () => _removeLora(index),
                  child: Text(tr('移除')),
                ),
              ],
            ),
            _AssetSelectField(
              label: tr('文件'),
              value: draft.fileController.text,
              assets: loras,
              enabled: !_busy,
              emptyLabel: tr('选择 LoRA'),
              dialogTitle: tr('选择 LoRA 文件'),
              onChanged: (value) => _setLoraFile(index, value),
            ),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: _LabeledField(
                    controller: draft.strengthController,
                    label: tr('强度'),
                    hint: '',
                    enabled: !_busy,
                    errorText: _errors['lora.strength.$index'],
                    onChanged: (_) => _clearError('lora.strength.$index'),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: _LabeledControl(
                    label: tr('方式'),
                    child: _buildLoraModeMenu(context, index),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildLoraModeMenu(BuildContext context, int index) {
    final draft = _loraDrafts[index];
    final colors = context.colorScheme;
    return Align(
      alignment: Alignment.centerLeft,
      child: PopupAnchor(
        targetBuilder: (open) => SizedBox(
          height: _formControlHeight,
          child: TextButton(
            onPressed: _busy ? null : open,
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(draft.mode.isEmpty ? tr('默认') : draft.mode),
                const SizedBox(width: 2),
                GlyphIcon(
                  Glyphs.chevronDown,
                  size: 16,
                  color: colors.onSurfaceVariant,
                ),
              ],
            ),
          ),
        ),
        popupBuilder: (context) => PopupMenu(
          items: [
            for (final option in const ['', 'fold', 'branch', 'ref'])
              PopupMenuItem(
                label: option.isEmpty ? tr('默认') : option,
                checked: draft.mode == option,
                onPressed: _busy ? null : () => _setLoraMode(index, option),
              ),
          ],
        ),
      ),
    );
  }
}

class _LoraDraft {
  _LoraDraft({String file = '', String strength = '', this.mode = ''})
    : fileController = TextEditingController(text: file),
      strengthController = TextEditingController(text: strength);

  final TextEditingController fileController;
  final TextEditingController strengthController;
  String mode;

  void dispose() {
    fileController.dispose();
    strengthController.dispose();
  }
}

class _LabeledControl extends StatelessWidget {
  const _LabeledControl({required this.label, required this.child});

  final String label;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            style: telaLabelStyle(context)
                .copyWith(color: colors.onSurfaceVariant),
          ),
          const SizedBox(height: 6),
          child,
        ],
      ),
    );
  }
}

class _AssetSelectField extends StatefulWidget {
  const _AssetSelectField({
    required this.label,
    required this.value,
    required this.assets,
    required this.onChanged,
    this.enabled = true,
    this.emptyLabel,
    this.dialogTitle,
  });

  final String label;
  final String value;
  final List<CoreModelAsset> assets;
  final ValueChanged<String?> onChanged;
  final bool enabled;
  final String? emptyLabel;
  final String? dialogTitle;

  @override
  State<_AssetSelectField> createState() => _AssetSelectFieldState();
}

class _AssetSelectFieldState extends State<_AssetSelectField> {
  bool _picking = false;

  String _displayLabel() {
    final value = widget.value;
    if (value.isEmpty) return widget.emptyLabel ?? tr('未选择');
    for (final asset in widget.assets) {
      if (asset.path == value) return asset.name;
    }
    return _fileDisplayName(value);
  }

  String _tooltipLabel() {
    final value = widget.value;
    if (value.isEmpty) return widget.emptyLabel ?? tr('未选择');
    for (final asset in widget.assets) {
      if (asset.path == value) return asset.name;
    }
    return value;
  }

  Future<void> _pickFile() async {
    if (_picking || !widget.enabled) return;
    setState(() => _picking = true);
    try {
      final selected = await TelaNativePathPicker.pickFile(
        title: widget.dialogTitle ?? tr('选择文件'),
        extensions: const ['safetensors'],
        initialDirectory: TelaNativePathPicker.initialDirectoryFor(
          widget.value,
        ),
      );
      if (selected != null && selected.isNotEmpty) {
        widget.onChanged(selected);
      }
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final current = widget.value;
    final dropdown = PopupAnchor(
      targetBuilder: (open) => SizedBox(
        width: double.infinity,
        height: _formControlHeight,
        child: HoverTooltip(
          message: _tooltipLabel(),
          child: OutlinedButton(
            onPressed: widget.enabled && !_picking ? open : null,
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    _displayLabel(),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                const SizedBox(width: 4),
                GlyphIcon(
                  Glyphs.chevronDown,
                  size: 16,
                  color: colors.onSurfaceVariant,
                ),
              ],
            ),
          ),
        ),
      ),
      popupBuilder: (context) => _AssetChoiceMenu(
        assets: widget.assets,
        value: current,
        onSelected: (value) {
          widget.onChanged(value);
        },
      ),
    );
    final picker = SizedBox(
      height: _formControlHeight,
      child: OutlinedButton(
        onPressed: widget.enabled && !_picking ? _pickFile : null,
        child: Text(tr('选择其他文件')),
      ),
    );
    return _LabeledControl(
      label: widget.label,
      child: LayoutBuilder(
        builder: (context, constraints) {
          if (constraints.maxWidth < 360) {
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [dropdown, const SizedBox(height: 6), picker],
            );
          }
          return Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(child: dropdown),
              const SizedBox(width: 8),
              picker,
            ],
          );
        },
      ),
    );
  }
}

class _AssetChoiceMenu extends StatelessWidget {
  const _AssetChoiceMenu({
    required this.assets,
    required this.value,
    required this.onSelected,
  });

  final List<CoreModelAsset> assets;
  final String value;
  final ValueChanged<String?> onSelected;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final hasCurrent = value.isNotEmpty;
    final currentIsListed = assets.any((asset) => asset.path == value);
    final screen = MediaQuery.sizeOf(context);
    final width = math.min(480.0, math.max(260.0, screen.width - 64));
    final height = math.min(480.0, math.max(160.0, screen.height - 96));
    final entries = [
      (label: tr('不选择'), path: null as String?, selected: value.isEmpty),
      if (hasCurrent && !currentIsListed)
        (label: value, path: value, selected: true),
      for (final asset in assets)
        (label: asset.name, path: asset.path, selected: asset.path == value),
    ];
    return Surface(
      color: colors.surfaceContainerHigh,
      shape: AppShape.all(12),
      elevation: 16,
      clipBehavior: Clip.antiAlias,
      child: SizedBox(
        key: const Key('asset-choice-menu'),
        width: width,
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: height),
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                for (final entry in entries)
                  Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 6,
                      vertical: 1,
                    ),
                    child: HoverTooltip(
                      message: entry.label,
                      child: PressRegion(
                        onTap: () {
                          onSelected(entry.path);
                          Navigator.of(context).pop();
                        },
                        fill: const Color(0x00000000),
                        overlay: PressRegion.hoverOverlay,
                        shape: AppShape.all(8),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 9,
                          ),
                          child: Row(
                            children: [
                              SizedBox(
                                width: 22,
                                child: entry.selected
                                    ? GlyphIcon(
                                        Glyphs.check,
                                        size: 16,
                                        color: colors.primary,
                                      )
                                    : null,
                              ),
                              const SizedBox(width: 6),
                              Expanded(
                                child: Text(
                                  entry.label,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: AppTextStyle.subheadline
                                      .of(context)
                                      .copyWith(color: colors.onSurface),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _LabeledField extends StatelessWidget {
  const _LabeledField({
    required this.controller,
    required this.label,
    required this.hint,
    this.maxLines = 1,
    this.enabled = true,
    this.errorText,
    this.onChanged,
    this.obscureText = false,
  });

  final TextEditingController controller;
  final String label;
  final String hint;
  final int maxLines;
  final bool enabled;
  final String? errorText;
  final ValueChanged<String>? onChanged;
  final bool obscureText;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            style: telaLabelStyle(context)
                .copyWith(color: colors.onSurfaceVariant),
          ),
          const SizedBox(height: 6),
          TextField(
            controller: controller,
            maxLines: maxLines,
            enabled: enabled,
            onChanged: onChanged,
            obscureText: obscureText,
            decoration: InputDecoration(
              hint: hint.isEmpty ? null : buildInputHint(context, hint),
              errorText: errorText,
            ),
          ),
        ],
      ),
    );
  }
}

class _SettingsPage extends StatefulWidget {
  const _SettingsPage({required this.controller, this.runtime});

  final CoreController controller;
  final AppRuntime? runtime;

  @override
  State<_SettingsPage> createState() => _SettingsPageState();
}

class _SettingsPageState extends State<_SettingsPage> {
  final _exeController = TextEditingController();
  final _modelsDirController = TextEditingController();
  final _workDirController = TextEditingController();
  final _cacheDirController = TextEditingController();
  final _baseUrlController = TextEditingController();
  final _apiKeyController = TextEditingController();
  final _idleUnloadController = TextEditingController();
  String _mode = 'managed';
  bool _startFree = true;
  bool _allowLocalPaths = false;
  bool _formInitialized = false;
  bool _restarting = false;
  Map<String, String> _errors = const {};

  CoreController get controller => widget.controller;

  @override
  void initState() {
    super.initState();
    if (controller.config != null) {
      _formInitialized = true;
    }
    _syncFromConfig();
  }

  @override
  void dispose() {
    _exeController.dispose();
    _modelsDirController.dispose();
    _workDirController.dispose();
    _cacheDirController.dispose();
    _baseUrlController.dispose();
    _apiKeyController.dispose();
    _idleUnloadController.dispose();
    super.dispose();
  }

  void _syncFromConfig() {
    final data = controller.config?.config;
    _mode = _nested(data, ['tela', 'mode'])?.toString() == 'external'
        ? 'external'
        : 'managed';
    _exeController.text = _nested(data, ['tela', 'exe'])?.toString() ?? '';
    _modelsDirController.text =
        _nested(data, ['tela', 'modelsDir'])?.toString() ?? '';
    _workDirController.text =
        _nested(data, ['tela', 'workDir'])?.toString() ?? '';
    _cacheDirController.text =
        _nested(data, ['tela', 'cacheDir'])?.toString() ?? '';
    _baseUrlController.text =
        _nested(data, ['tela', 'baseUrl'])?.toString() ?? '';
    _apiKeyController.text = '';
    _idleUnloadController.text =
        (_nested(data, ['tela', 'idleUnloadSeconds']) ?? 0).toString();
    _startFree = _nested(data, ['tela', 'startFree']) == true;
    _allowLocalPaths = _nested(data, ['tela', 'allowLocalPaths']) == true;
    _errors = const {};
  }

  void _clearError(String key) {
    if (!_errors.containsKey(key)) return;
    setState(() {
      _errors = Map<String, String>.from(_errors)..remove(key);
    });
  }

  Future<void> _save() async {
    final errors = <String, String>{};
    final exe = normalizePathInput(_exeController.text);
    String baseUrl = '';
    int? idle;
    if (_mode == 'managed') {
      final exeError = validateRequiredText(exe, field: tr('Tela 可执行文件路径'));
      if (exeError != null) errors['exe'] = exeError;
      final cacheDirError = validateAbsolutePath(
        normalizePathInput(_cacheDirController.text),
        label: tr('缓存目录'),
      );
      if (cacheDirError != null) errors['cacheDir'] = cacheDirError;
      final idleError = validateNonNegativeInt(
        _idleUnloadController.text,
        label: tr('空闲卸载时间'),
      );
      if (idleError != null) {
        errors['idleUnload'] = idleError;
      } else {
        idle = int.parse(_idleUnloadController.text.trim());
      }
    } else {
      baseUrl = _baseUrlController.text.trim();
      final urlError = validateHttpUrl(baseUrl);
      if (urlError != null) errors['baseUrl'] = urlError;
    }
    if (errors.isNotEmpty) {
      setState(() => _errors = errors);
      return;
    }
    final tela = <String, dynamic>{'mode': _mode};
    if (_mode == 'managed') {
      tela['exe'] = exe;
      tela['modelsDir'] = _modelsDirController.text.trim();
      tela['workDir'] = _workDirController.text.trim();
      tela['cacheDir'] = normalizePathInput(_cacheDirController.text);
      tela['startFree'] = _startFree;
      tela['allowLocalPaths'] = _allowLocalPaths;
      tela['idleUnloadSeconds'] = idle!;
    } else {
      tela['baseUrl'] = baseUrl;
    }
    final apiKey = _apiKeyController.text.trim();
    if (apiKey.isNotEmpty) tela['apiKey'] = apiKey;
    setState(() {
      _errors = const {};
    });
    final saved = await controller.saveConfig({'tela': tela});
    if (!mounted) return;
    if (saved) {
      setState(_syncFromConfig);
      _showAppBanner(context, tr('配置已保存'));
    }
  }

  Future<void> _restart() async {
    final runtime = widget.runtime;
    if (runtime == null || !runtime.canRestart || _restarting) return;
    setState(() {
      _restarting = true;
    });
    await runtime.restart();
    if (!mounted) return;
    setState(() {
      _restarting = false;
      _syncFromConfig();
    });
    if (mounted) _showAppBanner(context, tr('服务已重启'));
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    if (!_formInitialized && controller.config != null) {
      _formInitialized = true;
      _syncFromConfig();
    }
    final config = controller.config;
    final configPath = config?.configPath ?? controller.configPath;
    final busy =
        controller.loading || controller.actionInProgress || _restarting;
    final canRestart = widget.runtime?.canRestart == true;
    return SafeArea(
      left: false,
      child: ListView(
        padding: _pagePadding,
        children: [
          _PageHeader(
            title: tr('设置'),
            trailing: _RefreshButton(controller: controller),
          ),
          if (controller.error case final message?) ...[
            const SizedBox(height: _sectionGap),
            _ErrorBanner(message: message),
          ],
          const SizedBox(height: _sectionGap),
          Card(
            inert: true,
            padding: const EdgeInsets.all(20),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  tr('Tela 配置'),
                  style: telaCardTitleStyle(context)
                      .copyWith(color: colors.onSurface),
                ),
                const SizedBox(height: 10),
                if (config?.restartRequired == true) ...[
                  Surface(
                    color: colors.tertiaryContainer,
                    shape: AppShape.all(14),
                    child: Padding(
                      padding: const EdgeInsets.all(14),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            tr('配置文件已更新，重启服务后生效。'),
                            style: AppTextStyle.subheadline
                                .of(context)
                                .copyWith(color: colors.onTertiaryContainer),
                          ),
                          if (canRestart) ...[
                            const SizedBox(height: 8),
                            OutlinedButton(
                              onPressed: _restarting ? null : _restart,
                              child: Text(
                                _restarting ? tr('重启中…') : tr('重启服务'),
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 12),
                ],
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        tr('启动方式'),
                        style: AppTextStyle.footnote
                            .of(context)
                            .copyWith(color: colors.onSurfaceVariant),
                      ),
                    ),
                    PopupAnchor(
                      targetBuilder: (open) => TextButton(
                        onPressed: busy ? null : open,
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              _mode == 'external'
                                  ? tr('连接已有 Tela')
                                  : tr('由本应用启动'),
                            ),
                            const SizedBox(width: 2),
                            GlyphIcon(
                              Glyphs.chevronDown,
                              size: 16,
                              color: colors.onSurfaceVariant,
                            ),
                          ],
                        ),
                      ),
                      popupBuilder: (context) => PopupMenu(
                        items: [
                          PopupMenuItem(
                            label: tr('由本应用启动'),
                            checked: _mode == 'managed',
                            onPressed: () => setState(() {
                              _mode = 'managed';
                              _errors = const {};
                            }),
                          ),
                          PopupMenuItem(
                            label: tr('连接已有 Tela'),
                            checked: _mode == 'external',
                            onPressed: () => setState(() {
                              _mode = 'external';
                              _errors = const {};
                            }),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                if (_mode == 'managed') ...[
                  TelaPathField(
                    controller: _exeController,
                    label: tr('Tela 可执行文件（必填，例如 D:\\Tela\\bin\\tela.exe）'),
                    hint: '',
                    kind: TelaPathPickerKind.file,
                    dialogTitle: tr('选择 Tela 可执行文件'),
                    enabled: !busy,
                    errorText: _errors['exe'],
                    onChanged: (_) => _clearError('exe'),
                  ),
                  TelaPathField(
                    controller: _modelsDirController,
                    label: tr('模型目录（可选，可使用 ComfyUI 的模型文件夹）'),
                    hint: '',
                    kind: TelaPathPickerKind.directory,
                    dialogTitle: tr('选择模型目录'),
                    enabled: !busy,
                  ),
                  TelaPathField(
                    controller: _workDirController,
                    label: tr('工作目录（可选）'),
                    hint: '',
                    kind: TelaPathPickerKind.directory,
                    dialogTitle: tr('选择工作目录'),
                    enabled: !busy,
                  ),
                  TelaPathField(
                    controller: _cacheDirController,
                    label: tr('缓存目录（可选，留空使用 Tela 安装目录下的 cache）'),
                    hint: '',
                    kind: TelaPathPickerKind.directory,
                    dialogTitle: tr('选择 Tela 缓存目录'),
                    enabled: !busy,
                    errorText: _errors['cacheDir'],
                    onChanged: (_) => _clearError('cacheDir'),
                  ),
                  _LabeledField(
                    controller: _idleUnloadController,
                    label: tr('空闲卸载时间（秒，必填，0 表示不自动卸载）'),
                    hint: '',
                    enabled: !busy,
                    errorText: _errors['idleUnload'],
                    onChanged: (_) => _clearError('idleUnload'),
                  ),
                  ListRow(
                    title: Text(tr('启动时不加载模型（首次请求时再加载）')),
                    trailing: Switch(
                      value: _startFree,
                      onChanged: busy
                          ? null
                          : (value) => setState(() => _startFree = value),
                    ),
                  ),
                  ListRow(
                    title: Text(tr('允许请求引用本机文件')),
                    trailing: Switch(
                      value: _allowLocalPaths,
                      onChanged: busy
                          ? null
                          : (value) => setState(() => _allowLocalPaths = value),
                    ),
                  ),
                ] else
                  _LabeledField(
                    controller: _baseUrlController,
                    label: tr('已有 Tela 地址（必填，例如 http://127.0.0.1:8765）'),
                    hint: '',
                    enabled: !busy,
                    errorText: _errors['baseUrl'],
                    onChanged: (_) => _clearError('baseUrl'),
                  ),
                _LabeledField(
                  controller: _apiKeyController,
                  label: tr('Tela API Key（可选，留空保持不变）'),
                  hint: '',
                  enabled: !busy,
                  obscureText: true,
                ),
                Align(
                  alignment: Alignment.centerRight,
                  child: FilledButton(
                    onPressed: busy ? null : _save,
                    child: Text(
                      controller.actionInProgress ? tr('保存中…') : tr('保存配置'),
                    ),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: _sectionGap),
          Card(
            inert: true,
            padding: const EdgeInsets.fromLTRB(18, 14, 18, 10),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  tr('服务连接'),
                  style: telaCardTitleStyle(context)
                      .copyWith(color: colors.onSurface),
                ),
                const SizedBox(height: 6),
                ListRow(
                  leading: GlyphIcon(
                    TelaGlyphs.engine,
                    size: 22,
                    color: colors.primary,
                  ),
                  title: Text(tr('服务地址'), style: telaRowTitleStyle(context)),
                  trailing: Text(
                    controller.api.baseUrl,
                    style: telaMetricLabelStyle(context)
                        .copyWith(color: colors.onSurfaceVariant),
                  ),
                ),
                const Divider(),
                ListRow(
                  leading: GlyphIcon(
                    TelaGlyphs.version,
                    size: 22,
                    color: colors.primary,
                  ),
                  title: Text(tr('服务版本'), style: telaRowTitleStyle(context)),
                  trailing: Text(
                    controller.status?.version ?? '—',
                    style: telaMetricLabelStyle(context)
                        .copyWith(color: colors.onSurfaceVariant),
                  ),
                ),
                const Divider(),
                ListRow(
                  leading: GlyphIcon(
                    TelaGlyphs.settings,
                    size: 22,
                    color: colors.primary,
                  ),
                  title: Text(tr('访问令牌'), style: telaRowTitleStyle(context)),
                  trailing: Text(
                    controller.api.token.isEmpty ? tr('未配置') : tr('已配置'),
                    style: telaMetricLabelStyle(context)
                        .copyWith(color: colors.onSurfaceVariant),
                  ),
                ),
                const Divider(),
                ListRow(
                  leading: GlyphIcon(
                    TelaGlyphs.logs,
                    size: 22,
                    color: colors.primary,
                  ),
                  title: Text(tr('配置来源'), style: telaRowTitleStyle(context)),
                  trailing: Text(
                    _connectionSourceLabel(controller.connectionSource),
                    style: telaMetricLabelStyle(context)
                        .copyWith(color: colors.onSurfaceVariant),
                  ),
                ),
                const Divider(),
                ListRow(
                  leading: GlyphIcon(
                    TelaGlyphs.file,
                    size: 22,
                    color: colors.primary,
                  ),
                  title: Text(tr('配置文件'), style: telaRowTitleStyle(context)),
                  subtitle: Text(
                    configPath.isEmpty ? '—' : configPath,
                    style: telaMetricLabelStyle(context)
                        .copyWith(color: colors.onSurfaceVariant),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _TasksPage extends StatefulWidget {
  const _TasksPage({required this.controller});

  final CoreController controller;

  @override
  State<_TasksPage> createState() => _TasksPageState();
}

class _TasksPageState extends State<_TasksPage> {
  String? _selectedId;

  CoreController get controller => widget.controller;

  void _selectTask(String id) {
    setState(() => _selectedId = id);
  }

  CoreTask? _selected(List<CoreTask> tasks) {
    final id = _selectedId;
    if (id == null) return null;
    for (final task in tasks) {
      if (task.id == id) return task;
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final tasks = controller.tasks;
    final selected = _selected(tasks);
    final busy = controller.loading || controller.actionInProgress;
    final profileName = selected?.profileId == null
        ? null
        : controller.profileName(selected!.profileId);
    return SafeArea(
      left: false,
      child: Padding(
        padding: _pagePadding,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _PageHeader(
              title: tr('任务'),
              trailing: _RefreshButton(controller: controller),
            ),
            if (controller.error case final message?) ...[
              const SizedBox(height: _sectionGap),
              _ErrorBanner(message: message),
            ],
            const SizedBox(height: _sectionGap),
            Expanded(
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Expanded(
                    flex: 5,
                    child: Card(
                      inert: true,
                      padding: const EdgeInsets.fromLTRB(18, 14, 18, 10),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            tr('任务队列'),
                            style: telaCardTitleStyle(context)
                                .copyWith(color: colors.onSurface),
                          ),
                          const SizedBox(height: 6),
                          Expanded(
                            child: tasks.isEmpty
                                ? _EmptyState(
                                    message: tr('暂无任务'),
                                    detail: tr('其他程序提交给 Tela Core 的任务会显示在这里。'),
                                    glyph: TelaGlyphs.tasks,
                                    center: true,
                                  )
                                : ListView(
                                    padding: EdgeInsets.zero,
                                    children: [
                                      for (final (index, task)
                                          in tasks.indexed) ...[
                                        ListRow(
                                          leading: GlyphIcon(
                                            TelaGlyphs.tasks,
                                            size: 22,
                                            color: colors.primary,
                                          ),
                                          title: Text(
                                            '${_taskCommandLabel(task.command)} · '
                                            '${_taskStatusLabel(task.status)}',
                                            style: telaRowTitleStyle(
                                              context,
                                            ).copyWith(color: colors.onSurface),
                                          ),
                                          subtitle: Text(
                                            _formatDateTime(task.createdAt),
                                            style: AppTextStyle.footnote
                                                .of(context)
                                                .copyWith(
                                                  color:
                                                      colors.onSurfaceVariant,
                                                ),
                                          ),
                                          trailing: TextButton(
                                            onPressed: () =>
                                                _selectTask(task.id),
                                            child: Text(tr('查看')),
                                          ),
                                        ),
                                        if (index != tasks.length - 1)
                                          const Divider(),
                                      ],
                                    ],
                                  ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(width: _sectionGap),
                  Expanded(
                    flex: 7,
                    child: selected == null
                        ? Card(
                            inert: true,
                            child: _EmptyState(
                              message: tr('选择一个任务'),
                              detail: tr('从左侧列表点击「查看」。'),
                              glyph: TelaGlyphs.tasks,
                              center: true,
                            ),
                          )
                        : _TaskDetailCard(
                            task: selected,
                            profileName: profileName,
                            busy: busy,
                            onCancel: () => controller.cancelTask(selected.id),
                          ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _TaskDetailCard extends StatelessWidget {
  const _TaskDetailCard({
    required this.task,
    required this.profileName,
    required this.busy,
    required this.onCancel,
  });

  final CoreTask task;
  final String? profileName;
  final bool busy;
  final Future<void> Function() onCancel;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final error = task.error;
    return Card(
      inert: true,
      padding: EdgeInsets.zero,
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(18),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    '${_taskCommandLabel(task.command)} · '
                    '${_taskStatusLabel(task.status)}',
                    style: AppTextStyle.title3
                        .of(context, emphasized: true)
                        .copyWith(color: colors.onSurface),
                  ),
                ),
                if (task.isActive)
                  OutlinedButton(
                    onPressed: busy ? null : () => onCancel(),
                    child: Text(tr('取消任务')),
                  ),
              ],
            ),
            const SizedBox(height: 10),
            _TaskInfoRow(label: tr('任务 ID'), value: task.id),
            _TaskInfoRow(label: tr('原始命令'), value: task.command),
            _TaskInfoRow(label: tr('任务参数'), value: _taskArgsSummary(task.args)),
            if (profileName case final name?)
              _TaskInfoRow(label: tr('使用的配置'), value: name),
            if (task.startupArgs.isNotEmpty)
              _TaskInfoRow(
                label: tr('附加模型参数'),
                value: task.startupArgs.join(' '),
              ),
            _TaskInfoRow(
              label: tr('创建时间'),
              value: _formatDateTime(task.createdAt),
            ),
            _TaskInfoRow(
              label: tr('结束时间'),
              value: _formatDateTime(task.finishedAt),
            ),
            _TaskInfoRow(label: tr('退出状态'), value: _taskExitLabel(task)),
            if (error != null)
              _TaskInfoRow(
                label: tr('错误'),
                value: _taskErrorLabel(error),
                error: true,
              ),
            const SizedBox(height: 10),
            _TaskLogBlock(title: tr('输出'), text: task.stdout),
            const SizedBox(height: 8),
            _TaskLogBlock(title: tr('错误输出'), text: task.stderr),
          ],
        ),
      ),
    );
  }
}

class _LogsPage extends StatelessWidget {
  const _LogsPage({required this.controller});

  final CoreController controller;

  @override
  Widget build(BuildContext context) {
    final logs = controller.engineLogs;
    return SafeArea(
      left: false,
      child: Padding(
        padding: _pagePadding,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _PageHeader(
              title: tr('日志'),
              trailing: _RefreshButton(controller: controller),
            ),
            if (controller.error case final message?) ...[
              const SizedBox(height: _sectionGap),
              _ErrorBanner(message: message),
            ],
            const SizedBox(height: _sectionGap),
            Expanded(
              child: Card(
                inert: true,
                padding: const EdgeInsets.fromLTRB(18, 14, 18, 14),
                child: logs.isEmpty
                    ? _EmptyState(
                        message: tr('暂无日志'),
                        detail: tr('启动 Tela 引擎后，这里会显示输出。'),
                        glyph: TelaGlyphs.logs,
                        center: true,
                      )
                    : SingleChildScrollView(
                        child: _TaskLogBlock(text: logs.join('\n')),
                      ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _TaskInfoRow extends StatelessWidget {
  const _TaskInfoRow({
    required this.label,
    required this.value,
    this.error = false,
  });

  final String label;
  final String value;
  final bool error;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 86,
            child: Text(
              label,
              style: telaLabelStyle(context)
                  .copyWith(color: colors.onSurfaceVariant),
            ),
          ),
          Expanded(
            child: Text(
              value,
              style: AppTextStyle.subheadline
                  .of(context)
                  .copyWith(color: error ? colors.error : colors.onSurface),
            ),
          ),
        ],
      ),
    );
  }
}

class _TaskLogBlock extends StatelessWidget {
  const _TaskLogBlock({this.title, required this.text});

  final String? title;
  final String text;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final display = text.isEmpty ? tr('无输出') : _clipLog(text);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (title case final title?) ...[
          Text(
            title,
            style: AppTextStyle.footnote
                .of(context)
                .copyWith(color: colors.onSurfaceVariant),
          ),
          const SizedBox(height: 4),
        ],
        Surface(
          color: colors.surfaceContainerLow,
          shape: AppShape.all(12),
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: SizedBox(
              width: double.infinity,
              child: Text(
                display,
                style: TextStyle(
                  fontFamily: 'Consolas',
                  fontFamilyFallback: const ['Menlo', 'monospace'],
                  fontSize: 12,
                  height: 1.4,
                  color: text.isEmpty
                      ? colors.onSurfaceVariant
                      : colors.onSurface,
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }
}

class _PageHeader extends StatelessWidget {
  const _PageHeader({required this.title, this.trailing});

  final String title;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final trailing = this.trailing;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.center,
      children: [
        Expanded(
          child: Text(
            title,
            style: AppTextStyle.pageTitle
                .of(context)
                .copyWith(color: colors.onSurface),
          ),
        ),
        if (trailing != null) ...[const SizedBox(width: 16), trailing],
      ],
    );
  }
}

class _RefreshButton extends StatelessWidget {
  const _RefreshButton({required this.controller});

  final CoreController controller;

  @override
  Widget build(BuildContext context) {
    final busy = controller.loading || controller.actionInProgress;
    return Tooltip(
      message: tr('刷新 (F5)'),
      child: TonalButton(
        label: busy ? tr('刷新中…') : tr('刷新'),
        onPressed: busy
            ? null
            : () {
                controller.refresh();
              },
      ),
    );
  }
}

class _AiGuideButton extends StatelessWidget {
  const _AiGuideButton({required this.controller});

  final CoreController controller;

  Future<void> _openGuide(BuildContext context) async {
    final guide = buildTelaAiGuide(
      english: TelaStrings.current.isEnglish,
      baseUrl: controller.api.baseUrl,
      configPath: controller.config?.configPath ?? controller.configPath,
    );
    final copied = await showFloatingDialog<bool>(
      context: context,
      child: _AiGuideDialog(guide: guide),
    );
    if (copied == true && context.mounted) {
      _showAppBanner(context, tr('AI 说明书已复制'));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      key: const Key('ai-guide-button'),
      message: tr('查看并复制给 AI 的 Tela Core 使用说明'),
      child: TonalButton(
        glyph: TelaGlyphs.ai,
        label: tr('AI 说明书'),
        onPressed: () => unawaited(_openGuide(context)),
      ),
    );
  }
}

class _AiGuideDialog extends StatelessWidget {
  const _AiGuideDialog({required this.guide});

  final String guide;

  Future<void> _copy(BuildContext context) async {
    await Clipboard.setData(ClipboardData(text: guide));
    if (context.mounted) Navigator.of(context).pop(true);
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return LayoutBuilder(
      builder: (context, constraints) {
        final width = math.min(
          760.0,
          math.max(320.0, constraints.maxWidth - 64),
        );
        final maxHeight = math.min(
          680.0,
          math.max(280.0, constraints.maxHeight - 64),
        );
        return Padding(
          padding: MediaQuery.viewInsetsOf(context),
          child: Center(
            child: SizedBox(
              width: width,
              child: ConstrainedBox(
                constraints: BoxConstraints(maxHeight: maxHeight),
                child: Surface(
                  key: const Key('ai-guide-dialog'),
                  color: colors.surfaceContainerLow,
                  shape: AppShape.all(16),
                  clipBehavior: Clip.antiAlias,
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Padding(
                        padding: const EdgeInsets.fromLTRB(20, 12, 8, 10),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(
                                tr('AI 说明书'),
                                style: AppTextStyle.title3
                                    .of(context, emphasized: true)
                                    .copyWith(color: colors.onSurface),
                              ),
                            ),
                            IconButton(
                              key: const Key('ai-guide-close'),
                              tooltip: tr('关闭'),
                              onPressed: () => Navigator.of(context).pop(false),
                              icon: GlyphIcon(
                                Glyphs.close,
                                size: 18,
                                color: colors.onSurfaceVariant,
                              ),
                            ),
                          ],
                        ),
                      ),
                      const Divider(height: 1),
                      Flexible(
                        child: SingleChildScrollView(
                          padding: const EdgeInsets.fromLTRB(20, 16, 20, 12),
                          child: Surface(
                            color: colors.surfaceContainerHigh,
                            shape: AppShape.all(12),
                            child: Padding(
                              padding: const EdgeInsets.all(14),
                              child: SelectableText(
                                guide,
                                style: AppTextStyle.footnote
                                    .of(context)
                                    .copyWith(
                                      color: colors.onSurface,
                                      height: 1.5,
                                    ),
                              ),
                            ),
                          ),
                        ),
                      ),
                      const Divider(height: 1),
                      Padding(
                        padding: const EdgeInsets.fromLTRB(20, 12, 20, 16),
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.center,
                          children: [
                            Expanded(
                              child: Text(
                                tr('不包含访问令牌；只粘贴给你信任的 AI。'),
                                style: AppTextStyle.caption1
                                    .of(context)
                                    .copyWith(color: colors.onSurfaceVariant),
                              ),
                            ),
                            const SizedBox(width: 12),
                            OutlinedButton(
                              onPressed: () => Navigator.of(context).pop(false),
                              child: Text(tr('关闭')),
                            ),
                            const SizedBox(width: 10),
                            FilledButton.icon(
                              key: const Key('ai-guide-copy'),
                              onPressed: () => unawaited(_copy(context)),
                              icon: GlyphIcon(
                                Glyphs.copy,
                                size: 16,
                                color: colors.onPrimary,
                              ),
                              label: Text(tr('复制说明书')),
                            ),
                          ],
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
}

class _ErrorBanner extends StatelessWidget {
  const _ErrorBanner({required this.message});

  final String message;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return Surface(
      color: colors.errorContainer,
      shape: AppShape.all(14),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Text(
          message,
          style: AppTextStyle.callout
              .of(context)
              .copyWith(color: colors.onErrorContainer),
        ),
      ),
    );
  }
}

class _EmptyState extends StatelessWidget {
  const _EmptyState({
    required this.message,
    this.detail,
    this.glyph,
    this.center = false,
  });

  final String message;
  final String? detail;
  final Glyph? glyph;
  final bool center;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final glyph = this.glyph;
    if (center) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (glyph != null) ...[
              GlyphIcon(glyph, size: 30, color: colors.onSurfaceVariant),
              const SizedBox(height: 12),
            ],
            Text(
              message,
              textAlign: TextAlign.center,
              style: telaRowTitleStyle(context)
                  .copyWith(color: colors.onSurfaceVariant),
            ),
            if (detail case final detail?) ...[
              const SizedBox(height: 3),
              Text(
                detail,
                textAlign: TextAlign.center,
                style: AppTextStyle.footnote
                    .of(context)
                    .copyWith(color: colors.onSurfaceVariant),
              ),
            ],
          ],
        ),
      );
    }
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 14),
      child: Row(
        children: [
          if (glyph != null) ...[
            GlyphIcon(glyph, size: 18, color: colors.onSurfaceVariant),
            const SizedBox(width: 10),
          ],
          Expanded(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  message,
                  style: telaRowTitleStyle(context)
                      .copyWith(color: colors.onSurfaceVariant),
                ),
                if (detail case final detail?) ...[
                  const SizedBox(height: 2),
                  Text(
                    detail,
                    style: AppTextStyle.footnote
                        .of(context)
                        .copyWith(color: colors.onSurfaceVariant),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _DashboardCardHeader extends StatelessWidget {
  const _DashboardCardHeader({
    required this.icon,
    required this.title,
    this.trailing,
  });

  final Glyph icon;
  final String title;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return Row(
      children: [
        GlyphIcon(icon, size: 20, color: colors.primary),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            title,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: telaCardTitleStyle(context)
                .copyWith(color: colors.onSurface),
          ),
        ),
        if (trailing case final trailing?) ...[
          const SizedBox(width: 8),
          trailing,
        ],
      ],
    );
  }
}

class _OverviewDefaultsCard extends StatelessWidget {
  const _OverviewDefaultsCard({
    required this.controller,
    required this.onOpenProfiles,
  });

  final CoreController controller;
  final VoidCallback onOpenProfiles;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final features = controller.features;
    final busy = controller.loading || controller.actionInProgress;
    final defaults = controller.profiles?.defaults ?? const <String, String>{};
    return Card(
      key: const Key('overview-defaults-card'),
      onPressed: onOpenProfiles,
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _DashboardCardHeader(
            icon: TelaGlyphs.profiles,
            title: tr('默认模型'),
            trailing: _cardTrailingAction(context, tr('管理')),
          ),
          const SizedBox(height: 6),
          Expanded(
            child: Column(
              children: [
                for (final (index, use) in _overviewFeatureUses.indexed) ...[
                  Expanded(
                    child: Row(
                      children: [
                        Expanded(
                          flex: 6,
                          child: Align(
                            alignment: Alignment.centerLeft,
                            child: Padding(
                              padding: const EdgeInsets.only(left: 28),
                              child: Text(
                                _capabilityNames[use] ?? use,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                textAlign: TextAlign.left,
                                style: telaRowTitleStyle(context)
                                    .copyWith(color: colors.onSurface),
                              ),
                            ),
                          ),
                        ),
                        Expanded(
                          flex: 5,
                          child: Text(
                            use == 'video.remix' && defaults[use] == null
                                ? tr('跟随源视频')
                                : controller.profileName(defaults[use]),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            textAlign: TextAlign.center,
                            style: AppTextStyle.subheadline
                                .of(context)
                                .copyWith(color: colors.onSurfaceVariant),
                          ),
                        ),
                        SizedBox(
                          width: 64,
                          child: Align(
                            alignment: Alignment.centerRight,
                            child: Padding(
                              padding: const EdgeInsets.only(right: 12),
                              child: _CompactSwitch(
                                key: Key('feature-switch-$use'),
                                value: features.isEnabledForUse(use),
                                semanticLabel: tr('启用{label}', {
                                  'label': _capabilityNames[use] ?? use,
                                }),
                                onChanged: busy
                                    ? null
                                    : (enabled) {
                                        controller.setFeatures(
                                          features.withUseEnabled(use, enabled),
                                        );
                                      },
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  if (index != _overviewFeatureUses.length - 1)
                    const Divider(height: 1),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _CompactSwitch extends StatelessWidget {
  const _CompactSwitch({
    super.key,
    required this.value,
    required this.onChanged,
    this.semanticLabel,
  });

  final bool value;
  final ValueChanged<bool>? onChanged;
  final String? semanticLabel;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final enabled = onChanged != null;
    final on = value ? 1.0 : 0.0;
    final trackColor = enabled
        ? Color.lerp(colors.surfaceContainerHighest, colors.primary, on)!
        : Color.lerp(
            colors.surfaceContainerHighest.withValues(alpha: 0.12),
            colors.onSurface.withValues(alpha: 0.12),
            on,
          )!;
    final thumbColor = enabled
        ? Color.lerp(colors.outline, colors.onPrimary, on)!
        : Color.lerp(
            colors.onSurface.withValues(alpha: 0.38),
            colors.surface,
            on,
          )!;
    void toggle() => onChanged?.call(!value);

    return Semantics(
      label: semanticLabel,
      toggled: value,
      enabled: enabled,
      onTap: enabled ? toggle : null,
      child: MouseRegion(
        cursor: enabled ? SystemMouseCursors.click : MouseCursor.defer,
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: enabled ? toggle : null,
          child: AnimatedContainer(
            width: 52,
            height: 22,
            duration: const Duration(milliseconds: 180),
            curve: Curves.easeOutCubic,
            padding: const EdgeInsets.all(3),
            decoration: ShapeDecoration(
              color: trackColor,
              shape: AppShape.full,
            ),
            child: Align(
              alignment: value ? Alignment.centerRight : Alignment.centerLeft,
              child: AnimatedContainer(
                width: 16,
                height: 16,
                duration: const Duration(milliseconds: 180),
                curve: Curves.easeOutCubic,
                decoration: ShapeDecoration(
                  color: thumbColor,
                  shape: AppShape.full,
                  shadows: [
                    BoxShadow(
                      color: colors.shadow.withValues(alpha: 0.2),
                      offset: const Offset(0, 2),
                      blurRadius: 4,
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _OverviewTasksCard extends StatelessWidget {
  const _OverviewTasksCard({required this.tasks, required this.onOpenTasks});

  final List<CoreTask> tasks;
  final VoidCallback onOpenTasks;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final recent = tasks.take(4).toList(growable: false);
    return Card(
      key: const Key('overview-tasks-card'),
      onPressed: onOpenTasks,
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _DashboardCardHeader(
            icon: TelaGlyphs.tasks,
            title: tr('最近任务'),
            trailing: _cardTrailingAction(context, tr('查看全部')),
          ),
          const SizedBox(height: 6),
          Expanded(
            child: recent.isEmpty
                ? Center(
                    child: Text(
                      tr('暂无任务'),
                      style: telaLabelStyle(context)
                          .copyWith(color: colors.onSurfaceVariant),
                    ),
                  )
                : Column(
                    children: [
                      for (final (index, task) in recent.indexed) ...[
                        Expanded(
                          child: Row(
                            children: [
                              Expanded(
                                child: Center(
                                  child: _TaskStatusChip(status: task.status),
                                ),
                              ),
                              Expanded(
                                child: Column(
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  crossAxisAlignment: CrossAxisAlignment.center,
                                  children: [
                                    Text(
                                      _taskCommandLabel(task.command),
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      textAlign: TextAlign.center,
                                      style: telaRowTitleStyle(context)
                                          .copyWith(color: colors.onSurface),
                                    ),
                                    const SizedBox(height: 2),
                                    Text(
                                      _formatDateTime(task.createdAt),
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: AppTextStyle.footnote
                                          .of(context)
                                          .copyWith(
                                            color: colors.onSurfaceVariant,
                                          ),
                                      textAlign: TextAlign.center,
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                        if (index != recent.length - 1)
                          const Divider(height: 1),
                      ],
                    ],
                  ),
          ),
        ],
      ),
    );
  }
}

class _TaskStatusChip extends StatelessWidget {
  const _TaskStatusChip({required this.status});

  final String status;

  @override
  Widget build(BuildContext context) {
    final color = _taskStatusColor(context, status);
    return Surface(
      color: color.withValues(alpha: 0.14),
      shape: AppShape.all(8),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
        child: Text(
          _taskStatusLabel(status),
          style: AppTextStyle.footnote.of(context).copyWith(color: color),
        ),
      ),
    );
  }
}

void _showAppBanner(BuildContext context, String message) {
  BannerHost.maybeOf(context)?.show(message, level: BannerLevel.success);
}

Widget _cardTrailingAction(BuildContext context, String label) {
  final primary = context.colorScheme.primary;
  return Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      Text(
        label,
        style: AppTextStyle.subheadline
            .of(context, emphasized: true)
            .copyWith(color: primary),
      ),
      const SizedBox(width: 2),
      GlyphIcon(Glyphs.chevronForward, size: 18, color: primary),
    ],
  );
}

String _connectionSourceLabel(String source) {
  return switch (source) {
    '' => '—',
    'Core config' => tr('配置文件'),
    'environment' => tr('环境变量'),
    'defaults' => tr('默认值'),
    _ => source,
  };
}

String _capabilityLabelFor(CoreController controller, String id) {
  for (final capability in controller.capabilities) {
    if (capability.id == id) return _capabilityLabel(capability);
  }
  return _capabilityNames[id] ?? id;
}

Color _taskStatusColor(BuildContext context, String status) {
  final colors = context.colorScheme;
  final dark = Theme.of(context).brightness == Brightness.dark;
  return switch (status) {
    'succeeded' => dark ? const Color(0xFF58D68D) : const Color(0xFF1B8A57),
    'failed' => colors.error,
    'running' => colors.primary,
    'queued' => colors.tertiary,
    'canceled' => colors.onSurfaceVariant,
    _ => colors.onSurfaceVariant,
  };
}

String _capabilityLabel(CoreCapability capability) {
  return _capabilityNames[capability.id] ?? capability.label;
}

String _profileSummary(CoreProfile profile) {
  if (profile.description.trim().isNotEmpty) return profile.description.trim();
  final index = profile.startupArgs.indexWhere(
    (arg) => arg == '--checkpoint' || arg == '--model' || arg == '--preset',
  );
  if (index >= 0 && index + 1 < profile.startupArgs.length) {
    final value = profile.startupArgs[index + 1];
    return profile.startupArgs[index] == '--preset'
        ? value
        : _fileDisplayName(value);
  }
  if (profile.startupArgs.isEmpty) return tr('使用 Tela 默认模型');
  return tr('自定义 Tela 参数');
}

String _fileDisplayName(String value) {
  final normalized = value.replaceAll('\\', '/');
  final slash = normalized.lastIndexOf('/');
  return slash >= 0 ? normalized.substring(slash + 1) : normalized;
}

Object? _nested(Map<String, dynamic>? data, List<String> path) {
  Object? current = data;
  for (final key in path) {
    if (current is Map && current.containsKey(key)) {
      current = current[key];
    } else {
      return null;
    }
  }
  return current;
}

String _formatDateTime(DateTime? value) {
  if (value == null) return '—';
  final local = value.toLocal();
  String two(int number) => number.toString().padLeft(2, '0');
  return '${local.year}-${two(local.month)}-${two(local.day)} '
      '${two(local.hour)}:${two(local.minute)}:${two(local.second)}';
}

String _taskStatusLabel(String status) {
  return switch (status) {
    'queued' => tr('排队中'),
    'running' => tr('运行中'),
    'succeeded' => tr('成功'),
    'failed' => tr('失败'),
    'canceled' => tr('已取消'),
    _ => status,
  };
}

String _taskCommandLabel(String command) {
  return _taskCommandNames[command] ?? command;
}

String _taskExitLabel(CoreTask task) {
  if (task.exitCode != null) {
    return task.exitCode == 0
        ? tr('成功退出')
        : tr('异常退出（退出码 {code}）', {'code': task.exitCode});
  }
  if (task.signal != null) {
    return tr('被终止（{signal}）', {'signal': task.signal});
  }
  return '—';
}

String _taskErrorLabel(CoreTaskError error) {
  return switch (error.code) {
    'cli_failed' => tr('Tela 命令执行失败'),
    'tela_cli_missing' => tr('未设置 Tela 可执行文件'),
    'core_stopped' => tr('任务运行期间服务已停止'),
    'invalid_task_state' => tr('任务状态异常'),
    _ => error.message.isNotEmpty ? error.message : error.code,
  };
}

String _gibValue(double bytes) {
  return (bytes / (1024 * 1024 * 1024)).toStringAsFixed(1);
}

String _taskArgsSummary(List<String> args) {
  return args.isEmpty ? tr('无参数') : args.join(' ');
}

String _clipLog(String text, {int maxChars = 8000}) {
  if (text.length <= maxChars) return text;
  return tr('… 仅显示末尾 {count} 字符\n{text}', {
    'count': maxChars,
    'text': text.substring(text.length - maxChars),
  });
}

class _DashboardPage extends StatefulWidget {
  const _DashboardPage({
    required this.controller,
    required this.active,
    required this.onOpenProfiles,
    required this.onOpenTasks,
  });

  final CoreController controller;
  final bool active;
  final VoidCallback onOpenProfiles;
  final VoidCallback onOpenTasks;

  @override
  State<_DashboardPage> createState() => _DashboardPageState();
}

class _DashboardPageState extends State<_DashboardPage> {
  static const _historyCapacity = 60;

  Timer? _timer;
  bool _polling = false;
  GpuTelemetry? _gpu;
  SystemMemoryTelemetry? _memory;
  final List<double> _gpuSamples = [];
  final List<double> _vramSamples = [];
  final List<double> _queueSamples = [];
  int _gpuRevision = 0;
  int _vramRevision = 0;
  int _queueRevision = 0;

  @override
  void initState() {
    super.initState();
    if (widget.active) _startPolling();
  }

  @override
  void didUpdateWidget(covariant _DashboardPage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.active == widget.active) return;
    if (widget.active) {
      _startPolling();
    } else {
      _stopPolling();
    }
  }

  @override
  void dispose() {
    _stopPolling();
    super.dispose();
  }

  void _startPolling() {
    if (_timer != null) return;
    _gpu = null;
    _memory = null;
    _gpuSamples.clear();
    _vramSamples.clear();
    _queueSamples.clear();
    _gpuRevision = 0;
    _vramRevision = 0;
    _queueRevision = 0;
    _timer = Timer.periodic(const Duration(seconds: 1), (_) {
      unawaited(_poll());
    });
    unawaited(_poll());
  }

  void _stopPolling() {
    _timer?.cancel();
    _timer = null;
  }

  Future<void> _poll() async {
    if (_polling || !mounted || !widget.active) return;
    _polling = true;
    try {
      final gpuFuture = TelaGpuTelemetry.sample();
      final memoryFuture = TelaGpuTelemetry.sampleSystemMemory();
      final coreFuture = widget.controller.refreshLive();
      final gpu = await gpuFuture;
      final memory = await memoryFuture;
      await coreFuture;
      if (!mounted || !widget.active) return;

      final queue = _queueValue();
      setState(() {
        _gpu = gpu;
        _memory = memory;
        if (gpu != null) {
          _gpuSamples.add(gpu.utilizationPercent);
          if (_gpuSamples.length > _historyCapacity) {
            _gpuSamples.removeAt(0);
          }
          _gpuRevision++;
          _vramSamples.add(gpu.memoryUsedPercent);
          if (_vramSamples.length > _historyCapacity) {
            _vramSamples.removeAt(0);
          }
          _vramRevision++;
        } else {
          _gpuSamples.clear();
          _vramSamples.clear();
          _gpuRevision = 0;
          _vramRevision = 0;
        }
        if (queue != null) {
          _queueSamples.add(queue);
          if (_queueSamples.length > _historyCapacity) {
            _queueSamples.removeAt(0);
          }
          _queueRevision++;
        } else {
          _queueSamples.clear();
          _queueRevision = 0;
        }
      });
    } finally {
      _polling = false;
    }
  }

  double? _queueValue() {
    final controller = widget.controller;
    if (controller.liveError != null) return null;
    final engine = controller.status?.engine;
    if (engine == null || engine.status != 'ready') return null;
    final health = controller.telaHealth;
    final metrics = controller.telaMetrics;
    final active = health?.jobsInProgress ?? metrics?.jobsActive?.round();
    final queued = health?.jobsQueued ?? metrics?.jobsQueued?.round();
    if (active == null || queued == null) return null;
    return (active + queued).toDouble();
  }

  @override
  Widget build(BuildContext context) {
    final controller = widget.controller;
    final colors = context.colorScheme;
    final engineReady = controller.status?.engine.status == 'ready';
    final gpu = _gpu;
    final memory = _memory;

    return SafeArea(
      left: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(24, 20, 24, 20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _PageHeader(
              title: tr('仪表盘'),
              trailing: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  _AiGuideButton(controller: controller),
                  const SizedBox(width: 8),
                  _RefreshButton(controller: controller),
                ],
              ),
            ),
            if (controller.error case final message?) ...[
              const SizedBox(height: 8),
              _ErrorBanner(message: message),
            ],
            const SizedBox(height: 12),
            Expanded(
              child: Column(
                key: const Key('dashboard-grid'),
                children: [
                  Expanded(
                    flex: 4,
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Expanded(
                          child: _EngineStatusCard(
                            controller: controller,
                            gpu: gpu,
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              Expanded(
                                child: TelemetryMetricCard(
                                  key: const Key('gpu-usage-card'),
                                  title: tr('GPU 使用率'),
                                  icon: TelaGlyphs.monitor,
                                  value: gpu == null
                                      ? '—'
                                      : '${gpu.utilizationPercent.round()}%',
                                  samples: List.unmodifiable(_gpuSamples),
                                  revision: _gpuRevision,
                                  minScale: 100,
                                  color: colors.primary,
                                  available: gpu != null,
                                  unavailableMessage: tr('GPU 数据不可用'),
                                ),
                              ),
                              const SizedBox(width: 12),
                              Expanded(
                                child: TelemetryMetricCard(
                                  key: const Key('vram-card'),
                                  title: tr('显存'),
                                  icon: TelaGlyphs.memory,
                                  value: gpu == null
                                      ? '—'
                                      : '${_gibValue(gpu.memoryUsedBytes)}G / '
                                            '${_gibValue(gpu.memoryTotalBytes)}G',
                                  samples: List.unmodifiable(_vramSamples),
                                  revision: _vramRevision,
                                  minScale: 100,
                                  color: colors.tertiary,
                                  available: gpu != null,
                                  unavailableMessage: tr('显存数据不可用'),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 12),
                  Expanded(
                    flex: 3,
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Expanded(
                          child: EngineQueueCard(
                            engineReady: engineReady,
                            health: controller.telaHealth,
                            metrics: controller.telaMetrics,
                            samples: List.unmodifiable(_queueSamples),
                            revision: _queueRevision,
                            liveError: controller.liveError,
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: HardwareStatusCard(
                            key: const Key('hardware-status-card'),
                            gpu: gpu,
                            memory: memory,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 12),
                  Expanded(
                    flex: 4,
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Expanded(
                          child: _OverviewDefaultsCard(
                            controller: controller,
                            onOpenProfiles: widget.onOpenProfiles,
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: _OverviewTasksCard(
                            tasks: controller.tasks,
                            onOpenTasks: widget.onOpenTasks,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

enum _EnginePhase { disconnected, stopped, starting, stopping, running, failed }

_EnginePhase _enginePhaseOf(CoreEngineStatus? engine, String? transition) {
  if (transition == 'starting') return _EnginePhase.starting;
  if (transition == 'stopping') return _EnginePhase.stopping;
  if (engine == null) return _EnginePhase.disconnected;
  if (engine.mode == 'external' && engine.status != 'ready') {
    return _EnginePhase.disconnected;
  }
  return switch (engine.status) {
    'ready' => _EnginePhase.running,
    'starting' => _EnginePhase.starting,
    'stopping' => _EnginePhase.stopping,
    'error' => _EnginePhase.failed,
    _ => _EnginePhase.stopped,
  };
}

String _enginePhaseLabel(_EnginePhase phase, {bool checking = false}) {
  if (checking && phase == _EnginePhase.starting) return tr('检查中');
  return switch (phase) {
    _EnginePhase.disconnected => tr('未连接'),
    _EnginePhase.stopped => tr('未运行'),
    _EnginePhase.starting => tr('启动中'),
    _EnginePhase.stopping => tr('停止中'),
    _EnginePhase.running => tr('运行中'),
    _EnginePhase.failed => tr('启动失败'),
  };
}

class _EngineResourceOption {
  const _EngineResourceOption({required this.value, required this.label});

  final String value;
  final String label;
}

String _engineVramBudgetLabel(String value) {
  final normalized = value.trim().toLowerCase();
  if (normalized.isEmpty || normalized == 'auto') return tr('自动');
  final match = RegExp(r'^(\d+)(gb|mb)$').firstMatch(normalized);
  if (match == null) return value;
  final amount = match.group(1);
  return '$amount${match.group(2) == 'gb' ? 'G' : 'M'}';
}

List<_EngineResourceOption> _engineVramOptions({
  required double? totalBytes,
  required String current,
}) {
  const sizes = [3, 4, 6, 8, 12, 16, 24, 32, 40, 48, 64, 80];
  final total = totalBytes == null ? 0.0 : totalBytes / (1024 * 1024 * 1024);
  final normalized = current.trim().toLowerCase();
  final options = <_EngineResourceOption>[
    _EngineResourceOption(value: 'auto', label: tr('自动')),
  ];
  for (final size in sizes) {
    if (total <= 0 || size < total + 0.5) {
      options.add(_EngineResourceOption(value: '${size}gb', label: '${size}G'));
    }
  }
  if (normalized.isNotEmpty &&
      !options.any((option) => option.value == normalized)) {
    options.add(
      _EngineResourceOption(
        value: normalized,
        label: _engineVramBudgetLabel(normalized),
      ),
    );
  }
  return options;
}

List<_EngineResourceOption> _engineGpuOptions(int current) {
  final values = <int>{100, 90, 80, 70, 60, 50, 40, 30, 20, 10};
  if (current >= 10 && current <= 100) values.add(current);
  final sorted = values.toList()..sort((left, right) => right.compareTo(left));
  return [
    for (final value in sorted)
      _EngineResourceOption(value: '$value', label: '$value%'),
  ];
}

class _EngineResourcePicker extends StatelessWidget {
  const _EngineResourcePicker({
    required this.controlKey,
    required this.label,
    required this.currentValue,
    required this.currentLabel,
    required this.options,
    required this.enabled,
    required this.tooltip,
    required this.onSelected,
  });

  final Key controlKey;
  final String label;
  final String currentValue;
  final String currentLabel;
  final List<_EngineResourceOption> options;
  final bool enabled;
  final String tooltip;
  final ValueChanged<String> onSelected;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final muted = colors.onSurface.withValues(alpha: 0.38);
    return PopupAnchor(
      targetBuilder: (open) => Tooltip(
        message: tooltip,
        child: OutlinedButton(
          key: controlKey,
          onPressed: enabled ? open : null,
          style: ButtonStyle.from(
            minimumSize: const Size(0, 32),
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
            backgroundColor: colors.surfaceContainerHigh,
            disabledBackgroundColor: colors.surfaceContainerHigh.withValues(
              alpha: 0.35,
            ),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                '$label $currentLabel',
                style: telaMetricLabelStyle(context).copyWith(
                  color: enabled ? colors.onSurface : muted,
                  fontWeight: FontWeight.w600,
                ),
              ),
              const SizedBox(width: 4),
              GlyphIcon(
                Glyphs.chevronDown,
                size: 16,
                color: enabled ? colors.onSurfaceVariant : muted,
              ),
            ],
          ),
        ),
      ),
      popupBuilder: (context) => PopupMenu(
        items: [
          for (final option in options)
            PopupMenuItem(
              label: option.label,
              checked: option.value == currentValue,
              onPressed: enabled ? () => onSelected(option.value) : null,
            ),
        ],
      ),
    );
  }
}

class _EngineStatusCard extends StatelessWidget {
  const _EngineStatusCard({required this.controller, required this.gpu});

  final CoreController controller;
  final GpuTelemetry? gpu;

  Future<void> _updateResource(
    BuildContext context, {
    String? vramBudget,
    int? gpuLimit,
  }) async {
    final current =
        controller.status?.engine.resources ??
        const CoreEngineResources(vramBudget: 'auto', gpuLimit: 100);
    final running = controller.status?.engine.status == 'ready';
    final saved = await controller.setEngineResources(
      vramBudget: vramBudget ?? current.vramBudget,
      gpuLimit: gpuLimit ?? current.gpuLimit,
    );
    if (!context.mounted) return;
    if (saved) {
      _showAppBanner(context, running ? tr('已保存，重启引擎后生效') : tr('已保存'));
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final status = controller.status;
    final engine = status?.engine;
    final external = engine?.mode == 'external';
    final transition = controller.engineTransition;
    final busy = controller.loading || controller.actionInProgress;
    final engineBusy = busy || transition != null;
    final linkLost = controller.liveError != null && transition == null;
    final phase = linkLost
        ? _EnginePhase.disconnected
        : _enginePhaseOf(engine, transition);
    final connected = status != null && !linkLost;
    final running = connected && engine?.status == 'ready';
    final checking = external && phase == _EnginePhase.starting;
    final defaultsConfigured = controller.capabilities.where((item) {
      return controller.profiles?.defaults[item.id] != null;
    }).length;
    final profile = engine?.profile;
    final currentConfig = engine == null
        ? '—'
        : profile?.inline == true
        ? tr('临时配置')
        : profile != null && (profile.name != null || profile.id != null)
        ? profile.name ?? profile.id!
        : external
        ? tr('Tela 默认模型')
        : defaultsConfigured > 0
        ? tr('默认配置')
        : tr('未设置');
    final statusLabel = _enginePhaseLabel(phase, checking: checking);
    final lastError = linkLost
        ? tr('无法获取最新状态')
        : engine?.lastError?.trim() ?? '';
    final showActions =
        connected &&
        engine != null &&
        (external || engine.status == 'ready' || engine.status == 'external');
    final releaseEnabled = showActions && !busy;
    final health = controller.telaHealth;
    final loadLabel = health == null
        ? null
        : health.vramLoaded
        ? tr('模型已加载')
        : tr('模型按需加载');
    final version = health?.version?.trim();
    final resources =
        engine?.resources ??
        const CoreEngineResources(vramBudget: 'auto', gpuLimit: 100);
    final resourceEnabled = connected && !external && !busy;
    final vramOptions = _engineVramOptions(
      totalBytes: gpu?.memoryTotalBytes,
      current: resources.vramBudget,
    );
    final gpuOptions = _engineGpuOptions(resources.gpuLimit);
    final actionTooltip = linkLost
        ? tr('服务未连接')
        : engine == null
        ? tr('尚未连接')
        : engineBusy
        ? external
              ? tr('检查中…')
              : phase == _EnginePhase.starting
              ? tr('启动中…')
              : phase == _EnginePhase.stopping
              ? tr('停止中…')
              : tr('处理中…')
        : external
        ? tr('检查连接')
        : running
        ? tr('停止引擎')
        : tr('启动引擎');

    return Card(
      key: const Key('engine-card'),
      inert: true,
      padding: const EdgeInsets.fromLTRB(24, 18, 24, 18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Row(
                  children: [
                    GlyphIcon(
                      TelaGlyphs.engine,
                      size: 20,
                      color: colors.primary,
                    ),
                    const SizedBox(width: 8),
                    Flexible(
                      child: Text(
                        tr('Tela 引擎'),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: telaCardTitleStyle(context)
                            .copyWith(color: colors.onSurface),
                      ),
                    ),
                    const SizedBox(width: 10),
                    _EngineStatusChip(
                      key: const Key('engine-status'),
                      label: statusLabel,
                      phase: phase,
                      spinner:
                          phase == _EnginePhase.starting ||
                          phase == _EnginePhase.stopping,
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Text(
                tr('Tela 版本'),
                style: telaMetricLabelStyle(context)
                    .copyWith(color: colors.onSurfaceVariant),
              ),
              const SizedBox(width: 6),
              Text(
                version == null || version.isEmpty ? '—' : version,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: telaMetricLabelStyle(context)
                    .copyWith(color: colors.onSurfaceVariant),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Expanded(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Expanded(
                  flex: 8,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        tr('当前运行配置'),
                        style: telaLabelStyle(context)
                            .copyWith(color: colors.onSurfaceVariant),
                      ),
                      const SizedBox(height: 2),
                      Tooltip(
                        message: currentConfig,
                        child: Text(
                          currentConfig,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: telaMetricValueStyle(context)
                              .copyWith(color: colors.onSurface),
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        external
                            ? tr('运行配置由外部 Tela 管理')
                            : tr('视频、图片等任务按各自默认模型自动切换'),
                        style: telaMetricLabelStyle(context)
                            .copyWith(color: colors.onSurfaceVariant),
                      ),
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: [
                          if (engine != null)
                            _PillTag(
                              label: external ? tr('连接已有 Tela') : tr('由本应用启动'),
                            ),
                          if (loadLabel != null)
                            Tooltip(
                              message: health?.vramLoaded == true
                                  ? tr('模型已驻留在显存中')
                                  : tr('当前没有模型驻留显存，收到任务后会按需加载'),
                              child: _PillTag(label: loadLabel),
                            ),
                        ],
                      ),
                      if (lastError.isNotEmpty) ...[
                        const SizedBox(height: 6),
                        Tooltip(
                          message: lastError,
                          child: Text(
                            lastError,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppTextStyle.footnote
                                .of(context)
                                .copyWith(color: colors.error),
                          ),
                        ),
                      ],
                      const Spacer(),
                      Wrap(
                        spacing: 8,
                        runSpacing: 6,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          _EngineResourcePicker(
                            controlKey: const Key('engine-vram-limit'),
                            label: tr('显存'),
                            currentValue: resources.vramBudget,
                            currentLabel: _engineVramBudgetLabel(
                              resources.vramBudget,
                            ),
                            options: vramOptions,
                            enabled: resourceEnabled,
                            tooltip: external
                                ? tr('外部 Tela 引擎不可设置')
                                : tr('显存上限：限制 Tela 可使用的显存，给其他程序留空间（重启引擎后生效）'),
                            onSelected: (value) => unawaited(
                              _updateResource(context, vramBudget: value),
                            ),
                          ),
                          _EngineResourcePicker(
                            controlKey: const Key('engine-gpu-limit'),
                            label: 'GPU',
                            currentValue: '${resources.gpuLimit}',
                            currentLabel: '${resources.gpuLimit}%',
                            options: gpuOptions,
                            enabled: resourceEnabled,
                            tooltip: external
                                ? tr('外部 Tela 引擎不可设置')
                                : tr(
                                    'GPU 上限：限制 Tela 的 GPU 使用率，降低占用会变慢（重启引擎后生效）',
                                  ),
                            onSelected: (value) => unawaited(
                              _updateResource(
                                context,
                                gpuLimit: int.parse(value),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  flex: 5,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Expanded(
                        child: LayoutBuilder(
                          builder: (context, constraints) {
                            final actionSize = math
                                .min(
                                  120.0,
                                  math.min(
                                    constraints.maxWidth - 8,
                                    constraints.maxHeight - 8,
                                  ),
                                )
                                .clamp(80.0, 120.0)
                                .toDouble();
                            return Center(
                              child: external
                                  ? TelaEngineCheckButton(
                                      key: const Key('engine-check-button'),
                                      busy: engineBusy,
                                      enabled: connected && engine != null,
                                      tooltip: actionTooltip,
                                      size: actionSize,
                                      onPressed: connected && engine != null
                                          ? () {
                                              unawaited(
                                                controller.startEngine(),
                                              );
                                            }
                                          : null,
                                    )
                                  : TelaEngineToggle(
                                      key: const Key('engine-toggle'),
                                      running: running,
                                      busy: engineBusy,
                                      enabled: connected && engine != null,
                                      tooltip: actionTooltip,
                                      onPressed: connected && engine != null
                                          ? running
                                                ? () {
                                                    unawaited(
                                                      controller.stopEngine(),
                                                    );
                                                  }
                                                : () {
                                                    unawaited(
                                                      controller.startEngine(),
                                                    );
                                                  }
                                          : null,
                                      size: actionSize,
                                    ),
                            );
                          },
                        ),
                      ),
                      Center(
                        child: OutlinedButton.icon(
                          key: const Key('engine-release-memory'),
                          style: ButtonStyle.from(
                            textStyle: telaLabelStyle(context),
                            minimumSize: const Size(0, 32),
                            padding: const EdgeInsets.symmetric(
                              horizontal: 10,
                              vertical: 3,
                            ),
                          ),
                          onPressed: releaseEnabled
                              ? () {
                                  unawaited(controller.freeEngine());
                                }
                              : null,
                          icon: GlyphIcon(
                            TelaGlyphs.memory,
                            size: 16,
                            color: releaseEnabled
                                ? colors.primary
                                : colors.onSurface.withValues(alpha: 0.38),
                          ),
                          label: Text(tr('释放显存')),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _PillTag extends StatelessWidget {
  const _PillTag({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return DecoratedBox(
      decoration: ShapeDecoration(
        color: colors.surfaceContainerHighest,
        shape: AppShape.full,
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        child: Text(
          label,
          style: telaMetricLabelStyle(context)
              .copyWith(color: colors.onSurface),
        ),
      ),
    );
  }
}

class _EngineStatusChip extends StatelessWidget {
  const _EngineStatusChip({
    super.key,
    required this.label,
    required this.phase,
    required this.spinner,
  });

  final String label;
  final _EnginePhase phase;
  final bool spinner;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final statusColor = switch (phase) {
      _EnginePhase.running => colors.successContainer,
      _EnginePhase.failed || _EnginePhase.disconnected => colors.errorContainer,
      _EnginePhase.starting || _EnginePhase.stopping => colors.primaryContainer,
      _EnginePhase.stopped => colors.surfaceContainerHighest,
    };
    final statusInk = switch (phase) {
      _EnginePhase.running => colors.onSuccessContainer,
      _EnginePhase.failed ||
      _EnginePhase.disconnected => colors.onErrorContainer,
      _EnginePhase.starting ||
      _EnginePhase.stopping => colors.onPrimaryContainer,
      _EnginePhase.stopped => colors.onSurfaceVariant,
    };

    return DecoratedBox(
      decoration: ShapeDecoration(color: statusColor, shape: AppShape.full),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (spinner)
              ActivityIndicator(size: 14, color: statusInk)
            else
              Container(
                width: 8,
                height: 8,
                decoration: BoxDecoration(
                  color: statusInk,
                  shape: BoxShape.circle,
                ),
              ),
            const SizedBox(width: 6),
            Text(
              label,
              style: AppTextStyle.footnote
                  .of(context, emphasized: true)
                  .copyWith(color: statusInk),
            ),
          ],
        ),
      ),
    );
  }
}

class _DashedRRectPainter extends CustomPainter {
  const _DashedRRectPainter({required this.color});

  final Color color;
  static const _radius = 12.0;
  static const _dashLength = 6.0;
  static const _gapLength = 4.0;
  static const _strokeWidth = 1.25;

  @override
  void paint(Canvas canvas, Size size) {
    if (size.isEmpty) return;
    final inset = _strokeWidth / 2;
    final path = Path()
      ..addRRect(
        RRect.fromRectAndRadius(
          Rect.fromLTWH(
            inset,
            inset,
            size.width - _strokeWidth,
            size.height - _strokeWidth,
          ),
          Radius.circular(_radius),
        ),
      );
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = _strokeWidth;
    for (final PathMetric metric in path.computeMetrics()) {
      var distance = 0.0;
      while (distance < metric.length) {
        final end = math.min(distance + _dashLength, metric.length);
        canvas.drawPath(metric.extractPath(distance, end), paint);
        distance += _dashLength + _gapLength;
      }
    }
  }

  @override
  bool shouldRepaint(covariant _DashedRRectPainter oldDelegate) {
    return color != oldDelegate.color;
  }
}
