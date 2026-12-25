import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:tela_core_ui/src/app_runtime.dart';
import 'package:tela_core_ui/src/core_api.dart';
import 'package:tela_core_ui/src/core_connection.dart';
import 'package:tela_core_ui/src/core_launch.dart';
import 'package:tela_core_ui/src/core_process.dart';

Future<int> _freePort() async {
  final socket = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
  final port = socket.port;
  await socket.close();
  return port;
}

String _nodeProgram() {
  final override = Platform.environment['TELA_CORE_NODE'];
  if (override != null && override.trim().isNotEmpty) return override.trim();
  if (Platform.isWindows) {
    final found = Process.runSync('where', ['node']);
    if (found.exitCode == 0) {
      final first = found.stdout
          .toString()
          .split(RegExp(r'\r?\n'))
          .firstWhere((line) => line.trim().isNotEmpty, orElse: () => '');
      if (first.trim().isNotEmpty) return first.trim();
    }
  }
  return 'node';
}

void main() {
  test(
    'CoreProcessManager starts and stops a real local Core process',
    () async {
      final directory = await Directory.systemTemp.createTemp(
        'tela-core-process-',
      );
      addTearDown(() => directory.delete(recursive: true));
      final port = await _freePort();
      final configPath =
          '${directory.path}${Platform.pathSeparator}config.json';
      await File(configPath).writeAsString(
        jsonEncode({
          'schemaVersion': 2,
          'server': {'host': '127.0.0.1', 'port': port, 'token': 'core-token'},
          'tela': {
            'mode': 'external',
            'baseUrl': 'http://127.0.0.1:65534',
            'apiKey': 'unused',
          },
          'core': {'dataDir': directory.path},
        }),
      );
      final cli = File('../src/v2/cli.js').absolute;
      expect(
        cli.existsSync(),
        isTrue,
        reason: 'Core CLI should exist in this checkout',
      );
      final api = CoreApiClient(
        baseUrl: 'http://127.0.0.1:$port',
        token: 'core-token',
      );
      final manager = CoreProcessManager(
        api: api,
        spec: CoreLaunchSpec(
          program: _nodeProgram(),
          arguments: [cli.path, 'serve', '--config', configPath],
          label: 'test Core',
        ),
      );
      addTearDown(() async {
        await manager.stop();
      });

      await manager.start();
      expect(manager.isRunning, isTrue);
      final status = await api.fetchStatus();
      expect(status.version, '0.4.0');

      await manager.stop();
      expect(manager.isRunning, isFalse);
      await expectLater(api.fetchStatus(), throwsA(isA<CoreApiException>()));
    },
  );

  test(
    'AppRuntime launches Core, loads UI state, and stops its owned process',
    () async {
      final directory = await Directory.systemTemp.createTemp(
        'tela-core-runtime-',
      );
      addTearDown(() => directory.delete(recursive: true));
      final port = await _freePort();
      final configPath =
          '${directory.path}${Platform.pathSeparator}config.json';
      await File(configPath).writeAsString(
        jsonEncode({
          'schemaVersion': 2,
          'server': {'host': '127.0.0.1', 'port': port, 'token': 'core-token'},
          'tela': {
            'mode': 'external',
            'baseUrl': 'http://127.0.0.1:65534',
            'apiKey': 'unused',
          },
          'core': {'dataDir': directory.path},
        }),
      );
      final cli = File('../src/v2/cli.js').absolute;
      final runtime = AppRuntime.create(
        connection: CoreConnection(
          baseUrl: 'http://127.0.0.1:$port',
          token: 'core-token',
          configPath: configPath,
          source: 'test',
          hasToken: true,
        ),
        launchSpec: CoreLaunchSpec(
          program: _nodeProgram(),
          arguments: [cli.path, 'serve', '--config', configPath],
          label: 'test runtime Core',
        ),
      );
      addTearDown(() async {
        await runtime.stop();
        runtime.dispose();
      });

      await runtime.start();
      expect(runtime.ownsCore, isTrue);
      expect(runtime.controller.error, isNull);
      expect(runtime.controller.status?.version, '0.4.0');
      expect(runtime.controller.profiles?.profiles, isEmpty);
      expect(runtime.controller.profiles?.defaults, isEmpty);

      await runtime.restart();
      expect(runtime.controller.error, isNull);
      expect(runtime.controller.status?.version, '0.4.0');

      await runtime.stop();
      await expectLater(
        runtime.api.fetchStatus(),
        throwsA(isA<CoreApiException>()),
      );
    },
  );
}
