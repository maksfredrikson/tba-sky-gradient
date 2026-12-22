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
// Over either of them, each a layer of its own and each only when there is something of it to see:
//   - the night's stars (SkyStarsPainter)
//   - the polar lights, when the look asks for them (SkyAuroraPainter, with a shader of their own, shaders/aurora.frag)
//   - a flock of birds, when the look asks for them (SkyBirdsPainter)
// The widget keeps one clock for what moves in them: the stars shimmer and the lights play about thirty times a
// second, the birds fly at every frame, and the clock runs only while one of the layers has drawn something whose
// movement can be seen.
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

/// Draws the polar lights over a sky and its stars, with the fragment shader shaders/aurora.frag. It draws nothing
/// while there is nothing to see of them: with [SkyLook.aurora] at 0, by day, through most of twilight.
///
/// Paint it after the sky and the stars, on their canvas or on a layer over them. The shader gives a colour with an
/// alpha, so an ordinary Paint puts the light where it belongs.
class SkyAuroraPainter extends CustomPainter {
  SkyAuroraPainter({
    required this.shader,
    required this.model,
    required this.moment,
    required this.view,
    required this.sun,
    this.pixelRatio = 1.0,
    this.seed = 0.0,
    this.time,
    this.timeLoop = 0.0,
    this.onLights,
  }) : super(repaint: time);

  /// From `FragmentProgram.fromAsset('shaders/aurora.frag')`.
  final ui.FragmentShader shader;
  final SkyModel model;
  final SkyMoment moment;
  final SkyView view;

  /// From [SkyModel.sunPosition] or [SkyModel.sunAt]: its latitude says which pole the lights stand towards.
  final SunPosition sun;

  /// Device pixels per logical pixel: MediaQuery's devicePixelRatio. The lights are drawn in device pixels.
  final double pixelRatio;

  /// The sky painter's seed, so that the grain of the two layers moves together.
  final double seed;

  /// Seconds: what they move on. The painter reads it at every paint and repaints when it changes. null keeps them still.
  final ValueListenable<double>? time;

  /// Seconds after which [time] starts again, for a movement that closes without a seam. 0 = it need not.
  final double timeLoop;

  /// Told at every paint whether the lights need a clock: whether they were drawn and their movement can be seen
  /// ([SkyAurora.live]). [TbaSky] runs its clock by it.
  final ValueChanged<bool>? onLights;

  @override
  void paint(Canvas canvas, Size size) {
    if (size.isEmpty) return;
    final SkyUniforms u = model.uniforms(moment, view, size.width, size.height, sunAzimuth: sun.azimuth, seed: seed);
    final SkyAurora? lights = model.aurora(u, moment, view, sun, time: time?.value ?? 0.0, timeLoop: timeLoop, pixelRatio: pixelRatio);
    onLights?.call(lights != null && lights.live);
    if (lights == null) return;
    final Float32List floats = lights.pack();
    for (int i = 0; i < floats.length; i++) {
      shader.setFloat(i, floats[i]);
    }
    // In device pixels, the shader's own measure. Where there is no light it gives nothing at all.
    canvas.save();
    canvas.scale(1 / pixelRatio);
    canvas.drawRect(Rect.fromLTWH(0.0, 0.0, lights.width, lights.height), Paint()..shader = shader);
    canvas.restore();
  }

  @override
  bool shouldRepaint(SkyAuroraPainter oldDelegate) {
    return !identical(oldDelegate.model, model) ||
        !identical(oldDelegate.moment, moment) ||
        oldDelegate.view != view ||
        !_sameSun(oldDelegate.sun, sun) ||
        oldDelegate.pixelRatio != pixelRatio ||
        oldDelegate.seed != seed ||
        oldDelegate.timeLoop != timeLoop ||
        !identical(oldDelegate.time, time) ||
        !identical(oldDelegate.shader, shader);
  }
}

const int _birdsACall = 800; // birds in one call: the corners of a call are numbered in 16 bits
Float32List _birdPos = Float32List(0); // kept from picture to picture, and made larger when a flock is larger
Int32List _birdCol = Int32List(0);
Uint16List _birdIdx = Uint16List(0);

/// Draws [birds] on a canvas whose unit is one device pixel of the frame they were made for (see [SkyModel.birds]):
/// every bird as triangles ([skyBirdMesh]), a whole flock in one call or two. Nothing is drawn outside the frame or
/// beyond its horizon.
void paintSkyBirds(Canvas canvas, SkyBirds birds) {
  final int most = math.min(birds.count, _birdsACall);
  if (_birdCol.length < most * kSkyBirdCorners) {
    _birdPos = Float32List(most * kSkyBirdCorners * 2);
    _birdCol = Int32List(most * kSkyBirdCorners);
    _birdIdx = Uint16List(most * kSkyBirdIndices);
  }
  canvas.save();
  if (birds.dome) {
    canvas.clipRect(Rect.fromLTWH(0.0, 0.0, birds.width, birds.height));
    canvas.clipPath(Path()..addOval(Rect.fromCircle(center: Offset(birds.cx, birds.cy), radius: birds.edge)));
  } else {
    canvas.clipRect(Rect.fromLTRB(0.0, 0.0, birds.width, math.min(birds.edge, birds.height)));
  }
  // The paint has no shader, so each corner's own colour is what is drawn, as ordinary ink over the picture.
  final Paint paint = Paint();
  for (int from = 0; from < birds.count; from += _birdsACall) {
    final int n = math.min(_birdsACall, birds.count - from);
    skyBirdMesh(birds.data, from, n, _birdPos, _birdCol, _birdIdx);
    final ui.Vertices vertices = ui.Vertices.raw(
      ui.VertexMode.triangles,
      Float32List.sublistView(_birdPos, 0, n * kSkyBirdCorners * 2),
      colors: Int32List.sublistView(_birdCol, 0, n * kSkyBirdCorners),
      indices: Uint16List.sublistView(_birdIdx, 0, n * kSkyBirdIndices),
    );
    canvas.drawVertices(vertices, BlendMode.dst, paint);
    vertices.dispose();
  }
  canvas.restore();
}

/// Draws a flock of birds over a sky: the last layer, over the sky, the stars and the polar lights. It draws
/// nothing while the look has no birds, and nothing when it is too dark for them.
class SkyBirdsPainter extends CustomPainter {
  SkyBirdsPainter({
    required this.model,
    required this.moment,
    required this.view,
    required this.sun,
    this.pixelRatio = 1.0,
    this.time,
    this.timeLoop = 0.0,
    this.clock,
    this.make = true,
    this.made = 0,
    this.onMissing,
    this.onBirds,
  }) : super(repaint: time);

  final SkyModel model;
  final SkyMoment moment;
  final SkyView view;
  final SunPosition sun;

  /// Device pixels per logical pixel: MediaQuery's devicePixelRatio. The birds are drawn in device pixels.
  final double pixelRatio;

  /// Seconds: what they fly on. The painter reads it at every paint and repaints when it changes. null keeps them
  /// where they are at the start of their round.
  final ValueListenable<double>? time;

  /// Seconds after which [time] starts again, for a flight that closes without a seam. 0 = it need not.
  final double timeLoop;

  /// Turns [time] into the time of the flight, so that a flock that is new to the widget starts at the start of its
  /// round. null: [time] is the time of the flight as it is.
  final SkyFlockClock? clock;

  /// false: a flock that is not kept yet is not made here, which would hold the UI up for as long as it takes. The
  /// painter then draws nothing and says so through [onMissing]: make the flock elsewhere ([SkyFlockAsk.make]),
  /// keep it ([SkyModel.keepFlock]) and give the next painter another [made].
  final bool make;

  /// Any number that changes when a flock has been made: the painter repaints for it.
  final int made;
  final ValueChanged<SkyFlockAsk>? onMissing;

  /// Told at every paint whether birds were drawn, which is when they need a clock. [TbaSky] runs its clock by it.
  final ValueChanged<bool>? onBirds;

  @override
  void paint(Canvas canvas, Size size) {
    if (size.isEmpty) return;
    final SkyFlockAsk? ask = SkyModel.flockAsk(moment.look, view, size.width, size.height, timeLoop: timeLoop);
    final SkyFlock? flock = ask == null ? null : (make ? SkyModel.flockOf(ask) : SkyModel.flockHeld(ask));
    if (ask == null || flock == null) {
      if (ask != null) onMissing?.call(ask);
      onBirds?.call(false);
      return;
    }
    // The flight's clock starts when the flock is there to be drawn, not while it is being made.
    final double seconds = time?.value ?? 0.0;
    final SkyUniforms u = model.uniforms(moment, view, size.width, size.height, sunAzimuth: sun.azimuth);
    final SkyBirds? birds = model.birdsFrom(flock, u, moment, view, time: clock?.at(ask, seconds) ?? seconds, pixelRatio: pixelRatio);
    onBirds?.call(birds != null);
    if (birds == null) return;
    canvas.save();
    canvas.scale(1 / pixelRatio);
    paintSkyBirds(canvas, birds);
    canvas.restore();
  }

  @override
  bool shouldRepaint(SkyBirdsPainter oldDelegate) {
    return !identical(oldDelegate.model, model) ||
        !identical(oldDelegate.moment, moment) ||
        oldDelegate.view != view ||
        !_sameSun(oldDelegate.sun, sun) ||
        oldDelegate.pixelRatio != pixelRatio ||
        oldDelegate.timeLoop != timeLoop ||
        oldDelegate.make != make ||
        oldDelegate.made != made ||
        !identical(oldDelegate.time, time) ||
        !identical(oldDelegate.clock, clock);
  }
}

// Makes a flock: for another isolate, through compute().
SkyFlock _flockMade(SkyFlockAsk ask) => ask.make();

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
    this.moving = true,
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
    this.moving = true,
    this.trail = 0.0,
    this.child,
  })  : hour = 12.0,
        latitude = 40.0,
        dayOfYear = 80;

  /// Where the shader is declared in pubspec.yaml. Inside a package it is 'packages/<name>/shaders/sky.frag'.
  static String shaderAsset = 'shaders/sky.frag';

  /// Where the polar lights' shader is declared in pubspec.yaml. It is loaded only when a look asks for the lights.
  static String auroraShaderAsset = 'shaders/aurora.frag';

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

  /// false keeps the polar lights and the birds still, where they are: at the start of their clock if they have
  /// not moved yet. They are still drawn; to have none, give a look with `aurora: 0` and `birds: 0`. They also
  /// stay still for people who ask their device for less motion.
  final bool moving;

  /// Hours of sky that pass during one frame while the hour is being animated: the stars are then drawn as streaks
  /// that long. Leave it at 0 when the hour stands still.
  final double trail;
  final Widget? child;

  @override
  State<TbaSky> createState() => _TbaSkyState();
}

class _TbaSkyState extends State<TbaSky> with SingleTickerProviderStateMixin {
  static Future<ui.FragmentProgram>? _program; // compiled once for the whole app
  static Future<ui.FragmentProgram>? _lightsProgram; // the polar lights' shader: the same, when a look first asks for them
  static const Duration _step = Duration(milliseconds: 33); // the stars' shimmer and the lights: about thirty pictures a second
  ui.FragmentShader? _shader;
  ui.FragmentShader? _lightsShader;
  bool _shaderAsked = false; // each shader is asked for once: one that cannot load is not tried again at every rebuild
  bool _lightsAsked = false;
  SkyMoment? _moment;
  double? _momentElevation;
  SkyLook? _momentLook;
  SkyModel? _momentModel;

  // One clock for all that moves. It runs only while a layer has drawn something whose movement can be seen: each
  // layer says so at every paint. The stars and the lights read it in steps, the birds at every frame.
  late final Ticker _ticker;
  final ValueNotifier<double> _starTime = ValueNotifier<double>(0.0);
  final ValueNotifier<double> _lightTime = ValueNotifier<double>(0.0);
  final ValueNotifier<double> _flight = ValueNotifier<double>(0.0);
  Duration _last = Duration.zero; // when the stars and the lights last took a step
  double _clock = 0.0; // seconds the clock has run
  double _base = 0.0; // where it stood when it last stopped: it goes on from there
  bool _shimmer = false; // whether the stars may shimmer at all: build decides
  bool _moving = false; // whether the lights and the birds may move at all: build decides
  bool _starsLive = false, _lightsLive = false, _birdsLive = false;

  // The birds: their flight's own clock, and the flocks that are being made in the background.
  final SkyFlockClock _flockClock = SkyFlockClock();
  final Set<String> _making = <String>{};
  int _flocksMade = 0;

  @override
  void initState() {
    super.initState();
    _ticker = createTicker(_tick);
    if (widget.useShader) _loadShader();
    if (widget.look.aurora > 0) _loadLights();
  }

  void _tick(Duration elapsed) {
    _clock = _base + elapsed.inMicroseconds / 1e6;
    if (_birdsLive && _moving) _flight.value = _clock;
    if (elapsed - _last < _step) return;
    _last = elapsed;
    if (_starsLive && _shimmer) _starTime.value = _clock;
    if (_lightsLive && _moving) _lightTime.value = _clock;
  }

  // Starts the clock when a layer needs it and stops it when none does. So there is no clock by day without
  // birds, none through bright twilight, and none when everything is to stay still.
  void _run() {
    if (!mounted) return;
    final bool run = (_starsLive && _shimmer) || ((_lightsLive || _birdsLive) && _moving);
    if (run == _ticker.isActive) return;
    if (run) {
      _last = Duration.zero;
      _ticker.start();
    } else {
      _ticker.stop();
      _base = _clock;
    }
  }

  // Each layer says at every paint whether it drew something that moves.
  void _starsDrawn(bool any) {
    _starsLive = any;
    _run();
  }

  void _lightsDrawn(bool any) {
    _lightsLive = any;
    _run();
  }

  void _birdsDrawn(bool any) {
    _birdsLive = any;
    _run();
  }

  // The bird layer asks for a flock it has not got. Making one takes tenths of a second, so it is made in another
  // isolate, and the layer draws its birds when the flock is there.
  void _flockMissing(SkyFlockAsk ask) {
    if (!_making.add(ask.key)) return;
    compute<SkyFlockAsk, SkyFlock>(_flockMade, ask).then((SkyFlock flock) {
      SkyModel.keepFlock(ask, flock);
      _making.remove(ask.key);
      if (mounted) {
        setState(() {
          _flocksMade++;
        });
      }
    }, onError: (Object error) {
      // It stays in _making, so that it is not tried again at every paint.
      debugPrint('TBA Sky: no birds, their flock could not be made ($error)');
    });
  }

  @override
  void didUpdateWidget(TbaSky oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.useShader && _shader == null) _loadShader();
    if (widget.look.aurora > 0) _loadLights();
  }

  Future<void> _loadShader() async {
    if (_shaderAsked) return;
    _shaderAsked = true;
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

  // The lights have no plain form: without their shader there are none.
  Future<void> _loadLights() async {
    if (_lightsAsked) return;
    _lightsAsked = true;
    try {
      final ui.FragmentProgram program = await (_lightsProgram ??= ui.FragmentProgram.fromAsset(TbaSky.auroraShaderAsset));
      if (!mounted || _lightsShader != null) return;
      setState(() {
        _lightsShader = program.fragmentShader();
      });
    } catch (error) {
      debugPrint('TBA Sky: no polar lights, their shader did not load ($error)');
    }
  }

  @override
  void dispose() {
    _ticker.dispose();
    _starTime.dispose();
    _lightTime.dispose();
    _flight.dispose();
    _shader?.dispose();
    _lightsShader?.dispose();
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
    final double pixelRatio = MediaQuery.maybeDevicePixelRatioOf(context) ?? 1.0;
    final bool still = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    // The star layer has a painter whenever the sun is down. That painter draws nothing until the first star shows.
    final bool night = widget.look.stars > 0 && sun.elevation < 0;
    _shimmer = night && widget.shimmer && widget.look.twinkle > 0 && !still;
    _moving = widget.moving && !still;
    // The lights' and the birds' layers have a painter whenever the look asks for them. Those painters draw nothing
    // while there is nothing to see: the lights by day, the birds in the dark.
    final ui.FragmentShader? lightsShader = widget.look.aurora > 0 ? _lightsShader : null;
    final bool birds = widget.look.birds >= 1;
    if (!night) _starsLive = false;
    if (lightsShader == null) _lightsLive = false;
    if (!birds) _birdsLive = false;
    _run();
    // Five layers, the same five at every hour, so that the child keeps its state from day to night.
    // What moves has layers of its own, so that it repaints itself and not the sky under it.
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
                      pixelRatio: pixelRatio,
                      trail: widget.trail,
                      time: _shimmer ? _starTime : null,
                      onStars: _starsDrawn,
                    )
                  : null,
            ),
          ),
        ),
        Positioned.fill(
          child: RepaintBoundary(
            child: CustomPaint(
              willChange: _moving && lightsShader != null,
              painter: lightsShader != null
                  ? SkyAuroraPainter(
                      shader: lightsShader,
                      model: widget.model,
                      moment: moment,
                      view: widget.view,
                      sun: sun,
                      pixelRatio: pixelRatio,
                      seed: widget.seed,
                      time: _lightTime, // it stands still while nothing moves, so the lights stay as they are
                      onLights: _lightsDrawn,
                    )
                  : null,
            ),
          ),
        ),
        Positioned.fill(
          child: RepaintBoundary(
            child: CustomPaint(
              willChange: _moving && birds,
              painter: birds
                  ? SkyBirdsPainter(
                      model: widget.model,
                      moment: moment,
                      view: widget.view,
                      sun: sun,
                      pixelRatio: pixelRatio,
                      time: _flight, // the same: a flock that is held still stays where it is
                      clock: _flockClock,
                      make: false,
                      made: _flocksMade,
                      onMissing: _flockMissing,
                      onBirds: _birdsDrawn,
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
    this.moving = true,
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
  final bool moving; // see TbaSky.moving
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
    return TbaSky.forSun(model: widget.model, sun: _sun, look: widget.look, view: widget.view, useShader: widget.useShader, shimmer: widget.shimmer, moving: widget.moving, child: widget.child);
  }
}
