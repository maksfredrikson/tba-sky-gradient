// TBA Sky: the clear sky of a whole day as one function of the sun's elevation.
//
// A port of src/sky-core.js (og/sky-gradient). Keep the two in step: test/sky_model_test.dart checks this file
// against numbers the JavaScript wrote into test/sky_vectors.json.
//
// One call:   model.frame(const SkyScene(hour: 18.3), width, height)   -> everything a pixel needs
//             model.starsOf(const SkyScene(hour: 23), width, height)   -> the night's stars, as soft dots to draw over it
//             model.auroraOf(scene, width, height)                     -> the polar lights, as shaders/aurora.frag takes them
//             model.birdsOf(scene, width, height)                      -> a flock of birds, as strokes to draw last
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
import 'dart:ui' show Color, Offset;

import 'package:flutter/foundation.dart' show immutable;
import 'package:flutter/services.dart' show AssetBundle, rootBundle;

import 'sky_flock.dart';
import 'sky_table_meta.dart';

export 'sky_flock.dart' show SkyFlock;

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
    this.aurora = 0.0,
    this.auroraActivity = 0.4,
    this.auroraHeight = 0.5,
    this.auroraFringe = 0.5,
    this.auroraShift = 0.0,
    this.auroraPace = 1.0,
    this.auroraAt,
    this.birds = 0,
    this.birdSize = 1.0,
    this.birdActivity = 0.4,
    this.birdChaos = 0.5,
    this.birdSeed = 1,
    this.birdAt,
    this.birdRange = 1.0,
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

  // The polar lights. Nothing is drawn or worked out for them while [aurora] is 0.
  final double aurora; // how intense they are: 0 = none, 0.5 = a clear display, 1 = a bright one
  final double auroraActivity; // their shape: 0 = one quiet, even arc; 1 = rayed, folded bands, taller and quicker
  final double auroraHeight; // where they stand: 0 = low over the horizon towards the pole, 1 = up to the zenith
  final double auroraFringe; // the red above the green, and the pink under it when they are active: 0 = green only
  final double auroraShift; // which stretch of the arcs is in view: slides them along, in km
  final double auroraPace; // how fast they move: 1 = as in nature, which is slow; 30 = as in a time-lapse; 0 = they stand still

  /// Or a place on the frame for them: dx across and dy down, as shares of the frame from its left edge and from its
  /// top (Offset(0.5, 0.4) is the middle, a little above half way up). The display is turned to stand where that
  /// point looks, whichever way the pole is, and its main arc is moved until the curtain's lower edge passes through
  /// the point; [auroraHeight] is then not read. null = towards the pole.
  final Offset? auroraAt;

  // The birds. Nothing is drawn or worked out for them while [birds] is 0.
  final int birds; // how many, up to 2,000. A few dozen read as birds, hundreds as one body
  final double birdSize; // how near they are: 1 = far away and small, more = nearer, as far as the frame has room (0.25 to 4)
  final double birdActivity; // how lively: 0 = a slow, calm body that mostly glides, 1 = a quick one that keeps beating its wings
  final double birdChaos; // how loose: 0 = one body that only bends and rolls; more = it draws out, thins, breaks in two and closes up
  final int birdSeed; // which flock: another whole number gives other birds on another path

  /// Where the flock keeps to: dx across and dy down, as shares of the frame from its left edge and from its top.
  /// null = it has the whole sky. Every place is a flight of its own: set it, do not animate it.
  final Offset? birdAt;
  final double birdRange; // how far it roams from there: 1 = as far as the frame lets it around that place, 0 = as near as a flock can keep

  /// Pass [noAuroraAt] or [noBirdAt] to take a place away again (null alone keeps the one there is).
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
    double? aurora,
    double? auroraActivity,
    double? auroraHeight,
    double? auroraFringe,
    double? auroraShift,
    double? auroraPace,
    Offset? auroraAt,
    bool noAuroraAt = false,
    int? birds,
    double? birdSize,
    double? birdActivity,
    double? birdChaos,
    int? birdSeed,
    Offset? birdAt,
    bool noBirdAt = false,
    double? birdRange,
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
      aurora: aurora ?? this.aurora,
      auroraActivity: auroraActivity ?? this.auroraActivity,
      auroraHeight: auroraHeight ?? this.auroraHeight,
      auroraFringe: auroraFringe ?? this.auroraFringe,
      auroraShift: auroraShift ?? this.auroraShift,
      auroraPace: auroraPace ?? this.auroraPace,
      auroraAt: noAuroraAt ? null : (auroraAt ?? this.auroraAt),
      birds: birds ?? this.birds,
      birdSize: birdSize ?? this.birdSize,
      birdActivity: birdActivity ?? this.birdActivity,
      birdChaos: birdChaos ?? this.birdChaos,
      birdSeed: birdSeed ?? this.birdSeed,
      birdAt: noBirdAt ? null : (birdAt ?? this.birdAt),
      birdRange: birdRange ?? this.birdRange,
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
        other.starSize == starSize &&
        other.aurora == aurora &&
        other.auroraActivity == auroraActivity &&
        other.auroraHeight == auroraHeight &&
        other.auroraFringe == auroraFringe &&
        other.auroraShift == auroraShift &&
        other.auroraPace == auroraPace &&
        other.auroraAt == auroraAt &&
        other.birds == birds &&
        other.birdSize == birdSize &&
        other.birdActivity == birdActivity &&
        other.birdChaos == birdChaos &&
        other.birdSeed == birdSeed &&
        other.birdAt == birdAt &&
        other.birdRange == birdRange;
  }

  @override
  int get hashCode => Object.hash(
        exposure,
        dayKey,
        duskKey,
        nightKey,
        dayContrast,
        duskContrast,
        nightOnset,
        glow,
        saturation,
        teal,
        mesopic,
        grain,
        dither,
        stars,
        twinkle,
        starSize,
        Object.hash(aurora, auroraActivity, auroraHeight, auroraFringe, auroraShift, auroraPace, auroraAt),
        Object.hash(birds, birdSize, birdActivity, birdChaos, birdSeed, birdAt, birdRange),
      );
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
    this.lift = 0.0,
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
  // window: 0..1, how far the band from groundSoft above the horizon to groundSoft below it keeps the lightness and
  // chroma of its top row on the way to the ground (no grey haze). 0 = off, the picture as before
  final double lift;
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
    double? lift,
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
      lift: lift ?? this.lift,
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
        other.lift == lift &&
        other.cx == cx &&
        other.cy == cy &&
        other.radius == radius &&
        other.rim == rim &&
        other.north == north;
  }

  @override
  int get hashCode => Object.hash(mode, heading, compass, span, top, horizon, curve, groundMix, groundSoft, lift, cx, cy, radius, rim, north);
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

  // for the stars, the polar lights and the birds only
  final double time; // seconds: what the stars shimmer on, the lights move on and the flock flies on. Leave at 0 for a still.
  final double timeLoop; // seconds after which [time] starts again: all three then repeat without a seam (0 = they need not)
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

// ---------- the polar lights ----------
// A layer of light over the sky and its stars: see The polar lights in the README of the folder above. What is
// modelled is where the light is: thin curtains that hang along arcs towards the pole. The shader
// (shaders/aurora.frag) follows each pixel's line of sight through them; this file works out what it needs.

const double _aurKr = 100.0; // look.aurora = 1: the green line in the brightest curtain, seen side on, in kilorayleigh
const double _krCd = 1.93e-4; // cd/m2 of one kilorayleigh at 557.7 nm
const double _aurFastest = 0.45; // turns a second: the quickest any wave of the lights is driven at a faster pace ...
const double _aurBreath = 0.12; // ... and the quickest their brightness swells
const double _aurPeak = 4.0; // the brightest point of a display, against the main curtain seen side on
const double _aurCut = 0.5 / 255; // what that point would add to the picture at most: below this the layer is left out ...
const double _aurLive = 2 / 255; // ... and below this it is a still picture, because no movement could be seen
const int _aurSheets = 4; // curtains: the main arc, one beyond it, one on this side of it, and the diffuse glow
const int _aurSlots = 11; // numbers a curtain is described by, in fours
const int _aurRows = 16; // heights at which the sky under the lights is sampled
const List<double> _aurFar = <double>[900.0, 99.0]; // km: how far off the main arc passes at look.auroraHeight 0 and at 1
const double _aurMost = 1.8; // the light never passes this (in display units before the tone curve): bright, not white
const double _aurDim = 0.6; // how much colour dim light loses at look.mesopic = 1
const double _earth = 6371.0; // km
const int _aurSeed = 20261220;
const List<double> _aurGreen = <double>[0.14, 1.0, 0.36]; // linear sRGB, before the grade
const List<double> _aurRed = <double>[1.0, 0.06, 0.22];
const List<double> _aurPink = <double>[1.0, 0.3, 0.62];
const List<double> _aurMeander = <double>[780.0, 210.0, 64.0]; // km: the wavelengths of a curtain's folds
const List<double> _aurPatch = <double>[1500.0, 520.0]; // km: ... of the stretches along it that are brighter or dimmer
const List<double> _aurRays = <double>[62.0, 27.0, 12.0, 5.5]; // km: ... of its rays
const List<double> _aurRayWeight = <double>[0.6, 0.5, 0.35, 0.22];
const List<double> _aurBunch = <double>[330.0, 104.0]; // km: ... of the bunching of the rays

List<Float64List>? _auroraFieldMade;

// What does not change: each curtain's own phases, directions and small departures from the wavelengths above.
List<Float64List> _auroraField() {
  final List<Float64List>? made = _auroraFieldMade;
  if (made != null) return made;
  int seed = _aurSeed;
  // xorshift on 32 bits: the same numbers as the JavaScript, on every platform
  double rnd() {
    seed ^= (seed << 13) & 0xFFFFFFFF;
    seed ^= seed >> 17;
    seed ^= (seed << 5) & 0xFFFFFFFF;
    return seed / 4294967296.0;
  }

  final List<Float64List> out = <Float64List>[];
  for (int j = 0; j < _aurSheets; j++) {
    final Float64List r = Float64List(40);
    for (int i = 0; i < 40; i++) {
      r[i] = rnd();
    }
    out.add(r);
  }
  _auroraFieldMade = out;
  return out;
}

// How far a wave has come, in turns, at `hz` turns a second. In a loop a wave that would make at least half a turn
// makes a whole number of them; a slower one goes a little way and comes back. Either way the loop closes, and time
// 0 is the same picture with and without a loop.
double _auroraTurn(double hz, double time, double loop, bool atLeastOne, double at) {
  if (!(loop > 0)) return hz * time;
  int n = (hz * loop + 0.5).floor();
  const double turn = 2 * math.pi;
  if (n < 1 && atLeastOne) n = 1;
  if (n >= 1) return n * time / loop;
  return hz * loop / turn * (math.sin(turn * (time / loop + at)) - math.sin(turn * at));
}

// Where a point of the frame looks: o = east, north, up (a direction of length 1). The frame's own camera, the one
// the shader puts every pixel through.
void _auroraSight(bool dome, List<double> frame, List<double> frame2, List<double> camR, List<double> camU, List<double> camF, double x, double y, List<double> o) {
  if (!dome) {
    final double p = (x - frame[0]) / frame[2], q = (frame[1] - y) / frame[2], k = 2 / (1 + p * p + q * q), a = k * p, b = k * q, c = k - 1;
    o[0] = a * camR[0] + b * camU[0] + c * camF[0];
    o[1] = a * camR[1] + b * camU[1] + c * camF[1];
    o[2] = a * camR[2] + b * camU[2] + c * camF[2];
  } else {
    final double px = (x - frame[0]) / frame[2], py = (y - frame[1]) / frame[2], rho = math.max(math.sqrt(px * px + py * py), 1e-6);
    final double el = 1.5707963 * math.pow(math.max(1 - rho / frame[3], 0.0), frame2[1]).toDouble(), ce = math.cos(el), ux = px / rho, uy = -py / rho;
    o[0] = ce * (camR[0] * ux + camR[1] * uy);
    o[1] = ce * (camR[0] * uy - camR[1] * ux);
    o[2] = math.sin(el);
  }
}

/// The polar lights of one frame, as shaders/aurora.frag takes them: see [SkyModel.aurora].
@immutable
class SkyAurora {
  const SkyAurora._({
    required this.width,
    required this.height,
    required this.frame,
    required this.frame2,
    required this.camR,
    required this.camU,
    required this.camF,
    required this.pole,
    required this.air,
    required this.tint,
    required this.colG,
    required this.colR,
    required this.colP,
    required this.dimc,
    required this.under,
    required this.sheets,
    required this.seen,
    required this.live,
  });

  /// The frame in device pixels: the size it was asked for times the pixel ratio. The shader works in these.
  final double width;
  final double height;
  final List<double> frame; // window: the centre of the stars' camera x, y, twice its scale, the horizon line; dome: centre, radius, where the rim starts
  final List<double> frame2; // elevation at the top of the frame (deg), curve, one 8-bit step of noise, seed
  final List<double> camR; // window: the camera's right, up and forward, each in (east, north, up); dome: where north is
  final List<double> camU;
  final List<double> camF;
  final List<double> pole; // the direction they stand in (east, north), how far the field leans, 0 window or 1 dome
  final List<double> air; // what the air takes per air mass (r, g, b), film grain
  final List<double> tint; // light, red and pink against the green, how much colour dim light loses
  final List<double> colG; // the green, the red and the pink, and the colour of dim light (linear, graded)
  final List<double> colR;
  final List<double> colP;
  final List<double> dimc;
  final Float32List under; // the sky under the lights, from the horizon up
  final Float32List sheets; // the curtains, 11 fours each

  /// The most they could add to the picture, of full scale.
  final double seen;

  /// Whether their movement could be seen: a frame that is not live looks the same a moment later.
  final bool live;

  /// Number of floats the shader takes: 13 vec4, then 16 and 44 more.
  static const int floatCount = 13 * 4 + _aurRows * 4 + _aurSheets * _aurSlots * 4;

  /// All uniforms as one flat list, in the order shaders/aurora.frag declares them.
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
    put(frame);
    put(frame2);
    put(camR);
    put(camU);
    put(camF);
    put(pole);
    put(air);
    put(tint);
    put(colG);
    put(colR);
    put(colP);
    put(dimc);
    out.setRange(o, o + under.length, under);
    o += under.length;
    out.setRange(o, o + sheets.length, sheets);
    return out;
  }
}

// ---------- the birds ----------
// A flock over the sky: see The birds in the README of the folder above. The flight is sky_flock.dart; this file
// asks for the flock a frame needs and turns it into what is drawn.

/// Numbers a bird in [SkyBirds.data].
const int kSkyBirdNumbers = 24;

/// The body's stroke narrows to this share of its half-width at the tail.
const double kSkyBirdTail = 0.35;
const double _birdTone = 0.05; // a bird's own light against the sky's behind it: a dark shape, not a black one
const double _birdGrey = 0.35; // how much of the sky's colour that dark shape loses
const List<double> _birdHaze = <double>[0.03, 0.16]; // how much of the sky's light the air puts in front of the nearest and of the farthest bird
const double _birdAlpha = 0.95;
const List<double> _birdDark = <double>[-1.6, 0.2]; // log10 of the sky's light behind a bird, cd/m2: below the first it cannot be seen, above the second it is whole
const double _birdCut = 0.004; // a bird fainter than this (one 8-bit step) is left out
const double _birdFine = 0.28; // no stroke is thinner than this, in device pixels (half-width): a thinner one would flicker
const int _birdHeld = 4000; // the flocks flown lately are kept: up to this many birds in all

// Whether a frame has room for birds at all: a frame with no width or no height (a widget that is folded away), or
// one whose size is not a number, shows none, and no flock is made for it.
bool _flockRoom(double width, double height) => width > 0 && height > 0 && width < double.infinity && height < double.infinity;

// Where the frame puts its birds. The camera stands where the viewer is: in a window it looks level, straight into
// the frame, and sees the horizon at the frame's horizon line; in the disc it looks straight up.
// unit: pixels per unit. a, b: the width and the height of the sky part of the frame (the disc: its width), in units.
class _FlockFrame {
  _FlockFrame(SkyView v, double w, double h) : dome = v.mode == SkyViewMode.dome {
    if (dome) {
      final double r = v.radius * math.min(w, h);
      unit = 2 * r;
      cx = v.cx * w;
      cy = v.cy * h;
      a = 1 - v.rim;
      b = 1 - v.rim;
      edge = r * (1 - v.rim);
    } else {
      unit = math.min(w, h);
      cx = w / 2;
      cy = v.horizon * h;
      a = w / unit;
      b = v.horizon * h / unit;
      edge = v.horizon * h;
    }
  }

  final bool dome;
  double unit = 1.0, cx = 0.0, cy = 0.0, a = 1.0, b = 1.0, edge = 0.0;
}

/// What a frame asks of its flock: the shape of its room, the settings and the length of the round. Two frames whose
/// asks have the same [key] show the same birds. From [SkyModel.flockAsk].
@immutable
class SkyFlockAsk {
  const SkyFlockAsk._(this.dome, this.a, this.b, this.n, this.near, this.act, this.seed, this.round, this.chaos, this.at, this.key);

  final bool dome;
  final double a; // the room: the width of the sky part of the frame, in the flock's units ...
  final double b; // ... and its height
  final int n;
  final double near;
  final double act;
  final int seed;
  final double round; // seconds of flight before it repeats
  final double chaos;
  final List<double?>? at; // its place: across and up from the middle of its room, and how far it roams
  final String key;

  /// Makes the flock and flies it up to the start of its round. This is the costly part: tenths of a second on a
  /// laptop for hundreds of birds, more on a phone. It is plain Dart with no ties to the UI, so it can run in
  /// another isolate: `final SkyFlock flock = await Isolate.run(ask.make);`, then [SkyModel.keepFlock].
  SkyFlock make() {
    final SkyFlock flock = SkyFlock.make(dome: dome, a: a, b: b, n: n, near: near, act: act, seed: seed, round: round, chaos: chaos, at: at);
    flock.at(0.0, flock.now);
    return flock;
  }
}

class _HeldFlock {
  _HeldFlock(this.key, this.flock);

  final String key;
  final SkyFlock flock;
}

final List<_HeldFlock> _flocks = <_HeldFlock>[]; // the flocks flown lately, the last used first

/// A clock for a widget that keeps its flock flying. A widget's own clock runs on for as long as it is shown, and a
/// flock that is new to it (another number of birds, another shape of frame) would have to be flown from the start
/// of its round up to that moment before its first picture. So each new flock starts at the start of its round, and
/// a flight does not run on while none of it is drawn.
class SkyFlockClock {
  String? _name;
  double _from = 0.0;
  double _last = 0.0;

  /// The time to give the flight, where [seconds] is the widget's own clock. With no flock asked for it gives the
  /// seconds back as they are.
  double at(SkyFlockAsk? ask, double seconds) {
    if (ask == null) {
      _name = null;
      return seconds;
    }
    if (ask.key != _name) {
      _name = ask.key;
      _from = seconds;
    } else if (seconds - _last > 1) {
      _from += seconds - _last - 1; // nothing drawn for a while: the flight goes on from where it was
    }
    _last = seconds;
    return seconds - _from;
  }
}

/// The birds of one frame, ready to draw: see [SkyModel.birds].
class SkyBirds {
  const SkyBirds._(this.count, this.data, this.dome, this.cx, this.cy, this.edge, this.width, this.height);

  final int count;

  /// [kSkyBirdNumbers] numbers a bird: seven points (x, y: left wing tip, left wrist, shoulders, right wrist, right
  /// wing tip, tail, head), six half-widths (the five wing points, the body), then r, g, b (display sRGB 0..1) and
  /// alpha. All lengths are in device pixels: the frame's size times the pixel ratio it was made for.
  final Float32List data;

  /// Nothing is drawn beyond the horizon: in a window below the line y = [edge], in the disc outside the circle of
  /// radius [edge] about ([cx], [cy]). Device pixels.
  final bool dome;
  final double cx;
  final double cy;
  final double edge;

  /// The frame in device pixels.
  final double width;
  final double height;
}

// How bird i holds its wings at time t: the angle of the inner part of a wing and of the outer, beating or held in a glide.
void _birdWings(SkyFlock s, int i, double t, List<double> out) {
  final double beat = s.beatRate[i] * t + s.beatAt[i];
  final double go = _smoothstep(-0.25, 0.25, math.sin(s.restRate[i * 2] * t + s.restAt[i * 2]) + 0.7 * math.sin(s.restRate[i * 2 + 1] * t + s.restAt[i * 2 + 1]) + s.beats);
  out[0] = _mix(0.16, 0.1 + 0.55 * math.sin(beat), go);
  out[1] = _mix(-0.1, 0.02 + 0.55 * math.sin(beat) + 0.5 * math.sin(beat - 1), go);
}

// A stroke's half-width in pixels: half of what shows of the wing there, never less than the wing is thick.
double _birdWide(double half, double thin, double k) => math.max(_birdFine, math.sqrt(half * half + thin * thin) * k);

// ---------- the birds as triangles ----------
// How a canvas draws them. The web works out, for every pixel, how much of it a bird's five strokes cover; a canvas
// draws triangles whose corners carry a colour, a whole flock in one call. tools/flutter-birds.cjs in the folder
// above explains the mesh, is this arithmetic line for line in JavaScript, and measures its picture against the
// web's.

/// Corners of one bird in the mesh [skyBirdMesh] makes: 13 sections of four for the wings and 6 for the body.
const int kSkyBirdCorners = 76;

/// Indices of one bird in that mesh: three a triangle, 102 triangles.
const int kSkyBirdIndices = 306;
const int _birdWingCorners = 52;
const int _birdWingIndices = 216;
const double _birdRound = math.pi / 4; // half way round an end the corners stand a little outside the circle: that makes up for the pieces cut off before and after them
const double _birdMitre = 0.7; // a joint sharper than this (the cosine of half its turn) is not drawn out to a point

int _birdByte(double v) => !(v > 0) ? 0 : (v >= 1 ? 255 : (v * 255 + 0.5).floor()); // what is not a number counts as 0, as in the JavaScript

// Four corners across a stroke: the inner pair `inner` to either side of (cx, cy) along (nx, ny), with the stroke's
// colour; the outer pair `outer` to either side of (ox, oy), with none of it.
void _birdSection(Float32List pos, Int32List col, int v, double cx, double cy, double ox, double oy, double nx, double ny, double inner, double outer, int rgb, int alpha) {
  final int p = v * 2;
  pos[p] = ox - nx * outer;
  pos[p + 1] = oy - ny * outer;
  pos[p + 2] = cx - nx * inner;
  pos[p + 3] = cy - ny * inner;
  pos[p + 4] = cx + nx * inner;
  pos[p + 5] = cy + ny * inner;
  pos[p + 6] = ox + nx * outer;
  pos[p + 7] = oy + ny * outer;
  col[v] = rgb;
  col[v + 1] = (alpha << 24) | rgb;
  col[v + 2] = (alpha << 24) | rgb;
  col[v + 3] = rgb;
}

// What the mesh is worked out in: kept from bird to bird.
final Float64List _meshDirX = Float64List(8), _meshDirY = Float64List(8);
final Float64List _meshX = Float64List(9), _meshY = Float64List(9), _meshR = Float64List(9);
final Float64List _meshIn = Float64List(9), _meshOut = Float64List(9), _meshAl = Float64List(9);

// One stroke through m points. At each point: how far to either side it is whole (inner), how far out it has faded
// to nothing (outer), and how strong it is where it is whole (al, 0..1).
// Writes (m + 4) * 4 corners from corner v, and (m + 3) * 18 indices from ix.
void _birdRibbon(Float64List xs, Float64List ys, Float64List inner, Float64List outer, Float64List al, int m, int rgb, Float32List pos, Int32List col, Uint16List idx, int v, int ix) {
  // which way each piece runs; a piece of no length runs as the one before it
  double dx0 = 1.0, dy0 = 0.0;
  for (int k = 0; k < m - 1; k++) {
    final double dx = xs[k + 1] - xs[k], dy = ys[k + 1] - ys[k], len = math.sqrt(dx * dx + dy * dy);
    if (len > 1e-6) {
      dx0 = dx / len;
      dy0 = dy / len;
    }
    _meshDirX[k] = dx0;
    _meshDirY[k] = dy0;
  }
  // the first end, rounded: its tip, then half way round
  double ri = inner[0], ro = outer[0], tx = -_meshDirX[0], ty = -_meshDirY[0], nx = -_meshDirY[0], ny = _meshDirX[0];
  int peak = _birdByte(al[0]);
  _birdSection(pos, col, v, xs[0] + tx * ri, ys[0] + ty * ri, xs[0] + tx * ro, ys[0] + ty * ro, nx, ny, 0.0, 0.0, rgb, peak);
  _birdSection(pos, col, v + 4, xs[0] + tx * ri * _birdRound, ys[0] + ty * ri * _birdRound, xs[0] + tx * ro * _birdRound, ys[0] + ty * ro * _birdRound, nx, ny, ri * _birdRound, ro * _birdRound, rgb, peak);
  for (int k = 0; k < m; k++) {
    // across the stroke here: square to it at an end, along the mitre of the two pieces at a joint
    final int before = k > 0 ? k - 1 : 0, after = k < m - 1 ? k : m - 2;
    double mx = -_meshDirY[before] - _meshDirY[after], my = _meshDirX[before] + _meshDirX[after], reach = 1.0;
    final double ml = math.sqrt(mx * mx + my * my);
    if (ml > 1e-6) {
      mx /= ml;
      my /= ml;
      reach = 1 / math.max(my * _meshDirX[after] - mx * _meshDirY[after], _birdMitre);
    } else {
      mx = -_meshDirY[after]; // folded back on itself
      my = _meshDirX[after];
    }
    _birdSection(pos, col, v + (k + 2) * 4, xs[k], ys[k], xs[k], ys[k], mx * reach, my * reach, inner[k], outer[k], rgb, _birdByte(al[k]));
  }
  // the last end
  ri = inner[m - 1];
  ro = outer[m - 1];
  tx = _meshDirX[m - 2];
  ty = _meshDirY[m - 2];
  nx = -_meshDirY[m - 2];
  ny = _meshDirX[m - 2];
  peak = _birdByte(al[m - 1]);
  _birdSection(pos, col, v + (m + 2) * 4, xs[m - 1] + tx * ri * _birdRound, ys[m - 1] + ty * ri * _birdRound, xs[m - 1] + tx * ro * _birdRound, ys[m - 1] + ty * ro * _birdRound, nx, ny, ri * _birdRound, ro * _birdRound, rgb, peak);
  _birdSection(pos, col, v + (m + 3) * 4, xs[m - 1] + tx * ri, ys[m - 1] + ty * ri, xs[m - 1] + tx * ro, ys[m - 1] + ty * ro, nx, ny, 0.0, 0.0, rgb, peak);
  // two triangles for each of the three bands between one section and the next
  int w = ix;
  for (int s = 0; s < m + 3; s++) {
    final int a = v + s * 4, b = a + 4;
    for (int j = 0; j < 3; j++) {
      idx[w++] = a + j;
      idx[w++] = a + j + 1;
      idx[w++] = b + j;
      idx[w++] = a + j + 1;
      idx[w++] = b + j + 1;
      idx[w++] = b + j;
    }
  }
}

// How much of the pixel at (x, y) the body's stroke covers: from the tail (tx, ty), half-width rt, to the head
// (hx, hy), half-width rh. The web's arithmetic for a stroke.
double _birdStrokeCover(double x, double y, double tx, double ty, double hx, double hy, double rt, double rh) {
  final double bx = hx - tx, by = hy - ty, px = x - tx, py = y - ty;
  double h = (px * bx + py * by) / math.max(bx * bx + by * by, 1e-6);
  h = h < 0 ? 0.0 : (h > 1 ? 1.0 : h);
  final double ex = px - bx * h, ey = py - by * h, dist = math.sqrt(ex * ex + ey * ey), r = rt + (rh - rt) * h;
  final double c = math.min(r, dist + 0.5) - math.max(-r, dist - 0.5);
  return c < 0 ? 0.0 : (c > 1 ? 1.0 : c);
}

/// [count] birds of [birds] ([kSkyBirdNumbers] numbers each, as [SkyBirds.data] holds them), from bird [from], as
/// triangles for Canvas.drawVertices.
///
/// [positions] takes x, y for each corner ([kSkyBirdCorners] a bird); [colors] its colour (alpha, red, green, blue,
/// a byte each, not premultiplied); [indices] three corners a triangle ([kSkyBirdIndices] a bird), counted from the
/// first corner of this call, so one call holds no more than 862 birds.
///
/// A stroke is a ribbon with four corners across it: the two inner ones are as strong as the stroke and the two
/// outer ones have none of it, and they stand where the web's arithmetic has the stroke whole and where it has it
/// gone. So an edge fades over a pixel, and a stroke thinner than a pixel is faint. The wings are one ribbon, the
/// body another; where the body covers part of a pixel already, the wings add only what brings the two to the
/// larger of them, which is what the web takes.
void skyBirdMesh(Float32List birds, int from, int count, Float32List positions, Int32List colors, Uint16List indices) {
  final Float32List d = birds;
  final Float64List xs = _meshX, ys = _meshY, rs = _meshR, inner = _meshIn, outer = _meshOut, al = _meshAl;
  for (int i = 0; i < count; i++) {
    final int o = (from + i) * kSkyBirdNumbers, v = i * kSkyBirdCorners, ix = i * kSkyBirdIndices;
    final double alpha = d[o + 23];
    final int rgb = (_birdByte(d[o + 20]) << 16) | (_birdByte(d[o + 21]) << 8) | _birdByte(d[o + 22]);
    final double tx = d[o + 10], ty = d[o + 11], hx = d[o + 12], hy = d[o + 13], rh = d[o + 19], rt = rh * kSkyBirdTail;
    // the body's line, and how wide the body is where the wings leave it
    double bx = hx - tx, by = hy - ty;
    final double bl = math.sqrt(bx * bx + by * by);
    if (bl > 1e-6) {
      bx /= bl;
      by /= bl;
    } else {
      bx = 1.0;
      by = 0.0;
    }
    final double sx = d[o + 4], sy = d[o + 5];
    double hs = bl > 1e-6 ? ((sx - tx) * bx + (sy - ty) * by) / bl : 0.0;
    hs = hs < 0 ? 0.0 : (hs > 1 ? 1.0 : hs);
    final double rb = rt + (rh - rt) * hs, cb = rb < 0.5 ? 2 * rb : 1.0;
    // Nine places along the wings: tip, wrist, where the body's cover starts, where it has grown to the wing's own
    // (or to all it has), the shoulders, and the same four on the other side.
    for (int side = 0; side < 2; side++) {
      final int tip = side == 0 ? 0 : 4, wrist = side == 0 ? 1 : 3, a = side == 0 ? 0 : 8, b = side == 0 ? 1 : 7, c1 = side == 0 ? 2 : 6, c2 = side == 0 ? 3 : 5;
      final double wx = d[o + wrist * 2], wy = d[o + wrist * 2 + 1], rw = d[o + 14 + wrist], r2 = d[o + 16];
      xs[a] = d[o + tip * 2];
      ys[a] = d[o + tip * 2 + 1];
      rs[a] = d[o + 14 + tip];
      xs[b] = wx;
      ys[b] = wy;
      rs[b] = rw;
      double ex = wx - sx, ey = wy - sy;
      final double len = math.sqrt(ex * ex + ey * ey);
      if (len > 1e-6) {
        ex /= len;
        ey /= len;
      }
      final double across = (ex * by - ey * bx).abs(); // how fast the wing leaves the body's line
      final double cw = r2 < 0.5 ? 2 * r2 : 1.0, d1 = rb + 0.5, d2 = d1 - math.min(cw, cb);
      final double s1 = across * len > d1 ? d1 / across : len, s2 = across * len > d2 ? d2 / across : len;
      xs[c1] = sx + ex * s1;
      ys[c1] = sy + ey * s1;
      rs[c1] = r2 + (rw - r2) * (len > 1e-6 ? s1 / len : 0.0);
      xs[c2] = sx + ex * s2;
      ys[c2] = sy + ey * s2;
      rs[c2] = r2 + (rw - r2) * (len > 1e-6 ? s2 / len : 0.0);
    }
    xs[4] = sx;
    ys[4] = sy;
    rs[4] = d[o + 16];
    for (int k = 0; k < 9; k++) {
      final double r = rs[k];
      inner[k] = (r - 0.5).abs();
      outer[k] = r + 0.5;
      al[k] = alpha * (r < 0.5 ? 2 * r : 1.0);
    }
    _birdRibbon(xs, ys, inner, outer, al, 9, rgb, positions, colors, indices, v, ix);
    // Where the body covers part of a pixel already, a wing adds only what brings the two to the larger of them.
    // So each corner where the wing is whole is as strong as that takes, by what the body covers there; and the
    // corner beyond it, where the wing has faded out, moves in to where the wing by itself is as faint as the body.
    for (int c = 0; c < 13; c++) {
      final int q = v + c * 4;
      final double own = al[c < 2 ? 0 : (c > 10 ? 8 : c - 2)];
      if (own <= 0) continue;
      for (int side = 0; side < 2; side++) {
        final int vi = side == 0 ? q + 1 : q + 2, vo = side == 0 ? q : q + 3;
        final double ix0 = positions[vi * 2], iy0 = positions[vi * 2 + 1], ox0 = positions[vo * 2], oy0 = positions[vo * 2 + 1];
        final double b0 = alpha * _birdStrokeCover(ix0, iy0, tx, ty, hx, hy, rt, rh), b1 = alpha * _birdStrokeCover(ox0, oy0, tx, ty, hx, hy, rt, rh);
        if (b0 <= 0 && b1 <= 0) continue;
        if (b0 >= own) {
          colors[vi] = rgb;
          continue;
        }
        colors[vi] = (_birdByte((own - b0) / (1 - b0)) << 24) | rgb;
        if (b1 > 0) {
          final double t0 = (own - b0) / (own + b1 - b0);
          positions[vo * 2] = ix0 + (ox0 - ix0) * t0;
          positions[vo * 2 + 1] = iy0 + (oy0 - iy0) * t0;
        }
      }
    }
    // the body: tail to head, narrower at the tail
    for (int k = 0; k < 2; k++) {
      final double r = k == 0 ? rt : rh;
      xs[k] = k == 0 ? tx : hx;
      ys[k] = k == 0 ? ty : hy;
      inner[k] = (r - 0.5).abs();
      outer[k] = r + 0.5;
      al[k] = alpha * (r < 0.5 ? 2 * r : 1.0);
    }
    _birdRibbon(xs, ys, inner, outer, al, 2, rgb, positions, colors, indices, v + _birdWingCorners, ix + _birdWingIndices);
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
      view2: <double>[dome ? 1.0 : 0.0, view.curve, math.max(1e-4, view.groundSoft), dome ? 0.0 : _clamp(view.lift, 0.0, 1.0)],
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

  /// The colour at elevation [e] (degrees) and angle cosine [cphi], after the tone curve: linear, into out[0..2].
  void _colourAt(SkyUniforms u, double e, double cphi, List<double> out) {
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
      out[c] = 1 - math.exp(-v); // tone curve
    }
  }

  // OKLab, for the band under the horizon (lift)
  static void _toLab(List<double> c, List<double> o) {
    final double l = _cbrt(math.max(0.0, 0.4122214708 * c[0] + 0.5363325363 * c[1] + 0.0514459929 * c[2]));
    final double m = _cbrt(math.max(0.0, 0.2119034982 * c[0] + 0.6806995451 * c[1] + 0.1073969566 * c[2]));
    final double s = _cbrt(math.max(0.0, 0.0883024619 * c[0] + 0.2817188376 * c[1] + 0.6299787005 * c[2]));
    o[0] = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
    o[1] = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
    o[2] = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  }

  static double _cbrt(double v) => v <= 0 ? 0.0 : math.pow(v, 1 / 3).toDouble();

  static void _fromLab(List<double> o, List<double> c) {
    double l = o[0] + 0.3963377774 * o[1] + 0.2158037573 * o[2];
    double m = o[0] - 0.1055613458 * o[1] - 0.0638541728 * o[2];
    double s = o[0] - 0.0894841775 * o[1] - 1.2914855480 * o[2];
    l = l * l * l;
    m = m * m * m;
    s = s * s * s;
    c[0] = _clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, 0.0, 1.0);
    c[1] = _clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, 0.0, 1.0);
    c[2] = _clamp(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s, 0.0, 1.0);
  }

  // lift (window only, view2[3]): in the band from groundSoft above the horizon to groundSoft below it, the colour
  // keeps at least the lightness and the chroma of a straight path in OKLab from the band's top row to its bottom
  // row, so the haze near the horizon does not turn it grey on its way to the ground. Its hue and chroma are the
  // two colours' a, b weighted by their chroma: they change smoothly, with no edge where one becomes the stronger
  // and no sweep through other hues where the two disagree. out: linear.
  void _lift(SkyUniforms u, double uy, double cphi, List<double> out) {
    final double top = u.view[3] - u.view2[2], s = (uy - top) / (2 * u.view2[2]);
    if (s <= 0 || s >= 1) return;
    final double et = top > 0 ? u.view[2] * math.pow(u.view2[2] / u.view[3], u.view2[1]).toDouble() : u.view[2];
    final List<double> a = <double>[0.0, 0.0, 0.0], t = <double>[0.0, 0.0, 0.0], b = <double>[0.0, 0.0, 0.0];
    final List<double> p = <double>[0.0, 0.0, 0.0], q = <double>[0.0, 0.0, 0.0];
    _toLab(out, a);
    _colourAt(u, et, cphi, t);
    _toLab(t, p);
    _colourAt(u, 0.0, cphi, b);
    for (int c = 0; c < 3; c++) {
      b[c] = _mix(b[c], u.ground[c], u.ground[3]);
    }
    _toLab(b, q);
    for (int c = 0; c < 3; c++) {
      p[c] = _mix(p[c], q[c], s);
    }
    final double ca = math.sqrt(a[1] * a[1] + a[2] * a[2]), cb = math.sqrt(p[1] * p[1] + p[2] * p[2]);
    final double cs = ca + cb, k = u.view2[3];
    final double m1 = cs > 1e-9 ? (a[1] * ca + p[1] * cb) / cs : 0.0, m2 = cs > 1e-9 ? (a[2] * ca + p[2] * cb) / cs : 0.0;
    q[0] = _mix(a[0], math.max(a[0], p[0]), k);
    q[1] = _mix(a[1], m1, k);
    q[2] = _mix(a[2], m2, k);
    _fromLab(q, out);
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
    _colourAt(u, e, cphi, out);
    final double gm = _smoothstep(0.0, u.view2[2], below) * u.ground[3];
    for (int c = 0; c < 3; c++) {
      out[c] = _mix(out[c], u.ground[c], gm); // beyond the horizon
    }
    if (u.view2[3] > 0 && u.view2[0] < 0.5) _lift(u, uy, cphi, out);
    for (int c = 0; c < 3; c++) {
      out[c] = _clamp(_toDisplay(out[c]), 0.0, 1.0);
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

  // ---------- the polar lights ----------

  List<double>? _aurAir;

  // How much the air takes per air mass beyond the one overhead, by colour: from the table, as for the stars.
  List<double> _auroraAir() {
    final List<double>? made = _aurAir;
    if (made != null) return made;
    final Float32List x = _extinction();
    const int i = 5;
    final double m = _airmass(_elevOf(i)) - 1;
    final List<double> out = <double>[-math.log(x[i * 3]) / m, -math.log(x[i * 3 + 1]) / m, -math.log(x[i * 3 + 2]) / m];
    _aurAir = out;
    return out;
  }

  /// The polar lights for a frame: what shaders/aurora.frag needs to draw them over the sky and its stars, with an
  /// ordinary Paint. null when nothing would show: with [SkyLook.aurora] at 0, by day, through most of twilight.
  ///
  /// [u], [moment] and [view] are the frame's own. [sun] must come from [sunPosition] or [sunAt]: the latitude in it
  /// says which pole they stand towards.
  /// [time]: seconds, what they move on (0 for a still). [timeLoop]: seconds after which [time] starts again, so
  /// that the movement closes without a seam.
  /// [pixelRatio]: device pixels per unit of [u]'s width and height. The lights are worked out and drawn in device
  /// pixels (their finest detail is a matter of pixels): pass MediaQuery's devicePixelRatio when the frame is in
  /// logical pixels, and draw them on a canvas scaled by one over it, as `SkyAuroraPainter` does.
  SkyAurora? aurora(SkyUniforms u, SkyMoment moment, SkyView view, SunPosition sun, {double time = 0.0, double timeLoop = 0.0, double pixelRatio = 1.0}) {
    final SkyLook look = moment.look;
    final double? latitude = sun.latitude;
    if (!(look.aurora > 0) || latitude == null) return null;
    final double strength = _clamp(look.aurora, 0.0, 1.0), act = _clamp(look.auroraActivity, 0.0, 1.0);
    final double hgt = _clamp(look.auroraHeight, 0.0, 1.0), fringe = _clamp(look.auroraFringe, 0.0, 1.0);
    // brightness: so many cd/m2, exposed as the night sky is; in twilight the same light is worth less
    final double night = moment.nightCd / SkyLook.measured.nightKey;
    final double gain = strength * strength * _aurKr * _krCd / night * math.pow(night / moment.cdPerUnit, _starEase).toDouble();
    if (gain < 1e-8) return null;
    final double w = u.width * pixelRatio, h = u.height * pixelRatio;
    final _StarFrame g = _StarFrame(view, w, h);
    final List<Float64List> field = _auroraField();
    const double tau = 2 * math.pi;
    final bool dome = g.dome;
    // Their pace on the clock. A quicker pace is a time-lapse: the slow, large shapes gain all of it; what is quick
    // already gains little, because nothing is driven past about half a turn a second, where movement turns into
    // flicker. At pace 1 every rate is its own.
    final double pace = _clamp(look.auroraPace, 0.0, 200.0);
    double rate(double hz, double most) => hz * pace / (1 + hz * math.max(0.0, pace - 1) / most);

    // the frame: the stars' own camera (a window) or the disc's map
    final List<double> frame, camR, camU, camF;
    if (dome) {
      frame = <double>[g.cx, g.cy, g.r, g.rh];
      camR = <double>[g.cn, g.sn, 0.0, 0.0];
      camU = <double>[0.0, 0.0, 0.0, 0.0];
      camF = <double>[0.0, 0.0, 0.0, 0.0];
    } else {
      final double bearing = view.compass ?? (sun.azimuth + view.heading);
      final double sb = math.sin(bearing * _deg), cb = math.cos(bearing * _deg), st = math.sin(g.top / 2 * _deg), ct = math.cos(g.top / 2 * _deg);
      frame = <double>[g.cx, g.cy, 2 * g.s, g.hy];
      camR = <double>[cb, -sb, 0.0, 0.0];
      camU = <double>[-sb * st, -cb * st, ct, 0.0];
      camF = <double>[sb * ct, cb * ct, st, 0.0];
    }
    final List<double> frame2 = <double>[dome ? 90.0 : g.top, g.curve, look.dither / 255, u.lookV[3]];
    // towards the pole, and how far the Earth's field leans from the vertical there (a dipole's, by the latitude)
    final double lean = math.min(0.5, 0.5 / math.tan(math.max(latitude.abs(), 25.0) * _deg));
    final List<double> pole = <double>[0.0, latitude < 0 ? -1.0 : 1.0, lean, dome ? 1.0 : 0.0];
    // how far off the main arc passes, km: from 900 (low over the horizon) to 99 (its border half way up, its rays at the zenith)
    double y0 = _aurFar[0] * math.pow(_aurFar[1] / _aurFar[0], hgt).toDouble();
    final Offset? place = look.auroraAt;
    if (place != null && place.dx.isFinite && place.dy.isFinite) {
      // Or they are given a place on the frame. Then the display is turned about the vertical until its middle,
      // where an arc comes nearest and stands highest, is seen in the direction that point of the frame looks in;
      // and the main arc is as far off as puts its lower edge at the height that point looks up at. The arc is kept
      // within the distances above, so a point higher than about half way up the sky gives the nearest one, and a
      // point at the horizon or under it the farthest.
      final List<double> v = <double>[0.0, 0.0, 0.0];
      _auroraSight(dome, frame, frame2, camR, camU, camF, _clamp(place.dx, 0.0, 1.0) * w, _clamp(place.dy, 0.0, 1.0) * h, v);
      final double run = math.sqrt(v[0] * v[0] + v[1] * v[1]);
      if (run > 1e-6) {
        pole[0] = v[0] / run;
        pole[1] = v[1] / run;
      }
      final double slope = 1 / (run / math.max(v[2], 0.02) + lean), low = _earth / (_earth + 105 - 5 * act);
      y0 = _clamp(_earth * (math.acos(low / math.sqrt(1 + slope * slope)) - math.atan(slope)), _aurFar[1], _aurFar[0]);
    }
    final List<double> airK = _auroraAir();
    final List<double> air = <double>[airK[0], airK[1], airK[2], look.grain];
    // light; red and pink against the green; colour lost when dim
    final List<double> tint = <double>[gain, fringe * (0.1 + 0.2 * act), fringe * 0.5 * _smoothstep(0.35, 1.0, act), _aurDim * _clamp(look.mesopic, 0.0, 1.0)];
    // the colours, through the look's grade
    List<double> graded(List<double> col) {
      final List<double> o = <double>[0.0, 0.0, 0.0, 0.0];
      for (int c = 0; c < 3; c++) {
        o[c] = math.max(0.0, u.grade[c][0] * col[0] + u.grade[c][1] * col[1] + u.grade[c][2] * col[2]);
      }
      return o;
    }

    final List<double> colG = graded(_aurGreen), colR = graded(_aurRed), colP = graded(_aurPink), dimc = graded(moment.dimTint);
    final double dy = _luma[0] * dimc[0] + _luma[1] * dimc[1] + _luma[2] * dimc[2];
    for (int c = 0; c < 3; c++) {
      dimc[c] /= dy;
    }
    // the sky under the lights, down the middle of the frame: what their light is added to
    final Float32List under = Float32List(_aurRows * 4);
    final List<double> px = <double>[0.0, 0.0, 0.0, 1.0];
    for (int k = 0; k < _aurRows; k++) {
      final double t = k / (_aurRows - 1);
      if (dome) {
        final double rho = g.r * g.rh * (1 - t);
        shade(u, _clamp(g.cx - u.sun[3] * rho, 0.5, w - 0.5) / pixelRatio, _clamp(g.cy + u.sun[2] * rho, 0.5, h - 0.5) / pixelRatio, px);
      } else {
        shade(u, w / 2 / pixelRatio, _clamp(g.hy * (1 - t), 0.5, h - 0.5) / pixelRatio, px);
      }
      for (int c = 0; c < 3; c++) {
        under[k * 4 + c] = _toLinear(px[c]);
      }
    }
    // Could any of it be seen? What the brightest point would add over the sky as it is now: by day and through most
    // of twilight that is nothing, and then there is no layer at all.
    double seen = 0.0;
    for (int k = 0; k < _aurRows; k++) {
      for (int c = 0; c < 3; c++) {
        final double u0 = under[k * 4 + c];
        final double peak = 1 - math.exp(-math.min(_aurMost, gain * _aurPeak) * (colG[c] + tint[1] * colR[c] + tint[2] * colP[c]));
        seen = math.max(seen, _toDisplay(u0 + (1 - u0) * peak) - _toDisplay(u0));
      }
    }
    if (seen < _aurCut) return null;
    // The curtains: how far off the arc passes (km), how thick the curtain is, how bright, the height of its
    // brightest part, how fast it fades below and above that, how strong its rays are, how much red it has.
    final double quick = 0.5 + act;
    final List<List<double>> defs = <List<double>>[
      <double>[y0, 2.0, 1.0, 105 - 5 * act, 2.6, 20 + 10 * act, 1.0, 1.0],
      <double>[y0 * 1.5 + 70, 2.0, 0.35 * _smoothstep(0.55, 0.95, act), 106.0, 3.0, 18 + 8 * act, 0.8, 0.9], // beyond: lower in the sky
      <double>[math.max(55.0, y0 * 0.62), 3.0, 0.55 * _smoothstep(0.25, 0.7, act), 108.0, 4.0, 26 + 12 * act, 1.25, 1.3], // on this side: higher
      <double>[y0 * 0.82, 55.0, 0.16, 112.0, 9.0, 36.0, 0.0, 1.2],
    ];
    final double shift = look.auroraShift / tau;
    // 0..2 pi, however long the clock has run
    double phase(double turns, double perKm) {
      final double p = turns + perKm * shift;
      return tau * (p - p.floorToDouble());
    }

    final Float32List s = Float32List(_aurSheets * _aurSlots * 4);
    const List<double> speeds = <double>[0.03, 0.12, 0.3], raySpeeds = <double>[0.25, 0.45, 0.8, 1.3];
    final List<double> amps = <double>[30 + 50 * act, 6 + 34 * act, 0.5 + 9 * act];
    for (int j = 0; j < _aurSheets; j++) {
      final List<double> d = defs[j];
      final double dY = d[0], dW = d[1], dBright = d[2], dAt = d[3], dBelow = d[4], dAbove = d[5], dRays = d[6], dRed = d[7];
      final Float64List r = field[j];
      final int o = j * _aurSlots * 4;
      final double fold = math.min(1.0, dY / 250), g2 = dRays * (0.12 + 0.75 * act);
      double sum = 0.0;
      final double breath = 1 + 0.12 * math.sin(phase(r[1] + _auroraTurn(rate(1 / (13 + 18 * r[0]), _aurBreath), time, timeLoop, true, 0.0), 0.0));
      // 0: where, how thick, how bright, the height of the brightest part
      // 1: how fast it fades below and above; how uneven it is along its length; how strong the rays are
      // 2: how much taller a bright ray is; how much lower it reaches, km; the red; how much redder a tall ray is
      final List<double> first = <double>[dY, dW, dBright * breath, dAt, dBelow, dAbove, 0.3 + 0.4 * act, g2, 0.3 * dRays * (0.4 + act), dRays * (0.6 + 1.6 * act), dRed, 0.35 * dRays * (0.3 + act)];
      for (int i = 0; i < 12; i++) {
        s[o + i] = first[i];
      }
      // 3..5: the folds: how far, how often (radians a km), where they are now
      for (int i = 0; i < 3; i++) {
        final double len = _aurMeander[i] * (0.8 + 0.45 * r[2 + i]), way = r[5 + i] < 0.5 ? -1.0 : 1.0;
        s[o + 12 + i] = dRays > 0 || i == 0 ? amps[i] * fold : 0.0;
        s[o + 16 + i] = tau / len;
        s[o + 20 + i] = phase(r[8 + i] + way * _auroraTurn(rate(speeds[i] * quick / len, _aurFastest), time, timeLoop, false, r[24 + i]), tau / len);
      }
      s[o + 19] = dW < 20 ? 1.0 : 0.0; // the pink border belongs to a thin curtain only
      // 6: the brighter and dimmer stretches: how often, where
      for (int i = 0; i < 2; i++) {
        final double lp = _aurPatch[i] * (0.8 + 0.45 * r[11 + i]);
        s[o + 24 + i] = tau / lp;
        s[o + 26 + i] = phase(r[13 + i] + (i == 1 ? -1.0 : 1.0) * _auroraTurn(rate(0.08 * quick / lp, _aurFastest), time, timeLoop, false, r[27 + i]), tau / lp);
      }
      // 7..9: the rays: how often, where, how strong each scale is
      final double rayWay = r[15] < 0.5 ? -1.0 : 1.0;
      for (int i = 0; i < 4; i++) {
        final double lr = _aurRays[i] * (0.85 + 0.3 * r[16 + i]);
        s[o + 28 + i] = tau / lr;
        s[o + 32 + i] = phase(r[20 + i] + (i == 1 ? -rayWay : rayWay) * _auroraTurn(rate(raySpeeds[i] * quick / lr, _aurFastest), time, timeLoop, i == 3, r[29 + i]), tau / lr);
        s[o + 36 + i] = _aurRayWeight[i];
        sum += _aurRayWeight[i] * _aurRayWeight[i];
      }
      s[o + 15] = math.exp(-g2 * g2 * sum / 4); // keeps a rayed curtain as bright on average as an even one
      // 10: where the rays bunch: how often, where
      for (int i = 0; i < 2; i++) {
        final double lb = _aurBunch[i] * (0.8 + 0.45 * r[33 + i]);
        s[o + 40 + i] = tau / lb;
        s[o + 42 + i] = phase(r[35 + i] + (i == 1 ? 1.0 : -1.0) * _auroraTurn(rate(0.1 * quick / lb, _aurFastest), time, timeLoop, false, r[37 + i]), tau / lb);
      }
    }
    return SkyAurora._(
      width: w,
      height: h,
      frame: frame,
      frame2: frame2,
      camR: camR,
      camU: camU,
      camF: camF,
      pole: pole,
      air: air,
      tint: tint,
      colG: colG,
      colR: colR,
      colP: colP,
      dimc: dimc,
      under: under,
      sheets: s,
      seen: seen,
      live: seen >= _aurLive && pace > 0,
    );
  }

  /// The polar lights of a scene in one call. See [aurora] for [pixelRatio].
  SkyAurora? auroraOf(SkyScene scene, double width, double height, {double pixelRatio = 1.0, double seed = 0.0}) {
    final SunPosition sun = sunPosition(hour: scene.hour, latitude: scene.latitude, dayOfYear: scene.dayOfYear);
    final SkyMoment moment = prepare(sun.elevation, scene.look);
    final SkyUniforms u = uniforms(moment, scene.view, width, height, sunAzimuth: sun.azimuth, seed: seed);
    return aurora(u, moment, scene.view, sun, time: scene.time, timeLoop: scene.timeLoop, pixelRatio: pixelRatio);
  }

  // ---------- the birds ----------

  /// What a frame asks of its flock; null when the look has no birds. [width] and [height]: the frame, in any unit
  /// (its shape is what matters). [timeLoop]: the length of the loop the scene's time belongs to, 0 for none; a
  /// loop shorter than four seconds is flown as if there were none.
  static SkyFlockAsk? flockAsk(SkyLook look, SkyView view, double width, double height, {double timeLoop = 0.0}) {
    if (!(look.birds >= 1) || !_flockRoom(width, height)) return null;
    final _FlockFrame g = _FlockFrame(view, width, height);
    final double loop = timeLoop >= kSkyBirdShort && timeLoop < double.infinity ? timeLoop : 0.0; // a loop without an end is no loop
    final int n = math.min(kSkyBirdMost, look.birds);
    final double near = _clamp(look.birdSize.isNaN || look.birdSize == 0 ? 1.0 : look.birdSize, 0.25, 4.0);
    final double act = _clamp(look.birdActivity.isNaN ? 0.0 : look.birdActivity, 0.0, 1.0);
    final double chaos = _clamp(look.birdChaos.isNaN ? 0.0 : look.birdChaos, 0.0, 1.0);
    final double round = loop > 0 ? loop / (loop / kSkyBirdRound).ceil() : kSkyBirdRound;
    final double a, b;
    if (g.dome) {
      a = (g.a * 100 + 1e-6).floor() / 100;
      b = a;
    } else {
      final bool wide = width > height;
      final double rung = skyFlockShape(width, height);
      a = wide ? rung : 1.0;
      b = (view.horizon * 100 + 1e-6).floor() / 100 * (wide ? 1.0 : rung); // the horizon line, to a hundredth of the height
    }
    // Its place, if it is given one: across and up from the middle of its room (the frame's middle and the horizon
    // line; the disc's middle), in the flock's units, to a thousandth; and how far it roams, to a hundredth.
    final double range = (_clamp(look.birdRange.isNaN ? 0.0 : look.birdRange, 0.0, 1.0) * 100 + 0.5).floor() / 100;
    final Offset? place = look.birdAt;
    List<double?>? at;
    if (place != null && place.dx.isFinite && place.dy.isFinite) {
      at = <double?>[
        ((_clamp(place.dx, 0.0, 1.0) * width - g.cx) / g.unit * 1000 + 0.5).floor() / 1000,
        ((g.cy - _clamp(place.dy, 0.0, 1.0) * height) / g.unit * 1000 + 0.5).floor() / 1000,
        range,
      ];
    } else if (range < 1) {
      at = <double?>[null, null, range];
    }
    final String key = '${g.dome ? 1 : 0} $a $b $n $near $act ${look.birdSeed} $round $chaos${at == null ? '' : ' at ${at[0]} ${at[1]} ${at[2]}'}';
    return SkyFlockAsk._(g.dome, a, b, n, near, act, look.birdSeed, round, chaos, at, key);
  }

  /// The flock that was made for this ask and is still kept; null if there is none.
  static SkyFlock? flockHeld(SkyFlockAsk ask) {
    for (int i = 0; i < _flocks.length; i++) {
      if (_flocks[i].key == ask.key) {
        final _HeldFlock held = _flocks.removeAt(i);
        _flocks.insert(0, held);
        return held.flock;
      }
    }
    return null;
  }

  /// Keeps a flock for its ask, for example one that was made in another isolate (see [SkyFlockAsk.make]). The
  /// flocks flown lately are kept, the last used first: no more than eight, and no more than 4,000 birds in all, but
  /// always the one just given.
  static void keepFlock(SkyFlockAsk ask, SkyFlock flock) {
    _flocks.removeWhere((_HeldFlock held) => held.key == ask.key);
    _flocks.insert(0, _HeldFlock(ask.key, flock));
    int count = 0;
    for (int i = 0; i < _flocks.length; i++) {
      count += _flocks[i].flock.n;
      if (i > 0 && (i >= 8 || count > _birdHeld)) {
        _flocks.length = i;
        break;
      }
    }
  }

  /// The flock of a frame: made once for each shape of room, set of settings and length of round, then kept.
  /// Making it is the costly part: see [SkyFlockAsk.make].
  static SkyFlock flockOf(SkyFlockAsk ask) {
    final SkyFlock? held = flockHeld(ask);
    if (held != null) return held;
    final SkyFlock made = ask.make();
    keepFlock(ask, made);
    return made;
  }

  /// The birds of a frame, ready to draw; null when there is nothing to draw (no birds in the look, or too dark for
  /// them: they go with the last light and are gone by the time the stars come out).
  ///
  /// [time]: seconds, the moment of the flight; a widget takes it from a [SkyFlockClock]. [timeLoop]: the length of
  /// the loop that moment belongs to, 0 for none.
  /// [pixelRatio]: device pixels per unit of [u]'s width and height. The birds are worked out in device pixels (how
  /// thin a stroke may be is a matter of pixels): draw them on a canvas scaled by one over it, as `SkyBirdsPainter`
  /// does.
  /// [make]: false gives null instead of making a flock that is not kept yet, for a caller that makes it elsewhere
  /// (see [SkyFlockAsk.make]) and must not be held up.
  SkyBirds? birds(SkyUniforms u, SkyMoment moment, SkyView view, {double time = 0.0, double timeLoop = 0.0, double pixelRatio = 1.0, bool make = true}) {
    final SkyFlockAsk? ask = flockAsk(moment.look, view, u.width, u.height, timeLoop: timeLoop);
    if (ask == null) return null;
    final SkyFlock? flock = make ? flockOf(ask) : flockHeld(ask);
    if (flock == null) return null;
    return birdsFrom(flock, u, moment, view, time: time, pixelRatio: pixelRatio);
  }

  /// The same for a flock that is at hand.
  SkyBirds? birdsFrom(SkyFlock s, SkyUniforms u, SkyMoment moment, SkyView view, {double time = 0.0, double pixelRatio = 1.0}) {
    final double w = u.width * pixelRatio, h = u.height * pixelRatio;
    if (!_flockRoom(w, h)) return null;
    final _FlockFrame g = _FlockFrame(view, w, h);
    final int n = s.n;
    final Float64List p = s.now;
    final double unit = g.unit, far = s.far;
    final bool dome = g.dome;
    // The moment within the round, taken off exactly: so a moment whole rounds later is the same moment to the last
    // bit, in the flight and in the wing beats.
    double t = time;
    t -= s.round * (t / s.round).floorToDouble();
    if (!(t >= 0 && t < s.round)) t = 0.0;
    s.at(t, p);
    final Float32List out = Float32List(n * kSkyBirdNumbers);
    final List<double> px = <double>[0.0, 0.0, 0.0, 1.0], wingA = <double>[0.0, 0.0], wingB = <double>[0.0, 0.0];
    final Float64List pt = Float64List(14);
    int m = 0;
    for (int i = 0; i < n; i++) {
      final int o = i * 7;
      final double x = p[o], y = p[o + 1], z = p[o + 2], depth = dome ? z : y;
      if (depth < 0.1) continue;
      // its size and its wings: while a round closes, on the way to its partner's
      _birdWings(s, i, t, wingA);
      double size = s.size[i], t1 = wingA[0], t2 = wingA[1];
      if (s.ease > 0) {
        final int j = s.pair[i];
        _birdWings(s, j, t, wingB);
        size += (s.size[j] - size) * s.ease;
        t1 += (wingB[0] - t1) * s.ease;
        t2 += (wingB[1] - t2) * s.ease;
      }
      final double k = far / depth * unit, cx = g.cx + x * k, cy = g.cy - (dome ? y : z) * k, wing = s.span * s.drawn * size, reachPx = 0.6 * wing * k + 2;
      if (cx < -reachPx || cx > w + reachPx || cy < -reachPx || cy > h + reachPx) continue;
      // the sky's light behind it: with little of it the bird cannot be told from the sky
      shade(u, _clamp(cx, 0.5, w - 0.5) / pixelRatio, _clamp(cy, 0.5, h - 0.5) / pixelRatio, px);
      final double lr = _toLinear(px[0]), lg = _toLinear(px[1]), lb = _toLinear(px[2]), yl = _luma[0] * lr + _luma[1] * lg + _luma[2] * lb;
      final double cd = -math.log(1 - math.min(yl, 0.999)) * moment.cdPerUnit;
      final double alpha = _birdAlpha * px[3] * _smoothstep(_birdDark[0], _birdDark[1], math.log(math.max(cd, 1e-9)) * 0.4342945);
      if (alpha < _birdCut) continue;
      // which way it faces: forward, to its right, up, with the bank of its turn
      final double vx = p[o + 3], vy = p[o + 4], vz = p[o + 5];
      double vl = math.sqrt(vx * vx + vy * vy + vz * vz);
      if (!(vl > 0)) vl = 1.0;
      final double fx = vx / vl, fy = vy / vl, fz = vz / vl;
      final double fh = math.sqrt(fx * fx + fy * fy), rx = fh > 1e-6 ? fy / fh : 1.0, ry = fh > 1e-6 ? -fx / fh : 0.0;
      final double ux = ry * fz, uy = -rx * fz, uz = rx * fy - ry * fx, cb = math.cos(p[o + 6]), sb = math.sin(p[o + 6]);
      final double bankRx = rx * cb - ux * sb, bankRy = ry * cb - uy * sb, bankRz = -uz * sb;
      final double bankUx = ux * cb + rx * sb, bankUy = uy * cb + ry * sb, bankUz = uz * cb;
      final double c1 = math.cos(t1), s1 = math.sin(t1), c2 = math.cos(t2), s2 = math.sin(t2);
      // Seven points in the flock's space, each put through the camera by itself. Lengths are shares of the
      // wingspan: the wings leave the body ahead of its middle, reach a little forward to the wrist and sweep back
      // from there; the body is a third as long as the wings are wide, the tail the longer end of it.
      final double dist = math.sqrt(x * x + y * y + z * z), lx = x / dist, ly = y / dist, lz = z / dist; // the line of sight
      final double sx0 = x + 0.02 * wing * fx, sy0 = y + 0.02 * wing * fy, sz0 = z + 0.02 * wing * fz;
      for (int j = 0; j < 7; j++) {
        double qx, qy, qz;
        final double side = j < 2 ? -1.0 : 1.0;
        if (j == 2) {
          qx = sx0;
          qy = sy0;
          qz = sz0;
        } else if (j == 5) {
          qx = x - 0.2 * wing * fx;
          qy = y - 0.2 * wing * fy;
          qz = z - 0.2 * wing * fz;
        } else if (j == 6) {
          qx = x + 0.13 * wing * fx;
          qy = y + 0.13 * wing * fy;
          qz = z + 0.13 * wing * fz;
        } else {
          final double in1 = 0.23 * wing, a1 = side * c1 * in1, b1 = s1 * in1, f1 = 0.05 * wing;
          qx = sx0 + a1 * bankRx + b1 * bankUx + f1 * fx;
          qy = sy0 + a1 * bankRy + b1 * bankUy + f1 * fy;
          qz = sz0 + a1 * bankRz + b1 * bankUz + f1 * fz;
          if (j == 0 || j == 4) {
            final double in2 = 0.27 * wing, a2 = side * c2 * in2, b2 = s2 * in2, f2 = -0.15 * wing;
            qx += a2 * bankRx + b2 * bankUx + f2 * fx;
            qy += a2 * bankRy + b2 * bankUy + f2 * fy;
            qz += a2 * bankRz + b2 * bankUz + f2 * fz;
          }
        }
        final double kq = far / (dome ? qz : qy) * unit;
        pt[j * 2] = g.cx + qx * kq;
        pt[j * 2 + 1] = g.cy - (dome ? qy : qz) * kq;
      }
      // how wide each part of a wing is from here: its chord, as far as its face is turned to the viewer
      final double upR = bankRx * lx + bankRy * ly + bankRz * lz, upU = bankUx * lx + bankUy * ly + bankUz * lz;
      final double inL = (s1 * upR + c1 * upU).abs(), inR = (-s1 * upR + c1 * upU).abs(), outL = (s2 * upR + c2 * upU).abs(), outR = (-s2 * upR + c2 * upU).abs();
      final double thin = 0.014 * wing;
      final int e = m * kSkyBirdNumbers;
      for (int j = 0; j < 14; j++) {
        out[e + j] = pt[j];
      }
      out[e + 14] = _birdWide(0.024 * wing * outL, thin, k);
      out[e + 15] = _birdWide(0.08 * wing * (inL + outL) / 2, thin, k);
      out[e + 16] = _birdWide(0.1 * wing * (inL + inR) / 2, thin, k);
      out[e + 17] = _birdWide(0.08 * wing * (inR + outR) / 2, thin, k);
      out[e + 18] = _birdWide(0.024 * wing * outR, thin, k);
      out[e + 19] = math.max(_birdFine * 1.4, 0.055 * wing * k);
      // its tone: the sky's own light behind it, much darker and greyer, with the air's light over it by distance
      final double haze = _clamp(_mix(_birdHaze[0], _birdHaze[1], (depth - (far - s.deep)) / (2 * s.deep)), 0.0, 0.8);
      out[e + 20] = _toDisplay(_mix(_birdTone * _mix(lr, yl, _birdGrey), lr, haze));
      out[e + 21] = _toDisplay(_mix(_birdTone * _mix(lg, yl, _birdGrey), lg, haze));
      out[e + 22] = _toDisplay(_mix(_birdTone * _mix(lb, yl, _birdGrey), lb, haze));
      out[e + 23] = alpha;
      m++;
    }
    if (m == 0) return null;
    return SkyBirds._(m, Float32List.sublistView(out, 0, m * kSkyBirdNumbers), dome, g.cx, g.cy, g.edge, w, h);
  }

  /// The birds of a scene in one call. See [birds] for [pixelRatio].
  SkyBirds? birdsOf(SkyScene scene, double width, double height, {double pixelRatio = 1.0}) {
    final SunPosition sun = sunPosition(hour: scene.hour, latitude: scene.latitude, dayOfYear: scene.dayOfYear);
    final SkyMoment moment = prepare(sun.elevation, scene.look);
    final SkyUniforms u = uniforms(moment, scene.view, width, height, sunAzimuth: sun.azimuth);
    return birds(u, moment, scene.view, time: scene.time, timeLoop: scene.timeLoop, pixelRatio: pixelRatio);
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
