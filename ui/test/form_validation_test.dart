import 'package:flutter_test/flutter_test.dart';
import 'package:tela_core_ui/src/form_validation.dart';

void main() {
  test('validates required text, ports, URLs and non-negative integers', () {
    expect(validateRequiredText('  ', field: 'Tela 可执行文件路径'), isNotNull);
    expect(validateRequiredText(' D:/Tela/tela.exe ', field: 'x'), isNull);
    expect(validatePort('0', label: 'Tela 端口'), isNotNull);
    expect(validatePort('65536', label: 'Tela 端口'), isNotNull);
    expect(validatePort('abc', label: 'Tela 端口'), isNotNull);
    expect(validatePort('1', label: 'Tela 端口'), isNull);
    expect(validatePort('65535', label: 'Tela 端口'), isNull);
    expect(validateHttpUrl('127.0.0.1:8765'), isNotNull);
    expect(validateHttpUrl('ftp://127.0.0.1'), isNotNull);
    expect(validateHttpUrl('https://tela.local:8765'), isNull);
    expect(validateNonNegativeInt('-1', label: '空闲卸载时间'), isNotNull);
    expect(validateNonNegativeInt('', label: '空闲卸载时间'), isNotNull);
    expect(validateNonNegativeInt('0', label: '空闲卸载时间'), isNull);
  });

  test('validates profile names with Core-compatible rules', () {
    expect(validateProfileName('  '), isNotNull);
    expect(validateProfileName('a' * 201), isNotNull);
    expect(validateProfileName('H3 Image'), isNull);
  });

  test('normalizes quoted paths without touching the path itself', () {
    expect(normalizePathInput('  "D:/Tela/tela.exe" '), 'D:/Tela/tela.exe');
    expect(normalizePathInput("'D:/Tela/model'"), 'D:/Tela/model');
    expect(normalizePathInput('D:/Tela/tela.exe'), 'D:/Tela/tela.exe');
  });

  test('requires configured cache directories to be absolute paths', () {
    expect(validateAbsolutePath('', label: '缓存目录'), isNull);
    expect(validateAbsolutePath('cache', label: '缓存目录'), isNotNull);
    expect(validateAbsolutePath('D:/Tela/cache', label: '缓存目录'), isNull);
  });

  test('validates steps and custom sigma schedules', () {
    expect(validateSteps(''), isNull);
    expect(validateSteps('6'), isNull);
    expect(validateSteps('0'), isNotNull);
    expect(validateSteps('-1'), isNotNull);
    expect(validateSteps('1.5'), isNotNull);
    expect(validateCustomSigma(''), isNull);
    expect(
      validateCustomSigma('1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0'),
      isNull,
    );
    expect(validateCustomSigma('1.0,0.8,0.6'), isNotNull);
    expect(validateCustomSigma('1.0,0.8,0.8,0.0'), isNotNull);
    expect(validateCustomSigma('1.0,0.8,1.0,0.0'), isNotNull);
    expect(validateCustomSigma('1.2,0.8,0.0'), isNotNull);
    expect(validateCustomSigma('1.0,abc,0.0'), isNotNull);
  });
}
