import 'dart:ui' show Size;

import 'package:flutter_test/flutter_test.dart';
import 'package:tela_core_ui/src/core_launch.dart';
import 'package:tela_core_ui/src/core_setup_screen.dart';
import 'package:tela_core_ui/src/tela_detection.dart';
import 'package:tela_core_ui/src/tela_localizations.dart';

import 'test_locale.dart';

void main() {
  setUpAll(() => useTestLocale(testChineseLocale));

  testWidgets('Core setup blocks submission with field-level errors', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1400, 1300);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    var configured = false;
    await tester.pumpWidget(
      CoreSetupApp(
        configPath: 'unused/config.json',
        launchSpec: const CoreLaunchSpec(
          program: 'tela-core',
          arguments: ['serve'],
          label: 'test',
        ),
        environment: const CoreSetupEnvironment.empty(),
        onConfigured: () async {
          configured = true;
          return null;
        },
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('初始化并启动 Tela Core'));
    await tester.pump();
    expect(find.text('请填写 Tela 可执行文件路径'), findsOneWidget);
    expect(configured, isFalse);
  });

  testWidgets('Core setup follows the system locale', (tester) async {
    useTestLocale(testEnglishLocale);
    addTearDown(() {
      useTestLocale(testChineseLocale);
      TelaStrings.current = const TelaStrings(testChineseLocale);
    });
    tester.view.physicalSize = const Size(1200, 900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      CoreSetupApp(
        configPath: 'unused/config.json',
        launchSpec: const CoreLaunchSpec(
          program: 'tela-core',
          arguments: ['serve'],
          label: 'test',
        ),
        environment: const CoreSetupEnvironment.empty(),
        onConfigured: () async => null,
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Initial setup'), findsOneWidget);
    expect(find.textContaining('Tela executable'), findsWidgets);
    await tester.tap(find.text('Initialize and start Tela Core'));
    await tester.pumpAndSettle();
    expect(find.text('Enter Tela executable path'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
