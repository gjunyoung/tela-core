import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:prism_ui/icons/icons.dart';
import 'package:prism_ui/prism_ui.dart';
import 'package:tela_core_ui/main.dart';
import 'package:tela_core_ui/src/tela_sidebar.dart';
import 'package:tela_core_ui/src/core_api.dart';
import 'package:tela_core_ui/src/core_controller.dart';
import 'package:tela_core_ui/src/window_chrome.dart';

import 'test_locale.dart';

http.Response _json(Object value) => http.Response(
  jsonEncode(value),
  200,
  headers: {'content-type': 'application/json; charset=utf-8'},
);

Finder _navItem(String label) =>
    find.descendant(of: find.byType(TelaSidebar), matching: find.text(label));

void main() {
  setUpAll(() => useTestLocale(testChineseLocale));

  testWidgets('Tela Core shell renders data from Core APIs', (tester) async {
    tester.view.physicalSize = const Size(1280, 1600);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final windowCalls = <String>[];
    const windowChannel = MethodChannel('tela_core/window');
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      windowChannel,
      (call) async {
        windowCalls.add(call.method);
        if (call.method == 'isMaximized') return false;
        return null;
      },
    );
    addTearDown(() {
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        windowChannel,
        null,
      );
    });
    var statusRequests = 0;
    var currentLoras = <Map<String, dynamic>>[];
    var currentResources = <String, dynamic>{
      'vramBudget': 'auto',
      'gpuLimit': 100,
    };
    Map<String, dynamic> lastConfigPatch = <String, dynamic>{};
    var currentFeatures = <String, bool>{
      'imageGenerate': true,
      'imageEdit': true,
      'videoText': true,
      'videoKeyframe': true,
      'videoReference': true,
      'videoRemake': true,
      'videoRemix': true,
      'videoUpscale': true,
      'render': true,
    };
    var currentProfiles = <Map<String, dynamic>>[
      {
        'id': 'h3',
        'name': 'H3 Image',
        'description': 'H3 Image stack',
        'uses': ['image.edit'],
        'startupArgs': ['--checkpoint', 'h3.safetensors'],
        'loras': <Map<String, dynamic>>[],
      },
      {
        'id': 'spare',
        'name': '备用配置',
        'description': '',
        'uses': ['image.generate'],
        'startupArgs': <String>[],
        'loras': <Map<String, dynamic>>[],
      },
    ];
    final client = MockClient((request) async {
      final profileLorasMatch = RegExp(r'^/v1/core/profiles/([^/]+)/loras$')
          .firstMatch(request.url.path);
      if (profileLorasMatch != null && request.method == 'PUT') {
        final id = Uri.decodeComponent(profileLorasMatch.group(1)!);
        final payload = jsonDecode(request.body) as Map<String, dynamic>;
        final loras = ((payload['loras'] as List?) ?? const [])
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList();
        final profile = currentProfiles.firstWhere((item) => item['id'] == id);
        profile['loras'] = loras;
        return _json({'loras': loras});
      }
      switch (request.url.path) {
        case '/v1/core/status':
          statusRequests++;
          return _json({
            'service': 'tela-core',
            'version': '0.3.0',
            'engine': {
              'mode': 'managed',
              'status': 'stopped',
              'profile': {'id': 'h3', 'name': 'H3 Image', 'inline': false},
              'exe': 'D:/Tela/tela.exe',
              'args': ['serve', '--checkpoint', 'h3.safetensors'],
              'resources': currentResources,
              'lastError': null,
            },
            'models': {'cached': 1},
            'profiles': {
              'count': 2,
              'defaults': {'image.generate': 'spare'},
            },
          });
        case '/v1/core/profiles':
          return _json({
            'profiles': currentProfiles,
            'defaults': {'image.generate': 'spare'},
          });
        case '/v1/core/capabilities':
          return _json({
            'capabilities': [
              {
                'id': 'image.generate',
                'label': 'Image generation',
                'kind': 'http',
              },
              {'id': 'image.edit', 'label': 'Image editing', 'kind': 'http'},
              {'id': 'video.text', 'label': 'Text to video', 'kind': 'http'},
              {
                'id': 'video.keyframe',
                'label': 'Image to video',
                'kind': 'http',
              },
              {
                'id': 'video.reference',
                'label': 'Reference video',
                'kind': 'http',
              },
              {'id': 'video.remake', 'label': 'Video remake', 'kind': 'http'},
              {'id': 'video.remix', 'label': 'Video remix', 'kind': 'http'},
              {'id': 'video.upscale', 'label': 'Video upscale', 'kind': 'cli'},
              {'id': 'render', 'label': 'Render', 'kind': 'cli'},
            ],
          });
        case '/v1/core/features':
          if (request.method == 'PUT') {
            final payload = jsonDecode(request.body) as Map<String, dynamic>;
            final features = payload['features'] as Map<String, dynamic>;
            currentFeatures = {
              for (final entry in currentFeatures.entries)
                entry.key: features[entry.key] is bool
                    ? features[entry.key] as bool
                    : entry.value,
            };
          }
          return _json({'features': currentFeatures});
        case '/v1/core/model-assets':
          return _json({
            'modelsDir': 'D:/Tela/model',
            'models': [
              {
                'name': 'h3.safetensors',
                'path': 'D:/Tela/model/diffusion_models/h3.safetensors',
              },
              {
                'name': 'video/other.safetensors',
                'path':
                    'D:/Tela/model/diffusion_models/video/other.safetensors',
              },
              {
                'name': 'viggle/viggle-remake-swap-nvfp4.safetensors',
                'path': 'D:/Tela/model/diffusion_models/viggle/viggle-remake-swap-nvfp4.safetensors',
              },
              {
                'name': 'viggle/viggle-remake-edit-nvfp4.safetensors',
                'path': 'D:/Tela/model/diffusion_models/viggle/viggle-remake-edit-nvfp4.safetensors',
              },
              {
                'name': 'minimax_h3_ref2va.safetensors',
                'path': 'D:/Tela/model/diffusion_models/minimax_h3_ref2va.safetensors',
              },
            ],
            'textEncoders': [
              {
                'name': 'te.safetensors',
                'path': 'D:/Tela/model/text_encoders/te.safetensors',
              },
            ],
            'loras': [
              {
                'name': 'style/lora.safetensors',
                'path': 'D:/Tela/model/loras/style/lora.safetensors',
              },
              {
                'name': 'minimax_video/pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors',
                'path': 'D:/Tela/model/loras/minimax_video/pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors',
              },
            ],
            'vaes': [
              {
                'name': 'vae.safetensors',
                'path': 'D:/Tela/model/vae/vae.safetensors',
              },
              {
                'name': 'relayvsr_flash_vae_x2_fp32.safetensors',
                'path':
                    'D:/Tela/model/vae/relayvsr_flash_vae_x2_fp32.safetensors',
              },
              {
                'name': 'relayvsr_flash_vae_x4_fp32.safetensors',
                'path':
                    'D:/Tela/model/vae/relayvsr_flash_vae_x4_fp32.safetensors',
              },
            ],
            'upscalers': [
              {
                'name': 'relayvsr_x2_lightx2v_int8_convrot.safetensors',
                'path': 'D:/Tela/model/upscale_models/relayvsr_x2_lightx2v_int8_convrot.safetensors',
              },
              {
                'name': 'relayvsr_x4_lightx2v_int8_convrot.safetensors',
                'path': 'D:/Tela/model/upscale_models/relayvsr_x4_lightx2v_int8_convrot.safetensors',
              },
              {
                'name': 'seedvr2/seedvr2_7b_int8_convrot.safetensors',
                'path': 'D:/Tela/model/diffusion_models/seedvr2/seedvr2_7b_int8_convrot.safetensors',
              },
            ],
            'latentUpscalers': [
              {
                'name':
                    'minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors',
                'path': 'D:/Tela/model/latent_upscale_models/minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors',
              },
              {
                'name': 'taomate/taomate_upsampler.safetensors',
                'path': 'D:/Tela/model/latent_upscale_models/taomate/taomate_upsampler.safetensors',
              },
            ],
          });
        case '/v1/core/loras':
          if (request.method == 'PUT') {
            final payload = jsonDecode(request.body) as Map<String, dynamic>;
            currentLoras = ((payload['loras'] as List?) ?? const [])
                .whereType<Map>()
                .map((item) => Map<String, dynamic>.from(item))
                .toList();
          }
          return _json({'loras': currentLoras});
        case '/v1/core/config':
          if (request.method == 'PUT' && request.body.isNotEmpty) {
            lastConfigPatch = jsonDecode(request.body) as Map<String, dynamic>;
          }
          return _json({
            'config': {
              'schemaVersion': 2,
              'server': {'host': '127.0.0.1', 'port': 17870, 'token': null},
              'tela': {
                'mode': 'managed',
                'exe': 'D:/Tela/tela.exe',
                'modelsDir': 'D:/Tela/model',
                'cacheDir': 'D:/Tela/cache',
                'startupArgs': ['--checkpoint', 'h3.safetensors'],
              },
              'core': {
                'dataDir': 'D:/Tela/data',
                'inputDir': 'D:/Tela/input',
                'outputDir': 'D:/Tela/output',
              },
            },
            'secrets': {'serverToken': true, 'telaApiKey': false},
            'configPath': 'C:/tela/config.json',
            'restartRequired': false,
          });
        case '/v1/core/resources':
          final payload = jsonDecode(request.body) as Map<String, dynamic>;
          currentResources = {
            'vramBudget':
                payload['vramBudget'] ?? currentResources['vramBudget'],
            'gpuLimit': payload['gpuLimit'] ?? currentResources['gpuLimit'],
          };
          return _json({'resources': currentResources});
        case '/v1/tasks':
          return _json({
            'tasks': [
              {
                'id': 'task_1',
                'command': 'render',
                'args': ['--prompt', 'test'],
                'status': 'succeeded',
                'createdAt': '2026-12-21T00:00:00.000Z',
                'startedAt': '2026-12-21T00:00:01.000Z',
                'finishedAt': '2026-12-21T00:00:02.000Z',
                'exitCode': 0,
                'signal': null,
                'stdout': 'rendered image\n',
                'stderr': '',
                'error': null,
              },
            ],
          });
        case '/v1/core/engine/logs':
          return _json({
            'logs': ['[tela] engine ready'],
          });
        default:
          throw StateError(
            'Unexpected request: ${request.method} ${request.url}',
          );
      }
    });
    final controller = CoreController(
      api: CoreApiClient(
        baseUrl: 'http://core.test',
        token: 'core-token',
        client: client,
      ),
      configPath: 'C:/tela/config.json',
      connectionSource: 'Core config',
    );
    addTearDown(controller.dispose);
    await tester.pumpWidget(TelaCoreApp(controller: controller));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('engine-toggle')), findsOneWidget);
    expect(find.byKey(const Key('gpu-usage-card')), findsOneWidget);
    expect(find.byKey(const Key('vram-card')), findsOneWidget);
    expect(find.byKey(const Key('hardware-status-card')), findsOneWidget);
    expect(find.byKey(const Key('engine-queue-card')), findsOneWidget);
    expect(find.byKey(const Key('engine-vram-limit')), findsOneWidget);
    expect(find.byKey(const Key('engine-gpu-limit')), findsOneWidget);
    expect(find.text('Tela 版本'), findsOneWidget);
    expect(find.text('模型方案'), findsOneWidget);
    expect(find.text('本应用托管'), findsOneWidget);
    expect(find.text('启动只运行引擎，收到请求时自动切换模型'), findsOneWidget);
    expect(
      tester.widget(find.byKey(const Key('engine-vram-limit'))),
      isA<OutlinedButton>(),
    );
    expect(
      tester.widget(find.byKey(const Key('engine-gpu-limit'))),
      isA<OutlinedButton>(),
    );
    expect(
      tester.widget(find.byKey(const Key('engine-release-memory'))),
      isA<OutlinedButton>(),
    );
    expect(find.byKey(const Key('model-guide-banner')), findsNothing);
    expect(find.byKey(const Key('model-guide-open')), findsOneWidget);
    expect(find.byKey(const Key('ai-guide-button')), findsOneWidget);
    final modelBtnCenter = tester.getCenter(
      find.byKey(const Key('model-guide-open')),
    );
    final aiBtnCenter = tester.getCenter(
      find.byKey(const Key('ai-guide-button')),
    );
    expect(modelBtnCenter.dx, lessThan(aiBtnCenter.dx));
    expect((modelBtnCenter.dy - aiBtnCenter.dy).abs(), lessThan(2.0));
    expect(
      tester.getTopLeft(find.text('AI 说明书')).dx,
      lessThan(tester.getTopLeft(find.text('刷新')).dx),
    );
    final platformMessenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    MethodCall? clipboardCall;
    platformMessenger.setMockMethodCallHandler(SystemChannels.platform, (
      call,
    ) async {
      if (call.method == 'Clipboard.setData') clipboardCall = call;
      return null;
    });
    addTearDown(
      () => platformMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        null,
      ),
    );
    await tester.tap(find.text('AI 说明书'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('ai-guide-dialog')), findsOneWidget);
    await tester.tap(find.byKey(const Key('ai-guide-copy')));
    await tester.pumpAndSettle();
    expect(clipboardCall?.method, 'Clipboard.setData');
    final copied =
        (clipboardCall!.arguments as Map<Object?, Object?>)['text'] as String;
    expect(copied, contains('http://core.test'));
    expect(copied, contains('image edit'));
    expect(copied, contains('video upscale'));
    expect(find.byKey(const Key('ai-guide-dialog')), findsNothing);
    expect(find.text('AI 说明书已复制'), findsOneWidget);
    expect(
      find.descendant(
        of: find.byKey(const Key('engine-status')),
        matching: find.text('未运行'),
      ),
      findsOneWidget,
    );
    expect(find.text('引擎未启动'), findsNothing);
    expect(
      tester.getTopLeft(find.text('Tela 引擎')).dx,
      lessThan(tester.getTopLeft(find.byKey(const Key('engine-status'))).dx),
    );
    expect(find.text('最近任务'), findsOneWidget);
    expect(_navItem('引擎'), findsNothing);
    expect(find.textContaining('引擎、默认配置与任务状态'), findsNothing);
    expect(find.byType(PageView), findsOneWidget);
    expect(find.text('Tela Core'), findsOneWidget);
    expect(find.byType(TelaWindowTitleBar), findsOneWidget);
    expect(
      tester.getSize(find.byType(TelaWindowTitleBar)).height,
      telaTitleBarHeight,
    );
    expect(tester.getSize(find.byType(TelaSidebar)).width, 220);
    final titleBarButtons = find.descendant(
      of: find.byType(TelaWindowTitleBar),
      matching: find.byType(IconButton),
    );
    expect(titleBarButtons, findsNWidgets(telaCaptionButtonCount));
    for (var index = 0; index < telaCaptionButtonCount; index++) {
      final size = tester.getSize(titleBarButtons.at(index));
      expect(size.width, telaCaptionButtonWidth);
      expect(size.height, telaTitleBarHeight);
    }
    final pageTitle = tester.widget<Text>(
      find.descendant(of: find.byType(PageView), matching: find.text('仪表盘')),
    );
    expect(pageTitle.style?.fontSize, 24);
    expect(pageTitle.style?.fontFamily, 'MiSans');
    final defaultsCard = find.byKey(const Key('overview-defaults-card'));
    final recentTasksCard = find.ancestor(
      of: find.text('最近任务'),
      matching: find.byType(Card),
    );
    expect(
      tester.getSize(defaultsCard).width,
      tester.getSize(recentTasksCard).width,
    );
    expect(
      tester.getSize(defaultsCard).height,
      tester.getSize(recentTasksCard).height,
    );
    expect(
      find.descendant(of: defaultsCard, matching: find.text('跟随源视频')),
      findsOneWidget,
    );
    expect(
      find.byKey(const Key('feature-switch-video.upscale')),
      findsOneWidget,
    );
    expect(find.byKey(const Key('overview-defaults-hint')), findsOneWidget);
    expect(find.text('（开启/关闭对应能力）'), findsOneWidget);
    expect(find.byKey(const Key('feature-switch-render')), findsNothing);
    final imageEditSwitch = find.byKey(const Key('feature-switch-image.edit'));
    expect(imageEditSwitch, findsOneWidget);
    expect(tester.getSize(imageEditSwitch).width, greaterThanOrEqualTo(48));
    await tester.tap(imageEditSwitch);
    await tester.pumpAndSettle();
    expect(currentFeatures['imageEdit'], isFalse);
    expect(find.byKey(const Key('use-profiles-workspace')), findsNothing);
    expect(imageEditSwitch, findsOneWidget);
    await tester.tap(imageEditSwitch);
    await tester.pumpAndSettle();
    expect(currentFeatures['imageEdit'], isTrue);

    Future<void> setSliderValue(
      Key sliderKey,
      double target,
      double min,
      double max,
    ) async {
      final finder = find.byKey(sliderKey);
      expect(finder, findsOneWidget);
      final rect = tester.getRect(finder);
      const inset = 14.0; // _TelaCircleThumbSliderShape thumbInset
      final t = (target - min) / (max - min);
      final dx = rect.left + inset + (rect.width - inset * 2) * t;
      await tester.tapAt(Offset(dx, rect.center.dy));
      await tester.pumpAndSettle();
    }

    await tester.tap(find.byKey(const Key('engine-vram-limit')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('engine-vram-auto')), findsOneWidget);
    await setSliderValue(const Key('engine-vram-slider'), 6, 1, 24);
    final vramClose = find.byKey(const Key('engine-vram-slider-done'));
    expect(
      find.descendant(of: vramClose, matching: find.text('关闭')),
      findsOneWidget,
    );
    await tester.tap(vramClose);
    await tester.pumpAndSettle();
    expect(find.text('显存 6G'), findsOneWidget);

    await tester.tap(find.byKey(const Key('engine-gpu-limit')));
    await tester.pumpAndSettle();
    await setSliderValue(const Key('engine-gpu-slider'), 80, 10, 100);
    await tester.tap(find.byKey(const Key('engine-gpu-slider-done')));
    await tester.pumpAndSettle();
    expect(find.text('GPU 80%'), findsOneWidget);
    expect(currentResources['vramBudget'], '6gb');
    expect(currentResources['gpuLimit'], 80);

    await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.digit2);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
    await tester.pumpAndSettle();
    expect(find.text('新建配置'), findsWidgets);
    await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.digit1);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('engine-toggle')), findsOneWidget);
    final requestsBeforeRefresh = statusRequests;
    await tester.sendKeyEvent(LogicalKeyboardKey.f5);
    await tester.pumpAndSettle();
    expect(statusRequests, greaterThan(requestsBeforeRefresh));

    await tester.tap(_navItem('模型配置'));
    await tester.pumpAndSettle();
    expect(find.text('新建配置'), findsOneWidget);
    expect(find.byKey(const Key('use-profiles-nav')), findsOneWidget);
    expect(
      find.byKey(const Key('use-profiles-image.generate')),
      findsOneWidget,
    );
    expect(find.byKey(const Key('use-profiles-image.edit')), findsNothing);
    expect(find.textContaining('H3 Image'), findsNothing);
    expect(find.text('还没有配置'), findsNothing);
    expect(find.text('备用配置'), findsOneWidget);
    expect(find.byType(SelectionBadge), findsOneWidget);
    expect(find.text('已保存配置'), findsNothing);
    expect(find.text('各用途当前配置'), findsNothing);
    expect(find.byKey(const Key('use-nav-video.text')), findsOneWidget);
    expect(find.byKey(const Key('use-nav-render')), findsNothing);
    await tester.tap(find.byKey(const Key('use-nav-video.remix')));
    await tester.pumpAndSettle();
    final videoRemixCard = find.byKey(const Key('use-profiles-video.remix'));
    expect(videoRemixCard, findsOneWidget);
    expect(
      find.descendant(of: videoRemixCard, matching: find.text('新建配置')),
      findsNothing,
    );
    expect(
      find.descendant(
        of: videoRemixCard,
        matching: find.textContaining('跟随源视频'),
      ),
      findsOneWidget,
    );
    await tester.tap(find.byKey(const Key('use-nav-video.upscale')));
    await tester.pumpAndSettle();
    final upscaleCard = find.byKey(const Key('use-profiles-video.upscale'));
    expect(upscaleCard, findsOneWidget);
    await tester.tap(
      find.descendant(of: upscaleCard, matching: find.text('新建配置')),
    );
    await tester.pumpAndSettle();
    final upscaleEditor = find.byKey(const Key('profile-editor'));
    expect(find.text('新建模型配置'), findsOneWidget);
    expect(find.text('用途（固定）'), findsOneWidget);
    expect(
      find.descendant(of: upscaleEditor, matching: find.text('视频高清化')),
      findsOneWidget,
    );
    expect(find.text('高清化方式'), findsOneWidget);
    expect(find.byKey(const Key('upscale-mode-relayvsr')), findsOneWidget);
    expect(find.byKey(const Key('upscale-mode-seedvr2')), findsOneWidget);
    expect(find.byKey(const Key('upscale-mode-taomate')), findsOneWidget);
    expect(
      find.byKey(const Key('upscale-mode-relayvsr-check')),
      findsOneWidget,
    );
    for (final hidden in const [
      '用途（至少选择一个）',
      '视频模式',
      '文本编码器',
      '图像 VAE',
      '视频 VAE',
      '音频 VAE',
      '采样参数',
      'LoRA',
      '＋ 添加 LoRA',
    ]) {
      expect(
        find.descendant(of: upscaleEditor, matching: find.text(hidden)),
        findsNothing,
        reason: '$hidden should be hidden for video upscale',
      );
    }
    expect(
      find.descendant(of: upscaleEditor, matching: find.text('放大模型')),
      findsOneWidget,
    );
    expect(
      find.descendant(of: upscaleEditor, matching: find.text('放大 VAE')),
      findsOneWidget,
    );
    expect(find.byKey(const Key('upscale-scale-select')), findsOneWidget);
    expect(find.byKey(const Key('taomate-scale-select')), findsNothing);
    await tester.tap(
      find.descendant(of: upscaleEditor, matching: find.text('选择放大模型')),
    );
    await tester.pumpAndSettle();
    expect(
      find.text('relayvsr_x2_lightx2v_int8_convrot.safetensors'),
      findsOneWidget,
    );
    expect(
      find.text('seedvr2/seedvr2_7b_int8_convrot.safetensors'),
      findsNothing,
    );
    await tester.tap(
      find.text('relayvsr_x4_lightx2v_int8_convrot.safetensors'),
    );
    await tester.pumpAndSettle();
    expect(
      find.descendant(
        of: find.byKey(const Key('upscale-scale-select')),
        matching: find.text('4x'),
      ),
      findsOneWidget,
    );
    final pixelVaeTarget = find.descendant(
      of: upscaleEditor,
      matching: find.text('选择放大 VAE'),
    );
    await tester.ensureVisible(pixelVaeTarget);
    await tester.pumpAndSettle();
    await tester.tap(pixelVaeTarget);
    await tester.pumpAndSettle();
    await tester.tap(find.text('relayvsr_flash_vae_x4_fp32.safetensors'));
    await tester.pumpAndSettle();
    expect(
      find.descendant(
        of: find.byKey(const Key('upscale-scale-select')),
        matching: find.text('4x'),
      ),
      findsOneWidget,
    );
    await tester.tap(find.byKey(const Key('upscale-mode-seedvr2')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('upscale-mode-seedvr2-check')), findsOneWidget);
    expect(
      find.descendant(of: upscaleEditor, matching: find.text('选择放大模型')),
      findsOneWidget,
    );
    await tester.tap(
      find.descendant(of: upscaleEditor, matching: find.text('选择放大模型')),
    );
    await tester.pumpAndSettle();
    expect(
      find.text('seedvr2/seedvr2_7b_int8_convrot.safetensors'),
      findsOneWidget,
    );
    expect(
      find.text('relayvsr_x2_lightx2v_int8_convrot.safetensors'),
      findsNothing,
    );
    await tester.tap(find.text('seedvr2/seedvr2_7b_int8_convrot.safetensors'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('upscale-mode-taomate')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('upscale-mode-taomate-check')), findsOneWidget);
    for (final label in const [
      '基础模型（H3-Ref2VA）',
      '文本编码器',
      '视频 VAE',
      '音频 VAE',
      'TaoMate 上采样器',
      '上采样倍率',
      '适配器',
    ]) {
      expect(
        find.descendant(of: upscaleEditor, matching: find.text(label)),
        findsOneWidget,
      );
    }
    expect(
      find.descendant(of: upscaleEditor, matching: find.text('放大 VAE')),
      findsNothing,
    );
    final upsamplerTarget = find.descendant(
      of: upscaleEditor,
      matching: find.text('选择 TaoMate 上采样器'),
    );
    await tester.ensureVisible(upsamplerTarget);
    await tester.pumpAndSettle();
    await tester.tap(upsamplerTarget);
    await tester.pumpAndSettle();
    expect(find.text('taomate/taomate_upsampler.safetensors'), findsOneWidget);
    expect(
      find.text('minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors'),
      findsNothing,
    );
    await tester.tap(find.text('taomate/taomate_upsampler.safetensors'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('profile-editor-close')));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('use-nav-image.generate')));
    await tester.pumpAndSettle();
    expect(find.text('选择 LoRA'), findsNothing);
    expect(
      tester.getTopLeft(find.text('修改模型目录')).dx,
      lessThan(tester.getTopLeft(find.text('刷新')).dx),
    );
    final addLoraButton = find.byKey(
      const Key('profile-lora-add-image.generate-spare'),
    );
    expect(addLoraButton, findsOneWidget);
    await tester.ensureVisible(addLoraButton);
    await tester.pumpAndSettle();
    await tester.tap(addLoraButton);
    await tester.pumpAndSettle();
    expect(find.text('添加 LoRA'), findsOneWidget);
    expect(find.byKey(const Key('add-lora-close')), findsOneWidget);
    await tester.tap(find.text('选择 LoRA'));
    await tester.pumpAndSettle();
    expect(find.text('style/lora.safetensors'), findsOneWidget);
    expect(find.textContaining('dwd_adapter'), findsNothing);
    await tester.tap(find.text('style/lora.safetensors'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('add-lora-submit')));
    await tester.pumpAndSettle();
    expect(
      find.byKey(const Key('profile-lora-entry-image.generate-spare-0')),
      findsOneWidget,
    );
    final removeLoraButton = find.byKey(
      const Key('profile-lora-remove-image.generate-spare-0'),
    );
    await tester.ensureVisible(removeLoraButton);
    await tester.pumpAndSettle();
    await tester.tap(removeLoraButton);
    await tester.pumpAndSettle();
    expect(find.text('移除 LoRA'), findsOneWidget);
    await tester.tap(find.byKey(const Key('remove-lora-confirm')));
    await tester.pumpAndSettle();
    expect(
      find.byKey(const Key('profile-lora-entry-image.generate-spare-0')),
      findsNothing,
    );
    await tester.tap(find.text('修改模型目录'));
    await tester.pumpAndSettle();
    expect(find.text('修改模型目录'), findsNWidgets(2));
    expect(find.text('模型目录'), findsOneWidget);
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('use-nav-image.edit')));
    await tester.pumpAndSettle();
    final h3Row = find.byKey(const Key('profile-entry-image.edit-h3'));
    expect(h3Row, findsOneWidget);
    final useNav = find.byKey(const Key('use-profiles-nav'));
    final usePanel = find.byKey(const Key('use-profiles-image.edit'));
    expect(useNav, findsOneWidget);
    expect(usePanel, findsOneWidget);
    expect(
      tester.getRect(useNav).right,
      lessThan(tester.getRect(usePanel).left),
    );
    expect(tester.getRect(useNav).top, tester.getRect(usePanel).top);
    expect(
      tester.getRect(useNav).bottom,
      closeTo(
        tester.getRect(find.byKey(const Key('use-profiles-workspace'))).bottom,
        1,
      ),
    );
    expect(
      tester.getRect(find.byKey(const Key('use-nav-image.generate'))).top,
      lessThan(tester.getRect(useNav).top + 20),
    );
    expect(
      find.descendant(of: usePanel, matching: find.text('编辑图片')),
      findsOneWidget,
    );
    expect(
      find.descendant(of: usePanel, matching: find.text('新建配置')),
      findsOneWidget,
    );
    expect(
      find.descendant(of: usePanel, matching: find.text('H3 Image')),
      findsOneWidget,
    );
    await tester.tap(find.descendant(of: h3Row, matching: find.text('编辑')));
    await tester.pumpAndSettle();
    expect(find.text('编辑模型配置'), findsOneWidget);
    expect(find.byKey(const Key('profile-editor-close')), findsOneWidget);
    expect(find.text('用途（至少选择一个）'), findsOneWidget);
    expect(find.text('请至少选择一个用途'), findsNothing);
    expect(find.text('模型'), findsOneWidget);
    expect(find.text('文本编码器'), findsOneWidget);
    expect(find.text('预设（名称或文件）'), findsNothing);
    expect(find.textContaining('清除预设'), findsNothing);
    expect(find.text('图像 VAE'), findsOneWidget);
    expect(find.text('视频 VAE'), findsNothing);
    expect(find.text('视频 VAE 解码器'), findsNothing);
    expect(find.text('音频 VAE'), findsNothing);
    expect(find.text('视频模式'), findsNothing);
    expect(find.byKey(const Key('video-mode-ordinary')), findsNothing);
    expect(find.byKey(const Key('video-mode-dwd')), findsNothing);
    expect(find.text('添加 LoRA'), findsNothing);
    expect(find.text('采样参数'), findsNothing);
    expect(find.text('采样器'), findsNothing);
    expect(find.text('CFG'), findsNothing);
    expect(find.text('步数'), findsNothing);
    expect(find.text('Shift（视频/音频）'), findsNothing);
    expect(find.text('自定义 Sigma'), findsNothing);
    expect(find.byKey(const Key('sampler-select')), findsNothing);
    expect(find.text('euler'), findsNothing);
    expect(find.text('1.0'), findsNothing);
    expect(find.text('12/3'), findsNothing);
    expect(find.text('高级设置'), findsOneWidget);
    expect(find.text('其他启动参数（可选，每行一个）'), findsNothing);
    expect(find.textContaining('配置 ID'), findsNothing);
    final videoUse = find.descendant(
      of: find.byKey(const Key('profile-editor')),
      matching: find.text('文生视频'),
    );
    await tester.ensureVisible(videoUse);
    await tester.pumpAndSettle();
    await tester.tap(videoUse);
    await tester.pumpAndSettle();
    expect(find.text('视频模式'), findsOneWidget);
    expect(find.byKey(const Key('video-mode-ordinary')), findsOneWidget);
    expect(find.byKey(const Key('video-mode-dwd')), findsOneWidget);
    expect(find.byKey(const Key('video-mode-ordinary-check')), findsOneWidget);
    expect(find.byKey(const Key('video-mode-dwd-check')), findsNothing);
    expect(find.text('DWD 适配器'), findsNothing);
    expect(find.text('视频 VAE'), findsOneWidget);
    expect(find.text('视频 VAE 解码器'), findsNothing);
    expect(find.text('音频 VAE'), findsOneWidget);
    expect(find.text('采样参数'), findsOneWidget);
    expect(find.text('采样器'), findsOneWidget);
    expect(find.text('euler'), findsOneWidget);
    expect(find.text('CFG'), findsOneWidget);
    expect(find.text('1.0'), findsOneWidget);
    expect(find.text('步数'), findsOneWidget);
    expect(find.text('Shift（视频/音频）'), findsOneWidget);
    expect(find.text('12/3'), findsOneWidget);
    expect(find.text('自定义 Sigma'), findsOneWidget);
    final samplerHeight = tester
        .getSize(find.byKey(const Key('sampler-select')))
        .height;
    final cfgField = find.ancestor(
      of: find.text('1.0'),
      matching: find.byType(TextField),
    );
    expect(cfgField, findsOneWidget);
    expect(tester.getSize(cfgField).height, samplerHeight);
    expect(find.text('Sigma 序列'), findsNothing);
    await tester.ensureVisible(find.text('自定义 Sigma'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('自定义 Sigma'));
    await tester.pumpAndSettle();
    expect(find.text('Sigma 序列'), findsOneWidget);
    await tester.tap(find.text('自定义 Sigma'));
    await tester.pumpAndSettle();
    expect(find.text('Sigma 序列'), findsNothing);
    expect(find.text('二采'), findsOneWidget);
    expect(find.text('一采步数'), findsNothing);
    expect(find.text('二采步数'), findsNothing);
    final latentToggle = find.byKey(const Key('latent-upscaler-toggle'));
    expect(tester.widget<Switch>(latentToggle).value, isFalse);
    await tester.ensureVisible(latentToggle);
    await tester.pumpAndSettle();
    await tester.tap(latentToggle);
    await tester.pumpAndSettle();
    expect(tester.widget<Switch>(latentToggle).value, isTrue);
    expect(find.text('潜空间放大器'), findsOneWidget);
    expect(find.text('一采步数'), findsOneWidget);
    expect(find.text('二采步数'), findsOneWidget);
    expect(find.text('二采倍率'), findsOneWidget);
    final latentUpscalerTarget = find.text('选择潜空间放大器');
    await tester.ensureVisible(latentUpscalerTarget);
    await tester.pumpAndSettle();
    await tester.tap(latentUpscalerTarget);
    await tester.pumpAndSettle();
    expect(
      find.text('minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors'),
      findsOneWidget,
    );
    expect(find.text('taomate/taomate_upsampler.safetensors'), findsNothing);
    await tester.tap(
      find.text('minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors'),
    );
    await tester.pumpAndSettle();
    await tester.ensureVisible(latentToggle);
    await tester.pumpAndSettle();
    await tester.tap(latentToggle);
    await tester.pumpAndSettle();
    expect(find.text('潜空间放大器'), findsNothing);
    expect(tester.widget<Switch>(latentToggle).value, isFalse);
    expect(find.text('自定义长视频分窗'), findsOneWidget);
    final windowToggle = find.byKey(const Key('window-config-toggle'));
    expect(tester.widget<Switch>(windowToggle).value, isFalse);
    expect(find.text('窗口帧数'), findsNothing);
    await tester.ensureVisible(windowToggle);
    await tester.pumpAndSettle();
    await tester.tap(windowToggle);
    await tester.pumpAndSettle();
    expect(tester.widget<Switch>(windowToggle).value, isTrue);
    for (final label in const ['窗口帧数', '窗口重叠帧数', '窗口融合方式', '窗口 RoPE']) {
      expect(find.text(label), findsOneWidget);
    }
    await tester.ensureVisible(windowToggle);
    await tester.pumpAndSettle();
    await tester.tap(windowToggle);
    await tester.pumpAndSettle();
    expect(tester.widget<Switch>(windowToggle).value, isFalse);
    expect(find.text('窗口帧数'), findsNothing);
    await tester.ensureVisible(find.byKey(const Key('sampler-select')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('sampler-select')));
    await tester.pumpAndSettle();
    expect(find.text('lcm'), findsOneWidget);
    await tester.tap(find.text('lcm'));
    await tester.pumpAndSettle();
    expect(find.text('lcm'), findsOneWidget);
    await tester.tap(find.byKey(const Key('sampler-select')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('euler'));
    await tester.pumpAndSettle();
    expect(find.text('euler'), findsOneWidget);
    final dwdMode = find.byKey(const Key('video-mode-dwd'));
    await tester.ensureVisible(dwdMode);
    await tester.pumpAndSettle();
    await tester.tap(dwdMode);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('video-mode-dwd-check')), findsOneWidget);
    expect(find.byKey(const Key('video-mode-ordinary-check')), findsNothing);
    expect(find.text('DWD 适配器'), findsOneWidget);
    expect(find.text('视频 VAE'), findsNothing);
    expect(find.text('视频 VAE 解码器'), findsNothing);
    expect(find.text('音频 VAE'), findsOneWidget);
    expect(find.text('采样参数'), findsOneWidget);
    final dwdTarget = find.text('选择 DWD 适配器');
    await tester.ensureVisible(dwdTarget);
    await tester.pumpAndSettle();
    await tester.tap(dwdTarget);
    await tester.pumpAndSettle();
    final dwdFile =
        'minimax_video/pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors';
    expect(find.text(dwdFile), findsOneWidget);
    await tester.tap(find.text(dwdFile));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byKey(const Key('video-mode-ordinary')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('video-mode-ordinary')));
    await tester.pumpAndSettle();
    expect(find.text('DWD 适配器'), findsNothing);
    expect(find.text('视频 VAE'), findsOneWidget);
    expect(find.text('视频 VAE 解码器'), findsNothing);
    expect(find.byKey(const Key('video-mode-ordinary-check')), findsOneWidget);
    await tester.ensureVisible(videoUse);
    await tester.pumpAndSettle();
    await tester.tap(videoUse);
    await tester.pumpAndSettle();
    expect(find.text('视频 VAE'), findsNothing);
    expect(find.text('视频 VAE 解码器'), findsNothing);
    expect(find.text('音频 VAE'), findsNothing);
    expect(find.text('采样参数'), findsNothing);
    expect(find.byKey(const Key('sampler-select')), findsNothing);
    expect(find.text('自定义 Sigma'), findsNothing);
    expect(
      find.descendant(
        of: find.byKey(const Key('profile-editor')),
        matching: find.text('h3.safetensors'),
      ),
      findsOneWidget,
    );
    tester.view.physicalSize = const Size(1280, 880);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    final editorSize = tester.getSize(find.byKey(const Key('profile-editor')));
    expect(editorSize.width, greaterThan(900));
    expect(editorSize.height, greaterThan(700));
    tester.view.physicalSize = const Size(1280, 1600);
    await tester.pumpAndSettle();
    final modelTarget = find.descendant(
      of: find.byKey(const Key('profile-editor')),
      matching: find.text('h3.safetensors'),
    );
    await tester.ensureVisible(modelTarget);
    await tester.pumpAndSettle();
    await tester.tap(modelTarget);
    await tester.pumpAndSettle();
    expect(find.text('video/other.safetensors'), findsOneWidget);
    final menuLabel = tester.widget<Text>(find.text('video/other.safetensors'));
    expect(menuLabel.maxLines, 1);
    expect(
      find.ancestor(
        of: find.text('video/other.safetensors'),
        matching: find.byType(HoverTooltip),
      ),
      findsOneWidget,
    );
    final menuSize = tester.getSize(find.byKey(const Key('asset-choice-menu')));
    expect(menuSize.width, greaterThan(400));
    expect(menuSize.width, lessThan(540));
    expect(find.text('选择其他文件'), findsWidgets);
    await tester.tap(find.text('video/other.safetensors'));
    await tester.pumpAndSettle();
    expect(
      find.descendant(
        of: find.byKey(const Key('profile-editor')),
        matching: find.text('video/other.safetensors'),
      ),
      findsOneWidget,
    );
    expect(find.byKey(const Key('lora-add-card')), findsOneWidget);
    expect(
      find.descendant(
        of: find.byKey(const Key('profile-editor')),
        matching: find.text('＋ 添加 LoRA'),
      ),
      findsOneWidget,
    );
    await tester.ensureVisible(find.byKey(const Key('lora-add-card')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('lora-add-card')));
    await tester.pumpAndSettle();
    expect(find.text('LoRA 1'), findsOneWidget);
    expect(find.byKey(const Key('lora-add-card')), findsOneWidget);
    expect(
      find.descendant(
        of: find.byKey(const Key('profile-editor')),
        matching: find.text('＋ 添加 LoRA'),
      ),
      findsNothing,
    );
    expect(
      find.descendant(
        of: find.byKey(const Key('profile-editor')),
        matching: find.text('＋ 继续添加 LoRA'),
      ),
      findsOneWidget,
    );
    final loraTarget = find.text('选择 LoRA');
    await tester.ensureVisible(loraTarget);
    await tester.pumpAndSettle();
    await tester.tap(loraTarget);
    await tester.pumpAndSettle();
    expect(find.text('style/lora.safetensors'), findsOneWidget);
    expect(find.textContaining('dwd_adapter'), findsNothing);
    await tester.tap(find.text('style/lora.safetensors'));
    await tester.pumpAndSettle();
    final modeButton = find.ancestor(
      of: find.text('默认'),
      matching: find.byType(TextButton),
    );
    expect(modeButton, findsOneWidget);
    expect(tester.getSize(modeButton).height, samplerHeight);
    await tester.ensureVisible(find.text('高级设置'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('高级设置'));
    await tester.pumpAndSettle();
    expect(find.text('其他启动参数（可选，每行一个）'), findsOneWidget);
    await tester.tap(find.text('高级设置'));
    await tester.pumpAndSettle();
    expect(find.text('其他启动参数（可选，每行一个）'), findsNothing);
    await tester.tap(find.text('删除'));
    await tester.pumpAndSettle();
    expect(find.text('删除模型配置'), findsOneWidget);
    expect(find.text('将删除“H3 Image”，此操作不可撤销。'), findsOneWidget);
    await tester.tap(
      find.descendant(of: find.byType(AlertDialog), matching: find.text('取消')),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('use-nav-image.generate')));
    await tester.pumpAndSettle();
    final imageCard = find.byKey(const Key('use-profiles-image.generate'));
    await tester.tap(
      find.descendant(of: imageCard, matching: find.text('新建配置')),
    );
    await tester.pumpAndSettle();
    expect(find.text('名称（必填）'), findsOneWidget);
    expect(find.byKey(const Key('profile-editor-close')), findsOneWidget);
    expect(find.text('模型'), findsOneWidget);
    expect(find.text('文本编码器'), findsOneWidget);
    expect(find.text('采样参数'), findsNothing);
    expect(find.text('视频模式'), findsNothing);
    expect(find.byKey(const Key('video-mode-dwd')), findsNothing);
    expect(find.text('采样器'), findsNothing);
    expect(find.text('自定义 Sigma'), findsNothing);
    expect(find.byKey(const Key('sampler-select')), findsNothing);
    expect(find.text('高级设置'), findsOneWidget);
    expect(find.text('添加 LoRA'), findsNothing);
    expect(find.byKey(const Key('lora-add-card')), findsOneWidget);
    expect(
      find.descendant(
        of: find.byKey(const Key('profile-editor')),
        matching: find.text('＋ 添加 LoRA'),
      ),
      findsOneWidget,
    );
    expect(find.text('图像 VAE'), findsOneWidget);
    expect(find.text('视频 VAE'), findsNothing);
    expect(find.text('视频 VAE 解码器'), findsNothing);
    expect(find.text('音频 VAE'), findsNothing);
    expect(find.text('其他启动参数（可选，每行一个）'), findsNothing);
    expect(find.text('保存'), findsOneWidget);
    await tester.tap(find.text('保存'));
    await tester.pump();
    expect(find.text('请填写名称'), findsOneWidget);
    await tester.tap(find.byKey(const Key('profile-editor-close')));
    await tester.pumpAndSettle();
    expect(find.text('名称（必填）'), findsNothing);

    await tester.tap(find.byKey(const Key('use-nav-video.text')));
    await tester.pumpAndSettle();
    final videoCard = find.byKey(const Key('use-profiles-video.text'));
    expect(videoCard, findsOneWidget);
    final videoCreate = find.descendant(
      of: videoCard,
      matching: find.text('新建配置'),
    );
    await tester.ensureVisible(videoCreate);
    await tester.pumpAndSettle();
    await tester.tap(videoCreate);
    await tester.pumpAndSettle();
    expect(find.text('视频模式'), findsOneWidget);
    expect(find.text('图像 VAE'), findsNothing);
    expect(find.text('视频 VAE'), findsOneWidget);
    expect(find.text('视频 VAE 解码器'), findsNothing);
    expect(find.text('音频 VAE'), findsOneWidget);
    await tester.ensureVisible(find.text('高级设置'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('高级设置'));
    await tester.pumpAndSettle();
    expect(find.text('视频 VAE 解码器'), findsOneWidget);
    await tester.tap(find.byKey(const Key('profile-editor-close')));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('use-nav-video.remake')));
    await tester.pumpAndSettle();
    final remakeCard = find.byKey(const Key('use-profiles-video.remake'));
    expect(remakeCard, findsOneWidget);
    await tester.tap(
      find.descendant(of: remakeCard, matching: find.text('新建配置')),
    );
    await tester.pumpAndSettle();
    final remakeEditor = find.byKey(const Key('profile-editor'));
    expect(find.text('新建模型配置'), findsOneWidget);
    expect(find.text('用途（固定）'), findsOneWidget);
    expect(
      find.descendant(of: remakeEditor, matching: find.text('视频编辑')),
      findsOneWidget,
    );
    expect(find.text('编辑方式'), findsOneWidget);
    expect(find.byKey(const Key('remake-mode-swap')), findsOneWidget);
    expect(find.byKey(const Key('remake-mode-edit')), findsOneWidget);
    expect(find.byKey(const Key('remake-mode-swap-check')), findsOneWidget);
    expect(find.byKey(const Key('remake-mode-edit-check')), findsNothing);
    for (final hidden in const [
      '用途（至少选择一个）',
      '视频模式',
      '文本编码器',
      '图像 VAE',
      '视频 VAE',
      '视频 VAE 解码器',
      '音频 VAE',
      '采样参数',
      '采样器',
      'LoRA',
      '＋ 添加 LoRA',
    ]) {
      expect(
        find.descendant(of: remakeEditor, matching: find.text(hidden)),
        findsNothing,
        reason: '$hidden should be hidden for video remake',
      );
    }
    await tester.tap(
      find.descendant(of: remakeEditor, matching: find.text('选择模型')),
    );
    await tester.pumpAndSettle();
    expect(
      find.text('viggle/viggle-remake-swap-nvfp4.safetensors'),
      findsOneWidget,
    );
    expect(
      find.text('viggle/viggle-remake-edit-nvfp4.safetensors'),
      findsNothing,
    );
    await tester.tap(find.text('viggle/viggle-remake-swap-nvfp4.safetensors'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('remake-mode-edit')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('remake-mode-edit-check')), findsOneWidget);
    expect(find.byKey(const Key('remake-mode-swap-check')), findsNothing);
    expect(
      find.descendant(of: remakeEditor, matching: find.text('选择模型')),
      findsOneWidget,
    );
    await tester.tap(
      find.descendant(of: remakeEditor, matching: find.text('选择模型')),
    );
    await tester.pumpAndSettle();
    expect(
      find.text('viggle/viggle-remake-edit-nvfp4.safetensors'),
      findsOneWidget,
    );
    expect(
      find.text('viggle/viggle-remake-swap-nvfp4.safetensors'),
      findsNothing,
    );
    await tester.tap(find.text('viggle/viggle-remake-edit-nvfp4.safetensors'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('profile-editor-close')));
    await tester.pumpAndSettle();

    await tester.tap(_navItem('设置'));
    await tester.pumpAndSettle();
    expect(find.text('Tela 配置'), findsOneWidget);
    expect(find.text('0.3.0'), findsOneWidget);
    final versionRow = find.ancestor(
      of: find.text('服务版本'),
      matching: find.byType(ListRow),
    );
    expect(
      find.descendant(of: versionRow, matching: find.byType(GlyphIcon)),
      findsOneWidget,
    );
    expect(find.text('启动时不加载模型（首次请求时再加载）'), findsOneWidget);
    expect(find.text('允许请求引用本机文件'), findsOneWidget);
    final inputDirText = find.descendant(
      of: find.byKey(const Key('input-dir-field')),
      matching: find.byType(TextField),
    );
    final outputDirText = find.descendant(
      of: find.byKey(const Key('output-dir-field')),
      matching: find.byType(TextField),
    );
    expect(inputDirText, findsOneWidget);
    expect(outputDirText, findsOneWidget);

    // Desktop integration card: close-to-tray default on, auto-start toggle,
    // and check-update button.
    final closeTraySwitch = find.byKey(const Key('close-to-tray-toggle'));
    final autoStartSwitch = find.byKey(const Key('auto-start-toggle'));
    await tester.ensureVisible(closeTraySwitch);
    await tester.pumpAndSettle();
    expect(find.text('桌面与启动'), findsOneWidget);
    expect(tester.widget<Switch>(closeTraySwitch).value, isTrue);
    await tester.tap(closeTraySwitch);
    await tester.pumpAndSettle();
    expect(tester.widget<Switch>(closeTraySwitch).value, isFalse);
    await tester.ensureVisible(autoStartSwitch);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('check-update-button')), findsOneWidget);

    await tester.ensureVisible(inputDirText);
    await tester.pumpAndSettle();
    await tester.enterText(inputDirText, 'D:/Agent/Input');
    await tester.enterText(outputDirText, 'D:/Agent/Output');

    final toggleTemp = find.byKey(const Key('engine-temp-dirs-toggle'));
    expect(find.byKey(const Key('engine-cache-dir-field')), findsNothing);
    await tester.ensureVisible(toggleTemp);
    await tester.pumpAndSettle();
    await tester.tap(toggleTemp);
    await tester.pumpAndSettle();

    final cacheText = find.descendant(
      of: find.byKey(const Key('engine-cache-dir-field')),
      matching: find.byType(TextField),
    );
    final idleText = find.descendant(
      of: find.byKey(const Key('engine-idle-unload-field')),
      matching: find.byType(TextField),
    );
    await tester.ensureVisible(cacheText);
    await tester.pumpAndSettle();
    await tester.enterText(cacheText, 'relative-cache');
    await tester.tap(find.text('保存配置'));
    await tester.pump();
    expect(find.text('缓存目录必须是绝对路径'), findsOneWidget);
    await tester.enterText(cacheText, 'D:/Tela/cache');
    await tester.enterText(idleText, '');
    await tester.tap(find.text('保存配置'));
    await tester.pump();
    expect(find.text('空闲卸载时间必须是非负整数'), findsOneWidget);
    await tester.enterText(idleText, '0');
    await tester.ensureVisible(find.text('保存配置'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('保存配置'));
    await tester.pumpAndSettle();
    final savedCore = lastConfigPatch['core'] as Map<String, dynamic>;
    expect(savedCore['inputDir'], 'D:/Agent/Input');
    expect(savedCore['outputDir'], 'D:/Agent/Output');
    expect(find.text('引擎工作目录（临时上传与中间文件，留空默认 cache/work）'), findsOneWidget);

    await tester.tap(_navItem('任务'));
    await tester.pumpAndSettle();
    expect(find.text('任务队列'), findsOneWidget);
    await tester.tap(find.text('查看'));
    await tester.pumpAndSettle();
    expect(find.textContaining('rendered image'), findsWidgets);

    await tester.tap(_navItem('日志'));
    await tester.pumpAndSettle();
    expect(find.textContaining('engine ready'), findsOneWidget);
    expect(find.textContaining('任务 stdout/stderr'), findsNothing);

    await tester.tap(titleBarButtons.at(0));
    await tester.pump();
    await tester.tap(titleBarButtons.at(1));
    await tester.pump();
    await tester.tap(titleBarButtons.at(2));
    await tester.pump();
    expect(windowCalls, containsAll(['minimize', 'toggleMaximize', 'close']));
  });
}
