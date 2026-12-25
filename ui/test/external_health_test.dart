import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:tela_core_ui/src/core_api.dart';
import 'package:tela_core_ui/src/core_controller.dart';

http.Response _json(Object value, [int status = 200]) => http.Response(
  jsonEncode(value),
  status,
  headers: {'content-type': 'application/json'},
);

void main() {
  test('CoreController fetches external engine health and reflects reachability', () async {
    var healthy = true;
    final client = CoreApiClient(
      baseUrl: 'http://127.0.0.1:17870',
      token: 'test-token',
      client: MockClient((request) async {
        switch (request.url.path) {
          case '/v1/core/status':
            return _json({
              'service': 'tela-core',
              'version': '0.3.0',
              'engine': {
                'mode': 'external',
                'status': 'external',
                'baseUrl': 'http://127.0.0.1:8765',
              },
              'models': {'cached': 0},
              'profiles': {'count': 0, 'defaults': {}},
            });
          case '/v1/core/profiles':
            return _json({'profiles': [], 'defaults': {}});
          case '/v1/core/capabilities':
            return _json({'capabilities': []});
          case '/v1/core/config':
            return _json({'config': {}, 'restartRequired': false});
          case '/v1/tasks':
          case '/v1/core/tasks':
            return _json({'tasks': []});
          case '/v1/core/engine/logs':
          case '/v1/core/logs':
            return _json({'lines': [], 'logs': []});
          case '/v1/core/model-assets':
            return _json({'modelsDir': '', 'models': []});
          case '/v1/core/features':
            return _json({'features': {}});
          case '/health':
            if (!healthy) return _json({'error': 'down'}, 503);
            return _json({
              'ok': true,
              'ready': true,
              'version': '0.5.26',
              'jobs_in_progress': 2,
              'jobs_queued': 1,
            });
          case '/metrics':
            return http.Response('# metrics\n', 200);
        }
        return _json({'error': {'code': 'not_found', 'message': request.url.path}}, 404);
      }),
    );

    final controller = CoreController(api: client);
    addTearDown(controller.dispose);

    await controller.refresh();
    expect(controller.error, isNull);
    expect(controller.telaHealth?.version, '0.5.26');
    expect(controller.telaHealth?.jobsInProgress, 2);

    await controller.refreshLive();
    expect(controller.telaHealth?.jobsQueued, 1);

    // External engine goes offline -> health cleared on next live refresh.
    healthy = false;
    await controller.refreshLive();
    expect(controller.telaHealth, isNull);
  });
}
