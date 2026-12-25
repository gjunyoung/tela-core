import 'package:flutter/widgets.dart';
import 'package:prism_ui/prism_ui.dart';

/// Muted card headings so the data and hero controls carry the visual weight.
TextStyle telaCardTitleStyle(BuildContext context) {
  return AppTextStyle.footnote
      .of(context)
      .copyWith(
        fontSize: 13,
        fontWeight: FontWeight.w600,
        height: 1.25,
        letterSpacing: 0.1,
        color: context.colorScheme.onSurfaceVariant,
      );
}

/// Item names in cards and lists.
TextStyle telaRowTitleStyle(BuildContext context) {
  return AppTextStyle.subheadline
      .of(context)
      .copyWith(fontSize: 14, fontWeight: FontWeight.w500, letterSpacing: 0);
}

/// Key dashboard figures (temperature, memory, GPU usage, queue counts).
TextStyle telaMetricValueStyle(BuildContext context) {
  return AppTextStyle.title3
      .of(context, emphasized: true)
      .copyWith(
        fontSize: 24,
        fontWeight: FontWeight.w700,
        height: 1.15,
        letterSpacing: -0.5,
        fontFeatures: const [FontFeature.tabularFigures()],
      );
}

/// Small overline labels and secondary values.
TextStyle telaMetricLabelStyle(BuildContext context) {
  return AppTextStyle.caption1
      .of(context)
      .copyWith(fontWeight: FontWeight.w500, letterSpacing: 0, height: 1.35);
}

/// Secondary labels that need slightly more presence than caption text.
TextStyle telaLabelStyle(BuildContext context) {
  return AppTextStyle.footnote
      .of(context)
      .copyWith(fontWeight: FontWeight.w500, letterSpacing: 0);
}
