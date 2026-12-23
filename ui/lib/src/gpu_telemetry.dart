import 'dart:io';

import 'package:flutter/services.dart';

/// A single NVML sample for the GPU Tela is expected to use.
class GpuTelemetry {
  const GpuTelemetry({
    required this.name,
    required this.index,
    required this.utilizationPercent,
    required this.memoryUsedBytes,
    required this.memoryTotalBytes,
    this.temperatureC,
    this.powerWatts,
  });

  final String name;
  final int index;
  final double utilizationPercent;
  final double memoryUsedBytes;
  final double memoryTotalBytes;
  final double? temperatureC;
  final double? powerWatts;

  double get memoryUsedPercent {
    if (memoryTotalBytes <= 0) return 0;
    return (memoryUsedBytes / memoryTotalBytes * 100).clamp(0, 100);
  }

  static GpuTelemetry? fromJson(Object? value) {
    if (value is! Map) return null;
    final name = value['name'];
    final utilization = value['utilizationPercent'];
    final used = value['memoryUsedBytes'];
    final total = value['memoryTotalBytes'];
    if (name is! String ||
        utilization is! num ||
        used is! num ||
        total is! num) {
      return null;
    }
    final index = value['index'];
    final temperature = value['temperatureC'];
    final power = value['powerWatts'];
    return GpuTelemetry(
      name: name,
      index: index is num ? index.toInt() : 0,
      utilizationPercent: utilization.toDouble(),
      memoryUsedBytes: used.toDouble(),
      memoryTotalBytes: total.toDouble(),
      temperatureC: temperature is num ? temperature.toDouble() : null,
      powerWatts: power is num ? power.toDouble() : null,
    );
  }
}

/// System RAM usage reported by Windows, shown alongside the GPU readings.
class SystemMemoryTelemetry {
  const SystemMemoryTelemetry({
    required this.usedBytes,
    required this.totalBytes,
  });

  final double usedBytes;
  final double totalBytes;

  double get usedPercent {
    if (totalBytes <= 0) return 0;
    return (usedBytes / totalBytes * 100).clamp(0, 100);
  }

  static SystemMemoryTelemetry? fromJson(Object? value) {
    if (value is! Map) return null;
    final used = value['usedBytes'];
    final total = value['totalBytes'];
    if (used is! num || total is! num) return null;
    return SystemMemoryTelemetry(
      usedBytes: used.toDouble(),
      totalBytes: total.toDouble(),
    );
  }
}

/// Native NVML sampler. Returns null when NVML is unavailable.
abstract final class TelaGpuTelemetry {
  static const _channel = MethodChannel('tela_core/gpu');

  static Future<GpuTelemetry?> sample() async {
    if (!Platform.isWindows) return null;
    try {
      final value = await _channel.invokeMethod<Object?>('sample');
      return GpuTelemetry.fromJson(value);
    } on MissingPluginException {
      return null;
    } on PlatformException {
      return null;
    }
  }

  static Future<SystemMemoryTelemetry?> sampleSystemMemory() async {
    if (!Platform.isWindows) return null;
    try {
      final value = await _channel.invokeMethod<Object?>('systemMemory');
      return SystemMemoryTelemetry.fromJson(value);
    } on MissingPluginException {
      return null;
    } on PlatformException {
      return null;
    }
  }
}
