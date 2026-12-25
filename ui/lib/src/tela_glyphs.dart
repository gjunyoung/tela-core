import 'package:prism_ui/icons/icons.dart';

/// Tela Core's own navigation marks, drawn with prism_ui's glyph engine.
abstract final class TelaGlyphs {
  static const monitor = Glyph([
    GlyphPolyline([
      GlyphVertex(3, 12),
      GlyphVertex(7, 12),
      GlyphVertex(9.5, 6),
      GlyphVertex(13, 18),
      GlyphVertex(15.5, 12),
      GlyphVertex(21, 12),
    ], role: GlyphRole.line),
  ]);

  static const memory = Glyph([
    GlyphBox(4.5, 7, 19.5, 17, 2.2, role: GlyphRole.line),
    GlyphBox(9, 10.5, 15, 13.5, 1.0, role: GlyphRole.detail),
    GlyphPolyline([
      GlyphVertex(8, 4.5),
      GlyphVertex(8, 7),
    ], role: GlyphRole.line),
    GlyphPolyline([
      GlyphVertex(12, 4.5),
      GlyphVertex(12, 7),
    ], role: GlyphRole.line),
    GlyphPolyline([
      GlyphVertex(16, 4.5),
      GlyphVertex(16, 7),
    ], role: GlyphRole.line),
    GlyphPolyline([
      GlyphVertex(8, 17),
      GlyphVertex(8, 19.5),
    ], role: GlyphRole.line),
    GlyphPolyline([
      GlyphVertex(12, 17),
      GlyphVertex(12, 19.5),
    ], role: GlyphRole.line),
    GlyphPolyline([
      GlyphVertex(16, 17),
      GlyphVertex(16, 19.5),
    ], role: GlyphRole.line),
  ]);

  static const dashboard = Glyph([
    GlyphBox(3.5, 3.5, 10.5, 10.5, 2.4, role: GlyphRole.line),
    GlyphBox(13.5, 3.5, 20.5, 10.5, 2.4, role: GlyphRole.line),
    GlyphBox(3.5, 13.5, 10.5, 20.5, 2.4, role: GlyphRole.line),
    GlyphBox(13.5, 13.5, 20.5, 20.5, 2.4, role: GlyphRole.line),
  ]);

  static const profiles = Glyph([
    GlyphPolyline(
      [
        GlyphVertex(12, 3.5),
        GlyphVertex(20.5, 8, 0.6),
        GlyphVertex(12, 12.5, 0.6),
        GlyphVertex(3.5, 8, 0.6),
      ],
      closed: true,
      role: GlyphRole.line,
    ),
    GlyphPolyline([
      GlyphVertex(4.2, 12.1),
      GlyphVertex(12, 16, 0.5),
      GlyphVertex(19.8, 12.1),
    ], role: GlyphRole.line),
    GlyphPolyline([
      GlyphVertex(4.2, 16.1),
      GlyphVertex(12, 20, 0.5),
      GlyphVertex(19.8, 16.1),
    ], role: GlyphRole.line),
  ]);

  static const engine = Glyph([
    GlyphCircle(12, 12, 8.4, role: GlyphRole.line),
    GlyphCircle(12, 12, 3.4, role: GlyphRole.line),
    GlyphCircle(12, 3.1, 0.9, solid: true),
    GlyphCircle(20.9, 12, 0.9, solid: true),
    GlyphCircle(12, 20.9, 0.9, solid: true),
    GlyphCircle(3.1, 12, 0.9, solid: true),
  ]);

  static const tasks = Glyph([
    GlyphBox(3.5, 4.3, 7.2, 8, 1.3, role: GlyphRole.line),
    GlyphPolyline([
      GlyphVertex(9.6, 6.1),
      GlyphVertex(20.3, 6.1),
    ], role: GlyphRole.line),
    GlyphBox(3.5, 10.1, 7.2, 13.8, 1.3, role: GlyphRole.line),
    GlyphPolyline([
      GlyphVertex(9.6, 11.9),
      GlyphVertex(20.3, 11.9),
    ], role: GlyphRole.line),
    GlyphBox(3.5, 15.9, 7.2, 19.6, 1.3, role: GlyphRole.line),
    GlyphPolyline([
      GlyphVertex(9.6, 17.7),
      GlyphVertex(20.3, 17.7),
    ], role: GlyphRole.line),
  ]);

  static const logs = Glyph([
    GlyphPolyline(
      [
        GlyphVertex(6, 3.5, 1.8),
        GlyphVertex(14.5, 3.5),
        GlyphVertex(19.5, 8.5, 1.8),
        GlyphVertex(19.5, 20.5, 1.8),
        GlyphVertex(6, 20.5, 1.8),
      ],
      closed: true,
      role: GlyphRole.line,
    ),
    GlyphPolyline([
      GlyphVertex(14.5, 3.5),
      GlyphVertex(14.5, 8.5),
      GlyphVertex(19.5, 8.5),
    ], role: GlyphRole.detail),
    GlyphPolyline([
      GlyphVertex(9, 12.2),
      GlyphVertex(16.5, 12.2),
    ], role: GlyphRole.line),
    GlyphPolyline([
      GlyphVertex(9, 15.7),
      GlyphVertex(16.5, 15.7),
    ], role: GlyphRole.line),
  ]);

  static const settings = Glyph([
    GlyphPolyline([
      GlyphVertex(3.5, 6.4),
      GlyphVertex(20.5, 6.4),
    ], role: GlyphRole.line),
    GlyphCircle(9, 6.4, 2.2, role: GlyphRole.line),
    GlyphPolyline([
      GlyphVertex(3.5, 12),
      GlyphVertex(20.5, 12),
    ], role: GlyphRole.line),
    GlyphCircle(15, 12, 2.2, role: GlyphRole.line),
    GlyphPolyline([
      GlyphVertex(3.5, 17.6),
      GlyphVertex(20.5, 17.6),
    ], role: GlyphRole.line),
    GlyphCircle(7.5, 17.6, 2.2, role: GlyphRole.line),
  ]);

  static const download = Glyph([
    GlyphPolyline([
      GlyphVertex(12, 3.5),
      GlyphVertex(12, 15.5),
    ], role: GlyphRole.line),
    GlyphPolyline([
      GlyphVertex(6.5, 10.5, 1.6),
      GlyphVertex(12, 16.2, 1.6),
      GlyphVertex(17.5, 10.5, 1.6),
    ], role: GlyphRole.line),
    GlyphPolyline([
      GlyphVertex(4, 20),
      GlyphVertex(20, 20),
    ], role: GlyphRole.line),
  ]);

  static const folder = Glyph([
    GlyphPolyline(
      [
        GlyphVertex(3.5, 18.7, 1.8),
        GlyphVertex(3.5, 5.5, 1.8),
        GlyphVertex(9.0, 5.5, 1.2),
        GlyphVertex(11.2, 8.0, 1.2),
        GlyphVertex(20.5, 8.0, 1.8),
        GlyphVertex(20.5, 18.7, 1.8),
      ],
      closed: true,
      role: GlyphRole.line,
    ),
  ]);

  static const file = Glyph([
    GlyphPolyline(
      [
        GlyphVertex(6, 3.5, 1.8),
        GlyphVertex(14.5, 3.5),
        GlyphVertex(19.5, 8.5, 1.8),
        GlyphVertex(19.5, 20.5, 1.8),
        GlyphVertex(6, 20.5, 1.8),
      ],
      closed: true,
      role: GlyphRole.line,
    ),
    GlyphPolyline([
      GlyphVertex(14.5, 3.5),
      GlyphVertex(14.5, 8.5),
      GlyphVertex(19.5, 8.5),
    ], role: GlyphRole.detail),
  ]);

  static const version = Glyph([
    GlyphPolyline(
      [
        GlyphVertex(3.4, 12.0, 1.8),
        GlyphVertex(8.4, 5.0, 1.8),
        GlyphVertex(20.4, 5.0, 1.8),
        GlyphVertex(20.4, 19.0, 1.8),
        GlyphVertex(8.4, 19.0, 1.8),
      ],
      closed: true,
      role: GlyphRole.line,
    ),
    GlyphCircle(11.0, 12.0, 1.7, role: GlyphRole.line),
  ]);

  static const ai = Glyph([
    GlyphPolyline(
      [
        GlyphVertex(9.5, 3.2, 0.5),
        GlyphVertex(11.4, 8.1, 0.5),
        GlyphVertex(16.3, 10.0, 0.5),
        GlyphVertex(11.4, 11.9, 0.5),
        GlyphVertex(9.5, 16.8, 0.5),
        GlyphVertex(7.6, 11.9, 0.5),
        GlyphVertex(2.7, 10.0, 0.5),
        GlyphVertex(7.6, 8.1, 0.5),
      ],
      closed: true,
      role: GlyphRole.line,
    ),
    GlyphCircle(18.1, 6.2, 1.15, solid: true),
    GlyphCircle(18.1, 16.8, 0.85, role: GlyphRole.line),
  ]);
}
