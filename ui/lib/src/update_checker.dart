import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

enum UpdateCheckState { upToDate, updateAvailable, unavailable }

class UpdateCheckResult {
  const UpdateCheckResult({
    required this.state,
    required this.currentVersion,
    this.latestVersion,
    this.releaseNotes,
    this.releaseUrl = 'https://github.com/gjunyoung/tela-core/releases/latest',
  });

  final UpdateCheckState state;
  final String currentVersion;
  final String? latestVersion;
  final String? releaseNotes;
  final String releaseUrl;
}

/// Queries GitHub Releases for the newest published Tela Core release.
/// Never throws: offline/blocked GitHub access resolves to `unavailable`.
class UpdateChecker {
  UpdateChecker({this.client, this.timeout = const Duration(seconds: 6)});

  final http.Client? client;
  final Duration timeout;

  static final Uri latestReleaseUri = Uri.parse(
    'https://api.github.com/repos/gjunyoung/tela-core/releases/latest',
  );
  static const String fallbackReleaseUrl =
      'https://github.com/gjunyoung/tela-core/releases/latest';

  Future<UpdateCheckResult> check({required String currentVersion}) async {
    final httpClient = client ?? http.Client();
    try {
      final response = await httpClient
          .get(
            latestReleaseUri,
            headers: const {
              'Accept': 'application/vnd.github+json',
              'User-Agent': 'tela-core-desktop',
            },
          )
          .timeout(timeout);
      if (response.statusCode != 200) {
        return UpdateCheckResult(
          state: UpdateCheckState.unavailable,
          currentVersion: currentVersion,
        );
      }
      final decoded = jsonDecode(utf8.decode(response.bodyBytes));
      if (decoded is! Map) {
        return UpdateCheckResult(
          state: UpdateCheckState.unavailable,
          currentVersion: currentVersion,
        );
      }
      final tag = (decoded['tag_name'] as String?)?.trim() ?? '';
      if (tag.isEmpty) {
        return UpdateCheckResult(
          state: UpdateCheckState.unavailable,
          currentVersion: currentVersion,
        );
      }
      final latest = normalizeVersion(tag);
      final hasNewer = compareVersions(latest, currentVersion) > 0;
      return UpdateCheckResult(
        state: hasNewer
            ? UpdateCheckState.updateAvailable
            : UpdateCheckState.upToDate,
        currentVersion: currentVersion,
        latestVersion: latest,
        releaseNotes: decoded['body'] as String?,
        releaseUrl: (decoded['html_url'] as String?)?.isNotEmpty == true
            ? decoded['html_url'] as String
            : fallbackReleaseUrl,
      );
    } catch (_) {
      return UpdateCheckResult(
        state: UpdateCheckState.unavailable,
        currentVersion: currentVersion,
      );
    } finally {
      if (client == null) httpClient.close();
    }
  }

  static String normalizeVersion(String raw) {
    var value = raw.trim();
    if (value.startsWith('v') || value.startsWith('V')) {
      value = value.substring(1);
    }
    final plus = value.indexOf('+');
    if (plus >= 0) value = value.substring(0, plus);
    final dash = value.indexOf('-');
    if (dash >= 0) value = value.substring(0, dash);
    return value;
  }

  static int compareVersions(String a, String b) {
    final pa = normalizeVersion(a).split('.').map(_parsePart).toList();
    final pb = normalizeVersion(b).split('.').map(_parsePart).toList();
    final len = pa.length > pb.length ? pa.length : pb.length;
    for (var i = 0; i < len; i++) {
      final va = i < pa.length ? pa[i] : 0;
      final vb = i < pb.length ? pb[i] : 0;
      if (va != vb) return va < vb ? -1 : 1;
    }
    return 0;
  }

  static int _parsePart(String part) => int.tryParse(part.trim()) ?? 0;
}
