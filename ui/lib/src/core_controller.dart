import 'package:flutter/foundation.dart';

import 'core_api.dart';

import 'tela_localizations.dart';

class CoreController extends ChangeNotifier {
  CoreController({
    required this.api,
    this.configPath = '',
    this.connectionSource = '',
  });

  final CoreApiClient api;
  final String configPath;
  final String connectionSource;

  CoreStatus? status;
  CoreProfilesState? profiles;
  List<CoreCapability> capabilities = const [];
  CoreModelAssets? modelAssets;
  CoreConfigView? config;
  CoreFeatures features = const CoreFeatures();
  List<CoreTask> tasks = const [];
  List<String> engineLogs = const [];
  TelaHealth? telaHealth;
  TelaMetrics? telaMetrics;
  bool loading = false;
  bool actionInProgress = false;
  String? engineTransition;
  String? error;
  String? liveError;
  DateTime? lastRefreshedAt;
  DateTime? liveUpdatedAt;
  bool _disposed = false;
  bool _liveRefreshing = false;

  Future<void> refresh() async {
    if (loading) return;
    loading = true;
    error = null;
    _notify();
    try {
      await _loadAll();
    } on CoreApiException catch (failure) {
      error = failure.message;
    } catch (failure) {
      error = failure.toString();
    } finally {
      loading = false;
      lastRefreshedAt = DateTime.now();
      _notify();
    }
  }

  Future<void> _loadAll() async {
    final results = await Future.wait<Object>([
      api.fetchStatus(),
      api.fetchProfiles(),
      api.fetchCapabilities(),
      api.fetchConfig(),
      api.fetchTasks(),
      api.fetchEngineLogs(),
      api.fetchModelAssets(),
      api.fetchFeatures(),
    ]);
    status = results[0] as CoreStatus;
    profiles = results[1] as CoreProfilesState;
    capabilities = results[2] as List<CoreCapability>;
    config = results[3] as CoreConfigView;
    tasks = results[4] as List<CoreTask>;
    engineLogs = results[5] as List<String>;
    modelAssets = results[6] as CoreModelAssets;
    features = results[7] as CoreFeatures;
    if (_engineTelemetryExpected(status!.engine)) {
      telaHealth = await _optional(api.fetchTelaHealth());
      telaMetrics = telaHealth != null
          ? await _optional(api.fetchTelaMetrics())
          : null;
    } else {
      telaHealth = null;
      telaMetrics = null;
    }
  }

  static bool _engineTelemetryExpected(CoreEngineStatus engine) {
    if (engine.status == 'ready') return true;
    return engine.mode == 'external' && engine.status == 'external';
  }

  Future<CoreModelAssets?> refreshModelAssets() async {
    try {
      modelAssets = await api.fetchModelAssets();
    } catch (_) {
      // The profile editor still works with file pickers when scanning is unavailable.
    }
    _notify();
    return modelAssets;
  }

  /// Lightweight refresh used by the dashboard while it is visible. It updates
  /// the engine/task state and pulls Tela health + Prometheus metrics once the
  /// engine is ready, without making the rest of the shell show a spinner.
  Future<void> refreshLive() async {
    if (loading || actionInProgress || _liveRefreshing || _disposed) return;
    _liveRefreshing = true;
    try {
      final results = await Future.wait<Object?>([
        api.fetchStatus(),
        api.fetchTasks(),
      ]);
      final nextStatus = results[0] as CoreStatus;
      final nextTasks = results[1] as List<CoreTask>;
      TelaHealth? health;
      TelaMetrics? metrics;
      if (_engineTelemetryExpected(nextStatus.engine)) {
        final telemetry = await Future.wait<Object?>([
          _optional(api.fetchTelaHealth()),
          _optional(api.fetchTelaMetrics()),
        ]);
        health = telemetry[0] as TelaHealth?;
        metrics = telemetry[1] as TelaMetrics?;
      }
      if (_disposed) return;
      status = nextStatus;
      tasks = nextTasks;
      telaHealth = health;
      telaMetrics = metrics;
      liveError = null;
      liveUpdatedAt = DateTime.now();
    } on CoreApiException catch (failure) {
      liveError = failure.message;
    } catch (failure) {
      liveError = failure.toString();
    } finally {
      _liveRefreshing = false;
      _notify();
    }
  }

  Future<T?> _optional<T>(Future<T> future) async {
    try {
      return await future;
    } catch (_) {
      return null;
    }
  }

  Future<bool> startEngine() => _engineAction('starting', api.startEngine);

  Future<bool> stopEngine() => _engineAction('stopping', api.stopEngine);

  Future<bool> freeEngine() => _action(api.freeEngine);

  Future<bool> setEngineResources({
    required String vramBudget,
    required int gpuLimit,
  }) {
    return _action(
      () =>
          api.updateEngineResources(vramBudget: vramBudget, gpuLimit: gpuLimit),
    );
  }

  Future<bool> _engineAction(
    String transition,
    Future<void> Function() action,
  ) async {
    if (actionInProgress) return false;
    engineTransition = transition;
    _notify();
    try {
      return await _action(action);
    } finally {
      engineTransition = null;
      _notify();
    }
  }

  Future<bool> setDefaultProfile(String capability, String? profileId) {
    final next = <String, String?>{
      for (final entry
          in (profiles?.defaults ?? const <String, String>{}).entries)
        entry.key: entry.value,
    };
    next[capability] = profileId;
    return _action(() => api.setDefaults(next));
  }

  Future<bool> createProfile({
    String? id,
    required String name,
    required String description,
    required List<String> uses,
    required List<String> startupArgs,
    required List<CoreLoraEntry> loras,
  }) {
    return _action(() async {
      await api.createProfile(
        id: id,
        name: name,
        description: description,
        uses: uses,
        startupArgs: startupArgs,
        loras: loras,
      );
    });
  }

  Future<bool> updateProfile(
    String id, {
    required String name,
    required String description,
    required List<String> uses,
    required List<String> startupArgs,
    required List<CoreLoraEntry> loras,
  }) {
    return _action(() async {
      await api.updateProfile(
        id,
        name: name,
        description: description,
        uses: uses,
        startupArgs: startupArgs,
        loras: loras,
      );
    });
  }

  Future<bool> deleteProfile(String id) {
    return _action(() async {
      await api.deleteProfile(id);
    });
  }

  Future<bool> setProfileLoras(String id, List<CoreLoraEntry> loras) {
    return _action(() async {
      await api.setProfileLoras(id, loras);
    });
  }

  Future<bool> saveConfig(Map<String, dynamic> patch) {
    return _action(() => api.updateConfig(patch));
  }

  Future<bool> setFeatures(CoreFeatures features) {
    return _action(() => api.updateFeatures(features));
  }

  Future<bool> cancelTask(String id) {
    return _action(() => api.cancelTask(id));
  }

  Future<bool> _action(Future<void> Function() action) async {
    if (actionInProgress) return false;
    actionInProgress = true;
    error = null;
    _notify();
    try {
      await action();
      await _loadAll();
      return true;
    } on CoreApiException catch (failure) {
      error = failure.message;
      return false;
    } catch (failure) {
      error = failure.toString();
      return false;
    } finally {
      actionInProgress = false;
      lastRefreshedAt = DateTime.now();
      _notify();
    }
  }

  String profileName(String? id) {
    if (id == null) return tr('未设置');
    for (final profile in profiles?.profiles ?? const <CoreProfile>[]) {
      if (profile.id == id) return profile.name;
    }
    return id;
  }

  String capabilityName(String id) {
    for (final item in capabilities) {
      if (item.id == id) return item.label;
    }
    return id;
  }

  void reportError(String message) {
    error = message;
    _notify();
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
