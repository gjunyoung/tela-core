import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

import 'tela_strings_en.dart';

/// The desktop UI follows the system language for Simplified Chinese and
/// English. Source strings are Simplified Chinese; English lives in
/// [telaEnglishStrings].
class TelaStrings {
  const TelaStrings(this.locale);

  final Locale locale;

  static const LocalizationsDelegate<TelaStrings> delegate =
      _TelaStringsDelegate();

  /// Used by context-free helpers (validators, process errors) and refreshed
  /// whenever Flutter loads the app localizations for a new locale.
  static TelaStrings current = const TelaStrings(Locale('zh', 'CN'));

  bool get isEnglish => locale.languageCode == 'en';

  String get listSeparator => isEnglish ? ', ' : '、';

  String get clauseSeparator => isEnglish ? '; ' : '；';

  String t(String zh, [Map<String, Object?> args = const {}]) {
    final template = isEnglish ? (telaEnglishStrings[zh] ?? zh) : zh;
    if (args.isEmpty) return template;
    return template.replaceAllMapped(RegExp(r'\{(\w+)\}'), (match) {
      final key = match.group(1)!;
      return args.containsKey(key) ? '${args[key]}' : match.group(0)!;
    });
  }

  static TelaStrings of(BuildContext context) =>
      Localizations.of<TelaStrings>(context, TelaStrings) ?? current;
}

/// Translates a Simplified Chinese source string for the active system locale.
String tr(String zh, [Map<String, Object?> args = const {}]) =>
    TelaStrings.current.t(zh, args);

class _TelaStringsDelegate extends LocalizationsDelegate<TelaStrings> {
  const _TelaStringsDelegate();

  @override
  bool isSupported(Locale locale) =>
      locale.languageCode == 'zh' || locale.languageCode == 'en';

  @override
  Future<TelaStrings> load(Locale locale) {
    final strings = TelaStrings(locale);
    TelaStrings.current = strings;
    return SynchronousFuture(strings);
  }

  @override
  bool shouldReload(_TelaStringsDelegate old) => false;
}
