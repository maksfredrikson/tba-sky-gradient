// TBA Sky in a widget tree.
//
//   final model = await SkyModel.load();                        // once, for example at start-up
//   TbaSky(model: model, hour: 18.3)                            // a moment of the design day
//   TbaSkyNow(model: model, latitude: 52.5, longitude: 13.4)    // the real sky of a place, following the clock
//
// Two ways of drawing the same model:
//   - the fragment shader (shaders/sky.frag): the exact picture, with the glow round the sun, dither and grain
//   - a plain gradient (SkyGradientPainter): costs next to nothing and works on every device, but has no glow,
//     and in dome mode it does not show which side the sun is on
// TbaSky draws with the shader when it loads and with the gradient until then, or when it cannot load.
//
// Give the widget a size from outside (Positioned.fill, SizedBox, Expanded): it fills what it is given.

import 'dart:async';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

import 'sky_model.dart';

/// Draws the sky with the fragment shader.
class SkyShaderPainter extends CustomPainter {
  SkyShaderPainter({
    required this.shader,
    required this.model,
    required this.moment,
    required this.view,
    this.sunAzimuth = 180.0,
    this.seed = 0.0,
  });

  final ui.FragmentShader shader;
  final SkyModel model;
  final SkyMoment moment;
  final SkyView view;
  final double sunAzimuth;

  /// Change it every frame for living grain; keep it for still grain.
  final double seed;

  @override
  void paint(Canvas canvas, Size size) {
    if (size.isEmpty) return;
    final Float32List floats = model.uniforms(moment, view, size.width, size.height, sunAzimuth: sunAzimuth, seed: seed).pack();
    for (int i = 0; i < floats.length; i++) {
      shader.setFloat(i, floats[i]);
    }
    canvas.drawRect(Offset.zero & size, Paint()..shader = shader);
  }

  @override
  bool shouldRepaint(SkyShaderPainter oldDelegate) {
    return !identical(oldDelegate.moment, moment) ||
        oldDelegate.view != view ||
        oldDelegate.sunAzimuth != sunAzimuth ||
        oldDelegate.seed != seed ||
        !identical(oldDelegate.shader, shader);
  }
}

/// Draws the sky as a plain gradient: vertical for a window, radial for a dome.
class SkyGradientPainter extends CustomPainter {
  SkyGradientPainter({
    required this.model,
    required this.moment,
    required this.view,
    this.sunAzimuth = 180.0,
    this.stops = 32,
  });

  final SkyModel model;
  final SkyMoment moment;
  final SkyView view;
  final double sunAzimuth;
  final int stops;

  @override
  void paint(Canvas canvas, Size size) {
    if (size.isEmpty) return;
    if (view.mode == SkyViewMode.dome) {
      // The disc without its sunny side: zenith in the middle, the horizon colour at the rim, seen side on to the sun.
      final SkyView flat = view.copyWith(mode: SkyViewMode.window, noCompass: true, heading: 90.0, top: 90.0, horizon: 1.0, groundMix: 0.0);
      final List<SkyStop> list = model.stops(moment, flat, count: stops, sunAzimuth: sunAzimuth);
      final Offset centre = Offset(view.cx * size.width, view.cy * size.height);
      final double radius = view.radius * math.min(size.width, size.height) * (1 - view.rim);
      final Paint paint = Paint()
        ..shader = ui.Gradient.radial(
          centre,
          radius,
          <Color>[for (final SkyStop s in list) s.color],
          <double>[for (final SkyStop s in list) s.offset],
        );
      canvas.drawCircle(centre, radius, paint);
      return;
    }
    final List<SkyStop> list = model.stops(moment, view, count: stops, sunAzimuth: sunAzimuth);
    final Paint paint = Paint()
      ..shader = ui.Gradient.linear(
        Offset.zero,
        Offset(0, size.height),
        <Color>[for (final SkyStop s in list) s.color],
        <double>[for (final SkyStop s in list) s.offset],
      );
    canvas.drawRect(Offset.zero & size, paint);
  }

  @override
  bool shouldRepaint(SkyGradientPainter oldDelegate) {
    return !identical(oldDelegate.moment, moment) || oldDelegate.view != view || oldDelegate.sunAzimuth != sunAzimuth || oldDelegate.stops != stops;
  }
}

/// The sky at one moment.
class TbaSky extends StatefulWidget {
  /// A moment of the design day: [hour] is solar time, 12 = the sun at its highest.
  const TbaSky({
    super.key,
    required this.model,
    required this.hour,
    this.latitude = 40.0,
    this.dayOfYear = 80,
    this.look = SkyLook.tba,
    this.view = const SkyView(),
    this.useShader = true,
    this.seed = 0.0,
    this.child,
  }) : sun = null;

  /// The sky for a sun position worked out elsewhere, for example with [SkyModel.sunAt].
  const TbaSky.forSun({
    super.key,
    required this.model,
    required SunPosition this.sun,
    this.look = SkyLook.tba,
    this.view = const SkyView(),
    this.useShader = true,
    this.seed = 0.0,
    this.child,
  })  : hour = 12.0,
        latitude = 40.0,
        dayOfYear = 80;

  /// Where the shader is declared in pubspec.yaml. Inside a package it is 'packages/<name>/shaders/sky.frag'.
  static String shaderAsset = 'shaders/sky.frag';

  final SkyModel model;
  final double hour;
  final double latitude;
  final int dayOfYear;
  final SunPosition? sun;
  final SkyLook look;
  final SkyView view;

  /// false draws the plain gradient even where the shader is available.
  final bool useShader;
  final double seed;
  final Widget? child;

  @override
  State<TbaSky> createState() => _TbaSkyState();
}

class _TbaSkyState extends State<TbaSky> {
  static Future<ui.FragmentProgram>? _program; // compiled once for the whole app
  ui.FragmentShader? _shader;
  SkyMoment? _moment;
  double? _momentElevation;
  SkyLook? _momentLook;
  SkyModel? _momentModel;

  @override
  void initState() {
    super.initState();
    if (widget.useShader) _loadShader();
  }

  @override
  void didUpdateWidget(TbaSky oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.useShader && _shader == null) _loadShader();
  }

  Future<void> _loadShader() async {
    try {
      final ui.FragmentProgram program = await (_program ??= ui.FragmentProgram.fromAsset(TbaSky.shaderAsset));
      if (!mounted || _shader != null) return;
      setState(() {
        _shader = program.fragmentShader();
      });
    } catch (error) {
      // No shader in this build or on this device: the gradient stays.
      debugPrint('TBA Sky: drawing the plain gradient, the shader did not load ($error)');
    }
  }

  @override
  void dispose() {
    _shader?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final SunPosition sun = widget.sun ?? SkyModel.sunPosition(hour: widget.hour, latitude: widget.latitude, dayOfYear: widget.dayOfYear);
    SkyMoment? moment = _moment;
    if (moment == null || _momentElevation != sun.elevation || _momentLook != widget.look || !identical(_momentModel, widget.model)) {
      moment = widget.model.prepare(sun.elevation, widget.look);
      _moment = moment;
      _momentElevation = sun.elevation;
      _momentLook = widget.look;
      _momentModel = widget.model;
    }
    final ui.FragmentShader? shader = widget.useShader ? _shader : null;
    final CustomPainter painter = shader != null
        ? SkyShaderPainter(shader: shader, model: widget.model, moment: moment, view: widget.view, sunAzimuth: sun.azimuth, seed: widget.seed)
        : SkyGradientPainter(model: widget.model, moment: moment, view: widget.view, sunAzimuth: sun.azimuth);
    return RepaintBoundary(
      child: CustomPaint(painter: painter, child: widget.child ?? const SizedBox.expand()),
    );
  }
}

/// The real sky of a place, following the clock. It repaints once every [every]; the sky moves slowly, so the
/// cost is one frame each time.
class TbaSkyNow extends StatefulWidget {
  const TbaSkyNow({
    super.key,
    required this.model,
    required this.latitude,
    required this.longitude,
    this.look = SkyLook.tba,
    this.view = const SkyView(),
    this.every = const Duration(seconds: 30),
    this.useShader = true,
    this.child,
  });

  final SkyModel model;
  final double latitude;
  final double longitude; // east positive
  final SkyLook look;
  final SkyView view;
  final Duration every;
  final bool useShader;
  final Widget? child;

  @override
  State<TbaSkyNow> createState() => _TbaSkyNowState();
}

class _TbaSkyNowState extends State<TbaSkyNow> {
  Timer? _timer;
  late SunPosition _sun;

  void _read() {
    _sun = SkyModel.sunAt(DateTime.now(), widget.latitude, widget.longitude);
  }

  @override
  void initState() {
    super.initState();
    _read();
    _timer = Timer.periodic(widget.every, (Timer timer) {
      if (mounted) setState(_read);
    });
  }

  @override
  void didUpdateWidget(TbaSkyNow oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.latitude != widget.latitude || oldWidget.longitude != widget.longitude) _read();
    if (oldWidget.every != widget.every) {
      _timer?.cancel();
      _timer = Timer.periodic(widget.every, (Timer timer) {
        if (mounted) setState(_read);
      });
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return TbaSky.forSun(model: widget.model, sun: _sun, look: widget.look, view: widget.view, useShader: widget.useShader, child: widget.child);
  }
}
