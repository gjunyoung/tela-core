class ProfileLoraSpec {
  const ProfileLoraSpec({
    required this.file,
    this.strength = '',
    this.mode = '',
  });

  final String file;
  final String strength;
  final String mode;
}

const telaViggleRemakePreset = 'viggle-remake';
const telaViggleRemakeEditKnots =
    '1.0,0.983607,0.96,0.923077,0.857143,0.705882,0.0';
const telaViggleRemakeSwapKnots =
    '1.0,0.990476,0.965243,0.923077,0.8,0.631579,0.0';

class ProfileStartupParts {
  const ProfileStartupParts({
    required this.fields,
    required this.loras,
    required this.extra,
  });

  final Map<String, String> fields;
  final List<ProfileLoraSpec> loras;
  final List<String> extra;
}

const _fieldFlags = <String, String>{
  '--checkpoint': 'checkpoint',
  '--model': 'checkpoint',
  '--text-encoder': 'textEncoder',
  '--image-vae': 'imageVae',
  '--video-vae': 'videoVae',
  '--video-vae-decode': 'videoVaeDecode',
  '--audio-vae': 'audioVae',
  '--dwd-adapter': 'dwdAdapter',
  '--sampler': 'sampler',
  '--steps': 'steps',
  '--knots': 'knots',
  '--cfg': 'cfg',
  '--shift': 'shift',
};

const _loraModes = {'fold', 'branch', 'ref'};

String _clean(String value) {
  var text = value.trim();
  if (text.length >= 2 &&
      ((text.startsWith('"') && text.endsWith('"')) ||
          (text.startsWith("'") && text.endsWith("'")))) {
    text = text.substring(1, text.length - 1);
  }
  return text;
}

ProfileLoraSpec parseProfileLoraSpec(String raw) {
  var file = _clean(raw);
  var strength = '';
  var mode = '';
  var colon = file.lastIndexOf(':');
  if (colon > 0) {
    final tail = file.substring(colon + 1);
    if (_loraModes.contains(tail.toLowerCase())) {
      mode = tail.toLowerCase();
      file = file.substring(0, colon);
    }
  }
  colon = file.lastIndexOf(':');
  if (colon > 0) {
    final tail = file.substring(colon + 1);
    if (num.tryParse(tail) != null) {
      strength = tail;
      file = file.substring(0, colon);
    }
  }
  return ProfileLoraSpec(file: _clean(file), strength: strength, mode: mode);
}

String _fileNameOf(String value) {
  final normalized = value.replaceAll('\\', '/');
  final slash = normalized.lastIndexOf('/');
  return slash >= 0 ? normalized.substring(slash + 1) : normalized;
}

String inferViggleRemakeMode({
  required String checkpoint,
  required String knots,
}) {
  final name = _fileNameOf(checkpoint).toLowerCase();
  if (name.contains('edit') && !name.contains('swap')) return 'edit';
  if (name.contains('swap') && !name.contains('edit')) return 'swap';
  final trimmed = knots.trim();
  if (trimmed == telaViggleRemakeEditKnots || trimmed.contains('0.983607')) {
    return 'edit';
  }
  if (trimmed == telaViggleRemakeSwapKnots || trimmed.contains('0.990476')) {
    return 'swap';
  }
  return 'swap';
}

/// The Viggle Remake profile supplies its own official preset. Drop any
/// preset left behind by an older saved profile or typed in advanced args.
List<String> stripProfilePresetArgs(Iterable<String> tokens) {
  final source = tokens.toList(growable: false);
  final kept = <String>[];
  for (var index = 0; index < source.length; index++) {
    final token = source[index];
    if (token == '--preset') {
      if (index + 1 < source.length && !source[index + 1].startsWith('--')) {
        index++;
      }
      continue;
    }
    if (token.startsWith('--preset=')) continue;
    kept.add(token);
  }
  return kept;
}

List<String> composeViggleRemakeStartupArgs({
  required String checkpoint,
  required String mode,
  List<String> extra = const [],
}) {
  final args = <String>['--preset', telaViggleRemakePreset];
  final path = _clean(checkpoint);
  if (path.isNotEmpty) {
    args.addAll(['--checkpoint', path]);
  }
  if (mode == 'edit') {
    args.addAll(['--knots', telaViggleRemakeEditKnots]);
  }
  for (final token in stripProfilePresetArgs(extra)) {
    final line = token.trim();
    if (line.isNotEmpty) args.add(line);
  }
  return args;
}

String _formatLora(ProfileLoraSpec lora) {
  final file = _clean(lora.file);
  if (file.isEmpty) return '';
  final strength = lora.strength.trim();
  final mode = lora.mode.trim().toLowerCase();
  final segments = [file];
  if (strength.isNotEmpty) segments.add(strength);
  if (mode.isNotEmpty && strength.isNotEmpty) segments.add(mode);
  return segments.join(':');
}

ProfileStartupParts parseProfileStartupArgs(List<String> args) {
  final fields = <String, String>{};
  final loras = <ProfileLoraSpec>[];
  final extra = <String>[];
  var index = 0;
  while (index < args.length) {
    final token = args[index];
    var flag = token;
    String? inlineValue;
    if (token.startsWith('--')) {
      final equals = token.indexOf('=');
      if (equals > 0) {
        flag = token.substring(0, equals);
        inlineValue = token.substring(equals + 1);
      }
    }

    final field = _fieldFlags[flag];
    final repeated = flag == '--lora';
    if (field != null || repeated) {
      var value = inlineValue;
      if (value == null &&
          index + 1 < args.length &&
          !args[index + 1].startsWith('--')) {
        value = args[index + 1];
        index++;
      }
      if (value != null) {
        if (flag == '--lora') {
          final cleaned = _clean(value);
          if (cleaned.toLowerCase() == 'none') {
            if (inlineValue != null) {
              extra.add(token);
            } else {
              extra.add(flag);
              extra.add(value);
            }
          } else if (cleaned.isNotEmpty) {
            loras.add(parseProfileLoraSpec(cleaned));
          }
        } else {
          fields[field!] = _clean(value);
        }
        index++;
        continue;
      }
    }
    extra.add(token);
    index++;
  }
  return ProfileStartupParts(fields: fields, loras: loras, extra: extra);
}

List<String> composeProfileStartupArgs(ProfileStartupParts parts) {
  final args = <String>[];

  void addField(String flag, String key) {
    final value = _clean(parts.fields[key] ?? '');
    if (value.isEmpty) return;
    args.add(flag);
    args.add(value);
  }

  addField('--checkpoint', 'checkpoint');
  addField('--text-encoder', 'textEncoder');
  addField('--image-vae', 'imageVae');
  addField('--video-vae', 'videoVae');
  addField('--video-vae-decode', 'videoVaeDecode');
  addField('--audio-vae', 'audioVae');
  addField('--dwd-adapter', 'dwdAdapter');
  addField('--sampler', 'sampler');
  addField('--steps', 'steps');
  addField('--knots', 'knots');
  addField('--cfg', 'cfg');
  addField('--shift', 'shift');

  for (final lora in parts.loras) {
    final spec = _formatLora(lora);
    if (spec.isEmpty) continue;
    args.add('--lora');
    args.add(spec);
  }
  for (final token in parts.extra) {
    final line = token.trim();
    if (line.isEmpty) continue;
    args.add(line);
  }
  return args;
}
