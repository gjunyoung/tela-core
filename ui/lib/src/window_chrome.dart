import 'dart:async';
import 'dart:io';

import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:prism_ui/icons/icons.dart';
import 'package:prism_ui/prism_ui.dart';

import 'tela_localizations.dart';

/// FlClash's Windows title bar metrics, shared with `windows/runner`.
const telaTitleBarHeight = 32.0;
const telaCaptionButtonWidth = 46.0;
const telaCaptionButtonCount = 3;

/// The width of the three window buttons at the right end of the bar.
const telaWindowControlsWidth = telaCaptionButtonWidth * telaCaptionButtonCount;
const _topResizeBandHeight = 6.0;

/// Native window operations used by [TelaWindowTitleBar].
///
/// Missing plugins are ignored so widget tests and non-Windows hosts can still
/// render the shell.
abstract final class TelaWindowChrome {
  static const _channel = MethodChannel('tela_core/window');

  static bool get isSupported => Platform.isWindows;

  static Future<void> startDragging() => _invoke('startDragging');
  static Future<void> startResizeTop() => _invoke('startResizeTop');
  static Future<void> minimize() => _invoke('minimize');
  static Future<void> toggleMaximize() => _invoke('toggleMaximize');
  static Future<void> close() => _invoke('close');

  static Future<void> _invoke(String method) async {
    if (!isSupported) return;
    try {
      await _channel.invokeMethod<void>(method);
    } on MissingPluginException {
      // No native chrome, e.g. a widget test.
    } on PlatformException {
      // A failed window command must not take down the shell.
    }
  }

  static Future<bool> isMaximized() async {
    if (!isSupported) return false;
    try {
      final value = await _channel.invokeMethod<Object?>('isMaximized');
      return value == true;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }

  static void setMaximizedListener(ValueChanged<bool>? listener) {
    if (!isSupported) return;
    if (listener == null) {
      _channel.setMethodCallHandler(null);
      return;
    }
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'maximizedChanged' && call.arguments is bool) {
        listener(call.arguments as bool);
      }
      return null;
    });
  }
}

/// The app's own Windows title bar: Tela's brand on the left, window buttons on
/// the right, and FlClash's height and proportions.
class TelaWindowTitleBar extends StatelessWidget {
  const TelaWindowTitleBar({super.key});

  @override
  Widget build(BuildContext context) {
    final _ = TelaStrings.of(context);
    final colors = context.colorScheme;
    return SizedBox(
      height: telaTitleBarHeight,
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: colors.chromeSurface,
          border: Border(bottom: Divider.createBorderSide(context)),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Expanded(
              child: Stack(
                children: [
                  Positioned.fill(
                    child: GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onPanStart: (_) {
                        unawaited(TelaWindowChrome.startDragging());
                      },
                      onDoubleTap: () {
                        unawaited(TelaWindowChrome.toggleMaximize());
                      },
                      child: Padding(
                        padding: const EdgeInsetsDirectional.only(start: 12),
                        child: Row(
                          children: [
                            ClipRRect(
                              borderRadius: BorderRadius.circular(4),
                              child: Image.asset(
                                'assets/branding/tela-logo.png',
                                width: 20,
                                height: 20,
                                excludeFromSemantics: true,
                              ),
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                'Tela Core',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: AppTextStyle.subheadline
                                    .of(context, emphasized: true)
                                    .copyWith(color: colors.onSurface),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                  Positioned(
                    top: 0,
                    left: 0,
                    right: 0,
                    height: _topResizeBandHeight,
                    child: MouseRegion(
                      cursor: SystemMouseCursors.resizeUpDown,
                      child: Listener(
                        behavior: HitTestBehavior.opaque,
                        onPointerDown: (event) {
                          if (event.buttons == kPrimaryMouseButton) {
                            unawaited(TelaWindowChrome.startResizeTop());
                          }
                        },
                      ),
                    ),
                  ),
                ],
              ),
            ),
            const _WindowControls(),
          ],
        ),
      ),
    );
  }
}

class _WindowControls extends StatefulWidget {
  const _WindowControls();

  @override
  State<_WindowControls> createState() => _WindowControlsState();
}

class _WindowControlsState extends State<_WindowControls> {
  bool _maximized = false;

  @override
  void initState() {
    super.initState();
    TelaWindowChrome.setMaximizedListener(_handleMaximized);
    unawaited(_syncMaximized());
  }

  @override
  void dispose() {
    TelaWindowChrome.setMaximizedListener(null);
    super.dispose();
  }

  Future<void> _syncMaximized() async {
    final maximized = await TelaWindowChrome.isMaximized();
    _handleMaximized(maximized);
  }

  void _handleMaximized(bool maximized) {
    if (!mounted || maximized == _maximized) return;
    setState(() => _maximized = maximized);
  }

  @override
  Widget build(BuildContext context) {
    final _ = TelaStrings.of(context);
    final colors = context.colorScheme;
    final activeStates = <WidgetState>{
      WidgetState.hovered,
      WidgetState.pressed,
    };
    return ButtonTheme(
      data: ButtonThemeData(
        icon: ButtonStyle(
          tapTargetSize: TapTargetSize.shrinkWrap,
          minimumSize: const Size(telaCaptionButtonWidth, telaTitleBarHeight),
          maximumSize: const Size(telaCaptionButtonWidth, telaTitleBarHeight),
          padding: EdgeInsets.zero,
          shape: AppShape.none,
          foregroundColor: WidgetStatePropertyAll(colors.onSurface),
          overlayColor: WidgetStateProperty.resolveWith((states) {
            if (states.contains(WidgetState.pressed)) {
              return colors.onSurfaceVariant.withValues(alpha: 0.10);
            }
            if (states.contains(WidgetState.hovered) ||
                states.contains(WidgetState.focused)) {
              return colors.onSurfaceVariant.withValues(alpha: 0.08);
            }
            return null;
          }),
          pressLook: PressLook.none,
        ),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          IconButton(
            tooltip: tr('最小化'),
            onPressed: () {
              unawaited(TelaWindowChrome.minimize());
            },
            icon: const CaptionIcon(CaptionGlyph.minimize),
          ),
          IconButton(
            tooltip: _maximized ? tr('还原') : tr('最大化'),
            onPressed: () {
              unawaited(TelaWindowChrome.toggleMaximize());
            },
            icon: CaptionIcon(
              _maximized ? CaptionGlyph.restore : CaptionGlyph.maximize,
            ),
          ),
          IconButton(
            tooltip: tr('关闭'),
            style: ButtonStyle(
              backgroundColor: WidgetStateProperty.resolveWith((states) {
                return states.any(activeStates.contains) ? colors.error : null;
              }),
              foregroundColor: WidgetStateProperty.resolveWith((states) {
                return states.any(activeStates.contains)
                    ? colors.onError
                    : colors.onSurface;
              }),
              overlayColor: WidgetStateProperty.resolveWith((states) {
                return states.contains(WidgetState.pressed)
                    ? colors.onError.withValues(alpha: 0.12)
                    : null;
              }),
            ),
            onPressed: () {
              unawaited(TelaWindowChrome.close());
            },
            icon: const CaptionIcon(CaptionGlyph.close),
          ),
        ],
      ),
    );
  }
}
