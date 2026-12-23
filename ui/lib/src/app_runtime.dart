import 'core_api.dart';
import 'core_connection.dart';
import 'core_controller.dart';
import 'core_launch.dart';
import 'core_process.dart';

class AppRuntime {
  AppRuntime._({
    required this.connection,
    required this.api,
    required this.controller,
    required this.launchSpec,
    required this.process,
  });

  final CoreConnection connection;
  final CoreApiClient api;
  final CoreController controller;
  final CoreLaunchSpec? launchSpec;
  final CoreProcessManager? process;
  bool _started = false;
  bool _stopped = false;
  bool _ownsCore = false;

  bool get ownsCore => _ownsCore;
  bool get canRestart => _ownsCore && process != null;

  factory AppRuntime.create({
    CoreConnection? connection,
    CoreLaunchSpec? launchSpec,
  }) {
    final resolvedConnection = connection ?? CoreConnection.load();
    final api = CoreApiClient(
      baseUrl: resolvedConnection.baseUrl,
      token: resolvedConnection.token,
    );
    final controller = CoreController(
      api: api,
      configPath: resolvedConnection.configPath,
      connectionSource: resolvedConnection.source,
    );
    final resolvedLaunchSpec =
        launchSpec ??
        (resolvedConnection.source == 'environment'
            ? null
            : CoreLaunchSpec.discover(
                configPath: resolvedConnection.configPath,
              ));
    final process = resolvedLaunchSpec == null
        ? null
        : CoreProcessManager(api: api, spec: resolvedLaunchSpec);
    return AppRuntime._(
      connection: resolvedConnection,
      api: api,
      controller: controller,
      launchSpec: resolvedLaunchSpec,
      process: process,
    );
  }

  Future<void> start() async {
    if (_started) return;
    _started = true;
    try {
      final manager = process;
      if (manager != null) {
        var alreadyRunning = false;
        try {
          await api.fetchStatus();
          alreadyRunning = true;
        } catch (_) {
          // Start Core when the configured endpoint is not already serving.
        }
        if (!alreadyRunning) {
          // Mark ownership before awaiting startup so a window close during
          // startup still stops the process we are launching.
          _ownsCore = true;
          await manager.start();
        }
      }
      await controller.refresh();
    } catch (error) {
      controller.reportError(error.toString());
    }
  }

  Future<void> stop() async {
    if (_stopped) return;
    _stopped = true;
    if (_ownsCore) {
      await process?.stop();
    }
  }

  Future<void> restart() async {
    if (!canRestart) return;
    await stop();
    _stopped = false;
    _started = false;
    _ownsCore = false;
    await start();
  }

  void dispose() {
    controller.dispose();
  }
}
