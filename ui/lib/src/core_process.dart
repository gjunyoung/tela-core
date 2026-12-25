import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'core_api.dart';
import 'core_launch.dart';

import 'tela_localizations.dart';

class CoreProcessException implements Exception {
  CoreProcessException(this.message);

  final String message;

  @override
  String toString() => message;
}

class CoreProcessManager {
  CoreProcessManager({required this.api, required this.spec});

  final CoreApiClient api;
  final CoreLaunchSpec spec;

  Process? _process;
  Future<int>? _exitFuture;
  bool _exited = false;
  bool _starting = false;
  final List<String> _output = [];

  bool get isRunning => _process != null && !_exited;

  void _addOutput(String chunk) {
    for (final line in const LineSplitter().convert(chunk)) {
      if (line.trim().isEmpty) continue;
      _output.add(line);
      if (_output.length > 80) _output.removeAt(0);
    }
  }

  String get _recentOutput => _output.join('\n');

  Future<void> start() async {
    if (isRunning || _starting) return;
    _starting = true;
    _exited = false;
    _output.clear();
    final Process process;
    try {
      process = await Process.start(
        spec.program,
        spec.arguments,
        runInShell: false,
        workingDirectory: spec.coreRootDirectory,
        environment: {
          'TELA_CORE_ROOT_DIR': spec.coreRootDirectory,
          if (spec.configPath.isNotEmpty) 'TELACORE_CONFIG': spec.configPath,
        },
      );
    } catch (error) {
      _starting = false;
      throw CoreProcessException(
        tr('无法启动 Tela Core：{error}', {'error': error.toString()}),
      );
    }
    _process = process;
    _exitFuture = process.exitCode;
    unawaited(
      _exitFuture!.then((_) {
        _exited = true;
      }),
    );
    process.stdout.transform(utf8.decoder).listen(_addOutput);
    process.stderr.transform(utf8.decoder).listen(_addOutput);

    final deadline = DateTime.now().add(const Duration(seconds: 20));
    Object? lastError;
    while (DateTime.now().isBefore(deadline)) {
      if (_exited) {
        _starting = false;
        final output = _recentOutput.isEmpty ? tr('没有输出') : _recentOutput;
        throw CoreProcessException(
          tr('Tela Core 在启动过程中退出。\n{output}', {'output': output}),
        );
      }
      try {
        await api.fetchStatus();
        // Give a freshly launched process a moment to prove it stays alive;
        // this avoids mistaking another Core on the same port for ours.
        await Future<void>.delayed(const Duration(milliseconds: 250));
        if (!_exited) {
          _starting = false;
          return;
        }
      } catch (error) {
        lastError = error;
        await Future<void>.delayed(const Duration(milliseconds: 200));
      }
    }
    _starting = false;
    await _forceKill();
    final detail =
        '${lastError == null ? '' : '\n$lastError'}'
        '${_recentOutput.isEmpty ? '' : '\n$_recentOutput'}';
    throw CoreProcessException(
      tr('Tela Core 启动超时。{detail}', {'detail': detail}),
    );
  }

  Future<void> stop() async {
    final process = _process;
    if (process == null) return;
    var shutdownRequested = false;
    try {
      await api.shutdown();
      shutdownRequested = true;
    } catch (_) {
      // A Core that already stopped, or one that rejects the request, is
      // handled by the exit wait or the force-kill fallback below.
    }
    final exitFuture = _exitFuture;
    if (exitFuture != null) {
      try {
        await exitFuture.timeout(Duration(seconds: shutdownRequested ? 15 : 2));
      } on TimeoutException {
        await _forceKill();
        await exitFuture.timeout(
          const Duration(seconds: 5),
          onTimeout: () => -1,
        );
      }
    }
    _process = null;
    _exitFuture = null;
    _exited = true;
  }

  Future<void> _forceKill() async {
    final process = _process;
    if (process == null) return;
    if (Platform.isWindows) {
      try {
        await Process.run('taskkill', ['/PID', '${process.pid}', '/T', '/F']);
      } catch (_) {
        process.kill();
      }
    } else {
      process.kill(ProcessSignal.sigkill);
    }
  }
}
