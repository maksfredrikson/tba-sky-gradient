// TBA Sky: the clear sky of a whole day as one function of the sun's elevation.
//
// A port of src/sky-core.js (og/sky-gradient). Keep the two in step: test/sky_model_test.dart checks this file
// against numbers the JavaScript wrote into test/sky_vectors.json.
//
// One call:   model.frame(const SkyScene(hour: 18.3), width, height)   -> everything a pixel needs
// Or in steps:
//   1. SkyModel.sunPosition(hour: ...)  or  SkyModel.sunAt(date, latitude, longitude)   -> where the sun is
//   2. model.prepare(sunElevation, look)                                                -> the sky at that moment
//   3. model.uniforms(moment, view, width, height)  then  model.shade(u, x, y, out)     -> a pixel, as the shader computes it
//      or  model.stops(moment, view)                                                    -> a plain gradient
//
// Not ported from the JavaScript (the app does not need them to draw): dayEvents, phase, pacing, the CPU picture.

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
        other.dither == dither;
  }

  @override
  int get hashCode => Object.hash(exposure, dayKey, duskKey, nightKey, dayContrast, duskContrast, nightOnset, glow, saturation, teal, mesopic, grain, dither);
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
  });

  final double hour; // local solar time: 12 = the sun at its highest
  final double latitude; // degrees, north positive
  final int dayOfYear; // 80 = March equinox, 172 = June solstice, 355 = December solstice
  final SkyLook look;
  final SkyView view;
}

@immutable
class SunPosition {
  const SunPosition({required this.elevation, required this.azimuth, required this.rising, this.solarHour});

  final double elevation; // degrees above the horizon
  final double azimuth; // degrees clockwise from north
  final bool rising; // before solar noon
  final double? solarHour; // set by sunAt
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

SunPosition _fromHourAngle(double hourAngle, double decl, double latitude, bool rising, double? solarHour) {
  final double lat = latitude * _deg;
  final double sinEl = math.sin(lat) * math.sin(decl) + math.cos(lat) * math.cos(decl) * math.cos(hourAngle);
  final double el = math.asin(_clamp(sinEl, -1.0, 1.0));
  final double az = math.atan2(
    -math.sin(hourAngle) * math.cos(decl),
    (math.sin(decl) - sinEl * math.sin(lat)) / math.max(1e-6, math.cos(lat)),
  );
  return SunPosition(elevation: el / _deg, azimuth: (az / _deg + 360) % 360, rising: rising, solarHour: solarHour);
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
    return _fromHourAngle((hour - 12) * 15 * _deg, _solar(dayOfYear.toDouble(), 12.0).decl, latitude, hour % 24 < 12, null);
  }

  /// The real sun for a moment and a place ([longitude] east positive). Good to a few tenths of a degree.
  static SunPosition sunAt(DateTime date, double latitude, double longitude) {
    final DateTime d = date.toUtc();
    final int doy = DateTime.utc(d.year, d.month, d.day).difference(DateTime.utc(d.year, 1, 0)).inDays;
    final double h = d.hour + d.minute / 60 + d.second / 3600;
    final _Solar s = _solar(doy.toDouble(), h);
    final double solarHour = ((h * 60 + s.eqMin + 4 * longitude) / 60) % 24;
    return _fromHourAngle((solarHour - 12) * 15 * _deg, s.decl, latitude, solarHour < 12, solarHour);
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
