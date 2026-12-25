import 'package:flutter/widgets.dart';
import 'package:prism_ui/icons/icons.dart';
import 'package:prism_ui/prism_ui.dart';

import 'tela_localizations.dart';
import 'tela_surface.dart';

const double telaSidebarExpandedWidth = 220.0;
const double telaSidebarCompactWidth = 48.0;

/// Tela Core's own navigation rail/sidebar.
///
/// An icon-only collapse button sits at the top with its 32px slot aligned to
/// the navigation icons (no text label and no full-width bar), selected items
/// use a warm accent tinted capsule, and a bottom inset block anchors
/// Core/engine status without exposing tokens or file paths.
class TelaSidebar extends StatelessWidget {
  const TelaSidebar({
    super.key,
    required this.destinations,
    required this.selectedIndex,
    required this.expanded,
    required this.onSelected,
    required this.onToggle,
    required this.coreConnected,
    required this.engineRunning,
  });

  final List<SidebarDestination> destinations;
  final int selectedIndex;
  final bool expanded;
  final ValueChanged<int> onSelected;
  final VoidCallback onToggle;
  final bool coreConnected;
  final bool engineRunning;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final width = expanded ? telaSidebarExpandedWidth : telaSidebarCompactWidth;
    return SizedBox(
      width: width,
      child: Surface(
        color: colors.chromeSurface,
        shape: Border(
          right: BorderSide(
            color: colors.outlineVariant.withValues(alpha: 0.45),
            width: 1,
          ),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const SizedBox(height: 12),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8),
              child: Align(
                alignment: Alignment.centerLeft,
                child: _SidebarToggleButton(
                  expanded: expanded,
                  onPressed: onToggle,
                ),
              ),
            ),
            const SizedBox(height: 10),
            for (final (index, destination) in destinations.indexed) ...[
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 8),
                child: _TelaSidebarItem(
                  destination: destination,
                  selected: index == selectedIndex,
                  expanded: expanded,
                  onPressed: () => onSelected(index),
                ),
              ),
              if (index != destinations.length - 1) const SizedBox(height: 4),
            ],
            const Spacer(),
            _buildFooter(context),
          ],
        ),
      ),
    );
  }

  Widget _buildFooter(BuildContext context) {
    final colors = context.colorScheme;
    final dotColor = coreConnected
        ? colors.success
        : colors.onSurfaceVariant.withValues(alpha: 0.45);
    final dot = Container(
      width: 8,
      height: 8,
      decoration: BoxDecoration(color: dotColor, shape: BoxShape.circle),
    );
    if (!expanded) {
      return Padding(
        padding: const EdgeInsets.fromLTRB(8, 0, 8, 12),
        child: Tooltip(
          message: coreConnected ? tr('Core 已连接') : tr('Core 未连接'),
          child: SizedBox(height: 36, child: Center(child: dot)),
        ),
      );
    }
    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 0, 10, 12),
      child: TelaInsetBlock(
        radius: 16,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        child: Row(
          children: [
            dot,
            const SizedBox(width: 9),
            Expanded(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    coreConnected ? tr('Core 已连接') : tr('Core 未连接'),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyle.caption1
                        .of(context, emphasized: true)
                        .copyWith(color: colors.onSurface),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    engineRunning ? tr('引擎运行中') : tr('引擎未运行'),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyle.caption1
                        .of(context)
                        .copyWith(fontSize: 11, color: colors.onSurfaceVariant),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _SidebarToggleButton extends StatelessWidget {
  const _SidebarToggleButton({required this.expanded, required this.onPressed});

  final bool expanded;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    return Tooltip(
      message: expanded ? tr('收起导航') : tr('展开导航'),
      child: PressSurface(
        key: const Key('sidebar-toggle'),
        fill: const Color(0x00000000),
        shape: AppShape.all(10),
        onPressed: onPressed,
        minimum: const BoxConstraints(minWidth: 32, minHeight: 32),
        child: SizedBox.square(
          dimension: 32,
          child: Center(
            child: GlyphIcon(
              Glyphs.sidebar(expanded ? 1.0 : 0.0),
              size: 18,
              color: colors.onSurfaceVariant,
            ),
          ),
        ),
      ),
    );
  }
}

class _TelaSidebarItem extends StatelessWidget {
  const _TelaSidebarItem({
    required this.destination,
    required this.selected,
    required this.expanded,
    required this.onPressed,
  });

  final SidebarDestination destination;
  final bool selected;
  final bool expanded;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final dark = colors.brightness == Brightness.dark;
    final foreground = selected ? colors.primary : colors.onSurfaceVariant;
    final fill = selected
        ? colors.primary.withValues(alpha: dark ? 0.20 : 0.13)
        : const Color(0x00000000);
    final item = PressSurface(
      fill: fill,
      shape: AppShape.all(14),
      selected: selected,
      onPressed: onPressed,
      minimum: const BoxConstraints(minHeight: 44),
      child: SizedBox(
        height: 44,
        child: Row(
          children: [
            SizedBox.square(
              dimension: 32,
              child: Center(
                child: GlyphIcon(
                  destination.glyph,
                  size: 21,
                  color: selected ? colors.primary : colors.onSurfaceVariant,
                ),
              ),
            ),
            if (expanded) ...[
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  destination.label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyle.subheadline
                      .of(context)
                      .copyWith(
                        fontSize: 14,
                        fontWeight: selected
                            ? FontWeight.w600
                            : FontWeight.w500,
                        color: selected
                            ? foreground
                            : colors.onSurface.withValues(alpha: 0.88),
                      ),
                ),
              ),
            ],
          ],
        ),
      ),
    );
    return expanded ? item : Tooltip(message: destination.label, child: item);
  }
}
