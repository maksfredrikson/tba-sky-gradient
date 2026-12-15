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
// At night the stars are drawn over either of them, as a layer of their own (SkyStarsPainter). They shimmer on a
// clock the widget keeps, about thirty times a second, and only while there are stars to see.
//
// Give the widget a size from outside (Positioned.fill, SizedBox, Expanded): it fills what it is given.

import 'dart:async';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/scheduler.dart';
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

bool _sameSun(SunPosition a, SunPosition b) {
  return a.elevation == b.elevation && a.azimuth == b.azimuth && a.latitude == b.latitude && a.sidereal == b.sidereal;
}

/// Draws the night's stars over a sky: one soft dot each. It works over the shader and over the plain gradient
/// alike, and draws nothing by day.
///
/// Every dot is the same small picture, scaled and tinted, and all of them go to the GPU in one call.
class SkyStarsPainter extends CustomPainter {
  SkyStarsPainter({
    required this.model,
    required this.moment,
    required this.view,
    required this.sun,
    this.pixelRatio = 1.0,
    this.trail = 0.0,
    this.time,
    this.onStars,
  }) : super(repaint: time);

  final SkyModel model;
  final SkyMoment moment;
  final SkyView view;

  /// From [SkyModel.sunPosition] or [SkyModel.sunAt]: it says how far the stars have turned.
  final SunPosition sun;

  /// Device pixels per logical pixel: MediaQuery's devicePixelRatio.
  final double pixelRatio;

  /// Hours of sky that pass during one frame, for a fast run: stars become streaks that long.
  final double trail;

  /// Seconds, for the shimmer. The painter reads it at every paint and repaints when it changes. null keeps the stars still.
  final ValueListenable<double>? time;

  /// Told at every paint whether the stars need a clock: whether there was one to draw whose shimmer can be seen
  /// ([SkyStars.live]). [TbaSky] runs its clock by it.
  final ValueChanged<bool>? onStars;

  static const double _dotSize = 32.0;
  static ui.Image? _dotImage;

  // One dot, white, with the profile the model gives it: made once and kept.
  static ui.Image _dot() {
    final ui.Image? made = _dotImage;
    if (made != null) return made;
    const int steps = 24;
    final ui.PictureRecorder recorder = ui.PictureRecorder();
    final Canvas canvas = Canvas(recorder);
    final Paint paint = Paint()
      ..shader = ui.Gradient.radial(
        const Offset(_dotSize / 2, _dotSize / 2),
        _dotSize / 2,
        <Color>[
          for (int i = 0; i <= steps; i++) Color.fromRGBO(255, 255, 255, skyStarDot((kSkyStarEdge * i / steps) * (kSkyStarEdge * i / steps))),
        ],
        <double>[for (int i = 0; i <= steps; i++) i / steps],
      );
    canvas.drawRect(const Rect.fromLTWH(0, 0, _dotSize, _dotSize), paint);
    final ui.Picture picture = recorder.endRecording();
    final ui.Image image = picture.toImageSync(_dotSize.toInt(), _dotSize.toInt());
    picture.dispose();
    _dotImage = image;
    return image;
  }

  @override
  void paint(Canvas canvas, Size size) {
    if (size.isEmpty) return;
    final SkyUniforms u = model.uniforms(moment, view, size.width, size.height, sunAzimuth: sun.azimuth);
    final SkyStars? stars = model.stars(u, moment, view, sun, time: time?.value ?? 0.0, trail: trail, pixelRatio: pixelRatio);
    onStars?.call(stars != null && stars.live);
    if (stars == null) return;
    final int n = stars.count;
    final Float32List d = stars.data, transforms = Float32List(n * 4), rects = Float32List(n * 4);
    final Int32List colors = Int32List(n);
    const double half = _dotSize / 2;
    for (int i = 0; i < n; i++) {
      final int o = i * 7, t = i * 4;
      final double scale = kSkyStarEdge * d[o + 2] / half; // the picture's edge sits where the dot has faded to nothing
      transforms[t] = scale;
      transforms[t + 1] = 0.0;
      transforms[t + 2] = d[o] - scale * half;
      transforms[t + 3] = d[o + 1] - scale * half;
      rects[t + 2] = _dotSize;
      rects[t + 3] = _dotSize;
      // alpha, red, green, blue: the white picture times this colour is the dot
      colors[i] = ((d[o + 6] * 255).round() << 24) | ((d[o + 3] * 255).round() << 16) | ((d[o + 4] * 255).round() << 8) | (d[o + 5] * 255).round();
    }
    canvas.drawRawAtlas(_dot(), transforms, rects, colors, BlendMode.modulate, null, Paint()..filterQuality = FilterQuality.low);
  }

  @override
  bool shouldRepaint(SkyStarsPainter oldDelegate) {
    return !identical(oldDelegate.model, model) ||
        !identical(oldDelegate.moment, moment) ||
        oldDelegate.view != view ||
        !_sameSun(oldDelegate.sun, sun) ||
        oldDelegate.pixelRatio != pixelRatio ||
        oldDelegate.trail != trail ||
        !identical(oldDelegate.time, time);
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
    this.shimmer = true,
    this.trail = 0.0,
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
    this.shimmer = true,
    this.trail = 0.0,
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

  /// false keeps the stars still. They are still drawn; to have none, give a look with `stars: 0`.
  /// The stars also stay still for people who ask their device for less motion.
  final bool shimmer;

  /// Hours of sky that pass during one frame while the hour is being animated: the stars are then drawn as streaks
  /// that long. Leave it at 0 when the hour stands still.
  final double trail;
  final Widget? child;

  @override
  State<TbaSky> createState() => _TbaSkyState();
}

class _TbaSkyState extends State<TbaSky> with SingleTickerProviderStateMixin {
  static Future<ui.FragmentProgram>? _program; // compiled once for the whole app
  static const Duration _starStep = Duration(milliseconds: 33); // the stars' shimmer: about thirty pictures a second
  ui.FragmentShader? _shader;
  SkyMoment? _moment;
  double? _momentElevation;
  SkyLook? _momentLook;
  SkyModel? _momentModel;

  // The clock the stars shimmer on. It runs only while the star layer has a star to draw whose shimmer can be seen.
  late final Ticker _starTicker;
  final ValueNotifier<double> _starTime = ValueNotifier<double>(0.0);
  Duration _starLast = Duration.zero;
  double _starBase = 0.0; // where the clock stood when it last stopped: it goes on from there
  bool _shimmer = false; // whether the stars may shimmer at all: build decides

  @override
  void initState() {
    super.initState();
    _starTicker = createTicker(_starTick);
    if (widget.useShader) _loadShader();
  }

  void _starTick(Duration elapsed) {
    if (elapsed - _starLast < _starStep) return;
    _starLast = elapsed;
    _starTime.value = _starBase + elapsed.inMicroseconds / 1e6;
  }

  // The star layer says at every paint whether it drew a star whose shimmer can be seen. So there is no clock by
  // day, none through bright twilight, and none when the stars are to stay still.
  void _starsDrawn(bool any) {
    if (!mounted) return;
    final bool run = any && _shimmer;
    if (run == _starTicker.isActive) return;
    if (run) {
      _starLast = Duration.zero;
      _starTicker.start();
    } else {
      _starTicker.stop();
      _starBase = _starTime.value;
    }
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
    _starTicker.dispose();
    _starTime.dispose();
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
    // The star layer has a painter whenever the sun is down. That painter draws nothing until the first star shows.
    final bool night = widget.look.stars > 0 && sun.elevation < 0;
    _shimmer = night && widget.shimmer && widget.look.twinkle > 0 && !(MediaQuery.maybeDisableAnimationsOf(context) ?? false);
    if (!_shimmer) _starsDrawn(false);
    // Three layers, the same three at every hour, so that the child keeps its state from day to night.
    // The stars are a layer of their own, so that their shimmer repaints the dots and not the sky under them.
    return Stack(
      fit: StackFit.passthrough,
      children: <Widget>[
        Positioned.fill(child: RepaintBoundary(child: CustomPaint(painter: painter))),
        Positioned.fill(
          child: RepaintBoundary(
            child: CustomPaint(
              willChange: _shimmer,
              painter: night
                  ? SkyStarsPainter(
                      model: widget.model,
                      moment: moment,
                      view: widget.view,
                      sun: sun,
                      pixelRatio: MediaQuery.maybeDevicePixelRatioOf(context) ?? 1.0,
                      trail: widget.trail,
                      time: _shimmer ? _starTime : null,
                      onStars: _starsDrawn,
                    )
                  : null,
            ),
          ),
        ),
        widget.child ?? const SizedBox.expand(),
      ],
    );
  }
}

/// The real sky of a place, following the clock. By day it repaints once every [every]: the sky moves slowly, so
/// the cost is one frame each time. With the sun down it reads the clock every [starEvery], so that the stars
/// drift (on a phone, about a tenth of a pixel a second) instead of hopping.
class TbaSkyNow extends StatefulWidget {
  const TbaSkyNow({
    super.key,
    required this.model,
    required this.latitude,
    required this.longitude,
    this.look = SkyLook.tba,
    this.view = const SkyView(),
    this.every = const Duration(seconds: 30),
    this.starEvery = const Duration(seconds: 2),
    this.useShader = true,
    this.shimmer = true,
    this.child,
  });

  final SkyModel model;
  final double latitude;
  final double longitude; // east positive
  final SkyLook look;
  final SkyView view;
  final Duration every;
  final Duration starEvery;
  final bool useShader;
  final bool shimmer; // see TbaSky.shimmer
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

  // One wait at a time: how long it is depends on whether the sun is down.
  void _wait() {
    _timer?.cancel();
    final bool night = widget.look.stars > 0 && _sun.elevation < 0;
    _timer = Timer(night && widget.starEvery < widget.every ? widget.starEvery : widget.every, () {
      if (!mounted) return;
      setState(_read);
      _wait();
    });
  }

  @override
  void initState() {
    super.initState();
    _read();
    _wait();
  }

  @override
  void didUpdateWidget(TbaSkyNow oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.latitude != widget.latitude || oldWidget.longitude != widget.longitude) _read();
    if (oldWidget.every != widget.every || oldWidget.starEvery != widget.starEvery || oldWidget.look.stars != widget.look.stars) _wait();
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return TbaSky.forSun(model: widget.model, sun: _sun, look: widget.look, view: widget.view, useShader: widget.useShader, shimmer: widget.shimmer, child: widget.child);
  }
}
