import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';

/// Stores desktop-local GUI preferences (currently close-to-tray) in a small
/// JSON file under the user's local app data, independent of Core config.
class DesktopPrefsStore {
  DesktopPrefsStore({File? file}) : _file = file ?? _defaultFile();

  final File _file;

  static File _defaultFile() {
    final env = Platform.environment;
    final base =
        env['LOCALAPPDATA'] ??
        env['APPDATA'] ??
        env['HOME'] ??
        Directory.systemTemp.path;
    return File('$base/TelaCore/ui-settings.json');
  }

  Future<bool> loadCloseToTray() async {
    try {
      if (!await _file.exists()) return true;
      final decoded = jsonDecode(await _file.readAsString());
      if (decoded is Map && decoded['closeToTray'] is bool) {
        return decoded['closeToTray'] as bool;
      }
    } catch (_) {
      // Corrupt or unreadable prefs fall back to default (minimize to tray).
    }
    return true;
  }

  Future<void> saveCloseToTray(bool value) async {
    try {
      await _file.parent.create(recursive: true);
      await _file.writeAsString(
        jsonEncode({'closeToTray': value}),
        flush: true,
      );
    } catch (_) {
      // Preference persistence is best-effort; never block UI toggles.
    }
  }
}

/// Bridge between Flutter and the Win32 `DesktopShell` runner channel.
/// Safe to call on non-Windows platforms or in widget tests (no-op fallbacks).
class DesktopIntegration {
  DesktopIntegration._({DesktopPrefsStore? prefsStore})
    : prefsStore = prefsStore ?? DesktopPrefsStore();

  static final DesktopIntegration instance = DesktopIntegration._();

  DesktopPrefsStore prefsStore;
  final MethodChannel _channel = const MethodChannel('tela_core/desktop');

  bool _initialized = false;
  bool closeToTray = true;

  /// Called when the user picks Quit from the tray menu. Must stop owned Core
  /// processes and then call [confirmQuit].
  Future<void> Function()? onQuitRequested;

  /// Fired when auto-start is toggled from the native tray context menu.
  void Function(bool enabled)? onAutoStartChanged;

  bool get _nativeAvailable => Platform.isWindows;

  Future<void> initialize() async {
    if (_initialized) return;
    _initialized = true;
    closeToTray = await prefsStore.loadCloseToTray();
    if (!_nativeAvailable) return;
    try {
      _channel.setMethodCallHandler(_handleNativeCall);
      await _channel.invokeMethod<void>('configure', {
        'closeToTray': closeToTray,
      });
    } on MissingPluginException {
      // Runner without desktop channel (e.g. tests).
    } on PlatformException {
      // Ignore transient channel failures during startup.
    }
  }

  Future<dynamic> _handleNativeCall(MethodCall call) async {
    switch (call.method) {
      case 'quitRequested':
        try {
          final handler = onQuitRequested;
          if (handler != null) {
            await handler();
            return null;
          }
        } catch (_) {
          // Fall through to force close below.
        }
        await confirmQuit();
        return null;
      case 'autoStartChanged':
        if (call.arguments is bool) {
          onAutoStartChanged?.call(call.arguments as bool);
        }
        return null;
      default:
        return null;
    }
  }

  Future<void> setCloseToTray(bool value) async {
    closeToTray = value;
    await prefsStore.saveCloseToTray(value);
    if (!_nativeAvailable) return;
    try {
      await _channel.invokeMethod<void>('setCloseToTray', value);
    } on MissingPluginException {
      // Tests / non-runner hosts.
    } on PlatformException {
      // Keep Dart-side preference regardless.
    }
  }

  Future<bool?> isAutoStartEnabled() async {
    if (!_nativeAvailable) return null;
    try {
      return await _channel.invokeMethod<bool>('isAutoStartEnabled');
    } on MissingPluginException {
      return null;
    } on PlatformException {
      return null;
    }
  }

  Future<bool> setAutoStart(bool enabled) async {
    if (!_nativeAvailable) return true;
    try {
      await _channel.invokeMethod<void>('setAutoStart', enabled);
      return true;
    } on MissingPluginException {
      // Widget tests simulate the toggle successfully.
      return true;
    } on PlatformException {
      return false;
    }
  }

  Future<void> confirmQuit() async {
    if (!_nativeAvailable) return;
    try {
      await _channel.invokeMethod<void>('confirmQuit');
    } on MissingPluginException {
      exit(0);
    } on PlatformException {
      exit(0);
    }
  }

  Future<bool> openUrl(String url) async {
    if (!_nativeAvailable) return false;
    try {
      return await _channel.invokeMethod<bool>('openUrl', url) ?? false;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }
}
