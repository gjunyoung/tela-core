import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:tela_core_ui/src/core_api.dart';
import 'package:tela_core_ui/src/core_connection.dart';

http.Response _json(Object value, {int status = 200}) => http.Response(
  jsonEncode(value),
  status,
  headers: {'content-type': 'application/json; charset=utf-8'},
);

void main() {
  test(
    'CoreApiClient parses snapshots and sends authenticated engine actions',
    () async {
      final requests = <http.Request>[];
      final client = MockClient((request) async {
        requests.add(request);
        switch (request.url.path) {
          case '/v1/core/status':
            return _json({
              'service': 'tela-core',
              'version': '0.3.0',
              'engine': {'mode': 'managed', 'status': 'stopped', 'args': []},
              'models': {'cached': 0},
              'profiles': {
                'count': 2,
                'defaults': {'image.generate': 'p1'},
              },
            });
          case '/v1/core/profiles':
            if (request.method == 'POST') {
              return _json({
                'profile': {
                  'id': 'created',
                  'name': 'Created',
                  'description': 'Created profile',
                  'uses': ['image.generate'],
                  'startupArgs': ['--checkpoint', 'new.safetensors'],
                },
              }, status: 201);
            }
            return _json({
              'profiles': [
                {
                  'id': 'p1',
                  'name': 'Primary',
                  'uses': ['image.generate', 'image.edit'],
                  'startupArgs': ['--checkpoint', 'p1.safetensors'],
                },
              ],
              'defaults': {'image.generate': 'p1', 'image.edit': 'p1'},
            });
          case '/v1/core/capabilities':
            return _json({
              'capabilities': [
                {
                  'id': 'image.generate',
                  'label': 'Image generation',
                  'kind': 'http',
                },
                {
                  'id': 'video.keyframe',
                  'label': 'Image to video',
                  'kind': 'http',
                },
              ],
            });
          case '/v1/core/features':
            if (request.method == 'PUT') {
              final payload = jsonDecode(request.body) as Map<String, dynamic>;
              return _json({'features': payload['features']});
            }
            return _json({
              'features': {
                'imageGenerate': true,
                'imageEdit': true,
                'videoText': true,
                'videoKeyframe': true,
                'videoReference': true,
                'videoRemake': true,
                'videoRemix': true,
                'videoUpscale': true,
                'render': true,
              },
            });
          case '/v1/core/config':
            if (request.method == 'PUT') {
              return _json({
                'config': {'schemaVersion': 2},
                'secrets': {'serverToken': true, 'telaApiKey': true},
                'configPath': 'C:/tela/config.json',
                'restartRequired': true,
              });
            }
            return _json({
              'config': {'schemaVersion': 2},
              'secrets': {'serverToken': true, 'telaApiKey': true},
              'configPath': 'C:/tela/config.json',
              'restartRequired': true,
            });
          case '/v1/tasks':
            return _json({
              'tasks': [
                {
                  'id': 'task_1',
                  'command': 'render',
                  'args': ['--checkpoint', 'h3.safetensors'],
                  'profileId': 'render-profile',
                  'startupArgs': ['--image-vae', 'profile-vae.safetensors'],
                  'status': 'failed',
                  'createdAt': '2026-12-21T00:00:00.000Z',
                  'startedAt': '2026-12-21T00:00:01.000Z',
                  'finishedAt': '2026-12-21T00:00:02.000Z',
                  'exitCode': 2,
                  'stdout': 'rendered',
                  'stderr': 'something failed',
                  'error': {'code': 'cli_failed', 'message': 'Tela CLI failed'},
                },
              ],
            });
          case '/v1/tasks/task_1/cancel':
            return _json({
              'task': {'id': 'task_1', 'status': 'canceled'},
            });
          case '/v1/core/engine/logs':
            return _json({
              'logs': ['[tela] engine ready', '[tela] request done'],
            });
          case '/v1/core/engine/start':
          case '/v1/core/engine/stop':
          case '/v1/core/engine/free':
            return _json({'ok': true});
          case '/v1/core/profiles/p1':
            return _json({
              'profile': {
                'id': 'p1',
                'name': 'Primary Updated',
                'uses': ['image.generate', 'image.edit'],
                'startupArgs': ['--checkpoint', 'p1.safetensors'],
              },
            });
          case '/v1/core/defaults':
            return _json({
              'defaults': {'image.generate': 'p1'},
            });
          default:
            throw StateError(
              'Unexpected request: ${request.method} ${request.url}',
            );
        }
      });
      final api = CoreApiClient(
        baseUrl: 'http://core.test/',
        token: 'core-token',
        client: client,
      );
      final status = await api.fetchStatus();
      expect(status.version, '0.3.0');
      expect(status.profileCount, 2);
      expect(status.engine.mode, 'managed');

      final profiles = await api.fetchProfiles();
      expect(profiles.profiles.single.name, 'Primary');
      expect(profiles.defaults['image.edit'], 'p1');

      final capabilities = await api.fetchCapabilities();
      expect(capabilities.map((item) => item.id), contains('video.keyframe'));

      final config = await api.fetchConfig();
      expect(config.secrets['telaApiKey'], isTrue);
      expect(config.configPath, 'C:/tela/config.json');
      expect(config.restartRequired, isTrue);
      final features = await api.fetchFeatures();
      expect(features.videoRemix, isTrue);
      final updatedFeatures = await api.updateFeatures(
        features.copyWith(videoRemix: false),
      );
      expect(updatedFeatures.videoRemix, isFalse);
      expect(requests.last.method, 'PUT');
      expect(requests.last.url.path, '/v1/core/features');
      expect(
        (jsonDecode(requests.last.body)
            as Map<String, dynamic>)['features']['videoRemix'],
        isFalse,
      );

      await api.startEngine(profileId: 'p1');
      expect(requests.last.method, 'POST');
      expect(requests.last.url.path, '/v1/core/engine/start');
      expect(requests.last.headers['authorization'], 'Bearer core-token');
      expect(jsonDecode(requests.last.body), {'profileId': 'p1'});

      await api.stopEngine();
      expect(requests.last.url.path, '/v1/core/engine/stop');
      expect(requests.last.body, '{}');

      await api.freeEngine();
      expect(requests.last.url.path, '/v1/core/engine/free');
      expect(api.baseUrl, 'http://core.test');

      final created = await api.createProfile(
        id: 'created',
        name: 'Created',
        description: 'Created profile',
        uses: ['image.generate'],
        startupArgs: ['--checkpoint', 'new.safetensors'],
      );
      expect(created.id, 'created');
      expect(requests.last.method, 'POST');
      expect(jsonDecode(requests.last.body)['id'], 'created');
      expect(jsonDecode(requests.last.body)['uses'], ['image.generate']);

      final updated = await api.updateProfile(
        'p1',
        name: 'Primary Updated',
        uses: ['image.generate', 'image.edit'],
        startupArgs: ['--checkpoint', 'p1.safetensors'],
      );
      expect(updated.name, 'Primary Updated');
      expect(requests.last.method, 'PUT');
      expect(requests.last.url.path, '/v1/core/profiles/p1');

      await api.setDefaults({'image.generate': 'p1', 'image.edit': null});
      expect(requests.last.method, 'PUT');
      expect(requests.last.url.path, '/v1/core/defaults');
      expect(jsonDecode(requests.last.body), {
        'defaults': {'image.generate': 'p1', 'image.edit': null},
      });

      await api.deleteProfile('p1');
      expect(requests.last.method, 'DELETE');
      expect(requests.last.url.path, '/v1/core/profiles/p1');

      await api.updateConfig({
        'tela': {'mode': 'managed', 'startFree': false},
      });
      expect(requests.last.method, 'PUT');
      expect(requests.last.url.path, '/v1/core/config');
      expect(jsonDecode(requests.last.body), {
        'tela': {'mode': 'managed', 'startFree': false},
      });

      final tasks = await api.fetchTasks();
      expect(tasks.single.command, 'render');
      expect(tasks.single.isActive, isFalse);
      expect(tasks.single.stdout, 'rendered');
      expect(tasks.single.error?.code, 'cli_failed');
      expect(tasks.single.profileId, 'render-profile');
      expect(tasks.single.startupArgs, [
        '--image-vae',
        'profile-vae.safetensors',
      ]);

      await api.cancelTask('task_1');
      expect(requests.last.method, 'POST');
      expect(requests.last.url.path, '/v1/tasks/task_1/cancel');

      final engineLogs = await api.fetchEngineLogs();
      expect(engineLogs, ['[tela] engine ready', '[tela] request done']);
    },
  );

  test('CoreApiClient surfaces Core error payloads', () async {
    final api = CoreApiClient(
      baseUrl: 'http://core.test',
      token: 'core-token',
      client: MockClient(
        (_) async => _json({
          'error': {
            'code': 'profile_not_found',
            'message': 'Profile not found: missing',
          },
        }, status: 404),
      ),
    );
    await expectLater(
      api.fetchProfiles(),
      throwsA(
        isA<CoreApiException>()
            .having((error) => error.code, 'code', 'profile_not_found')
            .having((error) => error.statusCode, 'status', 404),
      ),
    );
  });

  test(
    'CoreConnection reads endpoint and token from a Core config file',
    () async {
      final directory = await Directory.systemTemp.createTemp(
        'tela-core-connection-',
      );
      addTearDown(() => directory.delete(recursive: true));
      final file = File(
        '${directory.path}${Platform.pathSeparator}config.json',
      );
      await file.writeAsString(
        jsonEncode({
          'schemaVersion': 2,
          'server': {'host': '127.0.0.1', 'port': 17999, 'token': 'file-token'},
          'tela': {'mode': 'external', 'baseUrl': 'http://127.0.0.1:1'},
          'core': {'dataDir': directory.path},
        }),
      );
      final connection = CoreConnection.load(configPath: file.path);
      expect(connection.baseUrl, 'http://127.0.0.1:17999');
      expect(connection.token, 'file-token');
      expect(connection.hasToken, isTrue);
      expect(connection.configPath, file.path);
    },
  );

  test('defaultConfigPath uses private portable config only when installer marker exists', () async {
    final root = await Directory.systemTemp.createTemp('tela-core-cfg-roots-');
    addTearDown(() => root.delete(recursive: true));
    final homeDir = '${root.path}${Platform.pathSeparator}home';
    final legacyDir = Directory(
      '$homeDir${Platform.pathSeparator}.tela${Platform.pathSeparator}core',
    );
    await legacyDir.create(recursive: true);
    final legacyFile = File('${legacyDir.path}${Platform.pathSeparator}config.json');
    await legacyFile.writeAsString('{}');

    final bundleRoot = '${root.path}${Platform.pathSeparator}app';
    await Directory(bundleRoot).create();
    final expectedPrivate = '$bundleRoot${Platform.pathSeparator}config.json';

    expect(
      CoreConnection.defaultConfigPath(bundleRoot: bundleRoot, homeDir: homeDir),
      legacyFile.path,
      reason: 'portable ZIP and dev runs keep legacy fallback',
    );

    await File('$bundleRoot${Platform.pathSeparator}installed.ini').writeAsString('[TelaCore]\n');
    expect(
      CoreConnection.defaultConfigPath(bundleRoot: bundleRoot, homeDir: homeDir),
      expectedPrivate,
      reason: 'installer instances own private portable config even before wizard runs',
    );
  });
}
