import 'dart:async';
import 'dart:io';

import 'package:path/path.dart' as p;

import 'core_launch.dart';

class TelaEngineCandidate {
  const TelaEngineCandidate({
    required this.exePath,
    this.version = '',
    this.isBundled = false,
  });

  final String exePath;
  final String version;
  final bool isBundled;

  TelaEngineCandidate withVersion(String value) {
    return TelaEngineCandidate(
      exePath: exePath,
      version: value,
      isBundled: isBundled,
    );
  }
}

class CoreSetupEnvironment {
  const CoreSetupEnvironment({
    this.bundledExe = '',
    this.bundledVersion = '',
    this.existingEngines = const [],
    this.suggestedModelsDir = '',
    this.rootDirectory = '',
  });

  const CoreSetupEnvironment.empty() : this();

  final String bundledExe;
  final String bundledVersion;
  final List<TelaEngineCandidate> existingEngines;
  final String suggestedModelsDir;
  final String rootDirectory;

  bool get hasBundled => bundledExe.isNotEmpty && File(bundledExe).existsSync();
  bool get hasAny => hasBundled || existingEngines.isNotEmpty;
}

String extractTelaVersionString(String output) {
  final match = RegExp(r'(\d+)\.(\d+)\.(\d+)').firstMatch(output);
  return match == null ? '' : match.group(0)!;
}

Future<String> probeTelaVersionText(String exePath) async {
  try {
    final result = await Process.run(
      exePath,
      ['--version'],
      runInShell: false,
    ).timeout(const Duration(seconds: 6));
    return extractTelaVersionString('${result.stdout}\n${result.stderr}');
  } catch (_) {
    return '';
  }
}

String normalizeExeKey(String path) {
  final normalized = p.normalize(p.absolute(path));
  return Platform.isWindows ? normalized.toLowerCase() : normalized;
}

/// Detects bundled Tela, user-installed Tela binaries and common model folders
/// without modifying PATH, user configs or external installations.
class TelaDetector {
  TelaDetector._();

  static CoreSetupEnvironment detectSync() {
    final root = portableRootDirectory();
    final bundled = bundledTelaExePath();
    final candidates = <TelaEngineCandidate>[];
    final seen = <String>{normalizeExeKey(bundled)};

    void consider(String exe) {
      if (exe.isEmpty) return;
      final abs = p.normalize(p.absolute(exe));
      final key = normalizeExeKey(abs);
      if (seen.contains(key)) return;
      if (!File(abs).existsSync()) return;
      seen.add(key);
      candidates.add(TelaEngineCandidate(exePath: abs));
    }

    final localAppData = Platform.environment['LOCALAPPDATA'] ?? '';
    if (localAppData.isNotEmpty) {
      consider(p.join(localAppData, 'tela', 'bin', 'tela.exe'));
    }
    final pathEnv = Platform.environment['PATH'] ?? '';
    for (final dir in pathEnv.split(Platform.isWindows ? ';' : ':')) {
      if (dir.trim().isEmpty) continue;
      consider(p.join(dir.trim(), Platform.isWindows ? 'tela.exe' : 'tela'));
    }
    if (Platform.isWindows) {
      for (final drive in ['C:', 'D:', 'E:', 'F:']) {
        consider('$drive\\Tela\\bin\\tela.exe');
        consider('$drive\\tela\\bin\\tela.exe');
      }
    }

    final modelCandidates = <String>[
      if (Platform.isWindows) ...[
        'D:\\Comfy-Desktop\\ComfyUI-Shared\\models',
        'E:\\Comfy-Desktop\\ComfyUI-Shared\\models',
        'C:\\Comfy-Desktop\\ComfyUI-Shared\\models',
      ],
      p.join(root, 'model'),
    ];
    var suggestedModels = '';
    for (final dir in modelCandidates) {
      if (dir.isNotEmpty && Directory(dir).existsSync()) {
        suggestedModels = p.normalize(dir);
        break;
      }
    }

    return CoreSetupEnvironment(
      bundledExe: File(bundled).existsSync() ? p.normalize(bundled) : '',
      existingEngines: candidates,
      suggestedModelsDir: suggestedModels,
      rootDirectory: root,
    );
  }

  static Future<CoreSetupEnvironment> detectWithVersions() async {
    final base = detectSync();
    final bundledVersion = base.bundledExe.isEmpty
        ? ''
        : await probeTelaVersionText(base.bundledExe);
    final enriched = <TelaEngineCandidate>[];
    for (final candidate in base.existingEngines) {
      enriched.add(
        candidate.withVersion(await probeTelaVersionText(candidate.exePath)),
      );
    }
    return CoreSetupEnvironment(
      bundledExe: base.bundledExe,
      bundledVersion: bundledVersion,
      existingEngines: enriched,
      suggestedModelsDir: base.suggestedModelsDir,
      rootDirectory: base.rootDirectory,
    );
  }
}
