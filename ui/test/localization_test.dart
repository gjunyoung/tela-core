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
      configPath: r'C:\Users\tester\.tela\core\config.json',
    );
    expect(zh, contains('# Tela Core 使用说明（给 AI）'));
    expect(zh, contains('http://127.0.0.1:17870'));
    expect(zh, contains('X-Tela-Core-Use'));
    expect(zh, isNot(contains('{baseUrl}')));

    final en = buildTelaAiGuide(
      english: true,
      baseUrl: 'http://127.0.0.1:17870',
      configPath: r'C:\Users\tester\.tela\core\config.json',
    );
    expect(en, contains('# Tela Core guide (for AI)'));
    expect(en, contains('http://127.0.0.1:17870'));
    expect(en, contains('X-Tela-Core-Use'));
    expect(en, isNot(contains('{configPath}')));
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
      find.text(
        'Video, image, and other tasks switch to their default models automatically',
      ),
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
          Text(tr('视频、图片等任务按各自默认模型自动切换')),
          Text(ui?.cancel ?? 'missing Prism locale'),
        ],
      ),
    );
  }
}
