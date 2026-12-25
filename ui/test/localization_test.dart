import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:prism_ui/prism_ui.dart';
import 'package:tela_core_ui/src/app_theme.dart';
import 'package:tela_core_ui/src/tela_ai_guide.dart';
import 'package:tela_core_ui/src/tela_localizations.dart';
import 'package:tela_core_ui/src/tela_ui_localizations.dart';

import 'test_locale.dart';

void main() {
  test('TelaStrings switches between Chinese and English', () {
    const en = TelaStrings(testEnglishLocale);
    expect(en.t('仪表盘'), 'Dashboard');
    expect(en.t('模型配置'), 'Profiles');
    expect(en.t('Tela 版本'), 'Tela version');
    expect(en.t('配置：{name}', {'name': 'Demo'}), 'Profile: Demo');
    expect(
      en.t('“{name}”仍是以下用途的当前配置：{uses}。请先为这些用途切换当前配置。', {
        'name': 'H3',
        'uses': 'image.generate',
      }),
      '"H3" is still the current profile for these uses: image.generate. '
      'Switch the current profile for these uses first.',
    );

    const zh = TelaStrings(testChineseLocale);
    expect(zh.t('仪表盘'), '仪表盘');
    expect(zh.t('配置：{name}', {'name': 'Demo'}), '配置：Demo');
  });

  test('Prism UI strings switch language', () {
    expect(const TelaUiLocalizations(testEnglishLocale).cancel, 'Cancel');
    expect(const TelaUiLocalizations(testChineseLocale).cancel, '取消');
  });

  test('AI guide includes the current instance context', () {
    final zh = buildTelaAiGuide(
      english: false,
      baseUrl: 'http://127.0.0.1:17870',
      cliPrefix: '"D:\\Core\\tela-core.exe"',
      configPath: 'D:\\cfg\\config.json',
      inputDir: 'D:\\Core\\input',
      outputDir: 'D:\\Core\\output',
    );
    expect(zh, contains('# Tela Core 命令行指南（CLI 版）'));
    expect(zh, contains('http://127.0.0.1:17870'));
    expect(zh, contains('"D:\\Core\\tela-core.exe"'));
    expect(zh, contains('tela-core image edit'));
    expect(zh, isNot(contains('"D:\\Core\\tela-core.exe" image edit')));
    expect(zh, contains('video upscale'));
    expect(zh, contains('D:\\Core\\input'));
    expect(zh, isNot(contains('{baseUrl}')));
    expect(zh, isNot(contains('{cli}')));
    expect(zh, isNot(contains('{configPath}')));
    expect(zh, isNot(contains('tela render')));

    final en = buildTelaAiGuide(
      english: true,
      baseUrl: 'http://127.0.0.1:17870',
      cliPrefix: 'tela-core',
    );
    expect(en, contains('# Tela Core CLI guide (for AI)'));
    expect(en, contains('http://127.0.0.1:17870'));
    expect(en, contains('tela-core video remix'));
    expect(en, contains('refmod build'));
    expect(en, isNot(contains('tela render')));
    expect(en, isNot(contains('{cli}')));
  });

  testWidgets('Tela Core follows the system locale', (tester) async {
    useTestLocale(testEnglishLocale);
    addTearDown(() {
      useTestLocale(testChineseLocale);
      TelaStrings.current = const TelaStrings(testChineseLocale);
    });

    await tester.pumpWidget(buildTelaApp(home: const _LocalizationProbe()));
    await tester.pumpAndSettle();

    expect(find.text('Dashboard'), findsOneWidget);
    expect(find.text('Settings'), findsOneWidget);
    expect(find.text('Tela version'), findsOneWidget);
    expect(
      find.text('Starts only the engine; switches models on request'),
      findsOneWidget,
    );
    expect(find.text('Cancel'), findsOneWidget);
    expect(TelaStrings.current.isEnglish, isTrue);
  });
}

class _LocalizationProbe extends StatelessWidget {
  const _LocalizationProbe();

  @override
  Widget build(BuildContext context) {
    final ui = Localizations.of<UiLocalizations>(context, UiLocalizations);
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(tr('仪表盘')),
          Text(tr('设置')),
          Text(tr('Tela 版本')),
          Text(tr('启动只运行引擎，收到请求时自动切换模型')),
          Text(ui?.cancel ?? 'missing Prism locale'),
        ],
      ),
    );
  }
}
