import 'package:flutter/widgets.dart';
import 'package:prism_ui/icons/icons.dart';
import 'package:prism_ui/prism_ui.dart';
import 'package:prism_ui/shapes/shapes.dart' as shapes;

import 'tela_typography.dart';

const double telaCardRadius = 26.0;
const double telaBlockRadius = 14.0;

/// Tela Core's dashboard and settings card container.
///
/// Built on prism_ui's [Card] for press/focus behavior, with a larger
/// continuous corner radius, a soft ambient shadow and a subtle hairline
/// border so cards lift cleanly off the page in both light and dark themes.
class TelaCard extends StatelessWidget {
  const TelaCard({
    super.key,
    required this.child,
    this.onPressed,
    this.inert = true,
    this.padding = const EdgeInsets.fromLTRB(20, 16, 20, 14),
    this.radius = telaCardRadius,
    this.elevated = true,
  });

  final Widget child;
  final VoidCallback? onPressed;
  final bool inert;
  final EdgeInsets padding;
  final double radius;
  final bool elevated;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final dark = colors.brightness == Brightness.dark;
    final borderRadius = BorderRadius.circular(radius);
    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: borderRadius,
        border: Border.all(
          color: colors.outlineVariant.withValues(alpha: dark ? 0.42 : 0.65),
          width: 1,
        ),
        boxShadow: elevated
            ? [
                BoxShadow(
                  color: colors.shadow.withValues(alpha: dark ? 0.34 : 0.07),
                  offset: const Offset(0, 8),
                  blurRadius: 24,
                  spreadRadius: -4,
                ),
              ]
            : null,
      ),
      child: Card(
        onPressed: onPressed,
        inert: inert,
        padding: padding,
        shape: AppShape.all(radius),
        child: child,
      ),
    );
  }
}

/// An inner rounded block (`SurfaceLevel.block`) used to group content inside
/// a [TelaCard] without hard divider lines or nested drop shadows.
class TelaInsetBlock extends StatelessWidget {
  const TelaInsetBlock({
    super.key,
    required this.child,
    this.padding = const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
    this.radius = telaBlockRadius,
    this.color,
  });

  final Widget child;
  final EdgeInsetsGeometry padding;
  final double radius;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return Surface(
      color: color ?? SurfaceLevel.block.colorOf(colors),
      shape: AppShape.all(radius),
      child: Padding(padding: padding, child: child),
    );
  }
}

/// Consistent card header: muted 17px icon + 13px label on the left, with an
/// optional status chip or action on the right.
class TelaCardHeader extends StatelessWidget {
  const TelaCardHeader({
    super.key,
    required this.icon,
    required this.title,
    this.statusChip,
    this.trailing,
  });

  final Glyph icon;
  final String title;

  /// Colored status chip placed right after the title.
  final Widget? statusChip;

  /// Action or caption aligned to the far right edge of the header.
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return Row(
      children: [
        GlyphIcon(icon, size: 17, color: colors.onSurfaceVariant),
        const SizedBox(width: 7),
        Expanded(
          child: Row(
            children: [
              Flexible(
                child: Text(
                  title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: telaCardTitleStyle(context),
                ),
              ),
              if (statusChip != null) ...[
                const SizedBox(width: 8),
                statusChip!,
              ],
            ],
          ),
        ),
        if (trailing != null) ...[const SizedBox(width: 8), trailing!],
      ],
    );
  }
}

/// Large organic 12-lobed backdrop behind the engine start/stop button.
/// Morphs gently from a circle into a soft warm cookie shape when running.
class TelaCookieBackdrop extends StatelessWidget {
  const TelaCookieBackdrop({
    super.key,
    required this.running,
    required this.size,
    this.child,
  });

  final bool running;
  final double size;
  final Widget? child;

  static final _morph = shapes.Morph(
    shapes.MaterialShapes.circle,
    shapes.MaterialShapes.cookie12Sided,
  );

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final duration = context.motionDuration(const Duration(milliseconds: 650));
    return SizedBox.square(
      dimension: size,
      child: Stack(
        alignment: Alignment.center,
        children: [
          Positioned.fill(
            child: IgnorePointer(
              child: TweenAnimationBuilder<double>(
                tween: Tween(end: running ? 1.0 : 0.68),
                duration: duration,
                curve: Curves.easeOutCubic,
                builder: (context, value, _) {
                  return CustomPaint(
                    painter: _CookieBackdropPainter(
                      progress: value,
                      color: colors.primary.withValues(
                        alpha: running ? 0.30 : 0.18,
                      ),
                    ),
                  );
                },
              ),
            ),
          ),
          ?child,
        ],
      ),
    );
  }
}

class _CookieBackdropPainter extends CustomPainter {
  const _CookieBackdropPainter({required this.progress, required this.color});

  final double progress;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final path = TelaCookieBackdrop._morph.toPath(
      progress: progress.clamp(0.0, 1.0),
    );
    canvas.save();
    canvas.translate(size.width / 2, size.height / 2);
    canvas.rotate(-0.22 + progress * 0.38);
    canvas.scale(size.shortestSide * 0.92);
    canvas.translate(-0.5, -0.5);
    canvas.drawPath(path, Paint()..color = color);
    canvas.restore();
  }

  @override
  bool shouldRepaint(_CookieBackdropPainter oldDelegate) {
    return oldDelegate.progress != progress || oldDelegate.color != color;
  }
}
