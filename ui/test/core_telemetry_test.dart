import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:tela_core_ui/src/core_api.dart';
import 'package:tela_core_ui/src/core_controller.dart';

http.Response _json(Object value) => http.Response(
  jsonEncode(value),
  200,
  headers: {'content-type': 'application/json; charset=utf-8'},
);

void main() {
  test('TelaMetrics parses the dashboard gauges', () {
    final metrics = TelaMetrics.parse('''
# HELP tela_ready engine is ready
tela_ready 1
tela_jobs_queued 2
tela_jobs_active 1
tela_requests_total 42
tela_renders_total 7
tela_vram_free_bytes 123456789
''');

    expect(metrics.ready, 1);
    expect(metrics.jobsQueued, 2);
    expect(metrics.jobsActive, 1);
    expect(metrics.requestsTotal, 42);
    expect(metrics.rendersTotal, 7);
    expect(metrics.vramFreeBytes, 123456789);
  });

  test(
    'CoreController loads Tela telemetry when the engine is ready',
    () async {
      final paths = <String>[];
      final client = MockClient((request) async {
        paths.add(request.url.path);
        switch (request.url.path) {
          case '/v1/core/status':
            return _json({
              'service': 'tela-core',
              'version': '0.3.0',
              'engine': {'mode': 'managed', 'status': 'ready', 'args': []},
              'models': {'cached': 1},
              'profiles': {
                'count': 1,
                'defaults': {'image.generate': 'p1'},
              },
            });
          case '/v1/tasks':
            return _json({'tasks': []});
          case '/health':
            return _json({
              'ready': true,
              'version': '0.5.26',
              'gpu': 'Test GPU',
              'jobs_queued': 2,
              'jobs_in_progress': 1,
              'vram_loaded': true,
            });
          case '/metrics':
            return http.Response(
              'tela_ready 1\n'
              'tela_jobs_queued 2\n'
              'tela_jobs_active 1\n'
              'tela_requests_total 42\n'
              'tela_renders_total 7\n'
              'tela_vram_free_bytes 123456789\n',
              200,
            );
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

      await controller.refreshLive();

      expect(controller.status?.engine.status, 'ready');
      expect(controller.telaHealth?.jobsQueued, 2);
      expect(controller.telaHealth?.jobsInProgress, 1);
      expect(controller.telaHealth?.vramLoaded, isTrue);
      expect(controller.telaMetrics?.rendersTotal, 7);
      expect(controller.liveError, isNull);
      expect(controller.liveUpdatedAt, isNotNull);
      expect(paths, containsAll(['/health', '/metrics']));
    },
  );

  test(
    'CoreController skips Tela telemetry while the engine is stopped',
    () async {
      final paths = <String>[];
      final client = MockClient((request) async {
        paths.add(request.url.path);
        switch (request.url.path) {
          case '/v1/core/status':
            return _json({
              'service': 'tela-core',
              'version': '0.3.0',
              'engine': {'mode': 'managed', 'status': 'stopped', 'args': []},
              'models': {'cached': 0},
              'profiles': {'count': 0, 'defaults': {}},
            });
          case '/v1/tasks':
            return _json({'tasks': []});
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

      await controller.refreshLive();

      expect(controller.status?.engine.status, 'stopped');
      expect(controller.telaHealth, isNull);
      expect(controller.telaMetrics, isNull);
      expect(paths, isNot(contains('/health')));
      expect(paths, isNot(contains('/metrics')));
    },
  );
}
