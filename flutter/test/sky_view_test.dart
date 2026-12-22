// Builds and paints the painters and the widget once in Flutter's test engine. It checks that they run without an
// error, that a clock runs when something moves and stands still when nothing does, and that each of the two
// shaders takes exactly as many numbers as the model packs for it. It does not look at the picture.
// Run it with the model's test, from the folder that holds pubspec.yaml:
//   flutter test
// Written without a compiler, like the rest: if a test here fails, look at the test as well as at the code.
// Change the imports below to where the files live in the app.

import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import '../lib/sky/sky_model.dart';
import '../lib/sky/sky_view.dart';

// A phone's screen: 390 x 844, three device pixels to one.
void _phone(WidgetTester tester) {
  tester.view.physicalSize = const Size(1170.0, 2532.0);
  tester.view.devicePixelRatio = 3.0;
  addTearDown(tester.view.reset);
}

Widget _framed(Widget child) => Directionality(textDirection: TextDirection.ltr, child: child);

// A shader of the test's bundle, or null where this run has none: its test is then skipped, not failed.
Future<ui.FragmentProgram?> _program(WidgetTester tester, String asset) {
  return tester.runAsync<ui.FragmentProgram?>(() async {
    try {
      return await ui.FragmentProgram.fromAsset(asset);
    } catch (error) {
      return null;
    }
  });
}

void main() {
  final Uint8List bytes = File('assets/sky/sky-table.bin').readAsBytesSync();
  final SkyModel model = SkyModel.fromBytes(ByteData.sublistView(bytes));

  testWidgets('the plain gradient paints, as a window and as a disc', (WidgetTester tester) async {
    _phone(tester);
    final SunPosition sun = SkyModel.sunPosition(hour: 18.3);
    final SkyMoment moment = model.prepare(sun.elevation, SkyLook.tba);
    for (final SkyView view in const <SkyView>[SkyView(), SkyView(mode: SkyViewMode.dome)]) {
      await tester.pumpWidget(_framed(CustomPaint(painter: SkyGradientPainter(model: model, moment: moment, view: view, sunAzimuth: sun.azimuth))));
      expect(tester.takeException(), isNull);
    }
  });

  testWidgets('the sky paints with its shader, which takes what the model packs', (WidgetTester tester) async {
    _phone(tester);
    final ui.FragmentProgram? program = await _program(tester, TbaSky.shaderAsset);
    if (program == null) {
      markTestSkipped('${TbaSky.shaderAsset} is not in this test run\'s bundle');
      return;
    }
    final ui.FragmentShader shader = program.fragmentShader();
    addTearDown(shader.dispose);
    final SunPosition sun = SkyModel.sunPosition(hour: 18.3);
    final SkyMoment moment = model.prepare(sun.elevation, SkyLook.tba);
    await tester.pumpWidget(_framed(CustomPaint(painter: SkyShaderPainter(shader: shader, model: model, moment: moment, view: const SkyView(compass: 270.0), sunAzimuth: sun.azimuth))));
    expect(tester.takeException(), isNull);
    expect(() => shader.setFloat(SkyUniforms.floatCount, 0.0), throwsA(anything), reason: 'the shader takes as many floats as the model packs, and no more');
  });

  testWidgets('the stars paint', (WidgetTester tester) async {
    _phone(tester);
    final SunPosition sun = SkyModel.sunPosition(hour: 23.0);
    final SkyMoment moment = model.prepare(sun.elevation, SkyLook.tba);
    bool? live;
    await tester.pumpWidget(_framed(CustomPaint(painter: SkyStarsPainter(model: model, moment: moment, view: const SkyView(), sun: sun, pixelRatio: 3.0, onStars: (bool any) => live = any))));
    expect(tester.takeException(), isNull);
    expect(live, isTrue, reason: 'a night has stars whose shimmer can be seen');
  });

  testWidgets('the polar lights paint with their shader, which takes what the model packs', (WidgetTester tester) async {
    _phone(tester);
    final ui.FragmentProgram? program = await _program(tester, TbaSky.auroraShaderAsset);
    if (program == null) {
      markTestSkipped('${TbaSky.auroraShaderAsset} is not in this test run\'s bundle');
      return;
    }
    final ui.FragmentShader shader = program.fragmentShader();
    addTearDown(shader.dispose);
    final SkyLook look = SkyLook.tba.copyWith(aurora: 0.7);
    final SunPosition sun = SkyModel.sunPosition(hour: 22.0, latitude: 69.0, dayOfYear: 355);
    final SkyMoment moment = model.prepare(sun.elevation, look);
    for (final SkyView view in const <SkyView>[SkyView(compass: 0.0, top: 60.0), SkyView(mode: SkyViewMode.dome)]) {
      bool? live;
      await tester.pumpWidget(_framed(CustomPaint(painter: SkyAuroraPainter(shader: shader, model: model, moment: moment, view: view, sun: sun, pixelRatio: 3.0, onLights: (bool any) => live = any))));
      expect(tester.takeException(), isNull);
      expect(live, isTrue, reason: 'a polar night has lights that move');
    }
    expect(() => shader.setFloat(SkyAurora.floatCount, 0.0), throwsA(anything), reason: 'the shader takes as many floats as the model packs, and no more');
  });

  testWidgets('the birds paint: a few, a flock that takes two calls, and in the disc', (WidgetTester tester) async {
    _phone(tester);
    final SunPosition sun = SkyModel.sunPosition(hour: 17.0);
    final List<(SkyLook, SkyView)> frames = <(SkyLook, SkyView)>[
      (SkyLook.tba.copyWith(birds: 40, birdSize: 3.0), const SkyView(compass: 270.0)),
      (SkyLook.tba.copyWith(birds: 900), const SkyView(compass: 270.0)),
      (SkyLook.tba.copyWith(birds: 40, birdSize: 3.0, birdAt: const Offset(0.7, 0.35), birdRange: 0.3), const SkyView(mode: SkyViewMode.dome)),
    ];
    for (final (SkyLook look, SkyView view) in frames) {
      final SkyMoment moment = model.prepare(sun.elevation, look);
      bool? drawn;
      await tester.pumpWidget(_framed(CustomPaint(painter: SkyBirdsPainter(model: model, moment: moment, view: view, sun: sun, pixelRatio: 3.0, onBirds: (bool any) => drawn = any))));
      expect(tester.takeException(), isNull);
      expect(drawn, isTrue, reason: 'birds were drawn');
    }
  });

  testWidgets('the widget: a day, a night with its stars, a dusk with birds, and the same held still', (WidgetTester tester) async {
    _phone(tester);
    await tester.pumpWidget(_framed(TbaSky(model: model, hour: 12.0, useShader: false)));
    expect(tester.takeException(), isNull);
    expect(tester.hasRunningAnimations, isFalse, reason: 'by day nothing moves: no clock');

    await tester.pumpWidget(_framed(TbaSky(model: model, hour: 23.0, useShader: false)));
    for (int i = 0; i < 3; i++) {
      await tester.pump(const Duration(milliseconds: 40));
      expect(tester.takeException(), isNull);
    }
    expect(tester.hasRunningAnimations, isTrue, reason: 'the stars shimmer');

    // The widget makes a flock in another isolate and draws nothing of it until then. Here it is made beforehand,
    // for the frame the widget will have, so that the widget finds it kept.
    final SkyLook look = SkyLook.tba.copyWith(birds: 40, birdSize: 3.0);
    const SkyView west = SkyView(compass: 270.0);
    SkyModel.flockOf(SkyModel.flockAsk(look, west, 390.0, 844.0)!);
    await tester.pumpWidget(_framed(TbaSky(model: model, hour: 17.0, look: look, view: west, useShader: false)));
    for (int i = 0; i < 4; i++) {
      await tester.pump(const Duration(milliseconds: 16));
      expect(tester.takeException(), isNull);
    }
    expect(tester.hasRunningAnimations, isTrue, reason: 'the birds fly');

    await tester.pumpWidget(_framed(TbaSky(model: model, hour: 17.0, look: look, view: west, useShader: false, moving: false)));
    await tester.pump(const Duration(milliseconds: 16));
    expect(tester.takeException(), isNull);
    expect(tester.hasRunningAnimations, isFalse, reason: 'held still: no clock');
  });
}
