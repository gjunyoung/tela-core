import 'dart:io';

import 'package:path/path.dart' as p;

bool _isRepoRoot(String dir) {
  return File(p.join(dir, 'src', 'v2', 'cli.js')).existsSync() &&
      File(p.join(dir, 'package.json')).existsSync();
}

/// Package root that holds portable config.json, data/, cache/, model/,
/// input/, output/ and the bundled engine/ folder. Matches Node's
/// resolvePortableRootDir() so GUI, Core and CLI share the same config file.
String portableRootDirectory() {
  final envRoot = Platform.environment['TELA_CORE_ROOT_DIR'];
  if (envRoot != null && envRoot.trim().isNotEmpty) {
    return p.normalize(envRoot.trim());
  }
  final exeDir = p.dirname(Platform.resolvedExecutable);
  if (p.basename(exeDir).toLowerCase() == 'core') return p.dirname(exeDir);
  if (File(p.join(exeDir, 'core', 'tela-core.exe')).existsSync() ||
      Directory(p.join(exeDir, 'engine', 'tela')).existsSync()) {
    return exeDir;
  }
  var directory = Directory(exeDir);
  for (var depth = 0; depth < 8; depth++) {
    if (_isRepoRoot(directory.path)) return directory.path;
    final parent = directory.parent;
    if (parent.path == directory.path) break;
    directory = parent;
  }
  return exeDir;
}

/// Path of the bundled Tela executable (exists in the offline bundle).
String bundledTelaExePath() {
  return p.join(
    portableRootDirectory(),
    'engine',
    'tela',
    'bin',
    Platform.isWindows ? 'tela.exe' : 'tela',
  );
}

class CoreLaunchSpec {
  const CoreLaunchSpec({
    required this.program,
    required this.arguments,
    required this.label,
  });

  final String program;
  final List<String> arguments;
  final String label;

  /// Whether this launch spec runs a Node entry script rather than tela-core.exe.
  bool get _isScriptMode => arguments.isNotEmpty && arguments.first != 'serve';

  /// Quoted command prefix agents can use to invoke semantic CLI subcommands.
  String get agentCommandPrefix {
    final parts = <String>['"$program"'];
    if (_isScriptMode) parts.add(' "${arguments.first}"');
    return parts.join();
  }

  String get configPath {
    final index = arguments.indexOf('--config');
    if (index >= 0 && index + 1 < arguments.length) return arguments[index + 1];
    return '';
  }

  /// Core root directory containing the agent-facing input/ and output/ folders.
  String get coreRootDirectory {
    final envRoot = Platform.environment['TELA_CORE_ROOT_DIR'];
    if (envRoot != null && envRoot.trim().isNotEmpty) return p.normalize(envRoot.trim());
    if (!_isScriptMode) {
      final exeDir = p.dirname(program);
      return p.basename(exeDir).toLowerCase() == 'core'
          ? p.dirname(exeDir)
          : exeDir;
    }
    var directory = Directory(p.dirname(arguments.first));
    for (var depth = 0; depth < 8; depth++) {
      if (File(p.join(directory.path, 'src', 'v2', 'cli.js')).existsSync() &&
          File(p.join(directory.path, 'package.json')).existsSync()) {
        return directory.path;
      }
      final parent = directory.parent;
      if (parent.path == directory.path) break;
      directory = parent;
    }
    return p.dirname(arguments.first);
  }

  /// Locates the bundled Core sidecar or, during development, the Node-based
  /// Core CLI. The app only starts Core when it finds a launch spec.
  static CoreLaunchSpec? discover({required String configPath}) {
    final environment = Platform.environment;
    final configArgs = ['serve', '--config', configPath];
    final exeOverride = environment['TELA_CORE_EXE'];
    if (exeOverride != null && exeOverride.trim().isNotEmpty) {
      return CoreLaunchSpec(
        program: exeOverride.trim(),
        arguments: configArgs,
        label: exeOverride.trim(),
      );
    }
    final cliOverride = environment['TELA_CORE_CLI'];
    if (cliOverride != null && cliOverride.trim().isNotEmpty) {
      final cli = cliOverride.trim();
      return CoreLaunchSpec(
        program: environment['TELA_CORE_NODE'] ?? 'node',
        arguments: [cli, ...configArgs],
        label: 'node $cli',
      );
    }

    final executableDirectory = p.dirname(Platform.resolvedExecutable);
    for (final candidate in [
      p.join(executableDirectory, 'tela-core.exe'),
      p.join(executableDirectory, 'core', 'tela-core.exe'),
    ]) {
      if (File(candidate).existsSync()) {
        return CoreLaunchSpec(
          program: candidate,
          arguments: configArgs,
          label: candidate,
        );
      }
    }

    // Debug and from-source development: walk up to find the Node Core entry
    // point. This is not used by a packaged app, which ships the sidecar above.
    var directory = Directory(executableDirectory);
    for (var depth = 0; depth < 8; depth++) {
      final cli = File(p.join(directory.path, 'src', 'v2', 'cli.js'));
      if (cli.existsSync()) {
        return CoreLaunchSpec(
          program: environment['TELA_CORE_NODE'] ?? 'node',
          arguments: [cli.path, ...configArgs],
          label: 'node ${cli.path}',
        );
      }
      final parent = directory.parent;
      if (parent.path == directory.path) break;
      directory = parent;
    }
    return null;
  }
}
