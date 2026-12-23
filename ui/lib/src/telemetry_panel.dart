import 'package:flutter/widgets.dart';
import 'package:prism_ui/icons/icons.dart';
import 'package:prism_ui/prism_ui.dart';

import 'core_api.dart';
import 'gpu_telemetry.dart';
import 'tela_glyphs.dart';
import 'tela_typography.dart';

import 'tela_localizations.dart';

const _telemetryCapacity = 60;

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

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final hasChart = available && samples.length >= 2;
    final message = available ? tr('正在采样…') : unavailableMessage;

    return Card(
      inert: true,
      padding: const EdgeInsets.fromLTRB(20, 16, 20, 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              GlyphIcon(icon, size: 20, color: colors.primary),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: telaCardTitleStyle(context)
                      .copyWith(color: colors.onSurface),
                ),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Text(
            value,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: telaMetricValueStyle(context)
                .copyWith(color: colors.onSurface),
          ),
          const SizedBox(height: 4),
          Expanded(
            child: hasChart
                ? LineChart.monotone(
                    values: samples,
                    revision: revision,
                    capacity: samples.length
                        .clamp(2, _telemetryCapacity)
                        .toInt(),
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
        ],
      ),
    );
  }
}

/// Hardware readings: GPU temperature, GPU power and host memory.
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
    final power = gpu == null || gpu!.powerWatts == null
        ? '—'
        : '${gpu!.powerWatts!.toStringAsFixed(1)} W';
    final systemMemory = memory == null
        ? '—'
        : '${_gib(memory!.usedBytes)} / ${_gib(memory!.totalBytes)}';
    return Card(
      inert: true,
      padding: const EdgeInsets.fromLTRB(20, 16, 20, 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              GlyphIcon(TelaGlyphs.monitor, size: 20, color: colors.primary),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  tr('硬件状态'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: telaCardTitleStyle(context)
                      .copyWith(color: colors.onSurface),
                ),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Row(
            children: [
              Expanded(
                child: _TelemetryReading(label: tr('温度'), value: temperature),
              ),
              Expanded(
                child: _TelemetryReading(label: tr('功耗'), value: power),
              ),
              Expanded(
                child: _TelemetryReading(label: tr('内存'), value: systemMemory),
              ),
            ],
          ),
          const Spacer(),
          Text(
            gpu == null ? tr('GPU 信息不可用') : gpu!.name,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            textAlign: TextAlign.center,
            style: telaMetricLabelStyle(context)
                .copyWith(color: colors.onSurfaceVariant),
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

    return Card(
      key: const Key('engine-queue-card'),
      inert: true,
      padding: const EdgeInsets.fromLTRB(20, 16, 20, 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              GlyphIcon(TelaGlyphs.tasks, size: 20, color: colors.primary),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  tr('引擎队列'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: telaCardTitleStyle(context)
                      .copyWith(color: colors.onSurface),
                ),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Row(
            children: [
              Expanded(
                child: _TelemetryReading(
                  label: tr('进行中'),
                  value: active == null ? '—' : '$active',
                ),
              ),
              Expanded(
                child: _TelemetryReading(
                  label: tr('等待'),
                  value: queued == null ? '—' : '$queued',
                ),
              ),
              Expanded(
                child: _TelemetryReading(label: tr('模型'), value: resident),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Expanded(
            child: hasChart
                ? LineChart.monotone(
                    values: samples,
                    revision: revision,
                    capacity: samples.length
                        .clamp(2, _telemetryCapacity)
                        .toInt(),
                    minScale: 4,
                    color: colors.secondary,
                  )
                : Align(
                    alignment: Alignment.bottomCenter,
                    child: Text(
                      stateText ?? tr('正在采样…'),
                      textAlign: TextAlign.center,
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

class _TelemetryReading extends StatelessWidget {
  const _TelemetryReading({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return Column(
      mainAxisAlignment: MainAxisAlignment.center,
      crossAxisAlignment: CrossAxisAlignment.center,
      children: [
        Text(
          label,
          style: telaMetricLabelStyle(context)
              .copyWith(color: colors.onSurfaceVariant),
        ),
        const SizedBox(height: 2),
        FittedBox(
          fit: BoxFit.scaleDown,
          alignment: Alignment.center,
          child: Text(
            value,
            style: telaMetricValueStyle(context)
                .copyWith(color: colors.onSurface),
          ),
        ),
      ],
    );
  }
}

String _gib(double bytes) {
  return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(1)}G';
}
