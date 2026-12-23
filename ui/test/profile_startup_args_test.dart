import 'package:flutter_test/flutter_test.dart';
import 'package:tela_core_ui/src/profile_startup_args.dart';

void main() {
  test('parses structured model, sampling and LoRA startup arguments', () {
    final parts = parseProfileStartupArgs([
      '--preset',
      'anyflow2-ref2va',
      '--quant',
      'dit=int8',
      '--quant',
      'text=int8',
      '--text-encoder',
      'te.safetensors',
      '--image-vae',
      'image-vae.safetensors',
      '--video-vae',
      'video-vae.safetensors',
      '--video-vae-decode',
      'video-vae-decode.safetensors',
      '--audio-vae',
      'audio-vae.safetensors',
      '--sampler',
      'euler',
      '--steps',
      '25',
      '--cfg',
      '4.5',
      '--shift',
      '6/3',
      '--lora',
      'none',
      '--lora',
      r'C:\models\pika.safetensors:1.0:fold',
      '--lora',
      'https://civitai.com/models/2890588:0.7',
      '--spark',
      'on',
    ]);

    expect(parts.fields['sampler'], 'euler');
    expect(parts.fields['steps'], '25');
    expect(parts.fields['cfg'], '4.5');
    expect(parts.fields['shift'], '6/3');
    expect(parts.loras, hasLength(2));
    expect(parts.loras[0].file, r'C:\models\pika.safetensors');
    expect(parts.loras[0].strength, '1.0');
    expect(parts.loras[0].mode, 'fold');
    expect(parts.loras[1].file, 'https://civitai.com/models/2890588');
    expect(parts.loras[1].strength, '0.7');
    expect(parts.loras[1].mode, '');
    expect(parts.extra, [
      '--preset',
      'anyflow2-ref2va',
      '--quant',
      'dit=int8',
      '--quant',
      'text=int8',
      '--lora',
      'none',
      '--spark',
      'on',
    ]);
  });

  test('composes structured fields and LoRAs back into startup arguments', () {
    final args = composeProfileStartupArgs(
      const ProfileStartupParts(
        fields: {
          'checkpoint': 'h3.safetensors',
          'sampler': 'euler',
          'steps': '25',
          'cfg': '4.5',
          'shift': '6/3',
        },
        loras: [
          ProfileLoraSpec(
            file: r'C:\models\pika.safetensors',
            strength: '1.0',
            mode: 'branch',
          ),
          ProfileLoraSpec(file: 'adapter.safetensors'),
          ProfileLoraSpec(file: ''),
        ],
        extra: ['--spark', 'on', ''],
      ),
    );

    expect(args, [
      '--checkpoint',
      'h3.safetensors',
      '--sampler',
      'euler',
      '--steps',
      '25',
      '--cfg',
      '4.5',
      '--shift',
      '6/3',
      '--lora',
      r'C:\models\pika.safetensors:1.0:branch',
      '--lora',
      'adapter.safetensors',
      '--spark',
      'on',
    ]);
  });

  test('supports custom sigma fields, inline values and model alias', () {
    final parts = parseProfileStartupArgs([
      '--model=h3.safetensors',
      '--knots',
      '1.0,0.8,0.0',
      '--sampler=euler',
      '--unknown',
      'value',
    ]);

    expect(parts.fields['checkpoint'], 'h3.safetensors');
    expect(parts.fields['knots'], '1.0,0.8,0.0');
    expect(parts.fields['sampler'], 'euler');
    expect(parts.extra, ['--unknown', 'value']);

    final composed = composeProfileStartupArgs(parts);
    expect(composed, [
      '--checkpoint',
      'h3.safetensors',
      '--sampler',
      'euler',
      '--knots',
      '1.0,0.8,0.0',
      '--unknown',
      'value',
    ]);
  });

  test('parses and composes the DWD adapter field', () {
    final parts = parseProfileStartupArgs([
      '--checkpoint',
      'fl2va.safetensors',
      '--dwd-adapter',
      'pi_h3_4step.safetensors',
      '--spark',
      'on',
    ]);

    expect(parts.fields['dwdAdapter'], 'pi_h3_4step.safetensors');
    expect(parts.extra, ['--spark', 'on']);
    expect(composeProfileStartupArgs(parts), [
      '--checkpoint',
      'fl2va.safetensors',
      '--dwd-adapter',
      'pi_h3_4step.safetensors',
      '--spark',
      'on',
    ]);
  });

  test('composes Viggle Remake startup arguments from mode recipes', () {
    expect(
      composeViggleRemakeStartupArgs(
        checkpoint: '/models/viggle-remake-swap.safetensors',
        mode: 'swap',
        extra: ['--preset', 'old-preset', '--pins', 'none,0'],
      ),
      [
        '--preset',
        'viggle-remake',
        '--checkpoint',
        '/models/viggle-remake-swap.safetensors',
        '--pins',
        'none,0',
      ],
    );
    expect(
      composeViggleRemakeStartupArgs(
        checkpoint: '/models/viggle-remake-edit.safetensors',
        mode: 'edit',
        extra: const [],
      ),
      [
        '--preset',
        'viggle-remake',
        '--checkpoint',
        '/models/viggle-remake-edit.safetensors',
        '--knots',
        telaViggleRemakeEditKnots,
      ],
    );
  });

  test('infers Viggle Remake mode from checkpoint or saved knots', () {
    expect(
      inferViggleRemakeMode(
        checkpoint: '/models/viggle-remake-swap-nvfp4.safetensors',
        knots: '',
      ),
      'swap',
    );
    expect(
      inferViggleRemakeMode(
        checkpoint: '/models/viggle-remake-edit-nvfp4.safetensors',
        knots: '',
      ),
      'edit',
    );
    expect(
      inferViggleRemakeMode(
        checkpoint: '/models/custom-remake.safetensors',
        knots: telaViggleRemakeEditKnots,
      ),
      'edit',
    );
  });
}
