import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:prism_ui/prism_ui.dart';
import 'package:tela_core_ui/src/app_theme.dart';
import 'package:tela_core_ui/src/core_api.dart';
import 'package:tela_core_ui/src/engine_toggle.dart';
import 'package:tela_core_ui/src/telemetry_panel.dart';
import 'package:tela_core_ui/src/tela_glyphs.dart';

import 'test_locale.dart';

void main() {
  setUpAll(() => useTestLocale(testChineseLocale));

  testWidgets('dashboard telemetry cards render GPU and queue data', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1400, 1200);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      buildTelaApp(
        home: Padding(
          padding: const EdgeInsets.all(24),
          child: SizedBox(
            height: 600,
            child: Column(
              children: [
                Expanded(
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Expanded(
                        child: TelemetryMetricCard(
                          key: const Key('gpu'),
                          title: 'GPU 使用率',
                          icon: TelaGlyphs.monitor,
                          value: '42%',
                          samples: const [31, 38, 42],
                          revision: 3,
                          minScale: 100,
                          color: const Color(0xFF4C8BF5),
                          available: true,
                          unavailableMessage: 'GPU 数据不可用',
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: TelemetryMetricCard(
                          key: const Key('vram'),
                          title: '显存',
                          icon: TelaGlyphs.memory,
                          value: '8.0G / 16.0G',
                          samples: const [50, 50, 50],
                          revision: 3,
                          minScale: 100,
                          color: const Color(0xFF9C6ADE),
                          available: true,
                          unavailableMessage: '显存数据不可用',
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 12),
                Expanded(
                  child: EngineQueueCard(
                    engineReady: true,
                    health: const TelaHealth(
                      ready: true,
                      version: '0.5.26',
                      gpu: 'RTX Test',
                      jobsQueued: 2,
                      jobsInProgress: 1,
                      vramLoaded: true,
                    ),
                    metrics: const TelaMetrics(
                      ready: 1,
                      jobsQueued: 2,
                      jobsActive: 1,
                      requestsTotal: 42,
                      rendersTotal: 7,
                      vramFreeBytes: 8 * 1024 * 1024 * 1024,
                    ),
                    samples: const [0, 1, 3],
                    revision: 3,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('GPU 使用率'), findsOneWidget);
    expect(find.text('42%'), findsOneWidget);
    expect(find.text('8.0G / 16.0G'), findsOneWidget);
    expect(find.text('引擎队列'), findsOneWidget);
    expect(find.byKey(const Key('engine-queue-card')), findsOneWidget);
    expect(
      find.descendant(
        of: find.byKey(const Key('engine-queue-card')),
        matching: find.text('1'),
      ),
      findsOneWidget,
    );
    expect(find.text('进行中'), findsOneWidget);
    expect(find.text('等待'), findsOneWidget);
    expect(find.text('模型'), findsOneWidget);
    expect(find.text('已加载'), findsOneWidget);
    expect(find.byType(LineChart), findsNWidgets(3));
    expect(find.text('NVML'), findsNothing);
    expect(find.text('TELA'), findsNothing);
  });

  testWidgets('engine toggle flips its running state', (tester) async {
    await tester.pumpWidget(buildTelaApp(home: const _ToggleHarness()));
    await tester.pumpAndSettle();

    final toggle = find.byKey(const Key('toggle'));
    expect(tester.widget<TelaEngineToggle>(toggle).running, isFalse);
    await tester.tap(toggle);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    expect(tester.widget<TelaEngineToggle>(toggle).running, isTrue);
    expect(tester.takeException(), isNull);
  });

  testWidgets('engine queue describes an unloaded model as on-demand', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(800, 500);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      buildTelaApp(
        home: const Padding(
          padding: EdgeInsets.all(24),
          child: SizedBox(
            height: 320,
            child: EngineQueueCard(
              engineReady: true,
              health: TelaHealth(
                ready: true,
                version: '0.5.26',
                gpu: 'RTX Test',
                jobsQueued: 0,
                jobsInProgress: 0,
                vramLoaded: false,
              ),
              metrics: null,
              samples: [],
              revision: 0,
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('按需加载'), findsOneWidget);
    expect(find.text('未加载'), findsNothing);
  });

  testWidgets('empty hardware and queue cards align their footer text', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1000, 600);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      buildTelaApp(
        home: Padding(
          padding: const EdgeInsets.all(24),
          child: SizedBox(
            height: 260,
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Expanded(
                  child: HardwareStatusCard(gpu: null, memory: null),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: EngineQueueCard(
                    engineReady: false,
                    health: null,
                    metrics: null,
                    samples: const [],
                    revision: 0,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    final hardwareFooter = find.text('GPU 信息不可用');
    final queueFooter = find.text('引擎未运行');
    expect(hardwareFooter, findsOneWidget);
    expect(queueFooter, findsOneWidget);
    expect(
      tester.getBottomLeft(hardwareFooter).dy,
      closeTo(tester.getBottomLeft(queueFooter).dy, 0.5),
    );
    expect(tester.takeException(), isNull);
  });
}

class _ToggleHarness extends StatefulWidget {
  const _ToggleHarness();

  @override
  State<_ToggleHarness> createState() => _ToggleHarnessState();
}

class _ToggleHarnessState extends State<_ToggleHarness> {
  bool _running = false;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: TelaEngineToggle(
        key: const Key('toggle'),
        running: _running,
        busy: false,
        enabled: true,
        tooltip: '启动/停止测试',
        onPressed: () {
          setState(() => _running = !_running);
        },
      ),
    );
  }
}
