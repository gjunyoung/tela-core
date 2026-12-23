import 'dart:io';

import 'package:path/path.dart' as p;

class CoreLaunchSpec {
  const CoreLaunchSpec({
    required this.program,
    required this.arguments,
    required this.label,
  });

  final String program;
  final List<String> arguments;
  final String label;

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
