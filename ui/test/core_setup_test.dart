import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:tela_core_ui/src/core_api.dart';
import 'package:tela_core_ui/src/core_launch.dart';
import 'package:tela_core_ui/src/core_process.dart';
import 'package:tela_core_ui/src/core_setup.dart';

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
    'CoreSetupRunner creates a valid config that the Core process can load',
    () async {
      final directory = await Directory.systemTemp.createTemp(
        'tela-core-setup-',
      );
      addTearDown(() => directory.delete(recursive: true));
      final separator = Platform.pathSeparator;
      final configPath = '${directory.path}${separator}config.json';
      final fakeTela = File('${directory.path}${separator}tela.exe');
      await fakeTela.writeAsString('fake');
      final corePort = await _freePort();
      final cli = File('../src/v2/cli.js').absolute;
      final spec = CoreLaunchSpec(
        program: _nodeProgram(),
        arguments: [cli.path, 'serve', '--config', configPath],
        label: 'test setup Core',
      );
      final input = CoreSetupInput(
        mode: 'managed',
        telaExe: fakeTela.path,
        modelsDir: '',
        telaHost: '127.0.0.1',
        telaPort: 8765,
        baseUrl: '',
        apiKey: '',
        serverHost: '127.0.0.1',
        serverPort: corePort,
        dataDir: directory.path,
      );

      final initArgs = CoreSetupRunner.initArguments(
        spec: spec,
        configPath: configPath,
        input: input,
      );
      expect(initArgs, contains('init'));
      expect(initArgs, contains('--force'));

      await CoreSetupRunner.createConfig(
        spec: spec,
        configPath: configPath,
        input: input,
      );
      final configJson = jsonDecode(await File(configPath).readAsString());
      expect(configJson['schemaVersion'], 2);
      expect(configJson['server']['port'], corePort);
      expect(configJson['tela']['mode'], 'managed');
      final storedExe = configJson['tela']['exe'] as String;
      final resolvedStoredExe = File(
        Directory(directory.path).uri.resolve(storedExe).toFilePath(),
      ).absolute.path;
      expect(resolvedStoredExe, fakeTela.absolute.path);
      expect(configJson['server']['token'], isA<String>());
      expect((configJson['server']['token'] as String).isNotEmpty, isTrue);

      final api = CoreApiClient(
        baseUrl: 'http://127.0.0.1:$corePort',
        token: configJson['server']['token'] as String,
      );
      final manager = CoreProcessManager(api: api, spec: spec);
      addTearDown(() async {
        await manager.stop();
      });
      await manager.start();
      final status = await api.fetchStatus();
      expect(status.version, '0.4.0');
      await manager.stop();
      await expectLater(api.fetchStatus(), throwsA(isA<CoreApiException>()));
    },
  );

  test('CoreSetupRunner portable init keeps relative bundled engine path on disk', () async {
    final directory = await Directory.systemTemp.createTemp('tela-core-rel-');
    addTearDown(() => directory.delete(recursive: true));
    final configPath = '${directory.path}${Platform.pathSeparator}config.json';
    final bundledExe = File(
      '${directory.path}${Platform.pathSeparator}engine${Platform.pathSeparator}tela${Platform.pathSeparator}bin${Platform.pathSeparator}tela.exe',
    );
    await bundledExe.create(recursive: true);
    await bundledExe.writeAsString('fake');
    await Directory('${directory.path}${Platform.pathSeparator}model').create(recursive: true);
    final corePort = await _freePort();
    final cli = File('../src/v2/cli.js').absolute;
    final spec = CoreLaunchSpec(
      program: _nodeProgram(),
      arguments: [cli.path, 'serve', '--config', configPath],
      label: 'test relative setup',
    );

    await CoreSetupRunner.createConfig(
      spec: spec,
      configPath: configPath,
      input: CoreSetupInput(
        mode: 'managed',
        telaExe: 'engine/tela/bin/tela.exe',
        modelsDir: 'model',
        telaHost: '127.0.0.1',
        telaPort: 8765,
        baseUrl: '',
        apiKey: '',
        serverHost: '127.0.0.1',
        serverPort: corePort,
      ),
    );

    final json = jsonDecode(await File(configPath).readAsString()) as Map;
    expect(json['tela']['exe'], 'engine/tela/bin/tela.exe');
    expect(json['tela']['modelsDir'], 'model');
    expect(json['tela']['cacheDir'], 'cache');
    expect(json['core']['dataDir'], 'core-data');
    expect(json['core']['inputDir'], 'input');
    expect(json['core']['outputDir'], 'output');
  });
}
