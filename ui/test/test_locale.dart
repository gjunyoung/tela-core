import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

void useTestLocale(Locale locale) {
  final binding = TestWidgetsFlutterBinding.ensureInitialized();
  binding.platformDispatcher.localeTestValue = locale;
  binding.platformDispatcher.localesTestValue = [locale];
}

const testChineseLocale = Locale('zh', 'CN');
const testEnglishLocale = Locale('en', 'US');
