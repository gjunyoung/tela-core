import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:tela_core_ui/src/desktop_integration.dart';
import 'package:tela_core_ui/src/update_checker.dart';

void main() {
  group('DesktopPrefsStore', () {
    test('defaults closeToTray to true and round-trips false', () async {
      final dir = await Directory.systemTemp.createTemp('tela-prefs-test-');
      addTearDown(() => dir.deleteSync(recursive: true));
      final file = File('${dir.path}/prefs.json');
      final store = DesktopPrefsStore(file: file);
      expect(await store.loadCloseToTray(), isTrue);

      await store.saveCloseToTray(false);
      expect(await store.loadCloseToTray(), isFalse);

      await file.writeAsString('not json');
      expect(await store.loadCloseToTray(), isTrue);
    });
  });

  group('UpdateChecker', () {
    test('compares dotted versions numerically and strips v prefix', () {
      expect(UpdateChecker.compareVersions('0.5.10', '0.5.2'), greaterThan(0));
      expect(UpdateChecker.compareVersions('v0.5.1', '0.5.1+4'), 0);
      expect(UpdateChecker.compareVersions('0.6.0', '0.5.9'), greaterThan(0));
      expect(UpdateChecker.compareVersions('0.4.0', '0.5.1'), lessThan(0));
    });

    test('reports updateAvailable when GitHub tag is newer', () async {
      final client = MockClient((request) async {
        expect(request.url.toString(), contains('/releases/latest'));
        return http.Response(
          '{"tag_name":"v0.6.0","body":"notes here",'
          '"html_url":"https://example.com/rel"}',
          200,
          headers: {'content-type': 'application/json'},
        );
      });
      addTearDown(client.close);
      final result = await UpdateChecker(client: client)
          .check(currentVersion: '0.5.1');
      expect(result.state, UpdateCheckState.updateAvailable);
      expect(result.latestVersion, '0.6.0');
      expect(result.releaseNotes, 'notes here');
    });

    test(
      'reports upToDate when tags match and unavailable on error/timeout',
      () async {
        final sameClient = MockClient(
          (request) async => http.Response('{"tag_name":"v0.5.1"}', 200),
        );
        addTearDown(sameClient.close);
        final same = await UpdateChecker(client: sameClient)
            .check(currentVersion: '0.5.1');
        expect(same.state, UpdateCheckState.upToDate);

        final errorClient = MockClient(
          (request) async => http.Response('rate limited', 403),
        );
        addTearDown(errorClient.close);
        final errorResult = await UpdateChecker(client: errorClient)
            .check(currentVersion: '0.5.1');
        expect(errorResult.state, UpdateCheckState.unavailable);
      },
    );
  });
}
