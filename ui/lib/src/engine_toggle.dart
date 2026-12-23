import 'package:flutter/widgets.dart';
import 'package:prism_ui/icons/icons.dart';
import 'package:prism_ui/prism_ui.dart';
import 'package:prism_ui/shapes/shapes.dart' as shapes;

/// The dashboard's start/stop control, using FlClash 0.9.5's circle-to-cookie
/// shape morph and an animated play/pause mark.
class TelaEngineToggle extends StatefulWidget {
  const TelaEngineToggle({
    super.key,
    required this.running,
    required this.busy,
    required this.enabled,
    required this.tooltip,
    this.onPressed,
    this.size = 88,
  });

  final bool running;
  final bool busy;
  final bool enabled;
  final String tooltip;
  final VoidCallback? onPressed;
  final double size;

  @override
  State<TelaEngineToggle> createState() => _TelaEngineToggleState();
}

class _TelaEngineToggleState extends State<TelaEngineToggle> {
  bool _hovered = false;
  bool _pressed = false;
  bool _focused = false;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final interactive =
        widget.enabled && !widget.busy && widget.onPressed != null;
    final fill = widget.enabled
        ? colors.primary
        : colors.surfaceContainerHighest;
    final ink = widget.enabled ? colors.onPrimary : colors.onSurfaceVariant;
    final overlay = switch ((_pressed, _hovered, _focused)) {
      (true, _, _) => 0.14,
      (_, _, true) => 0.10,
      (_, true, _) => 0.08,
      _ => 0.0,
    };
    final activeFill = Color.alphaBlend(ink.withValues(alpha: overlay), fill);
    final duration = widget.busy
        ? Duration.zero
        : context.motionDuration(const Duration(milliseconds: 450));

    return Tooltip(
      message: widget.tooltip,
      child: Semantics(
        button: true,
        enabled: widget.enabled,
        label: widget.tooltip,
        child: PressRegion(
          onTap: interactive ? widget.onPressed : null,
          onHover: (value) {
            if (_hovered != value) setState(() => _hovered = value);
          },
          onFocusChange: (value) {
            if (_focused != value) setState(() => _focused = value);
          },
          onPressChange: (value) {
            if (_pressed != value) setState(() => _pressed = value);
          },
          canRequestFocus: widget.enabled,
          mouseCursor: interactive
              ? SystemMouseCursors.click
              : MouseCursor.defer,
          child: ElasticPress(
            enabled: interactive,
            child: TweenAnimationBuilder<double>(
              tween: Tween(end: widget.running ? 1 : 0),
              duration: duration,
              curve: Curves.easeOutBack,
              builder: (context, progress, _) {
                return CustomPaint(
                  painter: _EngineTogglePainter(
                    progress: progress,
                    color: activeFill,
                    shadowColor: widget.enabled
                        ? colors.primary.withValues(alpha: 0.28)
                        : const Color(0x00000000),
                    focusColor: _focused ? colors.primary : null,
                  ),
                  child: SizedBox.square(
                    dimension: widget.size,
                    child: Center(
                      child: widget.busy
                          ? ActivityIndicator(
                              size: widget.size * 0.30,
                              color: ink,
                            )
                          : _PlayPauseMark(
                              progress: progress,
                              color: ink,
                              extent: widget.size * 0.34,
                            ),
                    ),
                  ),
                );
              },
            ),
          ),
        ),
      ),
    );
  }
}

/// A large circular action used when the engine is managed by an existing
/// Tela process and the dashboard can only verify that connection.
class TelaEngineCheckButton extends StatefulWidget {
  const TelaEngineCheckButton({
    super.key,
    required this.busy,
    required this.enabled,
    required this.tooltip,
    this.onPressed,
    this.size = 88,
  });

  final bool busy;
  final bool enabled;
  final String tooltip;
  final VoidCallback? onPressed;
  final double size;

  @override
  State<TelaEngineCheckButton> createState() => _TelaEngineCheckButtonState();
}

class _TelaEngineCheckButtonState extends State<TelaEngineCheckButton> {
  bool _hovered = false;
  bool _pressed = false;
  bool _focused = false;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final interactive =
        widget.enabled && !widget.busy && widget.onPressed != null;
    final fill = widget.enabled
        ? colors.primary
        : colors.surfaceContainerHighest;
    final ink = widget.enabled ? colors.onPrimary : colors.onSurfaceVariant;
    final overlay = switch ((_pressed, _hovered, _focused)) {
      (true, _, _) => 0.14,
      (_, _, true) => 0.10,
      (_, true, _) => 0.08,
      _ => 0.0,
    };
    final activeFill = Color.alphaBlend(ink.withValues(alpha: overlay), fill);

    return Tooltip(
      message: widget.tooltip,
      child: Semantics(
        button: true,
        enabled: widget.enabled,
        label: widget.tooltip,
        child: PressRegion(
          onTap: interactive ? widget.onPressed : null,
          onHover: (value) {
            if (_hovered != value) setState(() => _hovered = value);
          },
          onFocusChange: (value) {
            if (_focused != value) setState(() => _focused = value);
          },
          onPressChange: (value) {
            if (_pressed != value) setState(() => _pressed = value);
          },
          canRequestFocus: widget.enabled,
          mouseCursor: interactive
              ? SystemMouseCursors.click
              : MouseCursor.defer,
          child: ElasticPress(
            enabled: interactive,
            child: CustomPaint(
              painter: _RoundCheckPainter(
                color: activeFill,
                shadowColor: widget.enabled
                    ? colors.primary.withValues(alpha: 0.28)
                    : const Color(0x00000000),
                focusColor: _focused ? colors.primary : null,
              ),
              child: SizedBox.square(
                dimension: widget.size,
                child: Center(
                  child: widget.busy
                      ? ActivityIndicator(size: widget.size * 0.30, color: ink)
                      : GlyphIcon(
                          Glyphs.check,
                          size: widget.size * 0.34,
                          color: ink,
                        ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _RoundCheckPainter extends CustomPainter {
  const _RoundCheckPainter({
    required this.color,
    required this.shadowColor,
    required this.focusColor,
  });

  final Color color;
  final Color shadowColor;
  final Color? focusColor;

  @override
  void paint(Canvas canvas, Size size) {
    final center = size.center(Offset.zero);
    final extent = size.shortestSide * 0.84;
    final circle = Path()..addOval(const Rect.fromLTWH(0, 0, 1, 1));

    canvas.save();
    canvas.translate(center.dx, center.dy);
    canvas.scale(extent);
    canvas.translate(-0.5, -0.5);
    if (shadowColor.a > 0) {
      canvas.drawShadow(circle, shadowColor, 0.08, false);
    }
    canvas.drawPath(circle, Paint()..color = color);
    canvas.restore();

    final focusColor = this.focusColor;
    if (focusColor != null) {
      canvas.save();
      canvas.translate(center.dx, center.dy);
      canvas.scale(extent * 1.07);
      canvas.translate(-0.5, -0.5);
      canvas.drawPath(
        circle,
        Paint()
          ..color = focusColor
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2 / (extent * 1.07),
      );
      canvas.restore();
    }
  }

  @override
  bool shouldRepaint(_RoundCheckPainter oldDelegate) {
    return oldDelegate.color != color ||
        oldDelegate.shadowColor != shadowColor ||
        oldDelegate.focusColor != focusColor;
  }
}

final _toggleShape = shapes.Morph(
  shapes.MaterialShapes.circle,
  shapes.MaterialShapes.cookie9Sided,
);

class _EngineTogglePainter extends CustomPainter {
  const _EngineTogglePainter({
    required this.progress,
    required this.color,
    required this.shadowColor,
    required this.focusColor,
  });

  final double progress;
  final Color color;
  final Color shadowColor;
  final Color? focusColor;

  @override
  void paint(Canvas canvas, Size size) {
    final center = size.center(Offset.zero);
    final extent = size.shortestSide * 0.84;
    final path = _toggleShape.toPath(progress: progress.clamp(0.0, 1.0));

    canvas.save();
    canvas.translate(center.dx, center.dy);
    canvas.scale(extent);
    canvas.translate(-0.5, -0.5);
    if (shadowColor.a > 0) {
      canvas.drawShadow(path, shadowColor, 0.08, false);
    }
    canvas.drawPath(path, Paint()..color = color);
    canvas.restore();

    final focusColor = this.focusColor;
    if (focusColor != null) {
      canvas.save();
      canvas.translate(center.dx, center.dy);
      canvas.scale(extent * 1.07);
      canvas.translate(-0.5, -0.5);
      canvas.drawPath(
        path,
        Paint()
          ..color = focusColor
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2 / (extent * 1.07),
      );
      canvas.restore();
    }
  }

  @override
  bool shouldRepaint(_EngineTogglePainter oldDelegate) {
    return oldDelegate.progress != progress ||
        oldDelegate.color != color ||
        oldDelegate.shadowColor != shadowColor ||
        oldDelegate.focusColor != focusColor;
  }
}

class _PlayPauseMark extends StatelessWidget {
  const _PlayPauseMark({
    required this.progress,
    required this.color,
    required this.extent,
  });

  final double progress;
  final Color color;
  final double extent;

  @override
  Widget build(BuildContext context) {
    return CustomPaint(
      size: Size.square(extent),
      painter: _PlayPausePainter(progress: progress, color: color),
    );
  }
}

class _PlayPausePainter extends CustomPainter {
  const _PlayPausePainter({required this.progress, required this.color});

  final double progress;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final t = progress.clamp(0.0, 1.0);
    final smooth = t * t * (3 - 2 * t);
    final playAlpha = (1 - smooth).clamp(0.0, 1.0);
    final pauseAlpha = smooth.clamp(0.0, 1.0);

    canvas.save();
    canvas.scale(size.shortestSide / 24);

    final play = Path()
      ..moveTo(8, 5)
      ..lineTo(19, 12)
      ..lineTo(8, 19)
      ..close();
    canvas.drawPath(
      play,
      Paint()..color = color.withValues(alpha: color.a * playAlpha),
    );

    final pause = Path()
      ..addRRect(
        RRect.fromRectAndRadius(
          const Rect.fromLTWH(7, 5, 3.8, 14),
          const Radius.circular(1.4),
        ),
      )
      ..addRRect(
        RRect.fromRectAndRadius(
          const Rect.fromLTWH(13.2, 5, 3.8, 14),
          const Radius.circular(1.4),
        ),
      );
    canvas.drawPath(
      pause,
      Paint()..color = color.withValues(alpha: color.a * pauseAlpha),
    );
    canvas.restore();
  }

  @override
  bool shouldRepaint(_PlayPausePainter oldDelegate) {
    return oldDelegate.progress != progress || oldDelegate.color != color;
  }
}
