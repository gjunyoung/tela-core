import 'package:flutter/widgets.dart';

import 'src/app_bootstrap.dart';

export 'src/app_shell.dart' show TelaCoreApp;
export 'src/app_bootstrap.dart' show TelaCoreRoot;

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const TelaCoreRoot());
}
