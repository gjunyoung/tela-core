import 'dart:convert';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:prism_ui/prism_ui.dart';
import 'package:tela_core_ui/main.dart';
import 'package:tela_core_ui/src/core_api.dart';
import 'package:tela_core_ui/src/core_controller.dart';
import 'package:tela_core_ui/src/tela_localizations.dart';
import 'package:tela_core_ui/src/tela_sidebar.dart';

import 'test_locale.dart';

http.Response _json(Object value) => http.Response(
  jsonEncode(value),
  200,
  headers: {'content-type': 'application/json; charset=utf-8'},
);

void main() {
  setUpAll(() => useTestLocale(testChineseLocale));
  tearDown(() {
    TelaStrings.current = const TelaStrings(testChineseLocale);
  });

  test('CoreApiClient.listActivity parses ledger metadata', () async {
    final client = MockClient((request) async {
      expect(request.url.path, '/v1/core/activity');
      expect(request.url.queryParameters['limit'], '200');
      expect(request.url.queryParameters['status'], 'succeeded');
      return _json({
        'items': [
          {
            'id': 'act_1',
            'kind': 'video',
            'use': 'video.text',
            'method': 'POST',
            'path': '/v1/videos',
            'client': 'WorkBuddy',
            'profileId': 'p_h3',
            'profileName': 'H3 视频',
            'profileSource': 'default',
            'status': 'succeeded',
            'jobId': 'vid_123',
            'progress': 100,
            'startedAt': '2026-12-26T00:00:00.000Z',
            'finishedAt': '2026-12-26T00:01:30.000Z',
            'durationMs': 90000,
            'file': 'D:/out/cat.mp4',
            'error': null,
          },
        ],
      });
    });
    final api = CoreApiClient(
      baseUrl: 'http://core.test',
      token: 'token',
      client: client,
    );
    final items = await api.listActivity(status: 'succeeded');
    expect(items, hasLength(1));
    final item = items.single;
    expect(item.id, 'act_1');
    expect(item.profileName, 'H3 视频');
    expect(item.isExplicitProfile, isFalse);
    expect(item.durationMs, 90000);
    expect(item.file, 'D:/out/cat.mp4');
  });

  testWidgets('Tasks page switches to metadata call ledger without gallery', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1440, 1000);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    var activityRequested = false;
    final client = MockClient((request) async {
      switch (request.url.path) {
        case '/v1/core/status':
          return _json({
            'service': 'tela-core',
            'version': '0.4.0',
            'engine': {
              'mode': 'managed',
              'status': 'stopped',
              'profile': null,
              'exe': 'D:/Tela/tela.exe',
              'args': ['serve'],
              'resources': {'vramBudget': 'auto', 'gpuLimit': 100},
              'lastError': null,
            },
            'models': {'cached': 0},
            'profiles': {'count': 1, 'defaults': {}},
          });
        case '/v1/core/profiles':
          return _json({'profiles': <dynamic>[], 'defaults': {}});
        case '/v1/core/capabilities':
          return _json({'capabilities': <dynamic>[]});
        case '/v1/core/config':
          return _json({
            'config': {
              'schemaVersion': 2,
              'server': {'host': '127.0.0.1', 'port': 17870, 'token': null},
              'tela': {
                'mode': 'managed',
                'exe': 'D:/Tela/tela.exe',
                'startupArgs': <String>[],
              },
              'core': {
                'dataDir': 'D:/Tela/data',
                'inputDir': 'D:/Tela/input',
                'outputDir': 'D:/Tela/output',
              },
            },
            'secrets': {'serverToken': true, 'telaApiKey': false},
            'configPath': 'D:/Tela/config.json',
            'restartRequired': false,
          });
        case '/v1/tasks':
          return _json({
            'tasks': [
              {
                'id': 'task_cli_1',
                'command': 'doctor',
                'args': <String>[],
                'status': 'succeeded',
                'createdAt': '2026-12-26T00:00:00.000Z',
                'stdout': 'ok',
                'stderr': '',
                'error': null,
              },
            ],
          });
        case '/v1/core/engine/logs':
          return _json({'logs': <String>[]});
        case '/v1/core/model-assets':
          return _json({
            'modelsDir': 'D:/Tela/models',
            'models': <dynamic>[],
            'textEncoders': <dynamic>[],
            'loras': <dynamic>[],
            'vaes': <dynamic>[],
            'upscalers': <dynamic>[],
            'latentUpscalers': <dynamic>[],
          });
        case '/v1/core/features':
          return _json({'features': <String, bool>{}});
        case '/v1/core/activity':
          activityRequested = true;
          return _json({
            'items': [
              {
                'id': 'act_video',
                'kind': 'video',
                'use': 'video.text',
                'method': 'POST',
                'path': '/v1/videos',
                'client': 'WorkBuddy',
                'profileId': 'p1',
                'profileName': 'H3 文生视频',
                'profileSource': 'default',
                'status': 'succeeded',
                'jobId': 'vid_abc',
                'progress': 100,
                'startedAt': '2026-12-26T00:00:00.000Z',
                'finishedAt': '2026-12-26T00:01:12.000Z',
                'durationMs': 72000,
                'file': 'D:/out/video.mp4',
                'error': null,
              },
              {
                'id': 'act_fail',
                'kind': 'image',
                'use': 'image.generate',
                'method': 'POST',
                'path': '/v1/images/generations',
                'client': 'Codex',
                'profileId': 'p2',
                'profileName': '出图专用',
                'profileSource': 'explicit',
                'status': 'failed',
                'jobId': null,
                'progress': null,
                'startedAt': '2026-12-26T01:00:00.000Z',
                'finishedAt': '2026-12-26T01:00:02.000Z',
                'durationMs': 2000,
                'file': null,
                'error': {'code': 'engine_error', 'message': '显存不足'},
              },
            ],
          });
      }
      throw StateError('Unexpected request: ${request.method} ${request.url}');
    });
    final controller = CoreController(
      api: CoreApiClient(
        baseUrl: 'http://core.test',
        token: 'token',
        client: client,
      ),
    );
    addTearDown(controller.dispose);
    await tester.pumpWidget(TelaCoreApp(controller: controller));
    await tester.pumpAndSettle();
    expect(activityRequested, isFalse);

    await tester.tap(
      find.descendant(of: find.byType(TelaSidebar), matching: find.text('任务')),
    );
    await tester.pumpAndSettle();
    expect(find.text('task_cli_1'), findsNothing);
    expect(find.textContaining('render'), findsNothing);

    await tester.tap(find.text('调用台账'));
    await tester.pumpAndSettle();
    expect(activityRequested, isTrue);
    expect(find.text('规矩执行台账'), findsOneWidget);
    expect(find.text('选择一条调用记录'), findsNothing);
    expect(find.text('打开所在文件夹'), findsOneWidget);
    final openButton = tester.widget<OutlinedButton>(
      find.widgetWithText(OutlinedButton, '打开所在文件夹'),
    );
    expect(openButton.onPressed, isNotNull);
    expect(find.text('H3 文生视频'), findsOneWidget);
    expect(find.text('WorkBuddy'), findsOneWidget);
    expect(find.text('D:/out/video.mp4'), findsOneWidget);

    // Selecting the failed explicit-profile entry shows its error and disables folder button.
    await tester.tap(find.widgetWithText(TextButton, '查看').at(1));
    await tester.pumpAndSettle();
    expect(find.text('出图专用'), findsOneWidget);
    expect(find.textContaining('显存不足'), findsOneWidget);
    final failedOpen = tester.widget<OutlinedButton>(
      find.widgetWithText(OutlinedButton, '打开所在文件夹'),
    );
    expect(failedOpen.onPressed, isNull);
  });
}
