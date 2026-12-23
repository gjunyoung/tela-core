import 'dart:convert';
import 'dart:io';

class CoreConnection {
  CoreConnection({
    required this.baseUrl,
    required this.token,
    required this.configPath,
    required this.source,
    required this.hasToken,
  });

  final String baseUrl;
  final String token;
  final String configPath;
  final String source;
  final bool hasToken;

  /// Loads the current Core endpoint from environment overrides or the local
  /// Core config. The desktop app will later launch Core itself and pass the
  /// same config path here.
  factory CoreConnection.load({String? configPath}) {
    final environment = Platform.environment;
    final home = environment['USERPROFILE'] ?? environment['HOME'] ?? '';
    final resolvedPath =
        configPath ??
        environment['TELACORE_CONFIG'] ??
        (home.isEmpty
            ? '.tela/core/config.json'
            : '$home/.tela/core/config.json');
    String? fileUrl;
    String? fileToken;
    if (File(resolvedPath).existsSync()) {
      try {
        final decoded = jsonDecode(File(resolvedPath).readAsStringSync());
        if (decoded is Map) {
          final server = decoded['server'];
          if (server is Map) {
            final host = server['host'];
            final port = server['port'];
            final token = server['token'];
            if (host is String && port is num) {
              final connectHost =
                  (host.isEmpty || host == '0.0.0.0' || host == '::')
                  ? '127.0.0.1'
                  : host;
              fileUrl = 'http://$connectHost:$port';
            }
            if (token is String && token.isNotEmpty) fileToken = token;
          }
        }
      } catch (_) {
        // An unreadable config is reported by Core when the app connects.
      }
    }
    final envUrl = environment['TELA_CORE_URL'];
    final envToken = environment['TELA_CORE_TOKEN'];
    final baseUrl = envUrl ?? fileUrl ?? 'http://127.0.0.1:17870';
    final token = envToken ?? fileToken ?? '';
    final source = envUrl != null || envToken != null
        ? 'environment'
        : fileUrl != null
        ? 'Core config'
        : 'defaults';
    return CoreConnection(
      baseUrl: baseUrl,
      token: token,
      configPath: resolvedPath,
      source: source,
      hasToken: token.isNotEmpty,
    );
  }
}
