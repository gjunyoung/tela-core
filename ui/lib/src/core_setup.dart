import 'dart:async';
import 'dart:io';

import 'package:path/path.dart' as p;

import 'core_launch.dart';

import 'tela_localizations.dart';

class CoreSetupException implements Exception {
  CoreSetupException(this.message);

  final String message;

  @override
  String toString() => message;
}

class CoreSetupInput {
  const CoreSetupInput({
    required this.mode,
    required this.telaExe,
    required this.modelsDir,
    required this.telaHost,
    required this.telaPort,
    required this.baseUrl,
    required this.apiKey,
    required this.serverHost,
    required this.serverPort,
    this.dataDir = '',
  });

  final String mode;
  final String telaExe;
  final String modelsDir;
  final String telaHost;
  final int telaPort;
  final String baseUrl;
  final String apiKey;
  final String serverHost;
  final int serverPort;
  final String dataDir;
}

class CoreSetupRunner {
  CoreSetupRunner._();

  /// Builds the Core `init` invocation from the same launch command used for
  /// `serve`, so a bundled `tela-core.exe` and the development Node CLI both
  /// create configs through the authoritative Core validator.
  static List<String> initArguments({
    required CoreLaunchSpec spec,
    required String configPath,
    required CoreSetupInput input,
    bool force = true,
  }) {
    final serveIndex = spec.arguments.indexOf('serve');
    if (serveIndex < 0) {
      throw CoreSetupException(tr('启动命令中找不到 serve 子命令'));
    }
    final prefix = spec.arguments.sublist(0, serveIndex);
    return [
      ...prefix,
      'init',
      '--config',
      configPath,
      '--mode',
      input.mode,
      if (input.telaExe.trim().isNotEmpty) ...[
        '--tela-exe',
        input.telaExe.trim(),
      ],
      '--host',
      input.serverHost,
      '--port',
      '${input.serverPort}',
      '--tela-host',
      input.telaHost,
      '--tela-port',
      '${input.telaPort}',
      if (input.mode == 'managed' && input.modelsDir.trim().isNotEmpty) ...[
        '--models-dir',
        input.modelsDir.trim(),
      ],
      if (input.mode == 'external') ...['--base-url', input.baseUrl.trim()],
      if (input.apiKey.trim().isNotEmpty) ...['--api-key', input.apiKey.trim()],
      if (input.dataDir.trim().isNotEmpty) ...[
        '--data-dir',
        input.dataDir.trim(),
      ],
      if (force) '--force',
    ];
  }

  static Future<void> createConfig({
    required CoreLaunchSpec spec,
    required String configPath,
    required CoreSetupInput input,
    bool force = true,
  }) async {
    final configDir = p.dirname(p.absolute(configPath));
    final exePath = input.telaExe.trim();
    if (exePath.isEmpty && input.mode == 'managed') {
      throw CoreSetupException(tr('请填写 Tela 可执行文件路径'));
    }
    if (exePath.isNotEmpty) {
      final resolvedExe = p.isAbsolute(exePath)
          ? exePath
          : p.join(configDir, exePath);
      if (!File(resolvedExe).existsSync()) {
        throw CoreSetupException(
          tr('Tela 可执行文件不存在：{path}', {'path': resolvedExe}),
        );
      }
    }
    if (input.mode == 'managed' && input.modelsDir.trim().isNotEmpty) {
      final rawModels = input.modelsDir.trim();
      final resolvedModels = p.isAbsolute(rawModels)
          ? rawModels
          : p.join(configDir, rawModels);
      if (!Directory(resolvedModels).existsSync()) {
        throw CoreSetupException(tr('模型目录不存在：{path}', {'path': resolvedModels}));
      }
    }
    final args = initArguments(
      spec: spec,
      configPath: configPath,
      input: input,
      force: force,
    );
    ProcessResult result;
    try {
      result = await Process.run(
        spec.program,
        args,
        runInShell: false,
      ).timeout(const Duration(seconds: 30));
    } on TimeoutException {
      throw CoreSetupException(tr('创建 Tela Core 配置超时'));
    } catch (error) {
      throw CoreSetupException(
        tr('无法运行 Tela Core 配置向导：{error}', {'error': error}),
      );
    }
    if (result.exitCode != 0) {
      final detail = '${result.stderr ?? ''}\n${result.stdout ?? ''}'.trim();
      throw CoreSetupException(
        detail.isEmpty
            ? tr('Tela Core 初始化失败（退出码 {code}）', {'code': result.exitCode})
            : detail,
      );
    }
    if (!File(configPath).existsSync()) {
      throw CoreSetupException(
        tr('Tela Core 初始化完成，但找不到配置文件：{path}', {'path': configPath}),
      );
    }
  }
}
