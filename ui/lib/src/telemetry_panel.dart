import 'dart:math' as math;

import 'package:flutter/widgets.dart';
import 'package:prism_ui/icons/icons.dart';
import 'package:prism_ui/prism_ui.dart';

import 'core_api.dart';
import 'gpu_telemetry.dart';
import 'tela_glyphs.dart';
import 'tela_surface.dart';
import 'tela_typography.dart';

import 'tela_localizations.dart';

const _metricCardPadding = EdgeInsets.fromLTRB(20, 14, 20, 12);

/// Smooth area chart with a soft vertical gradient fill and faint grid lines,
/// sized to fill its inner `block` surface instead of hugging the bottom edge.
class TelaTelemetryChart extends StatelessWidget {
  const TelaTelemetryChart({
    super.key,
    required this.values,
    required this.minScale,
    required this.color,
  });

  final List<double> values;
  final double minScale;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return RepaintBoundary(
      child: CustomPaint(
        size: Size.infinite,
        painter: _AreaChartPainter(
          values: values,
          minScale: minScale,
          color: color,
        ),
      ),
    );
  }
}

class _AreaChartPainter extends CustomPainter {
  const _AreaChartPainter({
    required this.values,
    required this.minScale,
    required this.color,
  });

  final List<double> values;
  final double minScale;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    if (size.width <= 0 || size.height <= 0) return;
    final rect = Offset.zero & size;
    final gridPaint = Paint()
      ..color = color.withValues(alpha: 0.07)
      ..strokeWidth = 1;
    for (final ratio in const [0.28, 0.62]) {
      final y = (size.height * ratio).roundToDouble() + 0.5;
      canvas.drawLine(Offset(0, y), Offset(size.width, y), gridPaint);
    }

    if (values.length < 2) return;
    var maxVal = 0.0;
    for (final v in values) {
      if (v > maxVal) maxVal = v;
    }
    final scale = math.max(minScale, maxVal * 1.2);
    final points = <Offset>[
      for (final (i, value) in values.indexed)
        Offset(
          size.width * i / (values.length - 1),
          (size.height * (1 - (value.clamp(0.0, scale) / scale))).clamp(
            2.0,
            size.height - 1.0,
          ),
        ),
    ];

    final path = Path()..moveTo(points.first.dx, points.first.dy);
    for (var i = 0; i < points.length - 1; i++) {
      final p0 = points[math.max(0, i - 1)];
      final p1 = points[i];
      final p2 = points[i + 1];
      final p3 = points[math.min(points.length - 1, i + 2)];
      final cp1Y = (p1.dy + (p2.dy - p0.dy) / 6).clamp(2.0, size.height - 1.0);
      final cp2Y = (p2.dy - (p3.dy - p1.dy) / 6).clamp(2.0, size.height - 1.0);
      final cp1 = Offset(p1.dx + (p2.dx - p0.dx) / 6, cp1Y);
      final cp2 = Offset(p2.dx - (p3.dx - p1.dx) / 6, cp2Y);
      path.cubicTo(cp1.dx, cp1.dy, cp2.dx, cp2.dy, p2.dx, p2.dy);
    }

    final fillPath = Path.from(path)
      ..lineTo(points.last.dx, size.height)
      ..lineTo(points.first.dx, size.height)
      ..close();
    canvas.drawPath(
      fillPath,
      Paint()
        ..shader = LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [
            color.withValues(alpha: 0.32),
            color.withValues(alpha: 0.03),
          ],
        ).createShader(rect),
    );
    canvas.drawPath(
      path,
      Paint()
        ..color = color.withValues(alpha: 0.9)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2
        ..strokeCap = StrokeCap.round
        ..strokeJoin = StrokeJoin.round,
    );
  }

  @override
  bool shouldRepaint(_AreaChartPainter oldDelegate) {
    return oldDelegate.values != values ||
        oldDelegate.minScale != minScale ||
        oldDelegate.color != color;
  }
}

/// A compact live metric card used by the dashboard grid.
class TelemetryMetricCard extends StatelessWidget {
  const TelemetryMetricCard({
    super.key,
    required this.title,
    required this.icon,
    required this.value,
    required this.samples,
    required this.revision,
    required this.minScale,
    required this.color,
    required this.available,
    required this.unavailableMessage,
    this.subtitle,
  });

  final String title;
  final Glyph icon;
  final String value;
  final List<double> samples;
  final int revision;
  final double minScale;
  final Color color;
  final bool available;
  final String unavailableMessage;
  final String? subtitle;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final hasChart = available && samples.length >= 2;
    final message = available ? tr('正在采样…') : unavailableMessage;

    return TelaCard(
      inert: true,
      padding: const EdgeInsets.fromLTRB(20, 15, 20, 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TelaCardHeader(
            icon: icon,
            title: title,
            statusChip: subtitle == null
                ? null
                : Text(
                    subtitle!,
                    maxLines: 1,
                    style: telaMetricLabelStyle(context)
                        .copyWith(color: colors.onSurfaceVariant),
                  ),
          ),
          const SizedBox(height: 6),
          SizedBox(
            height: 32,
            child: Align(
              alignment: Alignment.centerLeft,
              child: FittedBox(
                fit: BoxFit.scaleDown,
                alignment: Alignment.centerLeft,
                child: Text(
                  value,
                  maxLines: 1,
                  style: telaMetricValueStyle(context)
                      .copyWith(fontSize: 26, color: colors.onSurface),
                ),
              ),
            ),
          ),
          const SizedBox(height: 10),
          Expanded(
            child: TelaInsetBlock(
              radius: 16,
              padding: const EdgeInsets.fromLTRB(10, 10, 10, 6),
              child: hasChart
                  ? TelaTelemetryChart(
                      values: samples,
                      minScale: minScale,
                      color: color,
                    )
                  : Center(
                      child: Text(
                        message,
                        textAlign: TextAlign.center,
                        style: telaMetricLabelStyle(context)
                            .copyWith(color: colors.onSurfaceVariant),
                      ),
                    ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Hardware readings: GPU temperature and host memory (power removed).
class HardwareStatusCard extends StatelessWidget {
  const HardwareStatusCard({
    super.key,
    required this.gpu,
    required this.memory,
  });

  final GpuTelemetry? gpu;
  final SystemMemoryTelemetry? memory;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final temperature = gpu == null || gpu!.temperatureC == null
        ? '—'
        : '${gpu!.temperatureC!.round()}°C';
    final systemMemory = memory == null
        ? '—'
        : '${_gib(memory!.usedBytes)} / ${_gib(memory!.totalBytes)}';
    return TelaCard(
      inert: true,
      padding: _metricCardPadding,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SizedBox(
            height: 20,
            child: TelaCardHeader(icon: TelaGlyphs.monitor, title: tr('硬件状态')),
          ),
          const SizedBox(height: 10),
          Expanded(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Expanded(
                  child: _TelemetryBlock(
                    label: tr('温度'),
                    value: temperature,
                    valueColor: colors.onSurface,
                    accent: colors.primary,
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: _TelemetryBlock(
                    label: tr('内存'),
                    value: systemMemory,
                    valueColor: colors.onSurface,
                    accent: colors.primary,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 10),
          SizedBox(
            height: 18,
            child: Align(
              alignment: Alignment.centerLeft,
              child: Text(
                gpu == null ? tr('GPU 信息不可用') : gpu!.name,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: telaMetricLabelStyle(context)
                    .copyWith(color: colors.onSurfaceVariant),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Live engine queue counts and history chart.
class EngineQueueCard extends StatelessWidget {
  const EngineQueueCard({
    super.key,
    required this.engineReady,
    required this.health,
    required this.metrics,
    required this.samples,
    required this.revision,
    this.liveError,
  });

  final bool engineReady;
  final TelaHealth? health;
  final TelaMetrics? metrics;
  final List<double> samples;
  final int revision;
  final String? liveError;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final serviceAvailable = liveError == null;
    final hasTelaMetrics =
        engineReady && serviceAvailable && (health != null || metrics != null);
    final active = hasTelaMetrics
        ? health?.jobsInProgress ?? metrics?.jobsActive?.round()
        : null;
    final queued = hasTelaMetrics
        ? health?.jobsQueued ?? metrics?.jobsQueued?.round()
        : null;
    final stateText = !serviceAvailable
        ? tr('服务连接异常')
        : !engineReady
        ? tr('引擎未运行')
        : !hasTelaMetrics
        ? tr('指标不可用')
        : null;
    final resident = health == null
        ? '—'
        : health!.vramLoaded
        ? tr('已加载')
        : tr('按需加载');
    final hasChart = hasTelaMetrics && samples.length >= 2;

    final blocks = Row(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Expanded(
          child: _TelemetryBlock(
            label: tr('进行中'),
            value: active == null ? '—' : '$active',
            valueColor: colors.onSurface,
            accent: colors.primary,
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: _TelemetryBlock(
            label: tr('等待'),
            value: queued == null ? '—' : '$queued',
            valueColor: colors.onSurface,
            accent: colors.warning,
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: _TelemetryBlock(
            label: tr('模型'),
            value: resident,
            valueColor: colors.onSurface,
            accent: (health?.vramLoaded ?? false)
                ? colors.success
                : colors.onSurfaceVariant.withValues(
                    alpha: health == null ? 0.45 : 1.0,
                  ),
          ),
        ),
      ],
    );

    return TelaCard(
      key: const Key('engine-queue-card'),
      inert: true,
      padding: _metricCardPadding,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SizedBox(
            height: 20,
            child: TelaCardHeader(icon: TelaGlyphs.tasks, title: tr('引擎队列')),
          ),
          const SizedBox(height: 10),
          if (hasChart)
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  SizedBox(height: 62, child: blocks),
                  const SizedBox(height: 8),
                  Expanded(
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 4),
                      child: TelaTelemetryChart(
                        values: samples,
                        minScale: 4,
                        color: colors.primary,
                      ),
                    ),
                  ),
                ],
              ),
            )
          else
            Expanded(child: blocks),
          const SizedBox(height: 10),
          SizedBox(
            height: 18,
            child: Align(
              alignment: Alignment.centerLeft,
              child: Text(
                stateText ?? tr('队列任务实时趋势'),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: telaMetricLabelStyle(context)
                    .copyWith(color: colors.onSurfaceVariant),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _TelemetryBlock extends StatelessWidget {
  const _TelemetryBlock({
    required this.label,
    required this.value,
    required this.valueColor,
    this.accent,
  });

  final String label;
  final String value;
  final Color valueColor;
  final Color? accent;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return TelaInsetBlock(
      radius: 14,
      padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 6),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              if (accent != null) ...[
                Container(
                  width: 6,
                  height: 6,
                  decoration: BoxDecoration(
                    color: accent,
                    shape: BoxShape.circle,
                  ),
                ),
                const SizedBox(width: 6),
              ],
              Expanded(
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: telaMetricLabelStyle(context)
                      .copyWith(fontSize: 12, color: colors.onSurfaceVariant),
                ),
              ),
            ],
          ),
          const SizedBox(height: 4),
          SizedBox(
            height: 26,
            child: FittedBox(
              fit: BoxFit.scaleDown,
              alignment: Alignment.centerLeft,
              child: Text(
                value,
                maxLines: 1,
                style: telaMetricValueStyle(context)
                    .copyWith(fontSize: 22, color: valueColor),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

String _gib(double bytes) {
  return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(1)}G';
}
