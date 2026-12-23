import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:prism_ui/icons/icons.dart';
import 'package:prism_ui/prism_ui.dart';

import 'app_theme.dart';
import 'tela_glyphs.dart';
import 'tela_typography.dart';

import 'tela_localizations.dart';

enum TelaPathPickerKind { file, directory }

class TelaNativePathPicker {
  TelaNativePathPicker._();

  static const MethodChannel _channel = MethodChannel('tela_core/path_picker');

  static bool get supported => Platform.isWindows;

  static Future<String?> pickFile({
    required String title,
    required List<String> extensions,
    String? initialDirectory,
  }) {
    return _invoke('pickFile', {
      'title': title,
      'extensions': extensions,
      if (initialDirectory != null && initialDirectory.isNotEmpty)
        'initialDirectory': initialDirectory,
    });
  }

  static Future<String?> pickDirectory({
    required String title,
    String? initialDirectory,
  }) {
    return _invoke('pickDirectory', {
      'title': title,
      if (initialDirectory != null && initialDirectory.isNotEmpty)
        'initialDirectory': initialDirectory,
    });
  }

  static Future<String?> _invoke(
    String method,
    Map<String, Object?> arguments,
  ) async {
    if (!supported) return null;
    try {
      return await _channel.invokeMethod<String>(method, arguments);
    } on MissingPluginException {
      return null;
    } on PlatformException catch (error) {
      debugPrint('Native path picker failed: ${error.message ?? error.code}');
      return null;
    }
  }

  static String? initialDirectoryFor(String currentPath) {
    final path = currentPath.trim();
    if (path.isEmpty) return null;
    final type = FileSystemEntity.typeSync(path);
    if (type == FileSystemEntityType.directory) return path;
    if (type == FileSystemEntityType.file) return File(path).parent.path;
    final parent = File(path).parent.path;
    if (parent.isNotEmpty && Directory(parent).existsSync()) return parent;
    return null;
  }
}

class TelaPathField extends StatefulWidget {
  const TelaPathField({
    super.key,
    required this.controller,
    required this.label,
    required this.hint,
    required this.kind,
    required this.enabled,
    this.dialogTitle,
    this.fileExtensions = const ['exe'],
    this.bottomSpacing = 12,
    this.errorText,
    this.onChanged,
  });

  final TextEditingController controller;
  final String label;
  final String hint;
  final TelaPathPickerKind kind;
  final bool enabled;
  final String? dialogTitle;
  final List<String> fileExtensions;
  final double bottomSpacing;
  final String? errorText;
  final ValueChanged<String>? onChanged;

  @override
  State<TelaPathField> createState() => _TelaPathFieldState();
}

class _TelaPathFieldState extends State<TelaPathField> {
  bool _picking = false;

  Future<void> _pick() async {
    if (_picking || !widget.enabled) return;
    setState(() => _picking = true);
    try {
      final initialDirectory = TelaNativePathPicker.initialDirectoryFor(
        widget.controller.text,
      );
      final selected = widget.kind == TelaPathPickerKind.file
          ? await TelaNativePathPicker.pickFile(
              title: widget.dialogTitle ?? tr('选择文件'),
              extensions: widget.fileExtensions,
              initialDirectory: initialDirectory,
            )
          : await TelaNativePathPicker.pickDirectory(
              title: widget.dialogTitle ?? tr('选择文件夹'),
              initialDirectory: initialDirectory,
            );
      if (!mounted || selected == null || selected.isEmpty) return;
      widget.controller.text = selected;
      widget.controller.selection = TextSelection.collapsed(
        offset: selected.length,
      );
      widget.onChanged?.call(selected);
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colorScheme;
    final canBrowse = widget.enabled && TelaNativePathPicker.supported;
    return Padding(
      padding: EdgeInsets.only(bottom: widget.bottomSpacing),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            widget.label,
            style: telaLabelStyle(context)
                .copyWith(color: colors.onSurfaceVariant),
          ),
          const SizedBox(height: 6),
          Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              Expanded(
                child: TextField(
                  controller: widget.controller,
                  enabled: widget.enabled,
                  onChanged: widget.onChanged,
                  decoration: InputDecoration(
                    hint: widget.hint.isEmpty
                        ? null
                        : buildInputHint(context, widget.hint),
                    errorText: widget.errorText,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              SizedBox(
                width: 104,
                child: OutlinedButton.icon(
                  onPressed: canBrowse && !_picking ? _pick : null,
                  icon: GlyphIcon(
                    widget.kind == TelaPathPickerKind.file
                        ? TelaGlyphs.file
                        : TelaGlyphs.folder,
                    size: 16,
                    color: colors.primary,
                  ),
                  label: Text(tr('浏览')),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
