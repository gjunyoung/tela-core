import 'dart:async';
import 'dart:io';
import 'dart:math' as math;

import 'package:flutter/widgets.dart';
import 'package:path/path.dart' as p;
import 'package:prism_ui/icons/icons.dart';
import 'package:prism_ui/prism_ui.dart';

import 'app_theme.dart';
import 'core_launch.dart';
import 'core_setup.dart';
import 'form_validation.dart';
import 'path_picker.dart';
import 'tela_detection.dart';
import 'tela_glyphs.dart';
import 'tela_surface.dart';

import 'tela_localizations.dart';

class CoreSetupApp extends StatelessWidget {
  const CoreSetupApp({
    super.key,
    required this.configPath,
    required this.launchSpec,
    required this.onConfigured,
    this.environment,
  });

  final String configPath;
  final CoreLaunchSpec launchSpec;
  final Future<String?> Function() onConfigured;
  final CoreSetupEnvironment? environment;

  @override
  Widget build(BuildContext context) {
    return buildTelaApp(
      home: CoreSetupPage(
        configPath: configPath,
        launchSpec: launchSpec,
        onConfigured: onConfigured,
        environment: environment,
      ),
    );
  }
}

class CoreSetupPage extends StatefulWidget {
  const CoreSetupPage({
    super.key,
    required this.configPath,
    required this.launchSpec,
    required this.onConfigured,
    this.environment,
  });

  final String configPath;
  final CoreLaunchSpec launchSpec;
  final Future<String?> Function() onConfigured;
  final CoreSetupEnvironment? environment;

  @override
  State<CoreSetupPage> createState() => _CoreSetupPageState();
}

class _CoreSetupPageState extends State<CoreSetupPage> {
  final _telaExeController = TextEditingController();
  final _modelsDirController = TextEditingController();
  final _baseUrlController = TextEditingController();
  final _apiKeyController = TextEditingController();
  final _telaPortController = TextEditingController(text: '8765');
  final _corePortController = TextEditingController(text: '17870');
  String _mode = 'managed';
  String _engineSource = 'custom'; // bundled | existing | custom
  CoreSetupEnvironment _env = const CoreSetupEnvironment.empty();
  int _selectedExisting = 0;
  bool _busy = false;
  String? _error;
  Map<String, String> _errors = const {};

  @override
  void initState() {
    super.initState();
    _applyEnvironment(widget.environment ?? TelaDetector.detectSync());
    if (widget.environment == null) {
      unawaited(_enrichVersions());
    }
  }

  void _applyEnvironment(CoreSetupEnvironment env) {
    setState(() {
      _env = env;
      if (env.hasBundled) {
        _engineSource = 'bundled';
      } else if (env.existingEngines.isNotEmpty) {
        _engineSource = 'existing';
        _selectedExisting = 0;
        _telaExeController.text = env.existingEngines.first.exePath;
      } else {
        _engineSource = 'custom';
      }
      if (_modelsDirController.text.trim().isEmpty &&
          env.suggestedModelsDir.isNotEmpty) {
        _modelsDirController.text = env.suggestedModelsDir;
      }
      if (_engineSource == 'bundled' && env.bundledExe.isNotEmpty) {
        _telaExeController.text = env.bundledExe;
      }
    });
  }

  Future<void> _enrichVersions() async {
    final enriched = await TelaDetector.detectWithVersions();
    if (!mounted) return;
    setState(() {
      _env = enriched;
      if (_engineSource == 'bundled' && enriched.bundledExe.isNotEmpty) {
        _telaExeController.text = enriched.bundledExe;
      } else if (_engineSource == 'existing' &&
          enriched.existingEngines.isNotEmpty) {
        final index = _selectedExisting < enriched.existingEngines.length
            ? _selectedExisting
            : 0;
        _selectedExisting = index;
        _telaExeController.text = enriched.existingEngines[index].exePath;
      }
    });
  }

  void _selectEngineSource(String source) {
    setState(() {
      _engineSource = source;
      _errors = const {};
      _error = null;
      if (source == 'bundled') {
        _telaExeController.text = _env.bundledExe;
      } else if (source == 'existing') {
        if (_env.existingEngines.isNotEmpty) {
          final index = _selectedExisting < _env.existingEngines.length
              ? _selectedExisting
              : 0;
          _selectedExisting = index;
          _telaExeController.text = _env.existingEngines[index].exePath;
        } else {
          _telaExeController.clear();
        }
      } else if (source == 'custom') {
        if (_telaExeController.text == _env.bundledExe ||
            _env.existingEngines.any(
              (e) => e.exePath == _telaExeController.text,
            )) {
          _telaExeController.clear();
        }
      }
    });
  }

  String _relativeToConfigIfInside(String absolutePath) {
    final normalizedRoot = p.normalize(p.dirname(p.absolute(widget.configPath)));
    final normalizedTarget = p.normalize(p.absolute(absolutePath));
    final rel = p.relative(normalizedTarget, from: normalizedRoot);
    if (!rel.startsWith('..') && !p.isAbsolute(rel)) {
      return rel.split(p.separator).join('/');
    }
    return normalizedTarget;
  }

  @override
  void dispose() {
    _telaExeController.dispose();
    _modelsDirController.dispose();
    _baseUrlController.dispose();
    _apiKeyController.dispose();
    _telaPortController.dispose();
    _corePortController.dispose();
    super.dispose();
  }

  void _clearError(String key) {
    if (!_errors.containsKey(key)) return;
    setState(() {
      _errors = Map<String, String>.from(_errors)..remove(key);
    });
  }

  Future<void> _submit() async {
    if (_busy) return;
    final errors = <String, String>{};
    final telaExe = normalizePathInput(_telaExeController.text);
    if (_mode == 'managed') {
      final exeError = validateRequiredText(telaExe, field: tr('Tela 可执行文件路径'));
      if (exeError != null) {
        errors['telaExe'] = exeError;
      } else if (!File(telaExe).absolute.existsSync()) {
        errors['telaExe'] = tr('找不到该文件，请检查路径');
      }
    } else if (telaExe.isNotEmpty && !File(telaExe).absolute.existsSync()) {
      errors['telaExe'] = tr('找不到该文件，请检查路径');
    }

    final modelsDir = normalizePathInput(_modelsDirController.text);
    if (_mode == 'managed' && modelsDir.isNotEmpty) {
      if (!Directory(modelsDir).absolute.existsSync()) {
        errors['modelsDir'] = tr('找不到该文件夹，请检查路径');
      }
    }

    final corePortError = validatePort(
      _corePortController.text,
      label: tr('Tela Core 端口'),
    );
    final corePort = int.tryParse(_corePortController.text.trim());
    if (corePortError != null) errors['corePort'] = corePortError;

    int? telaPort;
    if (_mode == 'managed') {
      final telaPortError = validatePort(
        _telaPortController.text,
        label: tr('Tela 端口'),
      );
      if (telaPortError != null) {
        errors['telaPort'] = telaPortError;
      } else {
        telaPort = int.parse(_telaPortController.text.trim());
      }
      if (telaPort != null && corePort != null && telaPort == corePort) {
        errors['corePort'] = tr('Tela Core 端口不能与 Tela 端口相同');
      }
    } else {
      telaPort = int.tryParse(_telaPortController.text.trim());
      if (telaPort == null || telaPort < 1 || telaPort > 65535) {
        telaPort = 8765;
      }
    }

    var baseUrl = '';
    if (_mode == 'external') {
      baseUrl = _baseUrlController.text.trim();
      final urlError = validateHttpUrl(baseUrl);
      if (urlError != null) errors['baseUrl'] = urlError;
    }

    if (errors.isNotEmpty) {
      setState(() {
        _errors = errors;
        _error = null;
      });
      return;
    }

    final modelsPath = _mode == 'managed' && modelsDir.isNotEmpty
        ? _relativeToConfigIfInside(Directory(modelsDir).absolute.path)
        : '';
    final telaExeValue = telaExe.isEmpty
        ? ''
        : _relativeToConfigIfInside(File(telaExe).absolute.path);
    setState(() {
      _busy = true;
      _error = null;
      _errors = const {};
    });
    try {
      await CoreSetupRunner.createConfig(
        spec: widget.launchSpec,
        configPath: widget.configPath,
        input: CoreSetupInput(
          mode: _mode,
          telaExe: telaExeValue,
          modelsDir: modelsPath,
          telaHost: '127.0.0.1',
          telaPort: telaPort!,
          baseUrl: baseUrl,
          apiKey: _apiKeyController.text.trim(),
          serverHost: '127.0.0.1',
          serverPort: corePort!,
        ),
      );
      final error = await widget.onConfigured();
      if (!mounted) return;
      if (error != null) {
        setState(() {
          _busy = false;
          _error = error;
        });
      }
    } on CoreSetupException catch (failure) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = failure.message;
      });
    } catch (failure) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = failure.toString();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final _ = TelaStrings.of(context);
    return Surface(
      color: Theme.of(context).scaffoldBackgroundColor,
      child: SafeArea(
        child: LayoutBuilder(
          builder: (context, constraints) {
            final wide = constraints.maxWidth >= 1000;
            final brand = _SetupBrand(compact: !wide);
            final form = _buildForm(context);
            final content = wide
                ? Row(
                    crossAxisAlignment: CrossAxisAlignment.center,
                    children: [
                      SizedBox(width: 300, child: brand),
                      const SizedBox(width: 52),
                      Expanded(
                        child: Align(
                          alignment: Alignment.centerLeft,
                          child: ConstrainedBox(
                            constraints: const BoxConstraints(maxWidth: 620),
                            child: form,
                          ),
                        ),
                      ),
                    ],
                  )
                : Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      brand,
                      const SizedBox(height: 24),
                      Center(
                        child: ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 620),
                          child: form,
                        ),
                      ),
                    ],
                  );
            final verticalPadding = wide ? 28.0 : 22.0;
            return SingleChildScrollView(
              padding: EdgeInsets.symmetric(
                horizontal: wide ? 32 : 20,
                vertical: verticalPadding,
              ),
              child: ConstrainedBox(
                constraints: BoxConstraints(
                  minHeight: math.max(
                    0,
                    constraints.maxHeight - verticalPadding * 2,
                  ),
                ),
                child: Center(
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 972),
                    child: content,
                  ),
                ),
              ),
            );
          },
        ),
      ),
    );
  }

  Widget _buildForm(BuildContext context) {
    final colors = context.colorScheme;
    return TelaCard(
      inert: true,
      padding: const EdgeInsets.fromLTRB(26, 24, 26, 22),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            tr('初始化配置'),
            style: AppTextStyle.title3
                .of(context, emphasized: true)
                .copyWith(color: colors.onSurface),
          ),
          if (_error case final message?) ...[
            const SizedBox(height: 14),
            Surface(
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
            ),
          ],
          const SizedBox(height: 16),
          _modeSelector(context),
          const SizedBox(height: 14),
          if (_mode == 'managed') ...[
            if (_env.hasBundled || _env.existingEngines.isNotEmpty) ...[
              _engineSourcePicker(context),
              const SizedBox(height: 12),
            ],
            if (_engineSource == 'bundled' && _env.hasBundled)
              Surface(
                key: const Key('setup-bundled-summary'),
                color: colors.surfaceContainerHigh,
                shape: AppShape.all(12),
                child: Padding(
                  padding: const EdgeInsets.all(12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        _env.bundledVersion.isEmpty
                            ? tr('内置 Tela 引擎已就绪')
                            : tr('内置 Tela 引擎 v{version} 已就绪', {
                                'version': _env.bundledVersion,
                              }),
                        style: AppTextStyle.footnote.of(context, emphasized: true)
                            .copyWith(color: colors.onSurface),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        tr('引擎位于当前文件夹内；缓存、配置和默认模型目录也全部保存在当前文件夹内。'),
                        style: AppTextStyle.caption1
                            .of(context)
                            .copyWith(color: colors.onSurfaceVariant),
                      ),
                    ],
                  ),
                ),
              )
            else
              TelaPathField(
                controller: _telaExeController,
                label: tr('Tela 可执行文件（必填，例如 D:\\Tela\\bin\\tela.exe）'),
                hint: '',
                kind: TelaPathPickerKind.file,
                dialogTitle: tr('选择 Tela 可执行文件'),
                enabled: !_busy,
                errorText: _errors['telaExe'],
                onChanged: (_) => _clearError('telaExe'),
              ),
          ] else ...[
            TelaPathField(
              controller: _telaExeController,
              label: tr('用于命令行任务的 Tela 路径（可选，留空不跑本地任务）'),
              hint: '',
              kind: TelaPathPickerKind.file,
              dialogTitle: tr('选择 Tela 可执行文件'),
              enabled: !_busy,
              errorText: _errors['telaExe'],
              onChanged: (_) => _clearError('telaExe'),
            ),
          ],
          if (_mode == 'managed') ...[
            TelaPathField(
              controller: _modelsDirController,
              label: tr('模型目录（可选，可使用 ComfyUI 的模型文件夹）'),
              hint: '',
              kind: TelaPathPickerKind.directory,
              dialogTitle: tr('选择模型目录'),
              enabled: !_busy,
              errorText: _errors['modelsDir'],
              onChanged: (_) => _clearError('modelsDir'),
            ),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: _SetupField(
                    controller: _telaPortController,
                    label: tr('Tela 端口（必填）'),
                    hint: '',
                    enabled: !_busy,
                    errorText: _errors['telaPort'],
                    onChanged: (_) => _clearError('telaPort'),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: _SetupField(
                    controller: _corePortController,
                    label: tr('Tela Core 端口（必填）'),
                    hint: '',
                    enabled: !_busy,
                    errorText: _errors['corePort'],
                    onChanged: (_) => _clearError('corePort'),
                  ),
                ),
              ],
            ),
            _SetupField(
              controller: _apiKeyController,
              label: tr('Tela API Key（可选）'),
              hint: '',
              enabled: !_busy,
              obscureText: true,
            ),
          ] else ...[
            _SetupField(
              controller: _baseUrlController,
              label: tr('已有 Tela 地址（必填，例如 http://127.0.0.1:8765）'),
              hint: '',
              enabled: !_busy,
              errorText: _errors['baseUrl'],
              onChanged: (_) => _clearError('baseUrl'),
            ),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: _SetupField(
                    controller: _apiKeyController,
                    label: tr('Tela API Key（可选）'),
                    hint: '',
                    enabled: !_busy,
                    obscureText: true,
                  ),
                ),
                const SizedBox(width: 12),
                SizedBox(
                  width: 180,
                  child: _SetupField(
                    controller: _corePortController,
                    label: tr('Tela Core 端口（必填）'),
                    hint: '',
                    enabled: !_busy,
                    errorText: _errors['corePort'],
                    onChanged: (_) => _clearError('corePort'),
                  ),
                ),
              ],
            ),
          ],
          const SizedBox(height: 8),
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              onPressed: _busy ? null : _submit,
              child: Text(_busy ? tr('正在初始化…') : tr('初始化并启动 Tela Core')),
            ),
          ),
        ],
      ),
    );
  }

  Widget _engineSourcePicker(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (_env.hasBundled)
          _RadioOption(
            selected: _engineSource == 'bundled',
            title: tr('使用内置 Tela 引擎（推荐）'),
            subtitle: tr('版本固定已适配，无需单独下载安装'),
            enabled: !_busy,
            onTap: () => _selectEngineSource('bundled'),
          ),
        if (_env.existingEngines.isNotEmpty)
          _RadioOption(
            selected: _engineSource == 'existing',
            title: tr('使用我电脑上已有的 Tela'),
            subtitle: tr('直接沿用已安装的引擎；模型目录共用，不重复下载权重'),
            enabled: !_busy,
            onTap: () => _selectEngineSource('existing'),
            trailing: _engineSource == 'existing'
                ? PopupAnchor(
                    targetBuilder: (open) => TextButton(
                      onPressed: open,
                      child: Text(tr('选择 ({count} 个)', {
                        'count': _env.existingEngines.length,
                      })),
                    ),
                    popupBuilder: (context) => PopupMenu(
                      items: [
                        for (var i = 0; i < _env.existingEngines.length; i++)
                          PopupMenuItem(
                            label: _existingLabel(_env.existingEngines[i]),
                            checked: _selectedExisting == i,
                            onPressed: () {
                              setState(() {
                                _selectedExisting = i;
                                _telaExeController.text =
                                    _env.existingEngines[i].exePath;
                              });
                            },
                          ),
                      ],
                    ),
                  )
                : null,
          ),
        if (_engineSource == 'existing' &&
            _telaExeController.text.trim().isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(left: 26, bottom: 6, top: 2),
            child: Text(
              _telaExeController.text,
              style: AppTextStyle.caption1
                  .of(context)
                  .copyWith(color: context.colorScheme.onSurfaceVariant),
            ),
          ),
        _RadioOption(
          selected: _engineSource == 'custom',
          title: tr('手动指定其他引擎路径'),
          enabled: !_busy,
          onTap: () => _selectEngineSource('custom'),
        ),
      ],
    );
  }

  String _existingLabel(TelaEngineCandidate candidate) {
    final version = candidate.version.isEmpty ? '' : ' · v${candidate.version}';
    return '${candidate.exePath}$version';
  }

  Widget _modeSelector(BuildContext context) {
    final colors = context.colorScheme;
    return Row(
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
            onPressed: _busy ? null : open,
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(_mode == 'external' ? tr('连接已有 Tela') : tr('由本应用启动')),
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
                  _error = null;
                }),
              ),
              PopupMenuItem(
                label: tr('连接已有 Tela'),
                checked: _mode == 'external',
                onPressed: () => setState(() {
                  _mode = 'external';
                  _errors = const {};
                  _error = null;
                }),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class _RadioOption extends StatelessWidget {
  const _RadioOption({
    required this.selected,
    required this.title,
    required this.enabled,
    required this.onTap,
    this.subtitle = '',
    this.trailing,
  });

  final bool selected;
  final String title;
  final String subtitle;
  final bool enabled;
  final VoidCallback onTap;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: enabled ? onTap : null,
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 2),
              child: Container(
                width: 16,
                height: 16,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  border: Border.all(
                    color: selected ? colors.primary : colors.outline,
                    width: 1.6,
                  ),
                ),
                child: selected
                    ? Center(
                        child: Container(
                          width: 8,
                          height: 8,
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            color: colors.primary,
                          ),
                        ),
                      )
                    : null,
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    style: AppTextStyle.footnote
                        .of(context, emphasized: true)
                        .copyWith(color: colors.onSurface),
                  ),
                  if (subtitle.isNotEmpty) ...[
                    const SizedBox(height: 2),
                    Text(
                      subtitle,
                      style: AppTextStyle.caption1
                          .of(context)
                          .copyWith(color: colors.onSurfaceVariant),
                    ),
                  ],
                ],
              ),
            ),
            ?trailing,
          ],
        ),
      ),
    );
  }
}

class _SetupBrand extends StatelessWidget {
  const _SetupBrand({required this.compact});

  final bool compact;

  @override
  Widget build(BuildContext context) {
    final _ = TelaStrings.of(context);
    final colors = context.colorScheme;
    final logoSize = compact ? 58.0 : 88.0;
    final logo = ClipRRect(
      borderRadius: BorderRadius.circular(compact ? 16 : 22),
      child: Image.asset(
        'assets/branding/tela-logo.png',
        width: logoSize,
        height: logoSize,
        fit: BoxFit.cover,
      ),
    );
    final title = Text(
      'Tela Core',
      style: (compact ? AppTextStyle.title1 : AppTextStyle.largeTitle)
          .of(context, emphasized: true)
          .copyWith(color: colors.onSurface),
    );
    final tagline = Text(
      tr('本地 Tela 管理控制台'),
      style: AppTextStyle.callout
          .of(context)
          .copyWith(color: colors.onSurfaceVariant),
    );

    if (compact) {
      return Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          logo,
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [title, const SizedBox(height: 2), tagline],
            ),
          ),
        ],
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        logo,
        const SizedBox(height: 18),
        title,
        const SizedBox(height: 4),
        tagline,
        const SizedBox(height: 24),
        _BrandPoint(
          icon: TelaGlyphs.engine,
          title: tr('引擎管理'),
          detail: tr('启动、停止和查看 Tela 状态'),
        ),
        _BrandPoint(
          icon: TelaGlyphs.profiles,
          title: tr('模型配置'),
          detail: tr('选择模型文件，设置不同生成类型的默认模型'),
        ),
        _BrandPoint(
          icon: TelaGlyphs.tasks,
          title: tr('任务与日志'),
          detail: tr('查看任务状态和运行日志'),
        ),
      ],
    );
  }
}

class _BrandPoint extends StatelessWidget {
  const _BrandPoint({
    required this.icon,
    required this.title,
    required this.detail,
  });

  final Glyph icon;
  final String title;
  final String detail;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: GlyphIcon(icon, size: 20, color: colors.primary),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: AppTextStyle.subheadline
                      .of(context)
                      .copyWith(color: colors.onSurface),
                ),
                const SizedBox(height: 2),
                Text(
                  detail,
                  style: AppTextStyle.footnote
                      .of(context)
                      .copyWith(color: colors.onSurfaceVariant),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class CoreSetupUnavailableApp extends StatelessWidget {
  const CoreSetupUnavailableApp({super.key, required this.configPath});

  final String configPath;

  @override
  Widget build(BuildContext context) {
    return buildTelaApp(home: _SetupUnavailablePage(configPath: configPath));
  }
}

class _SetupUnavailablePage extends StatelessWidget {
  const _SetupUnavailablePage({required this.configPath});

  final String configPath;

  @override
  Widget build(BuildContext context) {
    final _ = TelaStrings.of(context);
    final colors = context.colorScheme;
    return Surface(
      color: Theme.of(context).scaffoldBackgroundColor,
      child: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 720),
            child: ListView(
              shrinkWrap: true,
              padding: const EdgeInsets.all(28),
              children: [
                Text(
                  tr('找不到 Tela Core 服务文件'),
                  style: AppTextStyle.title1
                      .of(context, emphasized: true)
                      .copyWith(color: colors.onSurface),
                ),
                const SizedBox(height: 8),
                Text(
                  tr(
                    '安装目录中缺少 core/tela-core.exe 或 tela-core.exe。'
                    '请重新安装，或检查安装文件是否完整。',
                  ),
                  style: AppTextStyle.body
                      .of(context)
                      .copyWith(color: colors.onSurfaceVariant),
                ),
                const SizedBox(height: 10),
                Text(
                  tr('配置文件：{path}', {'path': configPath}),
                  style: AppTextStyle.footnote
                      .of(context)
                      .copyWith(color: colors.onSurfaceVariant),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _SetupField extends StatelessWidget {
  const _SetupField({
    required this.controller,
    required this.label,
    required this.hint,
    required this.enabled,
    this.obscureText = false,
    this.errorText,
    this.onChanged,
  });

  final TextEditingController controller;
  final String label;
  final String hint;
  final bool enabled;
  final bool obscureText;
  final String? errorText;
  final ValueChanged<String>? onChanged;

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
            style: AppTextStyle.footnote
                .of(context)
                .copyWith(color: colors.onSurfaceVariant),
          ),
          const SizedBox(height: 6),
          TextField(
            controller: controller,
            enabled: enabled,
            obscureText: obscureText,
            onChanged: onChanged,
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
