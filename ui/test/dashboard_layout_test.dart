import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:tela_core_ui/src/app_shell.dart';
import 'package:tela_core_ui/src/app_theme.dart';
import 'package:tela_core_ui/src/core_api.dart';
import 'package:tela_core_ui/src/core_controller.dart';

import 'test_locale.dart';

http.Response _json(Object value) => http.Response(
  jsonEncode(value),
  200,
  headers: {'content-type': 'application/json; charset=utf-8'},
);

Map<String, dynamic> _statusJson() => {
  'service': 'tela-core',
  'version': '0.3.0',
  'engine': {
    'mode': 'managed',
    'status': 'ready',
    'profile': {'id': 'h3', 'name': 'H3 图像模型', 'inline': false},
    'args': ['serve', '--checkpoint', 'h3.safetensors'],
  },
  'models': {'cached': 2},
  'profiles': {
    'count': 3,
    'defaults': {
      'image.generate': 'h3',
      'image.edit': 'h3',
      'video.text': 'video',
      'video.keyframe': 'video',
      'video.reference': 'video',
      'video.remake': 'video',
      'video.remix': 'video',
      'render': 'render',
    },
  },
};

Map<String, dynamic> _healthJson() => {
  'ready': true,
  'version': '0.5.26',
  'gpu': 'NVIDIA GeForce RTX 5060 Ti',
  'jobs_queued': 2,
  'jobs_in_progress': 1,
  'vram_loaded': true,
};

const _metricsText = '''
tela_ready 1
tela_jobs_queued 2
tela_jobs_active 1
tela_requests_total 42
tela_renders_total 7
tela_vram_free_bytes 4294967296
''';

List<Object> _taskJson() => [
  {
    'id': 'task_1',
    'command': 'render',
    'args': ['--prompt', 'test'],
    'status': 'succeeded',
    'createdAt': '2026-12-21T00:00:00.000Z',
    'finishedAt': '2026-12-21T00:00:02.000Z',
    'exitCode': 0,
    'stdout': 'rendered image',
    'stderr': '',
  },
  {
    'id': 'task_2',
    'command': 'refmod',
    'args': ['--prompt', 'swap'],
    'status': 'running',
    'createdAt': '2026-12-21T00:01:00.000Z',
  },
  {
    'id': 'task_3',
    'command': 'pull',
    'args': ['model'],
    'status': 'failed',
    'createdAt': '2026-12-21T00:02:00.000Z',
    'error': {'code': 'cli_failed', 'message': 'Tela CLI failed'},
  },
  {
    'id': 'task_4',
    'command': 'quantize',
    'args': ['--input', 'model.safetensors'],
    'status': 'queued',
    'createdAt': '2026-12-21T00:03:00.000Z',
  },
];

void main() {
  setUpAll(() async {
    useTestLocale(testChineseLocale);
    final loader = FontLoader('MiSans')
      ..addFont(rootBundle.load('assets/fonts/MiSans-Regular.ttf'))
      ..addFont(rootBundle.load('assets/fonts/MiSans-Medium.ttf'))
      ..addFont(rootBundle.load('assets/fonts/MiSans-Demibold.ttf'))
      ..addFont(rootBundle.load('assets/fonts/MiSans-Semibold.ttf'));
    await loader.load();
  });

  testWidgets(
    'dashboard fills the default and minimum window without scrolling',
    (tester) async {
      tester.view.devicePixelRatio = 1.0;
      tester.view.physicalSize = const Size(1266, 866);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      const gpuChannel = MethodChannel('tela_core/gpu');
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        gpuChannel,
        (call) async {
          if (call.method == 'systemMemory') {
            return {
              'usedBytes': 8 * 1024 * 1024 * 1024,
              'totalBytes': 32 * 1024 * 1024 * 1024,
            };
          }
          if (call.method != 'sample') return null;
          return {
            'available': true,
            'name': 'NVIDIA GeForce RTX 5060 Ti',
            'index': 0,
            'utilizationPercent': 12.0,
            'memoryUsedBytes': 8 * 1024 * 1024 * 1024,
            'memoryTotalBytes': 16 * 1024 * 1024 * 1024,
            'temperatureC': 50.0,
            'powerWatts': 25.0,
          };
        },
      );
      addTearDown(() {
        tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          gpuChannel,
          null,
        );
      });

      final tasks = _taskJson()
          .map((item) => CoreTask.fromJson(item as Map<String, dynamic>))
          .toList(growable: false);
      final client = MockClient((request) async {
        switch (request.url.path) {
          case '/v1/core/status':
            return _json(_statusJson());
          case '/v1/tasks':
            return _json({'tasks': _taskJson()});
          case '/health':
            return _json(_healthJson());
          case '/metrics':
            return http.Response(_metricsText, 200);
          default:
            throw StateError(
              'Unexpected request: ${request.method} ${request.url}',
            );
        }
      });
      final controller = CoreController(
        api: CoreApiClient(
          baseUrl: 'http://core.test',
          token: 'core-token',
          client: client,
        ),
      );
      addTearDown(controller.dispose);
      controller.status = CoreStatus.fromJson(_statusJson());
      controller.profiles = CoreProfilesState.fromJson({
        'profiles': [
          {
            'id': 'h3',
            'name': 'H3 图像模型',
            'description': 'H3 图像模型',
            'uses': ['image.generate', 'image.edit'],
            'startupArgs': ['--checkpoint', 'h3.safetensors'],
          },
          {
            'id': 'video',
            'name': 'H3 视频模型',
            'description': 'H3 视频模型',
            'uses': [
              'video.text',
              'video.keyframe',
              'video.reference',
              'video.remake',
              'video.remix',
            ],
            'startupArgs': ['--checkpoint', 'video.safetensors'],
          },
          {
            'id': 'render',
            'name': '渲染配置',
            'description': '',
            'uses': ['render'],
            'startupArgs': [],
          },
        ],
        'defaults': _statusJson()['profiles']['defaults'],
      });
      controller.capabilities = [
        CoreCapability.fromJson({
          'id': 'image.generate',
          'label': 'Image generation',
          'kind': 'http',
        }),
        CoreCapability.fromJson({
          'id': 'image.edit',
          'label': 'Image editing',
          'kind': 'http',
        }),
        CoreCapability.fromJson({
          'id': 'video.text',
          'label': 'Text to video',
          'kind': 'http',
        }),
        CoreCapability.fromJson({
          'id': 'video.keyframe',
          'label': 'Image to video',
          'kind': 'http',
        }),
        CoreCapability.fromJson({
          'id': 'video.reference',
          'label': 'Reference video',
          'kind': 'http',
        }),
        CoreCapability.fromJson({
          'id': 'video.remake',
          'label': 'Video remake',
          'kind': 'http',
        }),
        CoreCapability.fromJson({
          'id': 'video.remix',
          'label': 'Video remix',
          'kind': 'http',
        }),
        CoreCapability.fromJson({
          'id': 'render',
          'label': 'Render',
          'kind': 'cli',
        }),
      ];
      controller.tasks = tasks;
      controller.telaHealth = TelaHealth.fromJson(_healthJson());
      controller.telaMetrics = TelaMetrics.parse(_metricsText);

      await tester.pumpWidget(
        buildTelaApp(home: CoreShell(controller: controller)),
      );
      await tester.pump();
      await tester.pump(const Duration(seconds: 2));
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('dashboard-grid')), findsOneWidget);
      expect(
        find.descendant(
          of: find.byKey(const Key('dashboard-grid')),
          matching: find.byType(Scrollable),
        ),
        findsNothing,
      );
      for (final key in const [
        'gpu-usage-card',
        'vram-card',
        'hardware-status-card',
        'engine-queue-card',
        'engine-toggle',
      ]) {
        expect(find.byKey(Key(key)), findsOneWidget);
      }
      expect(find.text('硬件状态'), findsOneWidget);
      expect(find.text('50°C'), findsOneWidget);
      expect(find.text('25.0 W'), findsNothing);
      expect(find.text('功耗'), findsNothing);
      expect(find.textContaining('8.0G / 32.0G'), findsOneWidget);
      expect(find.text('H3 图像模型'), findsWidgets);
      expect(find.text('本应用托管'), findsOneWidget);
      expect(find.text('模型已加载'), findsOneWidget);
      expect(find.text('Tela 版本'), findsOneWidget);
      expect(find.text('0.5.26'), findsOneWidget);
      expect(find.textContaining('使用率 50%'), findsNothing);

      final engineCard = tester.getRect(find.byKey(const Key('engine-card')));
      final engineTitle = tester.getRect(find.text('Tela 引擎'));
      final engineStatus = tester.getRect(
        find.byKey(const Key('engine-status')),
      );
      final engineToggle = tester.getRect(
        find.byKey(const Key('engine-toggle')),
      );
      expect(engineTitle.left, lessThan(engineStatus.left));
      expect(engineStatus.left - engineTitle.right, lessThan(40));
      expect(
        engineCard.right - engineStatus.right,
        greaterThan(engineCard.width * 0.25),
      );
      expect(engineToggle.center.dx, greaterThan(engineCard.center.dx));
      expect(engineToggle.width, greaterThanOrEqualTo(100));
      expect(engineCard.right - engineToggle.right, greaterThanOrEqualTo(16));

      final queueCard = tester.getRect(
        find.byKey(const Key('engine-queue-card')),
      );
      final hardwareCard = tester.getRect(
        find.byKey(const Key('hardware-status-card')),
      );
      final defaultsCard = tester.getRect(
        find.byKey(const Key('overview-defaults-card')),
      );
      final tasksCard = tester.getRect(
        find.byKey(const Key('overview-tasks-card')),
      );
      final gpuCard = tester.getRect(find.byKey(const Key('gpu-usage-card')));
      final queueTitle = tester.getRect(
        find.descendant(
          of: find.byKey(const Key('engine-queue-card')),
          matching: find.text('引擎队列'),
        ),
      );
      final hardwareTitle = tester.getRect(
        find.descendant(
          of: find.byKey(const Key('hardware-status-card')),
          matching: find.text('硬件状态'),
        ),
      );
      final defaultsTitle = tester.getRect(
        find.descendant(
          of: find.byKey(const Key('overview-defaults-card')),
          matching: find.text('默认模型'),
        ),
      );
      final tasksTitle = tester.getRect(
        find.descendant(
          of: find.byKey(const Key('overview-tasks-card')),
          matching: find.text('最近任务'),
        ),
      );
      expect(
        engineTitle.left - engineCard.left,
        lessThan(engineCard.width * 0.3),
      );
      expect(queueTitle.left - queueCard.left, lessThan(queueCard.width * 0.3));
      expect(
        hardwareTitle.left - hardwareCard.left,
        lessThan(hardwareCard.width * 0.3),
      );
      expect(
        defaultsTitle.left - defaultsCard.left,
        lessThan(defaultsCard.width * 0.3),
      );
      expect(tasksTitle.left - tasksCard.left, lessThan(tasksCard.width * 0.3));

      final topCenterGap = gpuCard.left - engineCard.right;
      final middleCenterGap = hardwareCard.left - queueCard.right;
      final bottomCenterGap = tasksCard.left - defaultsCard.right;
      expect(topCenterGap, closeTo(middleCenterGap, 0.01));
      expect(topCenterGap, closeTo(bottomCenterGap, 0.01));

      for (final barKey in const [
        'engine-resource-bar',
        'engine-release-bar',
      ]) {
        expect(find.byKey(Key(barKey)), findsOneWidget);
      }
      Rect switchOf(String use) =>
          tester.getRect(find.byKey(Key('feature-switch-$use')));
      final firstSwitch = switchOf('image.generate');
      final secondSwitch = switchOf('image.edit');
      final thirdSwitch = switchOf('video.text');
      final fifthSwitch = switchOf('video.keyframe');
      expect(firstSwitch.center.dx, lessThan(secondSwitch.center.dx));
      expect(firstSwitch.center.dy, closeTo(secondSwitch.center.dy, 0.5));
      expect(firstSwitch.center.dx, closeTo(thirdSwitch.center.dx, 0.5));
      expect(secondSwitch.center.dx, closeTo(fifthSwitch.center.dx, 0.5));
      expect(thirdSwitch.center.dy, greaterThan(firstSwitch.center.dy));
      expect(firstSwitch.right, lessThanOrEqualTo(defaultsCard.right));
      expect(thirdSwitch.bottom, lessThanOrEqualTo(defaultsCard.bottom));
      final firstFeatureLabel = tester.getRect(
        find.descendant(
          of: find.byKey(const Key('overview-defaults-card')),
          matching: find.text('生成图片'),
        ),
      );
      expect(
        firstFeatureLabel.left,
        greaterThanOrEqualTo(defaultsCard.left + 16),
      );

      tester.view.physicalSize = const Size(1166, 806);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
      expect(
        find.descendant(
          of: find.byKey(const Key('dashboard-grid')),
          matching: find.byType(Scrollable),
        ),
        findsNothing,
      );

      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
    },
  );
}
