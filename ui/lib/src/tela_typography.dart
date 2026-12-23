import 'package:flutter/widgets.dart';
import 'package:prism_ui/prism_ui.dart';

/// Compact, medium-weight card headings used across Tela Core.
TextStyle telaCardTitleStyle(BuildContext context) {
  return AppTextStyle.headline
      .of(context)
      .copyWith(fontSize: 16, fontWeight: FontWeight.w600, letterSpacing: 0);
}

/// Item names in cards and lists.
TextStyle telaRowTitleStyle(BuildContext context) {
  return AppTextStyle.subheadline
      .of(context)
      .copyWith(fontWeight: FontWeight.w500, letterSpacing: 0);
}

/// Key dashboard figures (temperature, power, GPU usage, queue counts).
TextStyle telaMetricValueStyle(BuildContext context) {
  return AppTextStyle.title3
      .of(context, emphasized: true)
      .copyWith(fontWeight: FontWeight.w600, letterSpacing: 0);
}

/// Small overline labels and secondary values.
TextStyle telaMetricLabelStyle(BuildContext context) {
  return AppTextStyle.caption1
      .of(context)
      .copyWith(fontWeight: FontWeight.w500, letterSpacing: 0);
}

/// Secondary labels that need slightly more presence than caption text.
TextStyle telaLabelStyle(BuildContext context) {
  return AppTextStyle.footnote
      .of(context)
      .copyWith(fontWeight: FontWeight.w500, letterSpacing: 0);
}
