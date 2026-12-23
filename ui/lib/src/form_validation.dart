import 'package:path/path.dart' as p;

import 'tela_localizations.dart';

/// Shared form validation helpers. Every validator returns null when valid.

String? validateRequiredText(String value, {required String field}) {
  return value.trim().isEmpty ? tr('请填写 {field}', {'field': tr(field)}) : null;
}

String? validatePort(String value, {required String label}) {
  final port = int.tryParse(value.trim());
  if (port == null || port < 1 || port > 65535) {
    return tr('{label}必须是 1–65535 的整数', {'label': tr(label)});
  }
  return null;
}

String? validateHttpUrl(String value) {
  final uri = Uri.tryParse(value.trim());
  if (uri == null ||
      (uri.scheme != 'http' && uri.scheme != 'https') ||
      uri.host.isEmpty) {
    return tr('请输入以 http:// 或 https:// 开头的完整地址');
  }
  return null;
}

String? validateNonNegativeInt(String value, {required String label}) {
  final number = int.tryParse(value.trim());
  if (number == null || number < 0) {
    return tr('{label}必须是非负整数', {'label': tr(label)});
  }
  return null;
}

String? validateProfileName(String value) {
  final name = value.trim();
  if (name.isEmpty) return tr('请填写名称');
  if (name.length > 200) return tr('名称不能超过 200 个字符');
  return null;
}

String? validateSteps(String value) {
  final text = value.trim();
  if (text.isEmpty) return null;
  final steps = int.tryParse(text);
  if (steps == null || steps < 1) return tr('步数必须是正整数');
  return null;
}

String? validateCustomSigma(String value) {
  final text = value.trim();
  if (text.isEmpty) return null;
  final values = text.split(',').map((item) => item.trim()).toList();
  final parsed = values.map(num.tryParse).toList();
  if (parsed.any((item) => item == null)) {
    return tr('自定义 Sigma 必须是逗号分隔的数字');
  }
  final knots = parsed.cast<num>();
  if (knots.any((item) => item < 0 || item > 1)) {
    return tr('自定义 Sigma 的每一项必须在 0 到 1 之间');
  }
  for (var index = 1; index < knots.length; index++) {
    if (knots[index] >= knots[index - 1]) {
      return tr('自定义 Sigma 必须严格递减');
    }
  }
  if (knots.last != 0) return tr('自定义 Sigma 必须以 0.0 结尾');
  return null;
}

String normalizePathInput(String value) {
  var path = value.trim();
  if (path.length >= 2 &&
      ((path.startsWith('"') && path.endsWith('"')) ||
          (path.startsWith("'") && path.endsWith("'")))) {
    path = path.substring(1, path.length - 1);
  }
  return path;
}

String? validateAbsolutePath(String value, {required String label}) {
  final path = value.trim();
  if (path.isEmpty) return null;
  if (p.isAbsolute(path)) return null;
  return tr('{label}必须是绝对路径', {'label': tr(label)});
}
