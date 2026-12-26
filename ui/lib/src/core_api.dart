import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import 'tela_localizations.dart';

class CoreApiException implements Exception {
  CoreApiException({
    required this.code,
    required this.message,
    this.statusCode,
  });

  final String code;
  final String message;
  final int? statusCode;

  @override
  String toString() =>
      statusCode == null ? '$code: $message' : '$code ($statusCode): $message';
}

class CoreApiClient {
  CoreApiClient({
    required String baseUrl,
    required this.token,
    http.Client? client,
  }) : _baseUrl = baseUrl.replaceFirst(RegExp(r'/+$'), ''),
       _client = client ?? http.Client();

  final String _baseUrl;
  final String token;
  final http.Client _client;
  static const _timeout = Duration(seconds: 15);

  String get baseUrl => _baseUrl;

  Uri _uri(String path) => Uri.parse('$_baseUrl$path');

  Future<Map<String, dynamic>> _request(
    String method,
    String path, {
    Object? body,
  }) async {
    final headers = <String, String>{
      'Accept': 'application/json',
      if (token.isNotEmpty) 'Authorization': 'Bearer $token',
      if (body != null) 'Content-Type': 'application/json',
    };
    final encoded = body == null ? null : jsonEncode(body);
    http.Response response;
    try {
      final pending = switch (method) {
        'GET' => _client.get(_uri(path), headers: headers),
        'POST' => _client.post(_uri(path), headers: headers, body: encoded),
        'PUT' => _client.put(_uri(path), headers: headers, body: encoded),
        'DELETE' => _client.delete(_uri(path), headers: headers),
        _ => throw StateError('Unsupported method $method'),
      };
      response = await pending.timeout(_timeout);
    } on CoreApiException {
      rethrow;
    } catch (error) {
      throw CoreApiException(
        code: 'network_error',
        message: tr('无法连接 Tela Core：{error}', {'error': error}),
      );
    }

    final text = utf8.decode(response.bodyBytes);
    dynamic decoded;
    if (text.isNotEmpty) {
      try {
        decoded = jsonDecode(text);
      } catch (_) {
        throw CoreApiException(
          code: 'invalid_response',
          message: tr('Tela Core 返回了无法解析的响应'),
          statusCode: response.statusCode,
        );
      }
    }
    final payload = _jsonMap(decoded);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      final error = _jsonMap(payload['error']);
      throw CoreApiException(
        code: _string(error['code']) ?? 'http_error',
        message: _string(error['message']) ?? 'HTTP ${response.statusCode}',
        statusCode: response.statusCode,
      );
    }
    if (decoded is! Map) {
      throw CoreApiException(
        code: 'invalid_response',
        message: tr('Tela Core 返回的响应格式不正确'),
        statusCode: response.statusCode,
      );
    }
    return payload;
  }

  Future<String> _requestText(String path) async {
    final headers = <String, String>{
      'Accept': 'text/plain',
      if (token.isNotEmpty) 'Authorization': 'Bearer $token',
    };
    http.Response response;
    try {
      response = await _client
          .get(_uri(path), headers: headers)
          .timeout(_timeout);
    } catch (error) {
      throw CoreApiException(
        code: 'network_error',
        message: tr('无法连接 Tela Core：{error}', {'error': error}),
      );
    }

    final text = utf8.decode(response.bodyBytes);
    if (response.statusCode >= 200 && response.statusCode < 300) {
      return text;
    }
    try {
      final payload = _jsonMap(jsonDecode(text));
      final error = _jsonMap(payload['error']);
      throw CoreApiException(
        code: _string(error['code']) ?? 'http_error',
        message: _string(error['message']) ?? 'HTTP ${response.statusCode}',
        statusCode: response.statusCode,
      );
    } on FormatException {
      throw CoreApiException(
        code: 'http_error',
        message: 'HTTP ${response.statusCode}',
        statusCode: response.statusCode,
      );
    }
  }

  Future<CoreStatus> fetchStatus() async {
    return CoreStatus.fromJson(await _request('GET', '/v1/core/status'));
  }

  /// Public Tela health proxy. Only valid while the engine is reachable.
  Future<TelaHealth> fetchTelaHealth() async {
    return TelaHealth.fromJson(await _request('GET', '/health'));
  }

  /// Public Tela Prometheus text. Only valid while the engine is reachable.
  Future<TelaMetrics> fetchTelaMetrics() async {
    return TelaMetrics.parse(await _requestText('/metrics'));
  }

  Future<CoreProfilesState> fetchProfiles() async {
    return CoreProfilesState.fromJson(
      await _request('GET', '/v1/core/profiles'),
    );
  }

  Future<List<CoreCapability>> fetchCapabilities() async {
    final payload = await _request('GET', '/v1/core/capabilities');
    return _jsonList(payload['capabilities'])
        .map((item) => CoreCapability.fromJson(_jsonMap(item)))
        .toList(growable: false);
  }

  Future<CoreModelAssets> fetchModelAssets() async {
    return CoreModelAssets.fromJson(
      await _request('GET', '/v1/core/model-assets'),
    );
  }

  Future<CoreConfigView> fetchConfig() async {
    return CoreConfigView.fromJson(await _request('GET', '/v1/core/config'));
  }

  Future<CoreFeatures> fetchFeatures() async {
    final payload = await _request('GET', '/v1/core/features');
    return CoreFeatures.fromJson(_jsonMap(payload['features']));
  }

  Future<CoreFeatures> updateFeatures(CoreFeatures features) async {
    final payload = await _request(
      'PUT',
      '/v1/core/features',
      body: {'features': features.toJson()},
    );
    return CoreFeatures.fromJson(_jsonMap(payload['features']));
  }

  Future<List<CoreTask>> fetchTasks() async {
    final payload = await _request('GET', '/v1/tasks');
    return _jsonList(payload['tasks'])
        .map((item) => CoreTask.fromJson(_jsonMap(item)))
        .toList(growable: false);
  }

  Future<List<CoreActivityItem>> listActivity({
    int limit = 200,
    String? status,
    String? use,
  }) async {
    final params = <String>[
      'limit=$limit',
      if (status != null && status.isNotEmpty)
        'status=${Uri.encodeQueryComponent(status)}',
      if (use != null && use.isNotEmpty) 'use=${Uri.encodeQueryComponent(use)}',
    ];
    final payload = await _request(
      'GET',
      '/v1/core/activity?${params.join('&')}',
    );
    return _jsonList(payload['items'])
        .map((item) => CoreActivityItem.fromJson(_jsonMap(item)))
        .toList(growable: false);
  }

  Future<void> cancelTask(String id) async {
    await _request(
      'POST',
      '/v1/tasks/${Uri.encodeComponent(id)}/cancel',
      body: const {},
    );
  }

  Future<List<String>> fetchEngineLogs() async {
    final payload = await _request('GET', '/v1/core/engine/logs');
    return _jsonList(payload['logs'])
        .whereType<String>()
        .toList(growable: false);
  }

  Future<void> startEngine({String? profileId}) async {
    final payload = <String, dynamic>{};
    if (profileId != null) payload['profileId'] = profileId;
    await _request('POST', '/v1/core/engine/start', body: payload);
  }

  Future<void> stopEngine() async {
    await _request('POST', '/v1/core/engine/stop', body: const {});
  }

  Future<void> freeEngine() async {
    await _request('POST', '/v1/core/engine/free', body: const {});
  }

  Future<void> updateEngineResources({
    required String vramBudget,
    required int gpuLimit,
  }) async {
    await _request(
      'PUT',
      '/v1/core/resources',
      body: {'vramBudget': vramBudget, 'gpuLimit': gpuLimit},
    );
  }

  Future<void> setDefaults(Map<String, String?> defaults) async {
    await _request('PUT', '/v1/core/defaults', body: {'defaults': defaults});
  }

  Future<CoreProfile> createProfile({
    String? id,
    String? name,
    String? description,
    required List<String> uses,
    List<String> startupArgs = const [],
    List<CoreLoraEntry> loras = const [],
  }) async {
    final body = <String, dynamic>{
      'startupArgs': startupArgs,
      'uses': uses,
      'loras': loras.map((entry) => entry.toJson()).toList(),
    };
    if (id != null && id.trim().isNotEmpty) body['id'] = id.trim();
    if (name != null) body['name'] = name;
    if (description != null) body['description'] = description;
    final payload = await _request('POST', '/v1/core/profiles', body: body);
    return CoreProfile.fromJson(_jsonMap(payload['profile']));
  }

  Future<CoreProfile> updateProfile(
    String id, {
    String? name,
    String? description,
    List<String>? uses,
    List<String>? startupArgs,
    List<CoreLoraEntry>? loras,
  }) async {
    final body = <String, dynamic>{};
    if (name != null) body['name'] = name;
    if (description != null) body['description'] = description;
    if (uses != null) body['uses'] = uses;
    if (startupArgs != null) body['startupArgs'] = startupArgs;
    if (loras != null) {
      body['loras'] = loras.map((entry) => entry.toJson()).toList();
    }
    final payload = await _request(
      'PUT',
      '/v1/core/profiles/${Uri.encodeComponent(id)}',
      body: body,
    );
    return CoreProfile.fromJson(_jsonMap(payload['profile']));
  }

  Future<List<CoreLoraEntry>> setProfileLoras(
    String id,
    List<CoreLoraEntry> loras,
  ) async {
    final payload = await _request(
      'PUT',
      '/v1/core/profiles/${Uri.encodeComponent(id)}/loras',
      body: {'loras': loras.map((entry) => entry.toJson()).toList()},
    );
    return _jsonList(payload['loras'])
        .map((item) => CoreLoraEntry.fromJson(_jsonMap(item)))
        .toList(growable: false);
  }

  Future<void> deleteProfile(String id) async {
    await _request('DELETE', '/v1/core/profiles/${Uri.encodeComponent(id)}');
  }

  Future<void> updateConfig(Map<String, dynamic> patch) async {
    await _request('PUT', '/v1/core/config', body: patch);
  }

  Future<void> shutdown() async {
    await _request('POST', '/v1/core/shutdown', body: const {});
  }
}

class CoreStatus {
  CoreStatus({
    required this.service,
    required this.version,
    required this.engine,
    required this.cachedModels,
    required this.profileCount,
    required this.defaults,
  });

  final String service;
  final String version;
  final CoreEngineStatus engine;
  final int cachedModels;
  final int profileCount;
  final Map<String, String> defaults;

  factory CoreStatus.fromJson(Map<String, dynamic> json) {
    final models = _jsonMap(json['models']);
    final profiles = _jsonMap(json['profiles']);
    return CoreStatus(
      service: _string(json['service']) ?? 'tela-core',
      version: _string(json['version']) ?? '',
      engine: CoreEngineStatus.fromJson(_jsonMap(json['engine'])),
      cachedModels: _int(models['cached']) ?? 0,
      profileCount: _int(profiles['count']) ?? 0,
      defaults: _stringMap(profiles['defaults']),
    );
  }
}

class CoreEngineStatus {
  CoreEngineStatus({
    required this.mode,
    required this.status,
    required this.profile,
    required this.exe,
    required this.baseUrl,
    required this.args,
    required this.resources,
    required this.lastError,
    this.port,
    this.configuredPort,
    this.portFallback,
    this.portConflict,
    this.bundledExe,
  });

  final String mode;
  final String status;
  final CoreActiveProfile? profile;
  final String? exe;
  final String? baseUrl;
  final List<String> args;
  final CoreEngineResources resources;
  final String? lastError;
  final int? port;
  final int? configuredPort;
  final Map<String, dynamic>? portFallback;
  final Map<String, dynamic>? portConflict;
  final String? bundledExe;

  factory CoreEngineStatus.fromJson(Map<String, dynamic> json) {
    final rawProfile = json['profile'];
    final rawFallback = json['portFallback'];
    final rawConflict = json['portConflict'];
    return CoreEngineStatus(
      mode: _string(json['mode']) ?? '',
      status: _string(json['status']) ?? '',
      profile: rawProfile is Map
          ? CoreActiveProfile.fromJson(_jsonMap(rawProfile))
          : null,
      exe: _string(json['exe']),
      baseUrl: _string(json['baseUrl']),
      args: _jsonList(json['args']).whereType<String>().toList(growable: false),
      resources: CoreEngineResources.fromJson(_jsonMap(json['resources'])),
      lastError: _string(json['lastError']),
      port: _int(json['port']),
      configuredPort: _int(json['configuredPort']),
      portFallback: rawFallback is Map
          ? Map<String, dynamic>.from(rawFallback)
          : null,
      portConflict: rawConflict is Map
          ? Map<String, dynamic>.from(rawConflict)
          : null,
      bundledExe: _string(json['bundledExe']),
    );
  }
}

class CoreEngineResources {
  const CoreEngineResources({required this.vramBudget, required this.gpuLimit});

  final String vramBudget;
  final int gpuLimit;

  factory CoreEngineResources.fromJson(Map<String, dynamic> json) {
    return CoreEngineResources(
      vramBudget: _string(json['vramBudget']) ?? 'auto',
      gpuLimit: _int(json['gpuLimit']) ?? 100,
    );
  }
}

class CoreActiveProfile {
  CoreActiveProfile({
    required this.id,
    required this.name,
    required this.inline,
  });

  final String? id;
  final String? name;
  final bool inline;

  factory CoreActiveProfile.fromJson(Map<String, dynamic> json) {
    return CoreActiveProfile(
      id: _string(json['id']),
      name: _string(json['name']),
      inline: json['inline'] == true,
    );
  }
}

class CoreCapability {
  CoreCapability({required this.id, required this.label, required this.kind});

  final String id;
  final String label;
  final String kind;

  factory CoreCapability.fromJson(Map<String, dynamic> json) {
    return CoreCapability(
      id: _string(json['id']) ?? '',
      label: _string(json['label']) ?? _string(json['id']) ?? '',
      kind: _string(json['kind']) ?? '',
    );
  }
}

class CoreModelAsset {
  CoreModelAsset({required this.name, required this.path});

  final String name;
  final String path;

  factory CoreModelAsset.fromJson(Map<String, dynamic> json) {
    final path = _string(json['path']) ?? '';
    return CoreModelAsset(name: _string(json['name']) ?? path, path: path);
  }
}

class CoreLoraEntry {
  CoreLoraEntry({required this.file, this.strength = '', this.mode = ''});

  final String file;
  final String strength;
  final String mode;

  factory CoreLoraEntry.fromJson(Map<String, dynamic> json) {
    return CoreLoraEntry(
      file: _string(json['file']) ?? '',
      strength: _string(json['strength']) ?? '',
      mode: _string(json['mode']) ?? '',
    );
  }

  Map<String, Object> toJson() {
    return {
      'file': file,
      if (strength.isNotEmpty) 'strength': strength,
      if (mode.isNotEmpty) 'mode': mode,
    };
  }
}

class CoreModelAssets {
  CoreModelAssets({
    required this.modelsDir,
    required this.models,
    required this.textEncoders,
    required this.loras,
    required this.vaes,
    required this.upscalers,
    required this.latentUpscalers,
  });

  final String modelsDir;
  final List<CoreModelAsset> models;
  final List<CoreModelAsset> textEncoders;
  final List<CoreModelAsset> loras;
  final List<CoreModelAsset> vaes;
  final List<CoreModelAsset> upscalers;
  final List<CoreModelAsset> latentUpscalers;

  factory CoreModelAssets.fromJson(Map<String, dynamic> json) {
    List<CoreModelAsset> assets(String key) {
      return _jsonList(json[key])
          .map((item) => CoreModelAsset.fromJson(_jsonMap(item)))
          .where((item) => item.path.isNotEmpty)
          .toList(growable: false);
    }

    return CoreModelAssets(
      modelsDir: _string(json['modelsDir']) ?? '',
      models: assets('models'),
      textEncoders: assets('textEncoders'),
      loras: assets('loras'),
      vaes: assets('vaes'),
      upscalers: assets('upscalers'),
      latentUpscalers: assets('latentUpscalers'),
    );
  }
}

class CoreFeatures {
  const CoreFeatures({
    this.imageGenerate = true,
    this.imageEdit = true,
    this.videoText = true,
    this.videoKeyframe = true,
    this.videoReference = true,
    this.videoRemake = true,
    this.videoRemix = true,
    this.videoUpscale = true,
    this.render = true,
  });

  final bool imageGenerate;
  final bool imageEdit;
  final bool videoText;
  final bool videoKeyframe;
  final bool videoReference;
  final bool videoRemake;
  final bool videoRemix;
  final bool videoUpscale;
  final bool render;

  factory CoreFeatures.fromJson(Map<String, dynamic> json) {
    bool read(String key) {
      final value = json[key];
      return value is bool ? value : true;
    }

    return CoreFeatures(
      imageGenerate: read('imageGenerate'),
      imageEdit: read('imageEdit'),
      videoText: read('videoText'),
      videoKeyframe: read('videoKeyframe'),
      videoReference: read('videoReference'),
      videoRemake: read('videoRemake'),
      videoRemix: read('videoRemix'),
      videoUpscale: read('videoUpscale'),
      render: read('render'),
    );
  }

  CoreFeatures copyWith({
    bool? imageGenerate,
    bool? imageEdit,
    bool? videoText,
    bool? videoKeyframe,
    bool? videoReference,
    bool? videoRemake,
    bool? videoRemix,
    bool? videoUpscale,
    bool? render,
  }) {
    return CoreFeatures(
      imageGenerate: imageGenerate ?? this.imageGenerate,
      imageEdit: imageEdit ?? this.imageEdit,
      videoText: videoText ?? this.videoText,
      videoKeyframe: videoKeyframe ?? this.videoKeyframe,
      videoReference: videoReference ?? this.videoReference,
      videoRemake: videoRemake ?? this.videoRemake,
      videoRemix: videoRemix ?? this.videoRemix,
      videoUpscale: videoUpscale ?? this.videoUpscale,
      render: render ?? this.render,
    );
  }

  Map<String, bool> toJson() {
    return {
      'imageGenerate': imageGenerate,
      'imageEdit': imageEdit,
      'videoText': videoText,
      'videoKeyframe': videoKeyframe,
      'videoReference': videoReference,
      'videoRemake': videoRemake,
      'videoRemix': videoRemix,
      'videoUpscale': videoUpscale,
      'render': render,
    };
  }

  bool isEnabledForUse(String use) {
    return switch (use) {
      'image.generate' => imageGenerate,
      'image.edit' => imageEdit,
      'video.text' => videoText,
      'video.keyframe' => videoKeyframe,
      'video.reference' => videoReference,
      'video.remake' => videoRemake,
      'video.remix' => videoRemix,
      'video.upscale' => videoUpscale,
      'render' => render,
      _ => true,
    };
  }

  CoreFeatures withUseEnabled(String use, bool enabled) {
    return switch (use) {
      'image.generate' => copyWith(imageGenerate: enabled),
      'image.edit' => copyWith(imageEdit: enabled),
      'video.text' => copyWith(videoText: enabled),
      'video.keyframe' => copyWith(videoKeyframe: enabled),
      'video.reference' => copyWith(videoReference: enabled),
      'video.remake' => copyWith(videoRemake: enabled),
      'video.remix' => copyWith(videoRemix: enabled),
      'video.upscale' => copyWith(videoUpscale: enabled),
      'render' => copyWith(render: enabled),
      _ => this,
    };
  }
}

class CoreProfile {
  CoreProfile({
    required this.id,
    required this.name,
    required this.description,
    required this.uses,
    required this.startupArgs,
    this.loras = const [],
  });

  final String id;
  final String name;
  final String description;
  final List<String> uses;
  final List<String> startupArgs;
  final List<CoreLoraEntry> loras;

  factory CoreProfile.fromJson(Map<String, dynamic> json) {
    return CoreProfile(
      id: _string(json['id']) ?? '',
      name: _string(json['name']) ?? _string(json['id']) ?? '',
      description: _string(json['description']) ?? '',
      uses: _jsonList(json['uses']).whereType<String>().toList(growable: false),
      startupArgs: _jsonList(json['startupArgs'])
          .whereType<String>()
          .toList(growable: false),
      loras: _jsonList(json['loras'])
          .map((item) => CoreLoraEntry.fromJson(_jsonMap(item)))
          .toList(growable: false),
    );
  }
}

class CoreProfilesState {
  CoreProfilesState({required this.profiles, required this.defaults});

  final List<CoreProfile> profiles;
  final Map<String, String> defaults;

  factory CoreProfilesState.fromJson(Map<String, dynamic> json) {
    return CoreProfilesState(
      profiles: _jsonList(json['profiles'])
          .map((item) => CoreProfile.fromJson(_jsonMap(item)))
          .toList(growable: false),
      defaults: _stringMap(json['defaults']),
    );
  }
}

class CoreConfigView {
  CoreConfigView({
    required this.config,
    required this.secrets,
    required this.configPath,
    required this.restartRequired,
  });

  final Map<String, dynamic> config;
  final Map<String, bool> secrets;
  final String? configPath;
  final bool restartRequired;

  factory CoreConfigView.fromJson(Map<String, dynamic> json) {
    final rawSecrets = _jsonMap(json['secrets']);
    return CoreConfigView(
      config: _jsonMap(json['config']),
      secrets: {
        for (final entry in rawSecrets.entries) entry.key: entry.value == true,
      },
      configPath: _string(json['configPath']),
      restartRequired: json['restartRequired'] == true,
    );
  }
}

class CoreTaskError {
  CoreTaskError({required this.code, required this.message});

  final String code;
  final String message;

  factory CoreTaskError.fromJson(Map<String, dynamic> json) {
    return CoreTaskError(
      code: _string(json['code']) ?? 'error',
      message: _string(json['message']) ?? '',
    );
  }
}

class CoreTask {
  CoreTask({
    required this.id,
    required this.command,
    required this.args,
    required this.profileId,
    required this.startupArgs,
    required this.status,
    required this.createdAt,
    required this.startedAt,
    required this.finishedAt,
    required this.exitCode,
    required this.signal,
    required this.stdout,
    required this.stderr,
    required this.error,
  });

  final String id;
  final String command;
  final List<String> args;
  final String? profileId;
  final List<String> startupArgs;
  final String status;
  final DateTime? createdAt;
  final DateTime? startedAt;
  final DateTime? finishedAt;
  final int? exitCode;
  final String? signal;
  final String stdout;
  final String stderr;
  final CoreTaskError? error;

  bool get isActive => status == 'queued' || status == 'running';

  factory CoreTask.fromJson(Map<String, dynamic> json) {
    final rawError = _jsonMap(json['error']);
    return CoreTask(
      id: _string(json['id']) ?? '',
      command: _string(json['command']) ?? '',
      args: _jsonList(json['args']).whereType<String>().toList(growable: false),
      profileId: _string(json['profileId']),
      startupArgs: _jsonList(json['startupArgs'])
          .whereType<String>()
          .toList(growable: false),
      status: _string(json['status']) ?? 'unknown',
      createdAt: _date(json['createdAt']),
      startedAt: _date(json['startedAt']),
      finishedAt: _date(json['finishedAt']),
      exitCode: _int(json['exitCode']),
      signal: _string(json['signal']),
      stdout: _string(json['stdout']) ?? '',
      stderr: _string(json['stderr']) ?? '',
      error: rawError.isEmpty ? null : CoreTaskError.fromJson(rawError),
    );
  }
}

/// Metadata-only ledger entry for Agent/HTTP generation calls routed through Core.
class CoreActivityItem {
  const CoreActivityItem({
    required this.id,
    required this.kind,
    required this.use,
    required this.method,
    required this.path,
    required this.client,
    required this.profileId,
    required this.profileName,
    required this.profileSource,
    required this.status,
    required this.jobId,
    required this.progress,
    required this.startedAt,
    required this.finishedAt,
    required this.durationMs,
    required this.file,
    required this.errorCode,
    required this.errorMessage,
  });

  final String id;
  final String kind;
  final String use;
  final String method;
  final String path;
  final String client;
  final String? profileId;
  final String? profileName;
  final String profileSource;
  final String status;
  final String? jobId;
  final double? progress;
  final DateTime? startedAt;
  final DateTime? finishedAt;
  final int? durationMs;
  final String? file;
  final String? errorCode;
  final String? errorMessage;

  bool get isActive => status == 'queued' || status == 'running';
  bool get isExplicitProfile => profileSource == 'explicit';

  factory CoreActivityItem.fromJson(Map<String, dynamic> json) {
    final error = _jsonMap(json['error']);
    return CoreActivityItem(
      id: _string(json['id']) ?? '',
      kind: _string(json['kind']) ?? '',
      use: _string(json['use']) ?? '',
      method: _string(json['method']) ?? '',
      path: _string(json['path']) ?? '',
      client: _string(json['client']) ?? '',
      profileId: _string(json['profileId']),
      profileName: _string(json['profileName']),
      profileSource: _string(json['profileSource']) ?? 'default',
      status: _string(json['status']) ?? 'unknown',
      jobId: _string(json['jobId']),
      progress: json['progress'] is num
          ? (json['progress'] as num).toDouble()
          : null,
      startedAt: _date(json['startedAt']),
      finishedAt: _date(json['finishedAt']),
      durationMs: _int(json['durationMs']),
      file: _string(json['file']),
      errorCode: _string(error['code']),
      errorMessage: _string(error['message']),
    );
  }
}

/// Tela's public `/health` payload. The queue and residency fields drive the
/// dashboard charts.
class TelaHealth {
  const TelaHealth({
    required this.ready,
    required this.version,
    required this.gpu,
    required this.jobsQueued,
    required this.jobsInProgress,
    required this.vramLoaded,
  });

  final bool ready;
  final String? version;
  final String? gpu;
  final int jobsQueued;
  final int jobsInProgress;
  final bool vramLoaded;

  factory TelaHealth.fromJson(Map<String, dynamic> json) {
    return TelaHealth(
      ready: json['ready'] == true || json['ok'] == true,
      version: _string(json['version']),
      gpu: _string(json['gpu']),
      jobsQueued: _int(json['jobs_queued']) ?? 0,
      jobsInProgress: _int(json['jobs_in_progress']) ?? 0,
      vramLoaded: json['vram_loaded'] == true,
    );
  }
}

/// The subset of Tela's Prometheus metrics the dashboard consumes.
class TelaMetrics {
  const TelaMetrics({
    required this.ready,
    required this.jobsQueued,
    required this.jobsActive,
    required this.requestsTotal,
    required this.rendersTotal,
    required this.vramFreeBytes,
  });

  final double? ready;
  final double? jobsQueued;
  final double? jobsActive;
  final double? requestsTotal;
  final double? rendersTotal;
  final double? vramFreeBytes;

  factory TelaMetrics.parse(String text) {
    final values = <String, double>{};
    final pattern = RegExp(
      r'^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{[^}]*\})?\s+(\S+)',
    );
    for (final rawLine in text.split(RegExp(r'\r?\n'))) {
      final line = rawLine.trim();
      if (line.isEmpty || line.startsWith('#')) continue;
      final match = pattern.firstMatch(line);
      if (match == null) continue;
      final value = double.tryParse(match.group(2)!);
      if (value != null) {
        values[match.group(1)!] = value;
      }
    }
    return TelaMetrics(
      ready: values['tela_ready'],
      jobsQueued: values['tela_jobs_queued'],
      jobsActive: values['tela_jobs_active'],
      requestsTotal: values['tela_requests_total'],
      rendersTotal: values['tela_renders_total'],
      vramFreeBytes: values['tela_vram_free_bytes'],
    );
  }
}

Map<String, dynamic> _jsonMap(Object? value) {
  if (value is Map) {
    return value.map((key, item) => MapEntry(key.toString(), item));
  }
  return <String, dynamic>{};
}

List<dynamic> _jsonList(Object? value) {
  return value is List ? value : const <dynamic>[];
}

Map<String, String> _stringMap(Object? value) {
  return {
    for (final entry in _jsonMap(value).entries)
      if (entry.value is String) entry.key: entry.value as String,
  };
}

String? _string(Object? value) {
  return value is String ? value : null;
}

int? _int(Object? value) {
  return value is num ? value.toInt() : null;
}

DateTime? _date(Object? value) {
  return value is String ? DateTime.tryParse(value) : null;
}
