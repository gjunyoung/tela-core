import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tela_core_ui/src/app_theme.dart';
import 'package:tela_core_ui/src/path_picker.dart';

import 'test_locale.dart';

void main() {
  setUpAll(() => useTestLocale(testChineseLocale));

  testWidgets('TelaPathField writes picked file and folder paths', (
    tester,
  ) async {
    const channel = MethodChannel('tela_core/path_picker');
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final calls = <MethodCall>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call);
      return call.method == 'pickFile'
          ? r'C:\Tela\bin\tela.exe'
          : r'C:\Tela\model';
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));

    final fileController = TextEditingController();
    final directoryController = TextEditingController();
    addTearDown(fileController.dispose);
    addTearDown(directoryController.dispose);

    await tester.pumpWidget(
      buildTelaApp(
        home: Center(
          child: SizedBox(
            width: 480,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TelaPathField(
                  controller: fileController,
                  label: 'Tela 可执行文件',
                  hint: 'tela.exe',
                  kind: TelaPathPickerKind.file,
                  enabled: true,
                ),
                TelaPathField(
                  controller: directoryController,
                  label: '模型目录',
                  hint: 'model',
                  kind: TelaPathPickerKind.directory,
                  enabled: true,
                ),
              ],
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('浏览').at(0));
    await tester.pumpAndSettle();
    await tester.tap(find.text('浏览').at(1));
    await tester.pumpAndSettle();

    expect(fileController.text, r'C:\Tela\bin\tela.exe');
    expect(directoryController.text, r'C:\Tela\model');
    expect(calls.map((call) => call.method), ['pickFile', 'pickDirectory']);
  }, skip: !Platform.isWindows);
}
