import 'package:flutter/widgets.dart';
import 'package:prism_ui/prism_ui.dart';

import 'tela_localizations.dart';
import 'tela_ui_localizations.dart';
import 'window_chrome.dart';

const telaFontFamily = 'MiSans';
const telaFontFamilyFallback = <String>['Microsoft YaHei UI', 'Segoe UI'];

/// Warm amber-orange accent inspired by FlClash's dashboard palette.
const telaSeedColor = Color(0xFFE87A2E);

Widget buildTelaApp({required Widget home}) {
  const seedColor = telaSeedColor;
  final lightScheme = _telaScheme(seedColor, Brightness.light);
  final darkScheme = _telaScheme(seedColor, Brightness.dark);
  return PrismApp(
    title: 'Tela Core',
    debugShowCheckedModeBanner: false,
    theme: ThemeData(
      colorScheme: lightScheme,
      fontFamily: telaFontFamily,
      fontFamilyFallback: telaFontFamilyFallback,
    ),
    darkTheme: ThemeData(
      colorScheme: darkScheme,
      fontFamily: telaFontFamily,
      fontFamilyFallback: telaFontFamilyFallback,
    ),
    builder: (context, child) {
      final _ = TelaStrings.of(context);
      final size = MediaQuery.sizeOf(context);
      return ViewScope(
        size: size,
        isMobile: size.width < 720,
        child: Overlay.wrap(
          child: Column(
            children: [
              const TelaWindowTitleBar(),
              Expanded(child: child ?? const SizedBox.shrink()),
            ],
          ),
        ),
      );
    },
    localizationsDelegates: const [
      TelaStrings.delegate,
      TelaUiLocalizations.delegate,
    ],
    supportedLocales: const [Locale('en', 'US'), Locale('zh', 'CN')],
    home: home,
  );
}

ColorScheme _telaScheme(Color seedColor, Brightness brightness) {
  return ColorScheme.fromSeed(
    seedColor: seedColor,
    brightness: brightness,
    style: ColorStyle.vivid,
  );
}

/// Muted placeholder text so input hints are not mistaken for entered values.
Widget buildInputHint(BuildContext context, String text) {
  return Text(
    text,
    style: AppTextStyle.body
        .of(context)
        .copyWith(
          color: context.colorScheme.onSurfaceVariant.withValues(alpha: 0.42),
        ),
  );
}
