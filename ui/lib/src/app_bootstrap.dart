import 'dart:async';
import 'dart:io';

import 'package:flutter/widgets.dart';

import 'app_runtime.dart';
import 'app_shell.dart';
import 'core_connection.dart';
import 'core_launch.dart';
import 'core_setup_screen.dart';
import 'desktop_integration.dart';

import 'tela_localizations.dart';

/// App-owned lifecycle root. On first run it shows the setup wizard and only
/// mounts the main shell after the generated config can launch Core.
class TelaCoreRoot extends StatefulWidget {
  const TelaCoreRoot({super.key});

  @override
  State<TelaCoreRoot> createState() => _TelaCoreRootState();
}

class _TelaCoreRootState extends State<TelaCoreRoot> {
  late final CoreConnection _connection;
  AppRuntime? _runtime;
  CoreLaunchSpec? _launchSpec;

  @override
  void initState() {
    super.initState();
    _connection = CoreConnection.load();
    if (File(_connection.configPath).existsSync() ||
        _connection.source == 'environment') {
      _runtime = AppRuntime.create(connection: _connection);
    } else {
      _launchSpec = CoreLaunchSpec.discover(configPath: _connection.configPath);
    }
    DesktopIntegration.instance.onQuitRequested = _handleDesktopQuit;
    unawaited(DesktopIntegration.instance.initialize());
  }

  @override
  void dispose() {
    if (DesktopIntegration.instance.onQuitRequested == _handleDesktopQuit) {
      DesktopIntegration.instance.onQuitRequested = null;
    }
    super.dispose();
  }

  Future<void> _handleDesktopQuit() async {
    final runtime = _runtime;
    if (runtime != null) {
      try {
        await runtime.stop();
      } catch (_) {
        // Force-quit fallback below still exits the process cleanly.
      }
    }
    await DesktopIntegration.instance.confirmQuit();
  }

  Future<String?> _finishSetup() async {
    final connection = CoreConnection.load(configPath: _connection.configPath);
    final runtime = AppRuntime.create(connection: connection);
    await runtime.start();
    if (!mounted) {
      await runtime.stop();
      runtime.dispose();
      return null;
    }
    if (runtime.controller.status == null) {
      final error = runtime.controller.error ?? tr('无法启动 Tela Core');
      await runtime.stop();
      runtime.dispose();
      return error;
    }
    setState(() => _runtime = runtime);
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final runtime = _runtime;
    if (runtime != null) return TelaCoreApp(runtime: runtime);
    final launchSpec = _launchSpec;
    if (launchSpec == null) {
      return CoreSetupUnavailableApp(configPath: _connection.configPath);
    }
    return CoreSetupApp(
      configPath: _connection.configPath,
      launchSpec: launchSpec,
      onConfigured: _finishSetup,
    );
  }
}
