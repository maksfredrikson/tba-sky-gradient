// TBA Sky: the clear sky of a whole day as one function of the sun's elevation.
//
// A port of src/sky-core.js (og/sky-gradient). Keep the two in step: test/sky_model_test.dart checks this file
// against numbers the JavaScript wrote into test/sky_vectors.json.
//
// One call:   model.frame(const SkyScene(hour: 18.3), width, height)   -> everything a pixel needs
//             model.starsOf(const SkyScene(hour: 23), width, height)   -> the night's stars, as soft dots to draw over it
// Or in steps:
//   1. SkyModel.sunPosition(hour: ...)  or  SkyModel.sunAt(date, latitude, longitude)   -> where the sun is
//   2. model.prepare(sunElevation, look)                                                -> the sky at that moment
//   3. model.uniforms(moment, view, width, height)  then  model.shade(u, x, y, out)     -> a pixel, as the shader computes it
//      or  model.stops(moment, view)                                                    -> a plain gradient
//   4. model.stars(u, moment, view, sun)                                                -> the stars for that frame
//
// Not ported from the JavaScript (the app does not need them to draw): dayEvents, phase, pacing, the CPU picture,
// and pixelScale (a small preview of a larger frame; here pixelRatio says how fine the screen is instead).

import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' show Color;

import 'package:flutter/foundation.dart' show immutable;
import 'package:flutter/services.dart' show AssetBundle, rootBundle;

import 'sky_table_meta.dart';

const int _nEl = kSkyTableHeights; // heights per column: elevation 90 * (i / 15)^2 degrees
const int _nAz = kSkyTableColumns; // columns round the horizon: 0 (towards the sun) to 180 degrees, the far half mirrors
const int _nSun = kSkyTableSuns;
const double _deg = math.pi / 180;
const List<double> _luma = <double>[0.2126, 0.7152, 0.0722];
const double _knee = 0.04; // how softly the grade eases in a channel it pushes below zero, as a share of luminance
const double _steep = 2.5; // neighbouring heights may differ by a factor of e^2.5 (about 12) at most

double _clamp(double x, double a, double b) => x < a ? a : (x > b ? b : x);
double _mix(double a, double b, double t) => a + (b - a) * t;
double _smoothstep(double a, double b, double x) {
  final double t = _clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

double _elevOf(int i) {
  final double t = i / (_nEl - 1);
  return 90.0 * t * t;
}

double _toLinear(double v) => v <= 0.04045 ? v / 12.92 : math.pow((v + 0.055) / 1.055, 2.4).toDouble();
double _toDisplay(double v) => v <= 0.0031308 ? 12.92 * v : 1.055 * math.pow(v, 1 / 2.4).toDouble() - 0.055;

/// Catmull-Rom weight.
double _kernel(double d) {
  final double a = d.abs();
  if (a < 1.0) return (1.5 * a - 2.5) * a * a + 1.0;
  if (a < 2.0) return ((-0.5 * a + 2.5) * a - 4.0) * a + 2.0;
  return 0.0;
}

bool _sameList(List<double> a, List<double> b) {
  if (identical(a, b)) return true;
  if (a.length != b.length) return false;
  for (int i = 0; i < a.length; i++) {
    if (a[i] != b[i]) return false;
  }
  return true;
}

/// The look: everything here is art direction. None of it needs a new table.
@immutable
class SkyLook {
  const SkyLook({
    this.exposure = 0.0,
    this.dayKey = 0.40,
    this.duskKey = 0.30,
    this.nightKey = 0.016,
    this.dayContrast = 0.9,
    this.duskContrast = 0.55,
    this.nightOnset = -15.0,
    this.nightZenith = const <double>[0.30, 0.50, 1.0],
    this.nightHorizon = const <double>[0.52, 0.66, 1.0],
    this.glow = 1.0,
    this.saturation = 1.0,
    this.teal = 0.0,
    this.mesopic = 1.0,
    this.grain = 0.0,
    this.dither = 1.0,
    this.stars = 0.7,
    this.twinkle = 0.6,
    this.starSize = 1.0,
  });

  /// The colour the physics gives.
  static const SkyLook measured = SkyLook();

  /// Leans to the brand: sea-blue blues, deeper orange, only a hint of the glare round the sun.
  static const SkyLook tba = SkyLook(saturation: 1.2, teal: 0.6, glow: 0.25);

  final double exposure; // stops, on top of the three brightness keys
  final double dayKey; // how bright the average sky is drawn at midday (before the tone curve)
  final double duskKey; // ... with the sun on the horizon
  final double nightKey; // ... at night
  final double dayContrast; // 1 = the sky's true brightness range; lower pulls zenith and horizon together
  final double duskContrast; // twilight spans 100:1 and more: the eye evens that out, and so does this
  final double nightOnset; // sun elevation at which the night's own light equals what is left of twilight
  final List<double> nightZenith; // colour of the night sky overhead (linear sRGB, relative)
  final List<double> nightHorizon; // ... and near the horizon
  final double glow; // the glow close to the sun: 1 = as computed, 0 = only a broad soft brightening
  final double saturation; // 1 = measured colour
  final double teal; // 0 = measured hue; 1 = towards the brand's sea blue
  final double mesopic; // in dim light the eye loses colour and shifts to blue: 1 = on, 0 = camera-like
  final double grain; // film grain, 0..0.1 of full scale (shader only)
  final double dither; // 1 = break up banding with noise of one 8-bit step (shader only)
  final double stars; // how deep the night's stars go: 0 = none, 1 = everything the eye could see on a dark night
  final double twinkle; // how much they shimmer: 0 = still, 1 = as on an ordinary clear night
  final double starSize; // radius (sigma) of a faint star, in device pixels; bright ones grow to twice that

  SkyLook copyWith({
    double? exposure,
    double? dayKey,
    double? duskKey,
    double? nightKey,
    double? dayContrast,
    double? duskContrast,
    double? nightOnset,
    List<double>? nightZenith,
    List<double>? nightHorizon,
    double? glow,
    double? saturation,
    double? teal,
    double? mesopic,
    double? grain,
    double? dither,
    double? stars,
    double? twinkle,
    double? starSize,
  }) {
    return SkyLook(
      exposure: exposure ?? this.exposure,
      dayKey: dayKey ?? this.dayKey,
      duskKey: duskKey ?? this.duskKey,
      nightKey: nightKey ?? this.nightKey,
      dayContrast: dayContrast ?? this.dayContrast,
      duskContrast: duskContrast ?? this.duskContrast,
      nightOnset: nightOnset ?? this.nightOnset,
      nightZenith: nightZenith ?? this.nightZenith,
      nightHorizon: nightHorizon ?? this.nightHorizon,
      glow: glow ?? this.glow,
      saturation: saturation ?? this.saturation,
      teal: teal ?? this.teal,
      mesopic: mesopic ?? this.mesopic,
      grain: grain ?? this.grain,
      dither: dither ?? this.dither,
      stars: stars ?? this.stars,
      twinkle: twinkle ?? this.twinkle,
      starSize: starSize ?? this.starSize,
    );
  }

  @override
  bool operator ==(Object other) {
    return other is SkyLook &&
        other.exposure == exposure &&
        other.dayKey == dayKey &&
        other.duskKey == duskKey &&
        other.nightKey == nightKey &&
        other.dayContrast == dayContrast &&
        other.duskContrast == duskContrast &&
        other.nightOnset == nightOnset &&
        _sameList(other.nightZenith, nightZenith) &&
        _sameList(other.nightHorizon, nightHorizon) &&
        other.glow == glow &&
        other.saturation == saturation &&
        other.teal == teal &&
        other.mesopic == mesopic &&
        other.grain == grain &&
        other.dither == dither &&
        other.stars == stars &&
        other.twinkle == twinkle &&
        other.starSize == starSize;
  }

  @override
  int get hashCode => Object.hash(exposure, dayKey, duskKey, nightKey, dayContrast, duskContrast, nightOnset, glow, saturation, teal, mesopic, grain, dither, stars, twinkle, starSize);
}

enum SkyViewMode {
  /// A flat gradient, zenith at the top.
  window,

  /// The whole sky as a disc, zenith in the middle.
  dome,
}

/// How the sky is framed.
@immutable
class SkyView {
  const SkyView({
    this.mode = SkyViewMode.window,
    this.heading = 0.0,
    this.compass,
    this.span = 40.0,
    this.top = 90.0,
    this.horizon = 1.0,
    this.curve = 1.5,
    this.ground = const <double>[0.102, 0.118, 0.137],
    this.groundMix = 1.0,
    this.groundSoft = 0.12,
    this.cx = 0.5,
    this.cy = 0.5,
    this.radius = 0.5,
    this.rim = 0.06,
    this.north = 0.0,
  });

  final SkyViewMode mode;
  final double heading; // window: degrees away from the sun's direction. 0 faces the sun, 180 has it behind you.
  final double? compass; // window: or a fixed bearing to look along (0 north, 90 east, 180 south, 270 west)
  final double span; // window: degrees of horizon across the frame
  final double top; // window: elevation at the top edge, degrees
  final double horizon; // window: where the horizon sits, as a share of the height from the top (1 = the bottom edge)
  final double curve; // above 1 gives the low sky more room
  final List<double> ground; // what lies beyond the horizon, display sRGB 0..1 (the app's black #1A1E23)
  final double groundMix; // 0 = keep the horizon colour beyond the horizon, 1 = fade to the ground colour
  final double groundSoft; // how far the fade to the ground runs: share of the height (window) or of the radius (dome)
  final double cx; // dome: centre, as a share of the width
  final double cy; // dome: centre, as a share of the height
  final double radius; // dome: radius as a share of the smaller side
  final double rim; // dome: the part of the radius beyond the horizon, where the disc fades out
  final double north; // dome: degrees to turn the disc. 0 puts north at the top, east at the right.

  /// Pass [noCompass] to go back to a heading that follows the sun.
  SkyView copyWith({
    SkyViewMode? mode,
    double? heading,
    double? compass,
    bool noCompass = false,
    double? span,
    double? top,
    double? horizon,
    double? curve,
    List<double>? ground,
    double? groundMix,
    double? groundSoft,
    double? cx,
    double? cy,
    double? radius,
    double? rim,
    double? north,
  }) {
    return SkyView(
      mode: mode ?? this.mode,
      heading: heading ?? this.heading,
      compass: noCompass ? null : (compass ?? this.compass),
      span: span ?? this.span,
      top: top ?? this.top,
      horizon: horizon ?? this.horizon,
      curve: curve ?? this.curve,
      ground: ground ?? this.ground,
      groundMix: groundMix ?? this.groundMix,
      groundSoft: groundSoft ?? this.groundSoft,
      cx: cx ?? this.cx,
      cy: cy ?? this.cy,
      radius: radius ?? this.radius,
      rim: rim ?? this.rim,
      north: north ?? this.north,
    );
  }

  @override
  bool operator ==(Object other) {
    return other is SkyView &&
        other.mode == mode &&
        other.heading == heading &&
        other.compass == compass &&
        other.span == span &&
        other.top == top &&
        other.horizon == horizon &&
        other.curve == curve &&
        _sameList(other.ground, ground) &&
        other.groundMix == groundMix &&
        other.groundSoft == groundSoft &&
        other.cx == cx &&
        other.cy == cy &&
        other.radius == radius &&
        other.rim == rim &&
        other.north == north;
  }

  @override
  int get hashCode => Object.hash(mode, heading, compass, span, top, horizon, curve, groundMix, groundSoft, cx, cy, radius, rim, north);
}

/// When, where, how it looks, how it is framed.
@immutable
class SkyScene {
  const SkyScene({
    this.hour = 12.0,
    this.latitude = 40.0,
    this.dayOfYear = 80,
    this.look = SkyLook.tba,
    this.view = const SkyView(),
    this.time = 0.0,
    this.timeLoop = 0.0,
    this.trail = 0.0,
  });

  final double hour; // local solar time: 12 = the sun at its highest
  final double latitude; // degrees, north positive
  final int dayOfYear; // 80 = March equinox, 172 = June solstice, 355 = December solstice
  final SkyLook look;
  final SkyView view;

  // for the stars only
  final double time; // seconds: what their shimmer runs on. Leave at 0 for a still.
  final double timeLoop; // seconds after which [time] starts again: the shimmer then repeats without a seam (0 = it need not)
  final double trail; // hours of sky that pass during one frame: a fast run draws each star as a streak that long
}

@immutable
class SunPosition {
  const SunPosition({required this.elevation, required this.azimuth, required this.rising, this.solarHour, this.latitude, this.sidereal});

  final double elevation; // degrees above the horizon
  final double azimuth; // degrees clockwise from north
  final bool rising; // before solar noon
  final double? solarHour; // set by sunAt

  // For the stars: where this is, and how far the star field has turned there (radians). sunPosition and sunAt set both.
  final double? latitude;
  final double? sidereal;
}

/// The sky at one moment: log colours for 9 columns round the horizon x 16 heights, and the glow column.
/// Both are already exposed: after exp() the dome's average sits at [key].
@immutable
class SkyMoment {
  const SkyMoment._({
    required this.sunElevation,
    required this.sky,
    required this.mie,
    required this.look,
    required this.key,
    required this.contrast,
    required this.twilightShare,
    required this.sunColor,
    required this.cdPerUnit,
    required this.nightCd,
    required this.dimTint,
  });

  final double sunElevation;
  final Float32List sky; // [(column * 16 + height) * 4 + channel]
  final Float32List mie; // [height * 4 + channel]
  final SkyLook look;
  final double key;
  final double contrast;
  final double twilightShare; // 1 by day, 0 deep in the night
  final List<double> sunColor; // direct sunlight after the atmosphere, relative to the sun in space (for clouds, later)
  final double cdPerUnit; // cd/m2 that one exposed unit stands for
  final double nightCd; // cd/m2 of the night's own light (what the stars are set against)
  final List<double> dimTint; // the colour dim light is drawn in, at luminance 1

  SkyMoment _withLook(SkyLook other) {
    return SkyMoment._(
      sunElevation: sunElevation,
      sky: sky,
      mie: mie,
      look: other,
      key: key,
      contrast: contrast,
      twilightShare: twilightShare,
      sunColor: sunColor,
      cdPerUnit: cdPerUnit,
      nightCd: nightCd,
      dimTint: dimTint,
    );
  }
}

/// Everything a pixel needs, as the shader takes it.
@immutable
class SkyUniforms {
  const SkyUniforms._({
    required this.width,
    required this.height,
    required this.view,
    required this.view2,
    required this.sun,
    required this.lookV,
    required this.ground,
    required this.mieK,
    required this.tone,
    required this.dim,
    required this.grade,
    required this.sky,
    required this.mie,
  });

  final double width;
  final double height;
  final List<double> view;
  final List<double> view2;
  final List<double> sun;
  final List<double> lookV;
  final List<double> ground;
  final List<double> mieK;
  final List<double> tone;
  final List<double> dim;
  final List<List<double>> grade;
  final Float32List sky;
  final Float32List mie;

  /// Number of floats the shader takes: 12 vec4 + 144 vec4 + 16 vec4.
  static const int floatCount = 12 * 4 + _nAz * _nEl * 4 + _nEl * 4;

  /// All uniforms as one flat list, in the order shaders/sky.frag declares them.
  /// FragmentShader.setFloat(i, packed[i]) for every i.
  Float32List pack() {
    final Float32List out = Float32List(floatCount);
    int o = 0;
    void put(List<double> v) {
      for (int i = 0; i < 4; i++) {
        out[o++] = i < v.length ? v[i] : 0.0;
      }
    }

    put(<double>[width, height, 0.0, 0.0]);
    put(view);
    put(view2);
    put(sun);
    put(lookV);
    put(ground);
    put(mieK);
    put(tone);
    put(dim);
    put(grade[0]);
    put(grade[1]);
    put(grade[2]);
    out.setRange(o, o + sky.length, sky);
    o += sky.length;
    out.setRange(o, o + mie.length, mie);
    return out;
  }
}

@immutable
class SkyStop {
  const SkyStop(this.offset, this.color);

  final double offset; // 0 = the top edge, 1 = the bottom edge
  final Color color;
}

class _Solar {
  const _Solar(this.decl, this.eqMin);

  final double decl;
  final double eqMin;
}

// Where a sun elevation falls between the stored ones, and the weights of the curve through them: a monotone cubic
// (Fritsch and Butland). It passes through the stored values, never overshoots them and keeps its pace across them,
// so nothing ticks or changes speed as the sun crosses a stored elevation.
class _SunSlot {
  const _SunSlot(this.k, this.before, this.after, this.ha, this.hb, this.hc, this.b0, this.b1, this.b2, this.b3);

  final int k, before, after;
  final double ha, hb, hc; // spacing of the stored elevations: before k, from k to k + 1, after k + 1 (0 at the ends of the table)
  final double b0, b1, b2, b3;

  // y0..y3: what is stored at slots before, k, k + 1 and after (y0 and y3 do not count at the ends of the table).
  double between(double y0, double y1, double y2, double y3) {
    final double db = (y2 - y1) / hb;
    final double m1 = ha > 0 ? _paceAt((y1 - y0) / ha, db, ha, hb) : db;
    final double m2 = hc > 0 ? _paceAt(db, (y3 - y2) / hc, hb, hc) : db;
    return b0 * y1 + b1 * m1 + b2 * y2 + b3 * m2;
  }
}

// The pace at a stored value, from the paces either side of it.
double _paceAt(double da, double db, double ha, double hb) {
  if (da * db <= 0) return 0.0;
  final double w1 = 2 * hb + ha, w2 = hb + 2 * ha;
  return (w1 + w2) / (w1 / da + w2 / db);
}

// A value far below its neighbours makes the curve drawn through them swing, and makes it jump in time when that
// value lifts off zero (the low sun's glow has no blue at all near the horizon). The low one is raised: what that
// adds is under a twelfth of its neighbour.
void _soften(Float32List a, int start, int stride, int n) {
  for (int i = 1; i < n; i++) {
    final int o = start + i * stride;
    if (a[o] < a[o - stride] - _steep) a[o] = a[o - stride] - _steep;
  }
  for (int i = n - 2; i >= 0; i--) {
    final int o = start + i * stride;
    if (a[o] < a[o + stride] - _steep) a[o] = a[o + stride] - _steep;
  }
}

// NOAA's short series.
_Solar _solar(double dayOfYear, double hour) {
  final double g = 2 * math.pi / 365 * (dayOfYear - 1 + (hour - 12) / 24);
  return _Solar(
    0.006918 -
        0.399912 * math.cos(g) +
        0.070257 * math.sin(g) -
        0.006758 * math.cos(2 * g) +
        0.000907 * math.sin(2 * g) -
        0.002697 * math.cos(3 * g) +
        0.00148 * math.sin(3 * g),
    229.18 * (0.000075 + 0.001868 * math.cos(g) - 0.032077 * math.sin(g) - 0.014615 * math.cos(2 * g) - 0.040849 * math.sin(2 * g)),
  );
}

// day: the day of the year, with the time of day as its fraction (noon = a whole number)
SunPosition _fromHourAngle(double hourAngle, double decl, double latitude, bool rising, double? solarHour, double day) {
  final double lat = latitude * _deg;
  final double sinEl = math.sin(lat) * math.sin(decl) + math.cos(lat) * math.cos(decl) * math.cos(hourAngle);
  final double el = math.asin(_clamp(sinEl, -1.0, 1.0));
  final double az = math.atan2(
    -math.sin(hourAngle) * math.cos(decl),
    (math.sin(decl) - sinEl * math.sin(lat)) / math.max(1e-6, math.cos(lat)),
  );
  return SunPosition(
    elevation: el / _deg,
    azimuth: (az / _deg + 360) % 360,
    rising: rising,
    solarHour: solarHour,
    latitude: latitude,
    sidereal: _sunRightAscension(day) + hourAngle,
  );
}

// Monotone cubic through the points (Fritsch and Carlson).
double _pchip(List<double> xs, List<double> ys, double x) {
  final int n = xs.length;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  final List<double> d = List<double>.filled(n - 1, 0.0);
  final List<double> m = List<double>.filled(n, 0.0);
  for (int i = 0; i < n - 1; i++) {
    d[i] = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]);
  }
  m[0] = d[0];
  for (int i = 1; i < n - 1; i++) {
    m[i] = d[i - 1] * d[i] <= 0 ? 0.0 : (d[i - 1] + d[i]) / 2;
  }
  m[n - 1] = d[n - 2];
  for (int i = 0; i < n - 1; i++) {
    if (d[i] == 0) {
      m[i] = 0.0;
      m[i + 1] = 0.0;
      continue;
    }
    final double a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) {
      final double t = 3 / math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  int k = 0;
  while (k < n - 2 && xs[k + 1] <= x) {
    k++;
  }
  final double h = xs[k + 1] - xs[k], u = (x - xs[k]) / h, u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * ys[k] + (u3 - 2 * u2 + u) * h * m[k] + (-2 * u3 + 3 * u2) * ys[k + 1] + (u3 - u2) * h * m[k + 1];
}

const List<double> _keyX = <double>[-90, -18, -12, -6, -3, 0, 6, 15, 30, 90];
const List<double> _keyNightToDusk = <double>[0, 0, 0.22, 0.6, 0.82, 1]; // share of the way from the night key to the dusk key
const List<double> _keyDuskToDay = <double>[0.5, 0.85, 1, 1]; // share of the way from the dusk key to the day key

// The night's own light: brighter towards the horizon, never black.
double _nightShape(double e) => 1 + 1.6 * math.exp(-e / 14) - 0.5 * math.exp(-e / 2.5);
double _nightTint(double e, SkyLook look, int c) => _mix(look.nightHorizon[c], look.nightZenith[c], _smoothstep(0.0, 50.0, e));

// Makes the dome's geometric-mean luminance 1.
double _nightNorm(SkyLook look) {
  double sw = 0.0, sl = 0.0;
  for (int i = 0; i < _nEl; i++) {
    final double e = _elevOf(i);
    final double w = math.cos(e * _deg) * (_elevOf(math.min(_nEl - 1, i + 1)) - _elevOf(math.max(0, i - 1))) + 1e-6;
    final double y = _nightShape(e) * (0.2126 * _nightTint(e, look, 0) + 0.7152 * _nightTint(e, look, 1) + 0.0722 * _nightTint(e, look, 2));
    sw += w;
    sl += w * math.log(y);
  }
  return 1 / math.exp(sl / sw);
}

// Colour grade as one 3x3 matrix on scene-linear RGB (rows, each padded to 4): saturation about luminance, then
// "teal": blue leans to sea blue and orange deepens, in proportion to how blue or how warm the colour is.
List<List<double>> _gradeMatrix(double sat, double teal) {
  final double a = 0.36 * teal, b = 0.09 * teal;
  final List<List<double>> t = <List<double>>[
    <double>[1 + a / 2, a / 2, -a],
    <double>[-b / 2, 1 - b / 2, b],
    <double>[0.0, 0.0, 1.0],
  ];
  final List<List<double>> m = <List<double>>[];
  for (int r = 0; r < 3; r++) {
    final List<double> row = <double>[0.0, 0.0, 0.0, 0.0];
    for (int c = 0; c < 3; c++) {
      double v = 0.0;
      for (int k = 0; k < 3; k++) {
        v += ((1 - sat) * _luma[k] + (r == k ? sat : 0.0)) * t[k][c];
      }
      row[c] = v;
    }
    m.add(row);
  }
  return m;
}

// ---------- the stars ----------
// A layer of soft dots over the sky. The field is generated, not a catalogue: it has as many stars of each brightness
// as the real sky (one of magnitude -1.5, fifteen brighter than 1, nine thousand down to 6.5) and their range of
// colours, scattered evenly over the whole sphere. They are not the real constellations.
//
// What is real is how they behave. They turn about the celestial pole with the hour, for the latitude. They dim and
// redden towards the horizon by the table's own air. They come out at dusk brightest first, because their light is
// exposed like the sky's and is set against the sky that is drawn behind them. They shimmer, more so low down.

const List<double> _starRank = <double>[0, 0.602, 1.176, 1.681, 2.233, 2.71, 3.205, 3.681, 3.954]; // log10 of how many stars are brighter than ...
const List<double> _starMag = <double>[-1.46, 0, 1, 2, 3, 4, 5, 6, 6.5]; // ... this magnitude, over the whole sky
const List<double> _starBv = <double>[-0.3, -0.15, 0, 0.15, 0.3, 0.45, 0.6, 0.82, 1.15, 1.4, 1.65, 1.9]; // colour index, blue-white to red ...
const List<double> _starRgb = <double>[
  0.361, 0.527, 1, 0.462, 0.61, 1, 0.604, 0.708, 1, 0.767, 0.815, 1, 0.87, 0.87, 1, 1, 0.948, 0.982, //
  1, 0.89, 0.85, 1, 0.776, 0.617, 1, 0.69, 0.46, 1, 0.638, 0.367, 1, 0.553, 0.25, 1, 0.456, 0.147,
]; // ... and its colour (linear)
const int _nStars = 9000;
const int _starSeed = 20261215;
const double _starX = 0.04; // exposed value of a star that only just shows against the night sky
const double _starEase = 0.7; // how fast stars go out as the sky brightens: 1 = as a camera loses them, about 0.55 = as the eye does
const double _starScale = 1528.0; // device pixels per radian of sky in the frame the stars are tuned on: a 1170 x 2532 window, horizon to zenith
const double _starClose = 1.5; // a frame that shows less sky than that one brightens its stars by this much at most
const double _starCut = 0.002; // a dot with less alpha than this (half an 8-bit step) is left out
const double _starSmallest = 0.6; // sigma in device pixels: a smaller dot would flicker as it crosses the pixel grid
const double _starColour = 0.55; // how much of a star's own colour the dot keeps (the eye sees little of it)
const double _starShimmer = 0.9; // the most a star's brightness swings, as a power of e
final double _starSteep = 12.92 * math.exp(_starShimmer); // no dot's alpha is more than this times its exposed light
const int _starDots = 32; // most dots along one star's trail
const double _starLive = 0.012; // with no dot stronger than this (three 8-bit steps), no star's shimmer changes a pixel that could be seen
const List<double> _starHz = <double>[0.7, 1.9, 4.3]; // the three waves of a star's shimmer: cycles a second ...
const List<double> _starWave = <double>[1.0, 0.6, 0.4]; // ... and their weight

/// How far out a star's dot reaches, in sigmas: there it has faded to nothing.
const double kSkyStarEdge = 3.5;
final double _starFloor = math.exp(-0.5 * kSkyStarEdge * kSkyStarEdge);

/// A dot's profile: 1 in the middle, 0 from [kSkyStarEdge] sigmas outwards. [d2] is the squared distance in sigmas.
double skyStarDot(double d2) {
  final double g = (math.exp(-0.5 * d2) - _starFloor) / (1 - _starFloor);
  return g > 0 ? g : 0.0;
}

/// The night's stars for one frame, as soft dots to draw over the sky.
@immutable
class SkyStars {
  const SkyStars._(this.count, this.data, this.live);

  final int count;

  /// Whether the shimmer can be seen in this frame: the look has some, and at least one dot is strong enough to
  /// show it. A frame that is not live looks the same a moment later, so nothing needs to redraw it for the stars.
  final bool live;

  /// Seven numbers a dot: x, y and sigma (in the units of the width and height the frame was made for), then
  /// r, g, b (display sRGB 0..1) and alpha. A dot is drawn with ordinary alpha: alpha * skyStarDot(squared distance
  /// in sigmas). The alpha is worked out against the sky under the star.
  final Float32List data;
}

class _StarField {
  _StarField._(this.pos, this.mag, this.flux, this.tint, this.twinkle);

  final Float32List pos; // unit vectors: x towards the March equinox, z towards the north celestial pole
  final Float32List mag; // brightest first
  final Float32List flux;
  final Float32List tint; // linear RGB at luminance 1
  final Float32List twinkle; // three phases and a pace

  static _StarField? _made;
  static _StarField get it => _made ??= _StarField._make();

  factory _StarField._make() {
    const int n = _nStars;
    final Float32List pos = Float32List(n * 3), mag = Float32List(n), flux = Float32List(n), tint = Float32List(n * 3), tw = Float32List(n * 4);
    int seed = _starSeed;
    // xorshift on 32 bits: the same numbers as the JavaScript, on every platform
    double rnd() {
      seed ^= (seed << 13) & 0xFFFFFFFF;
      seed ^= seed >> 17;
      seed ^= (seed << 5) & 0xFFFFFFFF;
      return seed / 4294967296.0;
    }

    final List<double> rgb = <double>[0.0, 0.0, 0.0];
    for (int i = 0; i < n; i++) {
      // brightness by rank: the i-th brightest star of the real sky
      final double lr = math.log(i + 0.5) / math.ln10;
      int k = 0;
      while (k < _starRank.length - 2 && _starRank[k + 1] <= lr) {
        k++;
      }
      mag[i] = lr <= _starRank[0] ? _starMag[0] : _mix(_starMag[k], _starMag[k + 1], math.min(1.0, (lr - _starRank[k]) / (_starRank[k + 1] - _starRank[k])));
      flux[i] = math.pow(10, -0.4 * mag[i]).toDouble();
      // anywhere on the sphere (the order of the random numbers matters: it is the JavaScript's)
      final double z = 2 * rnd() - 1;
      final double phi = 2 * math.pi * rnd();
      final double rxy = math.sqrt(1 - z * z);
      pos[i * 3] = rxy * math.cos(phi);
      pos[i * 3 + 1] = rxy * math.sin(phi);
      pos[i * 3 + 2] = z;
      // colour: most naked-eye stars are blue-white or orange, fewer in between
      final double u = rnd();
      final double g1 = rnd(), g2 = rnd(), g3 = rnd();
      final double g = (g1 + g2 + g3 - 1.5) * 2;
      final double bv = _clamp(u < 0.42 ? 0.02 + 0.16 * g : (u < 0.62 ? 0.45 + 0.16 * g : 1.08 + 0.25 * g), _starBv[0], _starBv[_starBv.length - 1]);
      k = 0;
      while (k < _starBv.length - 2 && _starBv[k + 1] <= bv) {
        k++;
      }
      final double f = (bv - _starBv[k]) / (_starBv[k + 1] - _starBv[k]);
      for (int c = 0; c < 3; c++) {
        rgb[c] = _mix(_starRgb[k * 3 + c], _starRgb[k * 3 + 3 + c], f);
      }
      final double y = _luma[0] * rgb[0] + _luma[1] * rgb[1] + _luma[2] * rgb[2];
      for (int c = 0; c < 3; c++) {
        tint[i * 3 + c] = rgb[c] / y;
      }
      // shimmer: three phases and its own pace
      tw[i * 4] = 2 * math.pi * rnd();
      tw[i * 4 + 1] = 2 * math.pi * rnd();
      tw[i * 4 + 2] = 2 * math.pi * rnd();
      tw[i * 4 + 3] = 0.75 + 0.5 * rnd();
    }
    return _StarField._(pos, mag, flux, tint, tw);
  }
}

// Kasten and Young: how much air a star at elevation e (degrees) is seen through, against straight up.
double _airmass(double e) => 1 / (math.sin(e * _deg) + 0.50572 * math.pow(e + 6.07995, -1.6364));

// The sun's right ascension, radians: with the hour it gives how far the star field has turned.
// day: the day of the year; a fraction carries the time of day, so that a night that runs past midnight has no step in it.
double _sunRightAscension(double day) {
  final double g = (357.5 + 0.9856 * (day - 1)) * _deg;
  final double lam = (280.46 + 0.98565 * (day - 1) + 1.915 * math.sin(g) + 0.02 * math.sin(2 * g)) * _deg;
  return math.atan2(math.cos(23.44 * _deg) * math.sin(lam), math.cos(lam));
}

// Rows that turn a star's fixed direction into the frame's own axes at one moment.
// dome: east, north, up. window: right, up, forward of a camera that looks along bearing, tilted up by pitch.
List<double> _starTurn(double siderealAngle, double latitude, bool dome, double bearing, double pitch) {
  final double sl = math.sin(siderealAngle), cl = math.cos(siderealAngle), sp = math.sin(latitude * _deg), cp = math.cos(latitude * _deg);
  final List<double> e = <double>[-sl, cl, 0.0], n = <double>[-sp * cl, -sp * sl, cp], z = <double>[cp * cl, cp * sl, sp];
  if (dome) return <double>[...e, ...n, ...z];
  final double sb = math.sin(bearing * _deg), cb = math.cos(bearing * _deg), st = math.sin(pitch * _deg), ct = math.cos(pitch * _deg);
  final List<List<double>> rows = <List<double>>[
    <double>[cb, -sb, 0.0],
    <double>[-sb * st, -cb * st, ct],
    <double>[sb * ct, cb * ct, st],
  ];
  final List<double> m = <double>[];
  for (int r = 0; r < 3; r++) {
    for (int j = 0; j < 3; j++) {
      m.add(rows[r][0] * e[j] + rows[r][1] * n[j] + rows[r][2] * z[j]);
    }
  }
  return m;
}

// Where a frame puts its stars.
// dome: the disc's own map of the sky. window: the gradient is not a camera's picture (its rows are heights, spread
// by the curve), so the stars get a camera of their own: it looks along the same bearing, sees the horizon at the
// frame's horizon line and the top elevation at the top edge, and keeps star patterns and their paths in shape
// (stereographic). How much air a star is seen through is read from the gradient's row it lands on.
class _StarFrame {
  _StarFrame(SkyView v, double w, double h)
      : dome = v.mode == SkyViewMode.dome,
        curve = v.curve,
        top = v.top {
    if (dome) {
      r = v.radius * math.min(w, h);
      rh = 1 - v.rim;
      cx = v.cx * w;
      cy = v.cy * h;
      sn = math.sin(v.north * _deg);
      cn = math.cos(v.north * _deg);
      scale = r * rh / (math.pi / 2);
    } else {
      s = v.horizon * h / 2 / (2 * math.tan(v.top * _deg / 4));
      cx = w / 2;
      cy = v.horizon * h / 2;
      hy = v.horizon * h;
      scale = s;
    }
  }

  final bool dome;
  final double curve;
  final double top;
  double cx = 0.0, cy = 0.0, r = 0.0, rh = 1.0, sn = 0.0, cn = 1.0, hy = 1.0, s = 1.0;
  double scale = 1.0; // units of the frame per radian of sky

  // out = [x, y, elevation in degrees]; false when the star is out of sight
  bool place(List<double> m, double x, double y, double z, List<double> out) {
    final double a = m[0] * x + m[1] * y + m[2] * z, b = m[3] * x + m[4] * y + m[5] * z, c = m[6] * x + m[7] * y + m[8] * z;
    if (dome) {
      if (c <= 0) return false; // below the horizon
      double flat = math.sqrt(a * a + b * b);
      if (flat == 0) flat = 1e-9;
      final double el = math.asin(math.min(1.0, c)) / _deg;
      final double rho = r * rh * (1 - math.pow(el / 90, 1 / curve).toDouble());
      out[0] = cx + rho * (a * cn - b * sn) / flat;
      out[1] = cy - rho * (b * cn + a * sn) / flat;
      out[2] = el;
      return true;
    }
    if (c < -0.3) return false; // behind the viewer
    final double k = s * 2 / (1 + c);
    out[0] = cx + k * a;
    out[1] = cy - k * b;
    final double t = (hy - out[1]) / hy;
    if (t <= 0) return false; // at or below the horizon line
    out[2] = math.min(90.0, top * math.pow(t, curve).toDouble());
    return true;
  }
}

/// The baked table plus the arithmetic on top of it. Load it once and keep it.
class SkyModel {
  SkyModel._(this._sunEl, this._lref, this._smooth, this._mie, this._sunColor);

  /// From the bytes of assets/sky/sky-table.bin (Float32, little-endian).
  factory SkyModel.fromBytes(ByteData data) {
    if (data.lengthInBytes != kSkyTableBytes) {
      throw StateError('TBA Sky: the table has ${data.lengthInBytes} bytes and this code expects $kSkyTableBytes. Copy the table, the shader and the Dart files from the same build.');
    }
    int o = 0;
    Float32List take(int n) {
      final Float32List a = Float32List(n);
      for (int i = 0; i < n; i++) {
        a[i] = data.getFloat32(o, Endian.little);
        o += 4;
      }
      return a;
    }

    final Float32List sunEl = take(_nSun);
    final Float32List lref = take(_nSun);
    final Float32List smooth = take(_nSun * _nAz * _nEl * 3);
    final Float32List mie = take(_nSun * _nEl * 3);
    final Float32List sun = take(_nSun * 3);
    return SkyModel._(sunEl, lref, smooth, mie, sun);
  }

  static Future<SkyModel> load({AssetBundle? bundle, String asset = 'assets/sky/sky-table.bin'}) async {
    return SkyModel.fromBytes(await (bundle ?? rootBundle).load(asset));
  }

  final Float32List _sunEl;
  final Float32List _lref;
  final Float32List _smooth;
  final Float32List _mie;
  final Float32List _sunColor;

  // ---------- where the sun is ----------

  /// A design day: [hour] is local solar time (12 = the sun at its highest), no time zone, no daylight saving.
  static SunPosition sunPosition({required double hour, double latitude = 40.0, int dayOfYear = 80}) {
    return _fromHourAngle((hour - 12) * 15 * _deg, _solar(dayOfYear.toDouble(), 12.0).decl, latitude, hour % 24 < 12, null, dayOfYear.toDouble());
  }

  /// The real sun for a moment and a place ([longitude] east positive). Good to a few tenths of a degree.
  static SunPosition sunAt(DateTime date, double latitude, double longitude) {
    final DateTime d = date.toUtc();
    final int doy = DateTime.utc(d.year, d.month, d.day).difference(DateTime.utc(d.year, 1, 0)).inDays;
    final double h = d.hour + d.minute / 60 + d.second / 3600;
    final _Solar s = _solar(doy.toDouble(), h);
    final double solarHour = ((h * 60 + s.eqMin + 4 * longitude) / 60) % 24;
    return _fromHourAngle((solarHour - 12) * 15 * _deg, s.decl, latitude, solarHour < 12, solarHour, doy + (h - 12) / 24);
  }

  // ---------- the sky at one moment ----------

  /// How bright the average sky is drawn for a sun elevation.
  static double keyAt(double sunElevation, SkyLook look) {
    final double ln = math.log(look.nightKey), ls = math.log(look.duskKey), ld = math.log(look.dayKey);
    final List<double> ys = <double>[];
    for (final double t in _keyNightToDusk) {
      ys.add(_mix(ln, ls, t));
    }
    for (final double t in _keyDuskToDay) {
      ys.add(_mix(ls, ld, t));
    }
    return math.exp(_pchip(_keyX, ys, sunElevation)) * math.pow(2, look.exposure).toDouble();
  }

  _SunSlot _sunSlot(double h) {
    int k = 0;
    while (k < _nSun - 2 && _sunEl[k + 1] <= h) {
      k++;
    }
    final double hb = _sunEl[k + 1] - _sunEl[k], u = _clamp((h - _sunEl[k]) / hb, 0.0, 1.0), u2 = u * u, u3 = u2 * u;
    return _SunSlot(
      k,
      math.max(k - 1, 0),
      math.min(k + 2, _nSun - 1),
      k > 0 ? _sunEl[k] - _sunEl[k - 1] : 0.0,
      hb,
      k < _nSun - 2 ? _sunEl[k + 2] - _sunEl[k + 1] : 0.0,
      2 * u3 - 3 * u2 + 1,
      (u3 - 2 * u2 + u) * hb,
      3 * u2 - 2 * u3,
      (u3 - u2) * hb,
    );
  }

  double _logRef(int i) => math.log(math.max(_lref[i], 1e-12));
  double _lrefIn(_SunSlot s) => math.exp(s.between(_logRef(s.before), _logRef(s.k), _logRef(s.k + 1), _logRef(s.after)));

  SkyMoment prepare(double sunElevation, [SkyLook look = SkyLook.measured]) {
    final double h = _clamp(sunElevation, -90.0, 90.0);
    final _SunSlot s = _sunSlot(h);
    final int k = s.k, kb = s.before, ka = s.after;
    final double lr = _lrefIn(s), ln = _lrefIn(_sunSlot(look.nightOnset)), key = keyAt(h, look);
    final double ws = key * lr / (lr + ln), wn = key * ln / (lr + ln), nn = _nightNorm(look);
    final Float32List sky = Float32List(_nAz * _nEl * 4), mie = Float32List(_nEl * 4);
    const int ns3 = _nAz * _nEl * 3, nm3 = _nEl * 3;
    for (int i = 0; i < _nEl; i++) {
      final double e = _elevOf(i), ns = _nightShape(e) * nn * wn;
      for (int c = 0; c < 3; c++) {
        final double night = ns * _nightTint(e, look, c);
        for (int a = 0; a < _nAz; a++) {
          final int q = (a * _nEl + i) * 3 + c;
          final double v = s.between(_smooth[kb * ns3 + q], _smooth[k * ns3 + q], _smooth[(k + 1) * ns3 + q], _smooth[ka * ns3 + q]);
          sky[(a * _nEl + i) * 4 + c] = math.log(math.max(v * ws + night, 1e-7));
        }
        final int qm = i * 3 + c;
        final double vm = s.between(_mie[kb * nm3 + qm], _mie[k * nm3 + qm], _mie[(k + 1) * nm3 + qm], _mie[ka * nm3 + qm]);
        mie[i * 4 + c] = math.log(math.max(vm * ws, 1e-9));
      }
    }
    for (int c = 0; c < 3; c++) {
      for (int a = 0; a < _nAz; a++) {
        _soften(sky, a * _nEl * 4 + c, 4, _nEl);
      }
      _soften(mie, c, 4, _nEl);
    }
    final List<double> sun = <double>[0.0, 0.0, 0.0];
    for (int c = 0; c < 3; c++) {
      sun[c] = s.between(_sunColor[kb * 3 + c], _sunColor[k * 3 + c], _sunColor[(k + 1) * 3 + c], _sunColor[ka * 3 + c]);
    }
    final List<double> tint = look.nightZenith;
    final double ty = 0.2126 * tint[0] + 0.7152 * tint[1] + 0.0722 * tint[2];
    return SkyMoment._(
      sunElevation: h,
      sky: sky,
      mie: mie,
      look: look,
      key: key,
      contrast: _mix(look.duskContrast, look.dayContrast, _smoothstep(-1.0, 12.0, h)),
      twilightShare: ws / key,
      sunColor: sun,
      cdPerUnit: (lr + ln) / key,
      nightCd: ln,
      dimTint: <double>[tint[0] / ty, tint[1] / ty, tint[2] / ty],
    );
  }

  // ---------- a pixel ----------

  /// Packs the moment and the framing the way the shader takes them. [sunAzimuth] (compass degrees) matters in
  /// dome mode and when the view has a compass bearing. [width] and [height] are in logical pixels.
  SkyUniforms uniforms(SkyMoment moment, SkyView view, double width, double height, {double sunAzimuth = 180.0, double seed = 0.0}) {
    final bool dome = view.mode == SkyViewMode.dome;
    final double h = moment.sunElevation * _deg;
    const double g = kSkyMieG;
    final double az = (sunAzimuth - view.north) * _deg;
    final double r = view.radius * math.min(width, height);
    final double? compass = view.compass;
    final double heading = compass == null ? view.heading : compass - sunAzimuth;
    final SkyLook look = moment.look;
    return SkyUniforms._(
      width: width,
      height: height,
      view: dome ? <double>[view.cx * width, view.cy * height, r, view.rim] : <double>[heading * _deg, view.span * _deg, view.top, view.horizon],
      view2: <double>[dome ? 1.0 : 0.0, view.curve, math.max(1e-4, view.groundSoft), 0.0],
      sun: <double>[math.sin(h), math.cos(h), math.sin(az), -math.cos(az)],
      lookV: <double>[0.0, look.grain, look.dither, seed],
      ground: <double>[_toLinear(view.ground[0]), _toLinear(view.ground[1]), _toLinear(view.ground[2]), view.groundMix],
      mieK: <double>[3 / (8 * math.pi) * (1 - g * g) / (2 + g * g), g, kSkyMieCap, look.glow],
      tone: <double>[moment.key, moment.contrast - 1, moment.cdPerUnit, look.mesopic],
      dim: <double>[moment.dimTint[0], moment.dimTint[1], moment.dimTint[2], 0.0],
      grade: _gradeMatrix(look.saturation, look.teal),
      sky: moment.sky,
      mie: moment.mie,
    );
  }

  /// The whole thing in one call.
  SkyUniforms frame(SkyScene scene, double width, double height, {double seed = 0.0}) {
    final SunPosition sun = sunPosition(hour: scene.hour, latitude: scene.latitude, dayOfYear: scene.dayOfYear);
    return uniforms(prepare(sun.elevation, scene.look), scene.view, width, height, sunAzimuth: sun.azimuth, seed: seed);
  }

  /// One pixel, the same arithmetic as shaders/sky.frag. [x], [y] from the top left, in the units of the width and
  /// height given to [uniforms]. [out] becomes [r, g, b, a]: display sRGB 0..1, not premultiplied, no dither or grain.
  void shade(SkyUniforms u, double x, double y, List<double> out) {
    final double ux = x / u.width, uy = y / u.height;
    double e, cphi, alpha = 1.0, below = 0.0;
    if (u.view2[0] < 0.5) {
      final double t = (u.view[3] - uy) / u.view[3];
      e = t > 0 ? u.view[2] * math.pow(t, u.view2[1]).toDouble() : 0.0;
      below = math.max(uy - u.view[3], 0.0);
      cphi = math.cos(u.view[0] + (ux - 0.5) * u.view[1]);
    } else {
      final double px = (x - u.view[0]) / u.view[2], py = (y - u.view[1]) / u.view[2];
      final double rho = math.sqrt(px * px + py * py), rh = 1 - u.view[3], q = math.max(rho, 1e-5);
      e = 90 * math.pow(math.max(1 - rho / rh, 0.0), u.view2[1]).toDouble();
      below = math.max(rho - rh, 0.0);
      cphi = (px * u.sun[2] + py * u.sun[3]) / q;
      alpha = 1 - _smoothstep(rh, 1.0, rho);
    }
    cphi = _clamp(cphi, -1.0, 1.0);
    final double xe = math.sqrt(_clamp(e / 90, 0.0, 1.0)) * (_nEl - 1), xa = math.acos(cphi) / math.pi * (_nAz - 1);
    final List<double> wAz = List<double>.filled(_nAz, 0.0);
    for (int k = 0; k < _nAz; k++) {
      // round the horizon: the far half mirrors the near half
      double wa = _kernel(xa - k);
      if (k == 1) wa += _kernel(xa + 1);
      if (k == _nAz - 2) wa += _kernel(xa - _nAz);
      wAz[k] = wa;
    }
    double ls0 = 0.0, ls1 = 0.0, ls2 = 0.0, lm0 = 0.0, lm1 = 0.0, lm2 = 0.0;
    final Float32List s = u.sky, m = u.mie;
    for (int i = 0; i < _nEl; i++) {
      double w = _kernel(xe - i);
      if (i == 0) w += _kernel(xe + 1);
      if (i == _nEl - 1) w += _kernel(xe - _nEl);
      if (w == 0) continue;
      for (int k = 0; k < _nAz; k++) {
        final int o = (k * _nEl + i) * 4;
        final double ww = w * wAz[k];
        ls0 += ww * s[o];
        ls1 += ww * s[o + 1];
        ls2 += ww * s[o + 2];
      }
      lm0 += w * m[i * 4];
      lm1 += w * m[i * 4 + 1];
      lm2 += w * m[i * 4 + 2];
    }
    // the glow close to the sun: the part of the haze's forward peak that the table leaves out
    final double er = e * _deg, cg = math.sin(er) * u.sun[0] + math.cos(er) * u.sun[1] * cphi, g = u.mieK[1];
    final double p0 = u.mieK[0] * (1 + cg * cg) / math.pow(1 + g * g - 2 * g * cg, 1.5);
    final double pm = p0 * p0 / (p0 + u.mieK[2]) * _smoothstep(0.0, 0.70710678, cg) * u.mieK[3];
    final List<double> col = <double>[math.exp(ls0) + math.exp(lm0) * pm, math.exp(ls1) + math.exp(lm1) * pm, math.exp(ls2) + math.exp(lm2) * pm];
    // dim light: below a few cd/m2 the eye's rods take over; colour fades towards the night's blue
    double yy = _luma[0] * col[0] + _luma[1] * col[1] + _luma[2] * col[2];
    final double rod = 0.02 * col[0] + 0.55 * col[1] + 0.43 * col[2];
    final double dimK = (1 - _smoothstep(-2.5, 0.5, math.log(math.max(yy * u.tone[2], 1e-9)) * 0.4342945)) * u.tone[3];
    for (int c = 0; c < 3; c++) {
      col[c] = _mix(col[c], rod * u.dim[c], dimK);
    }
    // contrast: pull brightness towards the dome's average, in log space, keeping the hue
    yy = _luma[0] * col[0] + _luma[1] * col[1] + _luma[2] * col[2];
    final double kc = math.pow(math.max(yy, 1e-6) / u.tone[0], u.tone[1]).toDouble();
    col[0] *= kc;
    col[1] *= kc;
    col[2] *= kc;
    final double gm = _smoothstep(0.0, u.view2[2], below) * u.ground[3];
    // grade. Where it pushes a channel below zero (the deepest oranges of the brand look are outside sRGB) the channel
    // is eased in instead of cut off: a cut leaves a crease, and a crease shows as a line in a smooth gradient.
    final List<double> gr = <double>[0.0, 0.0, 0.0];
    final double knee = _knee * (_luma[0] * col[0] + _luma[1] * col[1] + _luma[2] * col[2]);
    for (int c = 0; c < 3; c++) {
      final List<double> row = u.grade[c];
      final double gx = row[0] * col[0] + row[1] * col[1] + row[2] * col[2];
      gr[c] = 0.5 * (gx + math.sqrt(gx * gx + knee * knee));
    }
    // very bright light loses its colour on the way to white, as it does in the eye and on film
    final double yg = _luma[0] * gr[0] + _luma[1] * gr[1] + _luma[2] * gr[2], hot = yg * yg / (yg * yg + 9);
    for (int c = 0; c < 3; c++) {
      double v = _mix(gr[c], yg, hot);
      v = 1 - math.exp(-v); // tone curve
      v = _mix(v, u.ground[c], gm); // beyond the horizon
      out[c] = _clamp(_toDisplay(v), 0.0, 1.0);
    }
    out[3] = alpha;
  }

  // ---------- the stars ----------

  Float32List? _starAir;

  // How much starlight is left at each stored height, against straight up: the table's direct sunlight says.
  // Nothing at the horizon itself: a star fades out there, it is not cut off.
  Float32List _extinction() {
    final Float32List? made = _starAir;
    if (made != null) return made;
    final Float32List ext = Float32List(_nEl * 3);
    const int top = _nSun - 1;
    for (int i = 1; i < _nEl; i++) {
      final _SunSlot s = _sunSlot(_elevOf(i));
      for (int c = 0; c < 3; c++) {
        final double v = s.between(_sunColor[s.before * 3 + c], _sunColor[s.k * 3 + c], _sunColor[(s.k + 1) * 3 + c], _sunColor[s.after * 3 + c]);
        ext[i * 3 + c] = math.max(0.0, v) / _sunColor[top * 3 + c];
      }
    }
    _starAir = ext;
    return ext;
  }

  /// The night's stars for a frame: null when none would show (by day, or with [SkyLook.stars] at 0).
  ///
  /// [u], [moment] and [view] are the frame's own. [sun] must come from [sunPosition] or [sunAt]: it says how far
  /// the stars have turned.
  /// [time]: seconds, for the shimmer (0 for a still). [timeLoop]: seconds after which [time] starts again, so that
  /// the shimmer repeats without a seam. [trail]: hours of sky that pass during one frame; a fast run then draws
  /// each star as a streak that long.
  /// [pixelRatio]: device pixels per unit of [u]'s width and height. A star's size is a matter of device pixels, and
  /// so is how many stars a frame shows: pass MediaQuery's devicePixelRatio when the frame is in logical pixels.
  SkyStars? stars(
    SkyUniforms u,
    SkyMoment moment,
    SkyView view,
    SunPosition sun, {
    double time = 0.0,
    double timeLoop = 0.0,
    double trail = 0.0,
    double pixelRatio = 1.0,
  }) {
    final SkyLook look = moment.look;
    final double? latitude = sun.latitude, turned = sun.sidereal;
    if (!(look.stars > 0) || latitude == null || turned == null) return null;
    final double w = u.width, h = u.height;
    final double px = 1 / pixelRatio; // one device pixel, in the frame's units
    // Brightness: a star of magnitude `limit` overhead on a full night gets the exposed value _starX. Exposure does
    // the rest: in twilight the same light is worth less, so the stars fade as the sky brightens.
    // And the picture's scale: a frame that takes in more sky per pixel shows fewer stars, as a wider lens does (a
    // star's light goes with the square of the scale). That keeps the field as fine in a small frame as on the phone.
    final _StarFrame g = _StarFrame(view, w, h);
    final double limit = _mix(2.5, 6.5, _clamp(look.stars, 0.0, 1.0)), zoom = g.scale * pixelRatio / _starScale;
    final double gain = _starX *
        math.pow(10, 0.4 * limit).toDouble() *
        math.pow(moment.nightCd / SkyLook.measured.nightKey / moment.cdPerUnit, _starEase).toDouble() *
        math.min(_starClose, zoom * zoom);
    final double faintest = -2.5 * math.log(_starCut / (_starSteep * gain)) / math.ln10; // fainter than this cannot reach _starCut
    if (faintest < _starMag[0]) return null; // not even the brightest would show: day
    final _StarField field = _StarField.it;
    final Float32List air = _extinction(), p = field.pos, tw = field.twinkle;
    final double lst = turned, half = trail * 15 * _deg / 2;
    final double bearing = view.compass ?? (sun.azimuth + view.heading), pitch = view.top / 2;
    final List<double> m = _starTurn(lst, latitude, g.dome, bearing, pitch);
    final List<double>? m0 = half > 0 ? _starTurn(lst - half, latitude, g.dome, bearing, pitch) : null;
    final List<double>? m1 = half > 0 ? _starTurn(lst + half, latitude, g.dome, bearing, pitch) : null;
    final double size = look.starSize * px, smallest = _starSmallest * px, pad = kSkyStarEdge * math.max(smallest, size * 2) + px;
    final double shimmer = _clamp(look.twinkle, 0.0, 1.0);
    final List<double> out = <double>[];
    double peak = 0.0; // the strongest dot's alpha
    final List<double> q = <double>[0.0, 0.0, 0.0], qa = <double>[0.0, 0.0, 0.0], qb = <double>[0.0, 0.0, 0.0];
    final List<double> under = <double>[0.0, 0.0, 0.0, 1.0];
    for (int i = 0; i < _nStars && field.mag[i] <= faintest; i++) {
      final int i3 = i * 3;
      if (!g.place(m, p[i3], p[i3 + 1], p[i3 + 2], q)) continue;
      final double x = q[0], y = q[1], e = q[2];
      if (x < -pad || x > w + pad || y < -pad || y > h + pad) continue;
      // the air: dimmer and redder towards the horizon
      final double xe = math.sqrt(e / 90) * (_nEl - 1);
      final int i0 = math.min(_nEl - 2, xe.floor());
      final double fe = xe - i0, fl = gain * field.flux[i];
      double r = fl * field.tint[i3] * _mix(air[i0 * 3], air[i0 * 3 + 3], fe);
      double gr = fl * field.tint[i3 + 1] * _mix(air[i0 * 3 + 1], air[i0 * 3 + 4], fe);
      double b = fl * field.tint[i3 + 2] * _mix(air[i0 * 3 + 2], air[i0 * 3 + 5], fe);
      double ys = _luma[0] * r + _luma[1] * gr + _luma[2] * b;
      if (ys * _starSteep < _starCut) continue;
      // a moving star: where it was at the start and at the end of the frame's time
      double len = 0.0;
      if (m0 != null && m1 != null && g.place(m0, p[i3], p[i3 + 1], p[i3 + 2], qa) && g.place(m1, p[i3], p[i3 + 1], p[i3 + 2], qb)) {
        len = math.sqrt((x - qa[0]) * (x - qa[0]) + (y - qa[1]) * (y - qa[1])) + math.sqrt((qb[0] - x) * (qb[0] - x) + (qb[1] - y) * (qb[1] - y));
      }
      // size: bright stars are drawn larger, as they look; none smaller than the pixel grid can hold still
      final double sg = math.max(smallest, size * (1 + 0.42 * _clamp(math.log(ys / 0.05) / math.ln10, 0.0, 2.2)));
      // shimmer: three slow waves of its own, stronger through more air, calming down as the star starts to streak
      if (shimmer > 0) {
        final double streak = len / (2 * sg);
        final double amp = shimmer * math.min(_starShimmer, 0.22 + 0.14 * (_airmass(e) - 1)) / (1 + streak * streak);
        final int o4 = i * 4;
        double wave = 0.0;
        for (int j = 0; j < 3; j++) {
          double hz = _starHz[j] * tw[o4 + 3];
          if (timeLoop > 0) hz = math.max(1, (hz * timeLoop).round()) / timeLoop; // a whole number of waves in a loop
          wave += _starWave[j] * math.sin(2 * math.pi * hz * time + tw[o4 + j]);
        }
        final double swing = math.exp(amp * wave / 2);
        r *= swing;
        gr *= swing;
        b *= swing;
        ys *= swing;
      }
      if (len > 0.5 * px) ys *= 2.5066 * sg / (len + 2.5066 * sg); // the same light, spread along its path
      // How much the dot lifts the sky it is drawn on. Light adds before the tone curve; this is that sum, measured
      // in the display values a dot is blended in.
      shade(u, _clamp(x, 0.5 * px, w - 0.5 * px), _clamp(y, 0.5 * px, h - 0.5 * px), under);
      final double l0 = _luma[0] * _toLinear(under[0]) + _luma[1] * _toLinear(under[1]) + _luma[2] * _toLinear(under[2]), d0 = _toDisplay(l0);
      if (d0 >= 0.999) continue;
      final double alpha = (_toDisplay(l0 + (1 - l0) * (1 - math.exp(-ys))) - d0) / (1 - d0) * under[3];
      if (alpha < _starCut) continue;
      final double mx = math.max(r, math.max(gr, b));
      final double cr = _toDisplay(_mix(1.0, r / mx, _starColour)), cg = _toDisplay(_mix(1.0, gr / mx, _starColour)), cb = _toDisplay(_mix(1.0, b / mx, _starColour));
      if (len <= 0.5 * px) {
        if (alpha > peak) peak = alpha;
        out
          ..add(x)
          ..add(y)
          ..add(sg)
          ..add(cr)
          ..add(cg)
          ..add(cb)
          ..add(math.min(1.0, alpha));
        continue;
      }
      // a trail: dots close enough to read as a line, through the three places the star was seen at
      final int n = math.max(2, math.min(_starDots, (len / (1.5 * sg)).ceil() + 1));
      final double gap = len / (n - 1), each = math.min(1.0, alpha * math.min(1.0, gap / (2.5066 * sg)));
      if (each < _starCut) continue;
      if (each > peak) peak = each;
      for (int j = 0; j < n; j++) {
        final double t = j / (n - 1), w0 = (1 - t) * (1 - 2 * t), w1 = 4 * t * (1 - t), w2 = t * (2 * t - 1);
        out
          ..add(w0 * qa[0] + w1 * x + w2 * qb[0])
          ..add(w0 * qa[1] + w1 * y + w2 * qb[1])
          ..add(sg)
          ..add(cr)
          ..add(cg)
          ..add(cb)
          ..add(each);
      }
    }
    if (out.isEmpty) return null;
    return SkyStars._(out.length ~/ 7, Float32List.fromList(out), shimmer > 0 && peak >= _starLive);
  }

  /// The stars of a scene in one call. See [stars] for [pixelRatio].
  SkyStars? starsOf(SkyScene scene, double width, double height, {double pixelRatio = 1.0}) {
    final SunPosition sun = sunPosition(hour: scene.hour, latitude: scene.latitude, dayOfYear: scene.dayOfYear);
    final SkyMoment moment = prepare(sun.elevation, scene.look);
    final SkyUniforms u = uniforms(moment, scene.view, width, height, sunAzimuth: sun.azimuth);
    return stars(u, moment, scene.view, sun, time: scene.time, timeLoop: scene.timeLoop, trail: scene.trail, pixelRatio: pixelRatio);
  }

  // ---------- a plain gradient ----------

  /// [count] colours from the top edge of the frame to the bottom edge, down the middle, without the glow close to
  /// the sun (a flat gradient cannot hold a glow that has a centre). Feed them to a LinearGradient.
  List<SkyStop> stops(SkyMoment moment, SkyView view, {int count = 24, double sunAzimuth = 180.0}) {
    final SkyMoment calm = moment._withLook(moment.look.copyWith(glow: 0.0));
    final SkyUniforms u = uniforms(calm, view.copyWith(mode: SkyViewMode.window), 2.0, 1.0, sunAzimuth: sunAzimuth);
    final List<double> px = <double>[0.0, 0.0, 0.0, 1.0];
    final List<SkyStop> out = <SkyStop>[];
    for (int i = 0; i < count; i++) {
      final double t = count == 1 ? 0.5 : i / (count - 1);
      shade(u, 1.0, t, px);
      out.add(SkyStop(count == 1 ? 0.0 : t, Color.fromARGB(255, (px[0] * 255).round(), (px[1] * 255).round(), (px[2] * 255).round())));
    }
    return out;
  }
}
