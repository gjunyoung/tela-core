import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:prism_ui/prism_ui.dart';
import 'package:tela_core_ui/src/app_theme.dart';
import 'package:tela_core_ui/src/model_download_guide.dart';

import 'test_locale.dart';

void main() {
  setUpAll(() => useTestLocale(testChineseLocale));

  test('model download inventory covers all 33 files with exact urls', () {
    final items = allModelDownloadItems;
    expect(items, hasLength(33));
    expect(items.map((e) => e.fileName).toSet(), hasLength(33));
    for (final item in items) {
      expect(
        item.mirrorUrl,
        'https://hf-mirror.com/${item.repo}/resolve/main/${item.fileName}',
      );
      expect(
        item.huggingFaceUrl,
        'https://huggingface.co/${item.repo}/resolve/main/${item.fileName}',
      );
      expect(
        {'diffusion_models', 'text_encoders', 'vae', 'upscale_models', 'loras'},
        contains(item.subdir),
      );
    }
    expect(
      items.map((e) => e.fileName),
      contains('Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors'),
    );
    expect(
      items.map((e) => e.fileName),
      contains('relayvsr_flash_vae_x2_fp32.safetensors'),
    );
    expect(
      items.map((e) => e.fileName),
      contains('viggle_remake_swap_pruned_int8_convrot.safetensors'),
    );

    // Tier filters.
    expect(
      items.where((e) => e.matchesTier('nvfp4')).any(
            (e) => e.fileName == 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
          ),
      isFalse,
    );
    expect(
      items.where((e) => e.matchesTier('nvfp4')).any(
            (e) => e.fileName == 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
          ),
      isTrue,
    );
    expect(
      items.where((e) => e.matchesTier('ideogram')),
      everyElement((e) => e.family == 'ideogram'),
    );
  });

  testWidgets('model download button opens clean source-format tables', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1400, 950);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final openedUrls = <String>[];
    String? clipboardText;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') {
        clipboardText = (call.arguments as Map)['text'] as String?;
      }
      return null;
    });
    addTearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, null);
    });

    await tester.pumpWidget(
      buildTelaApp(
        home: Surface(
          child: Align(
            alignment: Alignment.topRight,
            child: ModelDownloadGuideButton(
              modelDir: 'D:/TelaCore/model',
              onOpenUrl: (url) async => openedUrls.add(url),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('model-guide-banner')), findsNothing);
    expect(find.text('模型下载'), findsOneWidget);
    await tester.tap(find.byKey(const Key('model-guide-open')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('model-guide-dialog')), findsOneWidget);
    expect(find.textContaining(r'TelaCore\model'), findsOneWidget);
    expect(find.text('配套规则'), findsOneWidget);
    expect(find.text('⚠ 配置提醒'), findsOneWidget);
    expect(find.text('配套规则与配置提醒'), findsNothing);
    expect(find.text('版本 / 来源'), findsNWidgets(9));
    // No filter chips or chunky per-item buttons: source-style inline links only.
    expect(find.byKey(const Key('tier-filter-int4')), findsNothing);
    expect(find.text('国内下载'), findsNothing);
    for (final item in allModelDownloadItems) {
      expect(
        find.byKey(Key('model-item-${item.fileName}')),
        findsOneWidget,
        reason: item.fileName,
      );
    }

    final mirrorFile = 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors';
    final firstMirrorLink = find.byKey(Key('dl-mirror-$mirrorFile'));
    await tester.ensureVisible(firstMirrorLink);
    await tester.pumpAndSettle();
    await tester.tap(firstMirrorLink);
    await tester.pumpAndSettle();
    expect(
      openedUrls,
      contains(
        'https://hf-mirror.com/Comfy-Org/MiniMax-H3/resolve/main/$mirrorFile',
      ),
    );
    expect(clipboardText, openedUrls.last);

    final firstHfLink = find.byKey(Key('dl-hf-$mirrorFile'));
    await tester.ensureVisible(firstHfLink);
    await tester.pumpAndSettle();
    await tester.tap(firstHfLink);
    await tester.pumpAndSettle();
    expect(
      openedUrls,
      contains(
        'https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/$mirrorFile',
      ),
    );
    expect(clipboardText, openedUrls.last);
    expect(find.byKey(const Key('model-guide-dialog')), findsOneWidget);

    await tester.tap(find.byKey(const Key('model-guide-close')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('model-guide-dialog')), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
