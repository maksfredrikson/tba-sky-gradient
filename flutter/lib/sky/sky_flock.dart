// TBA Sky: how the flock of birds flies.
//
// A port of the flight in src/sky-core.js (og/sky-gradient): the BIRD_* constants it uses, birdRandom, birdSin,
// birdCos, flockPath, flockSeen, flockMake, flockStep, flockSeek, flockPairs, flockAt and flockShape. Keep the two in
// step. The functions below keep the JavaScript's names (flockStep is _flockStep, S.wide is s.wide) and its order of
// operations, line for line: the flight is the same numbers in both, bit for bit, as long as nothing here is tidied
// up. Do not reorder a sum, do not write a * c / b for a / b * c, and do not use dart:math's sine or cosine where
// skyBirdSin and skyBirdCos stand: a flock magnifies the smallest difference.
//
// Not here (they belong to the model and the drawing): flockFrame, flockAsk, flockOf, flockClock, birds.
//
// Where Dart and JavaScript differ, and what is done about it:
//   - whole numbers: Math.round takes a half up, Dart's round() takes it away from zero: _round() below;
//   - the 32-bit arithmetic of the random source (|0, <<, >>>, Math.imul): kept as unsigned 32-bit values and masked
//     after every shift, so it is the same on a phone and in a browser: _BirdRandom, _imul;
//   - Dart's % is never negative; the one place a negative step is wrapped is written so that both give the same;
//   - sorting: the two orders used (flockPairs) never call two different birds equal, so any sort gives one result;
//   - one name for two things in the JavaScript: S.start (a number, later a list) is startBack and cellStart, and
//     flockMake's `at` (a place, later a time) is given and cutAt. `late`, `on` and `part` are words of Dart's own:
//     they are later, onTrack and partHold. A reader's step is `null` there before its first step: here `ready`.

import 'dart:math' as math;
import 'dart:typed_data';

/// BIRD_MOST: more birds than this are not flown.
const int kSkyBirdMost = 2000;

/// BIRD_ROUND: seconds, the length of the flock's round when the scene has no loop.
const double kSkyBirdRound = 240.0;

/// BIRD_SHORT: seconds, a loop shorter than this is not flown as a loop.
const double kSkyBirdShort = 4.0;

/// BIRD_FAR: the camera, how far the middle of the flock's range is, in units.
const double kSkyBirdFar = 1.5;

const double _birdDeep = 0.42; // BIRD_DEEP: ... and how far that range reaches to either side of the middle, towards and away
const double _birdSpan = 0.016; // BIRD_SPAN: a wingspan at birdSize 1, in the flock's unit (the frame's shorter side), at the middle distance
const List<double> _birdEase = <double>[6.0, 12.0]; // BIRD_EASE: seconds at the end of a round over which the flock is eased into the one that began it
const List<double> _birdLead = <double>[8.0, 6.0, 15.0]; // BIRD_LEAD: how long the flock flies before the lead-in to a round begins, to settle
const double _birdHz = 15.0; // BIRD_HZ: steps a second (about: a round is a whole number of steps)
const int _birdKeep = 150; // BIRD_KEEP: steps between the states that are kept to start again from
const double _birdRoom = 2.4; // BIRD_ROOM: the room a bird keeps from the birds next to it, in wingspans, about
const double _birdWide = 3.75; // BIRD_WIDE: a flock wider than this to either side of its middle, in wingspans, is a far one
const double _birdTurn = 1.7; // BIRD_TURN: the turns the flock is led through are laid out for this radius, in half-widths of its stream
const double _birdEight = 0.5; // BIRD_EIGHT: a figure of eight is this much as wide as it is long
const List<double> _birdPace = <double>[1.65, 1.5]; // BIRD_PACE: how much slower, or faster, a round may be flown to come out on whole eights
const int _birdCells = 65536; // BIRD_CELLS: the cells the birds are sorted into to find the ones near each: no more than this
const List<int> _birdRoundCells = <int>[0, 0, 0, 1, 0, 0, -1, 1, 0, 0, 1, 0, 1, 1, 0, -1, -1, 1, 0, -1, 1, 1, -1, 1, -1, 0, 1, 0, 0, 1, 1, 0, 1, -1, 1, 1, 0, 1, 1, 1, 1, 1]; // BIRD_ROUND_CELLS: a cell and half of the cells round it: every pair of cells once
const List<double> _birdShapes = <double>[1.0265, 1.075]; // BIRD_SHAPES: the shapes of room a flock is given, longer side over shorter
const List<double> _birdPlace = <double>[3.0, 2.0]; // BIRD_PLACE: a flock that is given a place keeps a room of at least so many of its own half-widths to either side, and above and below
const int _birdSeed = 20261221; // BIRD_SEED
const double _tau = 2 * math.pi;

typedef _Order = int Function(int p, int q);

double _clamp(double x, double a, double b) {
  return x < a ? a : (x > b ? b : x);
}

double _mix(double a, double b, double t) {
  return a + (b - a) * t;
}

/// Math.round as JavaScript has it: the nearest whole number, and a half goes up (Dart's round() takes it away from
/// zero). Worked out without adding a half first, which would round a second time.
double _round(double x) {
  if (x < 0 && x >= -0.5) return -0.0;
  final double f = x.floorToDouble();
  return x - f >= 0.5 ? f + 1.0 : f;
}

int _roundInt(double x) {
  return _round(x).toInt();
}

/// Math.imul: the low 32 bits of a * b, here as an unsigned value. In halves of 16 bits, so that nothing passes
/// 2^53 and it is the same where Dart's whole numbers are 64 bits wide and where they are JavaScript's.
int _imul(int a, int b) {
  final int al = a & 0xFFFF, ah = (a >> 16) & 0xFFFF, bl = b & 0xFFFF, bh = (b >> 16) & 0xFFFF;
  return (al * bl + (((ah * bl + al * bh) & 0xFFFF) << 16)) & 0xFFFFFFFF;
}

/// birdRandom: the flock's source of chance, xorshift on 32 bits. JavaScript keeps the state as a signed 32-bit
/// number; here it is the same bits unsigned. `s` is what JavaScript's next.state() reads and sets.
class _BirdRandom {
  _BirdRandom(int seed) : s = (seed & 0xFFFFFFFF) == 0 ? 1 : (seed & 0xFFFFFFFF);

  int s;

  double next() {
    s ^= (s << 13) & 0xFFFFFFFF;
    s ^= s >> 17;
    s ^= (s << 5) & 0xFFFFFFFF;
    return s / 4294967296.0;
  }
}

/// birdSin: sine for the flock, from additions, multiplications and divisions alone. The sine a machine has may
/// differ from another machine's in its last digit; this one does not, so the flock is the same everywhere. Good to
/// nine places, which is far more than a flock needs.
double skyBirdSin(double x) {
  x -= 6.283185307179586 * (x / 6.283185307179586 + 0.5).floorToDouble();
  if (x > 1.5707963267948966) {
    x = 3.141592653589793 - x;
  } else if (x < -1.5707963267948966) {
    x = -3.141592653589793 - x;
  }
  final double q = x * x;
  return x * (1.0 - q / 6.0 * (1.0 - q / 20.0 * (1.0 - q / 42.0 * (1.0 - q / 72.0 * (1.0 - q / 110.0 * (1.0 - q / 156.0 * (1.0 - q / 210.0)))))));
}

/// birdCos.
double skyBirdCos(double x) {
  return skyBirdSin(x + 1.5707963267948966);
}

/// S.box: the room the wandering point has, as the camera sees it. `wide` to either side of the middle (the disc:
/// from its middle), from `mid - high` to `mid + high` above the horizon (a window only), `deep` towards and away;
/// `slope`: how far the track rises towards the line of sight as it goes away (a window only); `at`: where the
/// middle of the room is moved to when the flock is given a place, across and (the disc) up, else null.
class SkyFlockBox {
  SkyFlockBox(this.wide, this.mid, this.high, this.slope, this.deep, this.at);

  final double wide;
  final double mid;
  final double high;
  final double slope;
  final double deep;
  final List<double>? at;
}

/// S.placed: where a flock that is given a place is led. The middle of that room as the camera sees it, and how far
/// it reaches.
class SkyFlockPlaced {
  SkyFlockPlaced(this.x, this.y, this.wide, this.tall);

  final double x;
  final double y;
  final double wide;
  final double tall;
}

/// One of S.cuts: a break of a loose flock. Seconds of the round: it opens from `from` over `open`, stays open for
/// `hold`, closes over `shut` (closed at `to`), and the flock has its place again at `end`. `most`: how deep it is,
/// in half-lengths of the stream to either side. `at`: where it parts, in the spread of the birds along the stream.
class SkyFlockCut {
  SkyFlockCut(this.from, this.open, this.hold, this.shut, this.to, this.end, this.most, this.at);

  final double from;
  final double open;
  final double hold;
  final double shut;
  final double to;
  final double end;
  final double most;
  final double at;
}

/// What flockPath returns: the track, as m stretches (JavaScript: M) with the length flown up to each point (cum)
/// and the points themselves (pts, three numbers each).
class _FlockPath {
  _FlockPath(this.length, this.size, this.bend, this.swing, this.m, this.cum, this.pts);

  final double length;
  final double size;
  final double bend;
  final double swing;
  final int m;
  final Float64List cum;
  final Float64List pts;
}

/// A reader of the flock (JavaScript: { k, a, b }): a is the flock at step k, b at k + 1. `ready` is false where
/// the JavaScript's k is null: before its first step.
class _FlockReader {
  _FlockReader(this.a, this.b);

  Float64List a;
  Float64List b;
  int k = 0;
  bool ready = false;
}

/// A flock: everything that is fixed for one shape of frame, one set of settings and one length of round, and the
/// states it has flown through. Made by [SkyFlock.make] (flockMake); read with [at] (flockAt).
///
/// The fields are the JavaScript's `S`, under its names where Dart allows them. They are for reading: the flight
/// writes them.
class SkyFlock {
  SkyFlock._(this.dome, this.a, this.b, this.n, this.round, this.kk, this.dt, this.kf);

  /// flockMake(dome, A, B, n, near, act, seed, L, chaos, at). [a], [b]: the width and the height of the sky part of
  /// the frame, in units (the frame's shorter side), as flockAsk rounds them. [near]: the look's birdSize.
  /// [act]: birdActivity. [round]: seconds of a round. [chaos]: birdChaos. [at]: null, or three entries
  /// [across, up, range], across and up in units from the middle of the room, each of the two null or a number.
  factory SkyFlock.make({required bool dome, required double a, required double b, required int n, required double near, required double act, required int seed, required double round, required double chaos, List<double?>? at}) {
    return _flockMake(dome, a, b, n, near, act, seed, round, chaos, at);
  }

  // What the frame asked for.
  final bool dome; // S.dome
  final double a; // S.A
  final double b; // S.B
  final int n; // S.n
  final double round; // S.L: seconds of a round
  final int kk; // S.K: steps of a round
  final double dt; // S.dt: seconds a step
  final int kf; // S.KF: steps of the closing stretch of a round
  final double far = kSkyBirdFar; // S.far
  final double deep = _birdDeep; // S.deep

  // How it is laid out (lay): its measures, the room it has, its track, how it flies.
  double span = 0.0; // a wingspan, in units
  double wide = 0.0; // the stream's half-width ...
  double long = 0.0; // ... half-length ...
  double tall = 0.0; // ... and half-height, in units
  SkyFlockPlaced? placed; // S.placed: null unless the flock is given a place
  late SkyFlockBox box; // S.box
  double floor = 0.0; // a window: how near the horizon a bird may come
  double cruise = 0.0;
  bool eights = false;
  int wheels = 0;
  late _FlockPath _path; // S.path
  double speed = 0.0;
  double near = 0.0; // a bird goes by the birds within this distance, the nearer the more ...
  double apart = 0.0; // ... and keeps about this far from each of them
  double push = 0.0; // how hard two birds that touch push apart
  double same = 0.0; // towards the heading of the birds near it
  double full = 0.0; // as many birds near it as this and a bird has the room it wants ...
  double press = 0.0; // ... with more it is pressed away from each of them, this hard; with fewer it is drawn to them,
  double draw = 0.0; // no harder than this share of it
  double follow = 0.0; // towards the heading of the track where the bird is
  double hold = 0.0; // back towards the track ...
  double free = 0.0; // ... from this share of the stream's half-width outwards
  double lost = 0.0; // so many half-widths out a bird is losing the flock ...
  double lostBy = 0.0; // ... by the second it has
  double gust = 0.0; // each bird's own unrest
  double level = 0.0; // how fast climbing and sinking die away
  double pace = 0.0; // how fast a bird returns to its own speed
  double margin = 0.0; // how near an edge of the frame a bird starts to turn back
  double g = 0.0; // the pull of the Earth, which sets how far a turn banks a bird
  double most = 0.0; // no harder a turn of its own than a bird makes ...
  double wall = 0.0; // ... but this hard back from an edge of the frame, at the edge itself
  double gather = 0.0; // a bird flies this much faster for each half-length of the stream it is behind the stream's middle
  double ahead = 0.0; // how much of a turn of the track a bird makes at once
  double roll = 0.0; // the stream is flat, and rolls into a turn as its birds bank
  double wave = 0.0; // a wave that runs down the stream from its head to its tail
  double rate = 0.0; // the flock's own measure of time: how fast its heading swings in the tightest turn, a second
  double hard = 0.0; // ... and of force: how hard that turn is

  double drawn = 1.0; // S.drawn: birds asked for larger than the frame allows are drawn larger by this, up to twice
  bool fits = true; // S.fits
  int k0 = 0; // S.k0: the step the flight starts at (negative: the lead-in)
  double lagT = 0.0; // the stream reaches so many seconds of flight to either side of its point
  double lagEach = 0.0;
  double lagOver = 0.0;

  // How loose it is (look.birdChaos).
  double loose = 0.0; // S.loose
  late Float64List place; // where each bird is along the stream
  final List<SkyFlockCut> cuts = <SkyFlockCut>[]; // S.cuts: its breaks
  double lenBy = 0.0;
  double heads = 0.0;
  double turn = 0.0;
  double partHold = 0.0; // S.part
  double easeFrom = 0.0;
  double easeTo = 0.0;
  double pressFrom = 0.0;
  double pressTo = 0.0;
  double regain = 0.0;
  double startBack = 0.0; // S.start, the number: so many half-lengths behind its point a loose flock is laid out at the start
  double gustBy = 0.0;
  double waveBy = 0.0;
  double waveTop = 0.0;
  List<double> lenRate = const <double>[0.0, 0.0];
  List<double> lenAt = const <double>[0.0, 0.0];
  List<double> volRate = const <double>[0.0, 0.0];
  List<double> volAt = const <double>[0.0, 0.0];
  Float64List back = Float64List(0); // what the whole flock has fallen back by, step by step of the round
  double volBy = 0.0;
  double bulge = 0.0;
  Float64List bulgeRate = Float64List(0);
  Float64List bulgeAt = Float64List(0);
  Float64List bulgeTurn = Float64List(0);
  double cutPush = 0.0;
  double cutLong = 0.0;
  double cutShort = 0.0;

  // The track round the point, read at `lags` moments from ahead of the point (`lagLead` of them) to behind it.
  int lagLead = 0;
  int lags = 0;
  late Float64List track;
  late Float64List cost;
  late Float64List swell;
  late Float64List dir;
  List<double> waveRate = const <double>[0.0, 0.0];
  List<double> waveTurn = const <double>[0.0, 0.0];
  List<double> waveAt = const <double>[0.0, 0.0];

  // Each bird: its size, its own speed, how much room it wants, how keenly it follows, its gusts, its wing beat,
  // when it beats and when it glides.
  late Float64List size; // S.size
  late Float64List fast;
  late Float64List room;
  late Float64List keen;
  late Float64List gustRate;
  late Float64List gustAt;
  late Float64List beatRate; // S.beatRate
  late Float64List beatAt; // S.beatAt
  late Float64List restRate; // S.restRate, two a bird
  late Float64List restAt; // S.restAt, two a bird
  double beats = 0.0; // S.beats

  // Working room.
  late Float64List tp; // S.T
  late Float64List tp0; // S.T0
  late Float64List tp1; // S.T1
  final Map<int, Float64List> kept = <int, Float64List>{}; // S.kept: the states that are kept, by step
  late Float64List tight;
  late Float64List acc;
  late Float64List sumP;
  late Float64List sumV;
  late Float64List count;
  late Int32List pairs; // the pairs of birds near each other ...
  late Float64List gaps; // ... and the way and the distance from one to the other: the lists grow if they have to
  late Int32List cellOf;
  late Int32List order;
  late Int32List cellStart; // S.start, the list
  late Int32List cellNext; // S.next
  late _FlockReader _mainRead; // S.main: the round itself
  late _FlockReader _leadRead; // S.lead: the lead-in to it
  late Float64List now; // S.now: n * 7 numbers, for whoever draws
  int steps = 0; // S.steps: steps flown so far
  double eased = 0.0; // S.eased: how loose the flock was let be at the last step, 0..1 (for the checks)
  double reach = 0.0; // S.reach: how far a bird looked round it at the last step

  /// S.ease: how far the round's closing has gone at the moment [at] was last asked for, 0..1.
  double ease = 0.0;

  Int32List? _pair;

  /// For whoever keeps the flocks (flockOf): the name of the flight. Not used here.
  String key = '';

  /// flockAt: the flock at time [t] (seconds, any size, either sign), into [out]: seven numbers a bird: where it
  /// is (x, y, z), its velocity, how far it is banked. Sets [ease]. A time that is not a number counts as 0.
  void at(double t, Float64List out) {
    _flockAt(this, t.isFinite ? t : 0.0, out);
  }

  /// S.pair, flockPairs: which bird of the lead-in each bird is eased to when a round closes. It is worked out
  /// the first time it is asked for, which costs a flight to the middle of the closing stretch: read it only while
  /// [ease] is above 0, as the drawing does. [at] has made it by then.
  Int32List get pair {
    return _flockPairs(this);
  }
}

/// flockPath: the track of the point the flock follows, a closed curve, flown once a round at an even speed.
/// It is made of figures of eight in the level plane, so the flock turns one way and then the other: each a little
/// longer or shorter than the last, its long axis swinging as far as the room lets it, one half flown higher than
/// the other, its middle drifting slowly through the room the flock has, with slow climbs and descents. A round too
/// short for an eight is flown as wheels, all turned the same way. Every part of the track is a whole number of
/// turns in a round. Its size is set so that it is as long as the flock flies in a round; if the room is too small
/// for that, the point flies slower.
_FlockPath _flockPath(SkyFlock s, _BirdRandom rnd, double want) {
  final int m = s.wheels;
  final bool eight = s.eights;
  final SkyFlockBox box = s.box;
  final List<double>? off = box.at;
  final double far = s.far;
  int i = 0;
  final double way = rnd.next() < 0.5 ? -1.0 : 1.0;
  final Float64List ph = Float64List(13);
  final double egg = 0.85 + 0.15 * rnd.next();
  final double lift = 1.4 * rnd.next() - 0.7;
  final double tipWay = rnd.next() < 0.5 ? -1.0 : 1.0;
  final double tip = tipWay * (0.5 + 0.5 * rnd.next());
  for (i = 0; i < 13; i++) {
    ph[i] = _tau * rnd.next();
  }
  final double uAll = box.wide, vAll = s.dome ? box.wide : box.deep, tall = s.dome ? box.deep : box.high;
  final double lie = uAll >= vAll ? 0.0 : math.pi / 2;
  final double full = eight ? math.min(math.max(uAll, vAll), math.min(uAll, vAll) / _birdEight) : math.min(uAll, vAll);
  double size = 0.0, swing = 0.0, du = 0.0, dv = 0.0, hs = 0.0, ht = 0.0, h0 = 0.0;
  final double slow = _clamp((m - 1) / 5, 0.0, 1.0); // what changes from one figure to the next changes slowly: with few figures in a round, little
  // out: x, y, z. u and v are the figure, in the level plane, and h the height, each within -1..1 of the room the
  // flock has; the room is measured as the camera sees it, so it is wider where it is farther away.
  void at(double theta, Float64List out) {
    final double w = m * theta + ph[2];
    final double r = 1.0 + (eight ? slow * (0.055 * skyBirdSin(theta + ph[0]) + 0.03 * skyBirdSin(2 * theta + ph[1])) : (m > 1 ? 0.12 * skyBirdSin(theta + ph[0]) + 0.06 * skyBirdSin(2 * theta + ph[1]) : 0.07 * skyBirdSin(theta + ph[0])));
    double e1 = skyBirdSin(w), e2 = egg * way * skyBirdCos(w);
    if (eight) {
      // two rounds side by side, joined by a short straight: each half is nearly a circle
      e2 = _birdEight * skyBirdSin(2 * w);
      e1 *= math.sqrt((e1 * e1 + 0.0625) / 1.0625);
    }
    final double turn = lie + (eight ? swing * (0.7 * skyBirdSin(theta + ph[10]) + 0.3 * skyBirdSin(2 * theta + ph[11])) : 0.0);
    final double c = skyBirdCos(turn), sn = skyBirdSin(turn);
    final double u = du * (0.7 * skyBirdSin(theta + ph[3]) + 0.3 * skyBirdSin(2 * theta + ph[4])) + size * r * (e1 * c - e2 * sn) / uAll;
    final double v = dv * (0.7 * skyBirdSin(theta + ph[5]) + 0.3 * skyBirdSin(2 * theta + ph[6])) + size * r * (e1 * sn + e2 * c) / vAll;
    final double h = h0 + hs * (0.6 * skyBirdSin(theta + ph[7]) + 0.3 * skyBirdSin(2 * theta + ph[8]) + 0.1 * skyBirdSin(3 * theta + ph[9])) + ht * skyBirdSin(w + ph[12]);
    if (s.dome) {
      out[2] = far + box.deep * h;
      out[0] = box.wide * u * out[2] / far;
      out[1] = box.wide * v * out[2] / far;
      if (off != null) {
        out[0] += off[0] * out[2] / far;
        out[1] += off[1] * out[2] / far;
      }
    } else {
      out[1] = far + box.deep * v;
      out[0] = box.wide * u * out[1] / far;
      out[2] = (box.mid + box.high * h) * (1.0 + box.slope * (out[1] / far - 1.0));
      if (off != null) {
        out[0] += off[0] * out[1] / far;
      }
    }
  }

  final int mm = (eight ? 256 : 128) * (m + 1); // JavaScript: M
  final Float64List cum = Float64List(mm + 1), pts = Float64List((mm + 1) * 3), p = Float64List(3);
  double measure(double sz) {
    double len = 0.0;
    int j = 0, k = 0;
    double eu = 1.18 * sz * full / uAll, ev = 1.18 * sz * full / vAll;
    size = sz * full;
    swing = 0.0;
    if (eight) {
      // how far the eight's long axis may swing from the long way of the room and still fit
      for (k = 0; k <= 12; k++) {
        final double c = skyBirdCos(lie + k * 0.1).abs(), q = skyBirdSin(lie + k * 0.1).abs();
        final double xu = 1.1 * size * (c + _birdEight * q) / uAll, xv = 1.1 * size * (q + _birdEight * c) / vAll;
        if (k != 0 && (xu > 1 || xv > 1)) break;
        swing = k * 0.1;
        if (k == 0 || xu > eu) eu = xu;
        if (k == 0 || xv > ev) ev = xv;
      }
      swing *= slow;
    }
    // a single figure stays where it is
    du = m > 1 ? math.max(0.0, math.min(1.0 - eu, 0.3 * m * eu)) : 0.0;
    dv = m > 1 ? math.max(0.0, math.min(1.0 - ev, 0.3 * m * ev)) : 0.0;
    if (eight) {
      du *= slow;
      dv *= slow;
    }
    // the heights: one half of an eight above the other, no steeper than about one in four, and the slow climbs
    // and descents of the whole round, one or two of them, so a short round has little of either
    ht = eight ? tip * math.min(0.4, 0.25 * size / tall) : 0.0;
    hs = math.min(1.0 - ht.abs(), s.cruise * s.round / 4 / (_tau * tall * 1.5));
    h0 = (1.0 - hs - ht.abs()) * lift;
    for (j = 0; j <= mm; j++) {
      at(_tau * j / mm, p);
      pts[j * 3] = p[0];
      pts[j * 3 + 1] = p[1];
      pts[j * 3 + 2] = p[2];
      if (j != 0) {
        len += math.sqrt((p[0] - pts[j * 3 - 3]) * (p[0] - pts[j * 3 - 3]) + (p[1] - pts[j * 3 - 2]) * (p[1] - pts[j * 3 - 2]) + (p[2] - pts[j * 3 - 1]) * (p[2] - pts[j * 3 - 1]));
        cum[j] = len;
      }
    }
    return len;
  }

  double lo = 0.06, hi = eight ? 0.88 : 0.74;
  if (eight && slow > 0) {
    // several eights in a round: a little smaller where that gives their long axis room to swing, so that no two are flown the same way
    for (double less = hi; less >= 0.8 * hi; less -= 0.01) {
      for (i = 0; i <= 6; i++) {
        final double sc = skyBirdCos(lie + i * 0.1).abs(), sq = skyBirdSin(lie + i * 0.1).abs();
        if (1.1 * less * full * (sc + _birdEight * sq) > uAll || 1.1 * less * full * (sq + _birdEight * sc) > vAll) break;
      }
      if (i > 6) {
        hi = less;
        break;
      }
    }
  }
  if (measure(hi) > want) {
    for (i = 0; i < 20; i++) {
      final double mid = (lo + hi) / 2;
      if (measure(mid) > want) {
        hi = mid;
      } else {
        lo = mid;
      }
    }
  } else {
    lo = hi;
  }
  final double length = measure(lo);
  double bend = 0.0;
  // the sharpest turn on it: how far the heading swings from one stretch to the next, for the length flown
  for (i = 1; i < mm; i++) {
    final double ax = pts[i * 3] - pts[i * 3 - 3], ay = pts[i * 3 + 1] - pts[i * 3 - 2], az = pts[i * 3 + 2] - pts[i * 3 - 1];
    final double bx = pts[i * 3 + 3] - pts[i * 3], by = pts[i * 3 + 4] - pts[i * 3 + 1], bz = pts[i * 3 + 5] - pts[i * 3 + 2];
    final double la = math.sqrt(ax * ax + ay * ay + az * az), lb = math.sqrt(bx * bx + by * by + bz * bz);
    final double cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    final double turn = math.sqrt(cx * cx + cy * cy + cz * cz) / math.max(la * lb, 1e-18) / math.max((la + lb) / 2, 1e-12);
    if (turn > bend) bend = turn;
  }
  return _FlockPath(length, size, bend, swing, mm, cum, pts);
}

/// The path's own at(t, L, out): where the point is at time t, and its velocity: out = x, y, z, vx, vy, vz.
/// Between two of the track's points it flies straight; they are close enough for that never to show.
void _pathAt(_FlockPath path, double t, double round, Float64List out) {
  final double u = t / round, along = (u - u.floorToDouble()) * path.length, speed = path.length / round;
  final Float64List cum = path.cum, pts = path.pts;
  int a = 0, b = path.m;
  while (b - a > 1) {
    final int mid = (a + b) >> 1;
    if (cum[mid] <= along) {
      a = mid;
    } else {
      b = mid;
    }
  }
  final double seg = math.max(cum[a + 1] - cum[a], 1e-12), f = (along - cum[a]) / seg;
  final int o = a * 3;
  for (int c = 0; c < 3; c++) {
    out[c] = pts[o + c] + (pts[o + 3 + c] - pts[o + c]) * f;
    out[c + 3] = (pts[o + 3 + c] - pts[o + c]) / seg * speed;
  }
}

/// flockSeen: how far from its middle a flock is seen to reach when it is as near as it comes, its middle seen
/// `at` from the middle of the view: the line from the camera that just touches it. `across` is its reach across
/// the view there and `along` its reach towards the camera.
double _flockSeen(double at, double across, double along, double nearest) {
  final double e = at / kSkyBirdFar;
  return kSkyBirdFar / nearest * math.sqrt(across * across + along * along * e * e);
}

/// flockMake: a flock, everything that is fixed for one shape of frame, one set of settings and one length of round.
SkyFlock _flockMake(bool dome, double a, double b, int n, double near, double act, int seed, double round, double chaos, List<double?>? at) {
  final List<double?>? given = at; // the place it is given, if any (JavaScript: at, until the breaks reuse the name)
  final _BirdRandom rnd = _BirdRandom(_imul(seed, 0x9E3779B1) ^ _birdSeed);
  int i = 0, j = 0;
  // The flock is a stream: longer than it is wide and wider than it is tall. Its half-width, half-length and
  // half-height in wingspans, for the room its birds keep (the cube root of their number, by Newton)
  double root = math.sqrt(math.sqrt(n));
  if (root == 0 || root.isNaN) root = 1.0;
  for (i = 0; i < 40; i++) {
    root = (2 * root + n / (root * root)) / 3;
  }
  final double keep = _birdRoom, wide = keep * (0.5 * root + 0.3), longBy = keep * (1 * root + 0.6), high = keep * (0.3 * root + 0.3);
  // The flock's own measure, a wingspan: as large as asked for, but no larger than lets the frame hold the stream
  // beside the tightest turn it is led through, across and in depth. A large flock is a far one: past _birdWide
  // wingspans of half-width its birds are smaller, so that it keeps its place in the frame. Birds asked for larger
  // than the frame allows are drawn larger, up to twice, in a flock that is laid out no larger.
  final double depth = (dome ? 0.6 : 0.75) * _birdDeep, nearest = kSkyBirdFar - depth, side = a / 2 - 0.04, tight = _birdTurn;
  final double room = math.min(side / (tight * wide + _flockSeen(side, 1.4 * wide, 1.4 * (dome ? high : wide), nearest)), depth / (tight * wide));
  final double asked = _birdSpan * near * math.min(1.0, _birdWide / wide);
  final int kk = math.max(8, _roundInt(round * _birdHz));
  final double dt = round / kk;
  final int kf = math.min(kk, math.max(1, _roundInt(_clamp(round / 5, _birdEase[0], _birdEase[1]) / dt)));
  final SkyFlock s = SkyFlock._(dome, a, b, n, round, kk, dt, kf);
  final int rnd0 = rnd.s;
  final double wheel = _mix(30.0, 13.0, act), own = wide * math.min(asked, room); // own: the stream's half-width as the whole frame would have it, in units
  // no turn on it tighter than the flock can follow as one body
  bool ok(_FlockPath p) {
    return p.bend * tight * s.wide <= 1 / 0.88;
  }

  // The flock laid out for a wingspan of `span`: its measures, how it flies, the room it has and its track.
  // Says whether the frame has room for a track it can fly.
  bool lay(double span) {
    s.span = span;
    s.wide = wide * span;
    s.long = longBy * span;
    s.tall = high * span;
    final double gap = keep * span;
    double speed = (0.9 + 1.2 * act) * s.wide; // how fast the flock flies, where the round leaves it the choice
    // the room the wandering point has, as the camera sees it: `wide` to either side of the middle (the disc: from
    // its middle), from `mid - high` to `mid + high` above the horizon, `deep` towards and away. It is the frame's
    // sky, less what the stream is seen to take up beside its track (flockSeen): so the whole flock stays inside the
    // edges by where it is led, and the edges themselves seldom have to turn a bird back.
    // A flock that is given a place (given: across and up from the middle of the room, in units, and a range) has
    // less of it: the largest room about that place that the sky has, no more than `range` of the whole, and no
    // less than a flock of its size needs to turn in (_birdPlace). Where the place is too near an edge for that,
    // the room is as near it as it fits. The frame's edges stay where they are: that room is where the flock
    // is led, not a wall.
    final double out = 1.4 * s.wide, up = 1.4 * s.tall;
    double all = 0.0, least = 0.0, reach = 0.0;
    List<double>? off;
    if (!dome) {
      final double low = 0.14 * b, top = b - 0.06;
      double lowest = low + _flockSeen(low, up, out, nearest), highest = top - _flockSeen(top, up, out, nearest);
      if (highest < lowest) {
        lowest = highest = (lowest + highest) / 2;
      }
      all = math.max(0.03, side - _flockSeen(side, out, out, nearest));
      if (given != null) {
        final double ax = given[0] ?? 0.0, centre = (lowest + highest) / 2, tallAll = (highest - lowest) / 2, range = given[2] ?? 0.0; // (JavaScript: at[2] where it is used. flockAsk always gives the range as a number; one that is null counts as 0 here, as its arithmetic has it there)
        double ay = given[1] ?? centre;
        least = math.min(all, _birdPlace[0] * own);
        reach = math.max(least, math.min(range * all, all - ax.abs()));
        final double offX = _clamp(ax, reach - all, all - reach);
        off = <double>[offX, 0.0];
        all = reach;
        least = math.min(tallAll, _birdPlace[1] * own);
        reach = math.max(least, math.min(range * tallAll, tallAll - (ay - centre).abs()));
        ay = _clamp(ay, lowest + reach, highest - reach);
        lowest = ay - reach;
        highest = ay + reach;
        s.placed = SkyFlockPlaced(offX, ay, all, reach); // where it is led: the middle of that room as the camera sees it, and how far it reaches
      }
      // The track is level where the sky part of the frame is tall enough for that: a flock that comes nearer is
      // then seen higher and one that goes away sinks towards the horizon, as they are. Where it is not, the
      // track rises towards the camera's line of sight as it goes away, by the least share (slope) that fits.
      final double c = (lowest + highest) / 2, half = (highest - lowest) / 2, reachD = depth / kSkyBirdFar;
      double slope = 0.0, hn = 0.0, hf = 0.0;
      for (;;) {
        hn = (c + half) * (1 - reachD) / (1 - slope * reachD);
        hf = (c - half) * (1 + reachD) / (1 + slope * reachD);
        if (hn - hf >= 0.5 * half || slope >= 1) break;
        slope = math.min(1.0, slope + 0.05);
      }
      s.box = SkyFlockBox(all, (hn + hf) / 2, math.max(0.0, hn - hf) / 2, slope, depth, off);
      s.floor = 0.06 * b;
    } else {
      all = math.max(0.03, side - _flockSeen(side, out, up, nearest));
      if (given != null) {
        final double bx = given[0] ?? 0.0, by = given[1] ?? 0.0, away = math.sqrt(bx * bx + by * by), range = given[2] ?? 0.0;
        least = math.min(all, _birdPlace[0] * own);
        reach = math.max(least, math.min(range * all, all - away));
        final double held = away > all - reach ? (all - reach) / away : 1.0;
        final double offX = bx * held, offY = by * held;
        off = <double>[offX, offY];
        all = reach;
        s.placed = SkyFlockPlaced(offX, offY, all, all);
      }
      s.box = SkyFlockBox(all, 0.0, 0.0, 0.0, depth, off);
    }
    // The track: figures of eight where a round is long enough and the room wide enough for one whose halves the
    // flock can follow, wheels otherwise.
    final double uAll = s.box.wide, vAll = dome ? s.box.wide : s.box.deep;
    final double fits = 0.88 * math.min(math.max(uAll, vAll), math.min(uAll, vAll) / _birdEight), turnRoom = tight * s.wide / 0.46; // turnRoom: the JavaScript's second `least`
    double want = speed * round;
    _FlockPath? path;
    int tries = 0;
    s.cruise = want / round;
    if (fits >= 0.88 * turnRoom) {
      // As many eights as make the round's length at that speed, each as large as the room has. Where no whole
      // number of them does (one more, and their turns are too tight for the flock), the round is flown on the
      // fewer, a little slower, or on one more of the smallest the flock can follow, a little faster: whichever
      // is nearer its speed. Where neither is within reach of it, wheels.
      _FlockPath? was;
      _FlockPath? more;
      late _FlockPath cur; // the track of the last try (the JavaScript's `path` while it is being looked for)
      s.eights = true;
      for (s.wheels = 1;; s.wheels++) {
        rnd.s = rnd0;
        cur = _flockPath(s, rnd, want);
        if (cur.length >= 0.93 * want || s.wheels >= want / (6.1 * 0.5 * turnRoom) + 2) break;
        was = cur;
      }
      path = cur;
      if (!ok(cur) || cur.length < 0.93 * want) {
        final int count = s.wheels;
        if (was != null && !ok(was)) was = null;
        double grow = 1.0;
        for (tries = 1; tries <= 8 && more == null; tries++) {
          grow *= 1.06;
          s.cruise = want * grow / round;
          rnd.s = rnd0;
          cur = _flockPath(s, rnd, s.cruise * round);
          if (ok(cur)) {
            more = cur;
          } else if (cur.length < 0.93 * s.cruise * round) {
            break;
          }
        }
        final double slower = was != null ? want / was.length : 1e9, faster = more != null ? more.length / want : 1e9;
        if (slower <= faster && slower <= _birdPace[0]) {
          path = was;
          s.wheels = count - 1;
          s.cruise = want / round;
        } else if (faster < slower && faster <= _birdPace[1]) {
          path = more;
          s.wheels = count;
        } else {
          path = null;
          s.cruise = want / round;
        }
      }
    }
    if (path == null) {
      // Wheels: so many seconds each, or more of them where the room is too small for wheels that wide. Where
      // they come out too tight for the flock, it flies the same number of larger ones, faster: a short round
      // cannot be flown calmly, because a closed track turns right round at least once. And where the room has
      // none large enough, the flock itself is too large for the frame: it is laid out smaller.
      late _FlockPath cur;
      s.eights = false;
      s.cruise = want / round;
      for (s.wheels = math.max(1, _roundInt(round / wheel));; s.wheels++) {
        rnd.s = rnd0;
        cur = _flockPath(s, rnd, want);
        if (cur.length >= 0.93 * want || s.wheels >= 3 * round / wheel + 2) break;
      }
      for (tries = 0; tries < 60 && !ok(cur) && cur.length >= 0.93 * want; tries++) {
        want *= 1.05;
        s.cruise = want / round;
        rnd.s = rnd0;
        cur = _flockPath(s, rnd, want);
      }
      path = cur;
    }
    final _FlockPath flown = path;
    s._path = flown;
    s.speed = flown.length / round;
    // How it flies, from the speed it has: the flock's own measures of time and of force are how fast its heading
    // swings in the tightest turn (rate, a second) and how hard that turn is (hard, units a second squared).
    // Every pull below is so much of the one or the other, so a flock of any size, at any speed, flies the same
    // flight: only larger or smaller, faster or slower.
    speed = s.speed;
    final double rate = speed / (0.88 * tight * s.wide), hard = speed * rate;
    s.near = 2 * gap;
    s.apart = 0.87 * gap;
    s.push = 0.25 * speed * speed / s.apart;
    s.same = 3.5 * rate;
    s.full = 11.0;
    s.press = 0.3 * hard;
    s.draw = 0.35;
    s.follow = 1.4 * rate;
    s.hold = 3.6 * rate * rate;
    s.free = 0.75;
    s.lost = 1.8;
    s.lostBy = 3.0;
    s.gust = 0.1 * (0.4 + 0.6 * act) * hard;
    s.level = 2.1 * rate;
    s.pace = 2.8 * rate;
    s.margin = math.max(4 * span, 0.05);
    s.g = 1.6 * hard;
    s.most = 1.8 * hard;
    s.wall = 2.5 * s.most;
    s.gather = 0.2;
    s.ahead = _mix(0.45, 0.4, act); // a lively flock swings a little wider
    s.roll = 1.2 / hard;
    s.wave = (0.4 + 0.8 * act) * hard;
    s.rate = rate;
    s.hard = hard;
    return ok(flown);
  }

  double span = math.min(asked, room);
  for (i = 0; i < 24 && !lay(span); i++) {
    span *= 0.93;
  }
  s.drawn = math.min(asked / s.span, 2.0);
  s.fits = i < 24;
  s.k0 = -(kf + _roundInt(_clamp(_birdLead[0] / s.rate, _birdLead[1], _birdLead[2]) / dt)); // the step the flight starts at
  // the track is read at s.lags moments: so many seconds ahead of the point and behind it. The stream reaches
  // s.lagT seconds of flight to either side of the point.
  s.lagT = s.long / s.speed;
  s.lagEach = 0.3 * s.wide / s.speed;
  s.lagOver = 0.35 * s.wide / s.speed;
  double whole(double hz) {
    return _tau * math.max(1.0, _round(hz * round)) / round;
  }

  // How loose it is. A loose flock does not keep the one shape it is laid out in. Over a round
  // - it draws out along its track into a ribbon and gathers again (lenBy),
  // - it has more room and less (volBy): with little it is a small dense body, with much a large sparse one,
  // - its outline swells and narrows along it, and bends (bulge),
  // - and now and then it breaks in two across its track: a waist forms and gives, the rear part falls behind,
  //   the two fly a stretch apart, one after the other, and close up again (s.cuts).
  // All of it is a matter of where along the stream a bird is asked to be, and of how wide the stream is there:
  // so the flock stays on its track, and with it inside the frame. The numbers that say how (the random ones) are
  // drawn from a source of their own, so that a loose flock is the same birds on the same track as the one that is not.
  s.loose = chaos;
  s.place = Float64List(n);
  s.lenBy = 0.0;
  double trail = 3.6; // how far behind the point the track is read, in half-lengths: a flock that is not loose is never that far behind
  if (chaos > 0) {
    final _BirdRandom rnd2 = _BirdRandom(_imul(seed, 0x85EBCA6B) ^ 0x5EED5);
    final double much = chaos * (1.6 - 0.6 * chaos); // half way up the setting is two thirds of all of it
    s.heads = 0.26; // of what the stream is drawn out by, so much goes behind its middle more than ahead of it
    s.turn = 2.0; // a bird's place along the stream: how much the way the track runs counts beside how near it is
    s.partHold = 1.0; // each part of a broken flock is held at its place as a whole, so many times as firmly again as a bird is
    s.easeFrom = 1.7;
    s.easeTo = 2.3; // a flock that is by itself so many lengths behind its point begins to close up, and from so many it is not loose at all
    s.pressFrom = 1.25;
    s.pressTo = 1.55; // and so does a flock that is pressed this hard by the turn it is in
    s.regain = 0.08; // a flock that was held back regains its place this much faster than it flies by itself, and no faster
    s.startBack = 0.85; // so many half-lengths behind its point a loose flock is laid out at the start
    s.gustBy = 0.8 * chaos;
    s.waveBy = 0.5 * chaos; // so much more unrest in each bird, and so much higher the wave down the stream ...
    s.waveTop = 1.2; // ... but no higher than the liveliest flock's own
    // its length and its room: each a slow swell and a quicker one, whole numbers of them a round
    s.lenRate = <double>[whole(0.035 * s.rate), whole(0.035 * 1.6 * s.rate)];
    s.lenAt = <double>[_tau * rnd2.next(), _tau * rnd2.next()];
    s.volRate = <double>[whole(0.05 * s.rate), whole(0.05 * 2.3 * s.rate)];
    s.volAt = <double>[_tau * rnd2.next(), _tau * rnd2.next()];
    // up to 1.4 times longer again than it is laid out, and no faster a stretch than lets the tail of the stream
    // keep most of its speed (so a short loop, where the swell has to be quick, stretches less)
    s.lenBy = math.min(much * 1.4, 0.4 / ((0.65 + s.heads) * s.lagT * 1.45 * (0.62 * s.lenRate[0] + 0.38 * s.lenRate[1])));
    // A loose flock asks next to none of its birds to fly faster than the flock flies by itself. So the stream is
    // drawn out by its tail falling back, and gathers again by its head falling back to the tail; and what the
    // whole flock has fallen back by (s.back, in half-lengths, step by step of the round) it regains slowly, at
    // s.regain of its speed. Where a round is too short for the flock to regain all of it, it is drawn out by less.
    double lenV(int k1) {
      final double t1 = k1 * dt, a1 = s.lenRate[0] * t1 + s.lenAt[0], a2 = s.lenRate[1] * t1 + s.lenAt[1];
      return (0.55 + 0.9 * (0.62 * skyBirdSin(a1) + 0.38 * skyBirdSin(a2))) * (0.62 * s.lenRate[0] * skyBirdCos(a1) + 0.38 * s.lenRate[1] * skyBirdCos(a2));
    }

    double fall(double v) {
      return v > 0 ? (0.5 - s.heads) * v : -(0.65 + s.heads) * v;
    }

    double falls = 0.0, held = 0.0;
    final double regain = s.regain / s.lagT;
    for (i = 0; i < kk; i++) {
      falls += fall(lenV(i)) * dt;
    }
    if (s.lenBy * falls > 0.7 * regain * round) s.lenBy = 0.7 * regain * round / falls;
    s.back = Float64List(kk);
    for (i = 0; i < 5 * kk; i++) {
      s.back[i % kk] = held;
      held += (s.lenBy * fall(lenV(i % kk)) - regain) * dt;
      if (held < 0) held = 0.0;
    }
    held = 0.0;
    for (i = 0; i < kk; i++) {
      if (s.back[i] > held) held = s.back[i];
    }
    s.volBy = much * 1.2;
    s.bulge = much * 0.3;
    s.bulgeRate = Float64List(6);
    s.bulgeAt = Float64List(6);
    s.bulgeTurn = Float64List(6);
    for (i = 0; i < 6; i++) {
      s.bulgeRate[i] = ((i & 1) != 0 ? -1.0 : 1.0) * whole(0.16 * s.rate * (0.7 + 0.6 * rnd2.next()));
      s.bulgeAt[i] = _tau * rnd2.next();
      s.bulgeTurn[i] = _tau / (0.9 + 0.9 * rnd2.next());
    }
    // The breaks: each opens, stays open a while and closes, over so many seconds as it is deep. It opens by
    // the rear part falling back, and closes by the part ahead falling back to it; from then on the flock regains
    // what it fell back by (until `end`). None in the lead-in or in the closing stretch of a round, none before
    // the flock has its place again after the last one, and none so late that it would not have it when the
    // closing begins. Where it parts is counted in the spread of the birds along the stream: it leaves each
    // part three birds in ten at the least, and three birds, so a flock under eight does not break.
    final double fewest = 3 / n < 0.3 ? 0.3 : 3 / n, zMost = fewest < 0.5 ? 1.7320508 * (1 - 2 * fewest) : 0.0; // fewest: the JavaScript's `least` here
    s.cutPush = 0.35; // how hard a bird in the gap is sent out of it, as a share of its speed
    s.cutLong = 0.2;
    s.cutShort = 0.5; // a flock spread less than cutLong along its stream (a small one) parts by less, in proportion: down to this share
    final double pause = 12 / s.rate * (1.9 - chaos);
    double cutAt = (0.1 + 0.35 * rnd2.next()) * pause; // JavaScript: at
    final double end = round - kf * dt - 2.5 / s.rate, slow = 6 * s.lagT;
    double deepest = 0.0;
    for (i = 0; i < 400 && n >= 8; i++) {
      double most = math.min(0.6, much * (0.35 + 0.3 * rnd2.next()));
      final double stay = 0.2 + rnd2.next();
      final double shut = 1.1 + 0.7 * rnd2.next();
      final double where = (rnd2.next() - 0.5) * 2 * zMost;
      final double room2 = end - cutAt;
      final double gap1 = slow * (1 + stay + shut);
      double all = slow * (1 + stay) + 2 * s.lagT / s.regain; // for a break as deep as 1: until it is closed, and until the flock has its place again
      if (all < gap1) all = gap1;
      if (most * all > room2) most = room2 / all; // the last one before the closing: as large as there is time for ...
      if (most < 0.12) break; // ... if that is a break at all
      s.cuts.add(SkyFlockCut(cutAt, most * slow, most * slow * stay, most * slow * shut, cutAt + most * gap1, cutAt + most * all, most, where));
      if (most > deepest) deepest = most;
      cutAt = math.max(cutAt + most * gap1 + (0.4 + 1.2 * rnd2.next()) * pause, cutAt + most * all);
    }
    // a loose flock: as far as its tail is when the flock is by itself as far behind as it may be and still be all
    // that loose, drawn out, held back and with its deepest break open, all at once
    trail = math.max(trail, s.easeFrom + 0.95 + (0.65 + s.heads) * s.lenBy + held + 2 * deepest);
  }
  s.lagLead = ((0.8 + 0.4 * s.lenBy) * s.lagT / s.lagEach).ceil() + 1;
  s.lags = s.lagLead + (trail * s.lagT / s.lagEach).ceil() + 2;
  s.track = Float64List(s.lags * 9);
  s.cost = Float64List(s.lags);
  s.swell = Float64List(s.lags * 3);
  s.dir = Float64List(s.lags * 3);
  // the wave down the stream: so many turns a round
  s.waveRate = <double>[whole(0.365 * s.rate), whole(0.365 * s.rate * 1.62)];
  s.waveTurn = <double>[1.6, 2.24];
  s.waveAt = <double>[_tau * rnd.next(), _tau * rnd.next()];
  // each bird: its size, its own speed, how much room it wants, how keenly it follows, its gusts, its wing beat,
  // when it beats and when it glides. Every rate is a whole number of turns in a round.
  s.size = Float64List(n);
  s.fast = Float64List(n);
  s.room = Float64List(n);
  s.keen = Float64List(n);
  s.gustRate = Float64List(n * 3);
  s.gustAt = Float64List(n * 9);
  s.beatRate = Float64List(n);
  s.beatAt = Float64List(n);
  s.restRate = Float64List(n * 2);
  s.restAt = Float64List(n * 2);
  s.beats = 2.6 * (act - 0.3);
  for (i = 0; i < n; i++) {
    s.size[i] = 0.86 + 0.28 * rnd.next();
    s.fast[i] = 0.96 + 0.08 * rnd.next();
    s.room[i] = 0.45 + 1.1 * rnd.next() * rnd.next() + 0.35 * rnd.next();
    s.keen[i] = 0.7 + 0.6 * rnd.next();
    s.gustRate[i * 3] = whole(0.035 + 0.05 * rnd.next());
    s.gustRate[i * 3 + 1] = whole(0.1 + 0.12 * rnd.next());
    s.gustRate[i * 3 + 2] = whole(0.25 + 0.2 * rnd.next());
    for (j = 0; j < 9; j++) {
      s.gustAt[i * 9 + j] = _tau * rnd.next();
    }
    for (j = 0; j < 2; j++) {
      s.restRate[i * 2 + j] = whole(1 / (5 + 7 * rnd.next()));
      s.restAt[i * 2 + j] = _tau * rnd.next();
    }
    s.beatRate[i] = whole(3.1 * (0.9 + 0.2 * rnd.next()) / math.sqrt(s.size[i]));
    s.beatAt[i] = _tau * rnd.next();
  }
  // the start: a loose stream along the track, flying its way. A flock that is not loose is laid out round its
  // point. A loose one is laid out where it will come to sit: behind its point (s.startBack), by as much more as it
  // is asked to be at that moment. The lead-in to a round is short, and what a flock has not settled by the end
  // of it, the closing of the round has to make up.
  final Float64List first = Float64List(n * 7), tp = Float64List(6);
  s.tp = tp;
  s.tp0 = Float64List(6);
  s.tp1 = Float64List(6);
  double back0 = 0.0;
  if (chaos > 0) {
    final double tS = s.k0 * dt, uS = 0.62 * skyBirdSin(s.lenRate[0] * tS + s.lenAt[0]) + 0.38 * skyBirdSin(s.lenRate[1] * tS + s.lenAt[1]);
    back0 = s.startBack + s.heads * s.lenBy * (0.55 * uS + 0.45 * uS * uS) + s.back[((s.k0 % kk) + kk) % kk];
  }
  for (i = 0; i < n; i++) {
    double x = 0.0, y = 0.0, z = 0.0;
    do {
      x = 2 * rnd.next() - 1;
      y = 2 * rnd.next() - 1;
      z = 2 * rnd.next() - 1;
    } while (x * x + y * y + z * z > 1);
    _pathAt(s._path, chaos > 0 ? s.k0 * dt - (0.8 * x + back0) * s.lagT : s.k0 * dt - 0.8 * s.lagT * x, round, tp);
    final double vh = math.sqrt(tp[3] * tp[3] + tp[4] * tp[4]) + 1e-12, sx = 0.8 * s.wide * y * tp[4] / vh, sy = -0.8 * s.wide * y * tp[3] / vh;
    final int o = i * 7;
    first[o] = tp[0] + sx;
    first[o + 1] = tp[1] + sy;
    first[o + 2] = tp[2] + 0.8 * s.tall * z;
    first[o + 3] = tp[3] * s.fast[i];
    first[o + 4] = tp[4] * s.fast[i];
    first[o + 5] = tp[5] * s.fast[i];
    first[o + 6] = 0.0;
  }
  s.kept[s.k0] = first;
  s.tight = Float64List(n);
  s.acc = Float64List(n * 3);
  s.sumP = Float64List(n * 3);
  s.sumV = Float64List(n * 3);
  s.count = Float64List(n);
  s.pairs = Int32List(n * 48);
  s.gaps = Float64List(n * 96); // the pairs of birds near each other, and the way and the distance from one to the other: the lists grow if they have to
  s.cellOf = Int32List(n);
  s.order = Int32List(n);
  s.cellStart = Int32List(_birdCells + 1);
  s.cellNext = Int32List(_birdCells + 1);
  s._mainRead = _FlockReader(Float64List(n * 7), Float64List(n * 7));
  s._leadRead = _FlockReader(Float64List(n * 7), Float64List(n * 7));
  s.now = Float64List(n * 7);
  s.steps = 0;
  return s;
}

/// flockStep: one step, the flock at step k (a) becomes the flock at step k + 1 (b). Seven numbers a bird: where it
/// is, its velocity, how far it is banked. Nothing but a, k and what flockMake fixed goes into it, and nothing in it
/// is left to a machine's own rounding: additions, multiplications, divisions and square roots only.
void _flockStep(SkyFlock s, Float64List a, Float64List b, int k) {
  final int n = s.n;
  final double dt = s.dt, t = k * dt;
  final Float64List tp = s.tp, tp0 = s.tp0, tp1 = s.tp1, acc = s.acc, sumP = s.sumP, sumV = s.sumV, count = s.count, room = s.room;
  int i = 0, j = 0, o = 0, q = 0, c = 0, i3 = 0, j3 = 0;
  s.steps++;
  // the track round the point the flock follows: where it is, how it moves and how it turns (the last two taken
  // over the time the flock flies two thirds of its half-width), at s.lags moments from ahead of the point to behind it
  final Float64List tr = s.track; // JavaScript: G
  final int lags = s.lags, lead = s.lagLead; // JavaScript: J, lead
  final double each = s.lagEach, h = s.lagOver;
  for (j = 0; j < lags; j++) {
    final double u = t + (lead - j) * each;
    o = j * 9;
    _pathAt(s._path, u - h, s.round, tp0);
    _pathAt(s._path, u + h, s.round, tp1);
    _pathAt(s._path, u, s.round, tp);
    for (c = 0; c < 3; c++) {
      tr[o + c] = tp[c];
      tr[o + 3 + c] = (tp1[c] - tp0[c]) / (2 * h);
      tr[o + 6 + c] = (tp1[c] - 2 * tp[c] + tp0[c]) / (h * h);
    }
  }
  // Where each bird is along the stream: the place on the track nearest to it, so many seconds of flight behind
  // the point, or ahead of it.
  final bool loose = s.loose > 0;
  final double last = lags - 1.000001;
  final Float64List cost = s.cost, place = s.place, dir = s.dir; // dir: JavaScript's D
  double turn = 0.0;
  if (loose) {
    // A loose flock goes by which way the track runs as well: of two stretches of it that are about as near, a
    // bird is on the one that runs its way. (The track turns round within a few half-widths of itself, and an
    // eight crosses itself: to a bird far out of the stream the nearest stretch alone can be the wrong one.)
    turn = s.turn * s.wide * s.wide;
    for (j = 0; j < lags; j++) {
      q = j * 9;
      final double dl = math.sqrt(tr[q + 3] * tr[q + 3] + tr[q + 4] * tr[q + 4] + tr[q + 5] * tr[q + 5]) + 1e-18;
      dir[j * 3] = tr[q + 3] / dl;
      dir[j * 3 + 1] = tr[q + 4] / dl;
      dir[j * 3 + 2] = tr[q + 5] / dl;
    }
  }
  for (i = 0; i < n; i++) {
    o = i * 7;
    final double bx = a[o], by2 = a[o + 1], bz = a[o + 2];
    double best = 1e30, pl = 0.0, gx = 0.0, gy = 0.0, gz = 0.0, g2 = 0.0;
    int jb = 0;
    if (loose) {
      final double bv = turn / (math.sqrt(a[o + 3] * a[o + 3] + a[o + 4] * a[o + 4] + a[o + 5] * a[o + 5]) + 1e-12), hx = a[o + 3] * bv, hy = a[o + 4] * bv, hz = a[o + 5] * bv;
      for (j = 0; j < lags; j++) {
        q = j * 9;
        gx = tr[q] - bx;
        gy = tr[q + 1] - by2;
        gz = tr[q + 2] - bz;
        g2 = gx * gx + gy * gy + gz * gz - (hx * dir[j * 3] + hy * dir[j * 3 + 1] + hz * dir[j * 3 + 2]);
        cost[j] = g2;
        if (g2 < best) {
          best = g2;
          jb = j;
        }
      }
    } else {
      for (j = 0; j < lags; j++) {
        q = j * 9;
        gx = tr[q] - bx;
        gy = tr[q + 1] - by2;
        gz = tr[q + 2] - bz;
        g2 = gx * gx + gy * gy + gz * gz;
        cost[j] = g2;
        if (g2 < best) {
          best = g2;
          jb = j;
        }
      }
    }
    pl = jb.toDouble();
    if (jb > 0 && jb < lags - 1) {
      // between two of the track's moments: where the three nearest say the least is
      final double bow = cost[jb - 1] - 2 * best + cost[jb + 1];
      if (bow > 1e-30) pl += 0.5 * (cost[jb - 1] - cost[jb + 1]) / bow;
    }
    place[i] = pl < 0 ? 0.0 : (pl > last ? last : pl);
  }
  // The shape a loose flock is let take at this moment: how long (lam, and how fast that changes: lamV), how thin,
  // and with that how much room its birds keep (wider: the cube root of its volume, by Newton); the break that is
  // open, if one is: how far (cutA, in half-lengths of the stream to either side, changing by cutV), how far its
  // rear part is held back (cutR, cutRV), where (cutX, from the middle of the stream) and how wide the gap is with
  // its edges (cutW, cutE); and how much farther behind its point the stream is asked to be (behind, behindV).
  double lam = 1.0, lamV = 0.0, thin = 1.0, wider = 1.0, cutA = 0.0, cutV = 0.0, cutR = 0.0, cutRV = 0.0, cutZ = 0.0, cutX = 0.0, cutW = 1.0, cutE = 0.0, cutM = 0.0, mid = 0.0, gF = 0.0, gR = 0.0, behind = 0.0, behindV = 0.0;
  double ease = 0.0, bulge = 0.0; // set where the flock is loose, and read only there
  final Float64List swell = s.swell;
  if (loose) {
    // the middle of the stream: a bird's place is taken from it, so the flock as a whole is where it would be anyway
    double sum = 0.0;
    final double lagT1 = each / s.lagT;
    for (i = 0; i < n; i++) {
      sum += place[i];
    }
    mid = (sum / n - lead) * lagT1;
    // what the round asks of it at this moment: so much longer, so much room, and the break that is open
    final double u1 = 0.62 * skyBirdSin(s.lenRate[0] * t + s.lenAt[0]) + 0.38 * skyBirdSin(s.lenRate[1] * t + s.lenAt[1]);
    final double d1 = 0.62 * s.lenRate[0] * skyBirdCos(s.lenRate[0] * t + s.lenAt[0]) + 0.38 * s.lenRate[1] * skyBirdCos(s.lenRate[1] * t + s.lenAt[1]);
    final double u2 = 0.62 * skyBirdSin(s.volRate[0] * t + s.volAt[0]) + 0.38 * skyBirdSin(s.volRate[1] * t + s.volAt[1]);
    final double longer = s.lenBy * (0.55 * u1 + 0.45 * u1 * u1);
    double lean = 0.0;
    final int kq = ((k % s.kk) + s.kk) % s.kk; // JavaScript: kk
    double held = s.back[kq], heldV = (s.back[kq + 1 < s.kk ? kq + 1 : 0] - held) / dt;
    // the break: how far it is open (cutA, in half-lengths of the stream to either side), and how far its rear
    // part is held back (cutR). Opening, the rear part falls back by all of it. Closing, the rear part stays where
    // it is and the part ahead falls back to it; and from then on both regain their place, slowly.
    if (k >= 0) {
      for (c = 0; c < s.cuts.length; c++) {
        final SkyFlockCut c1 = s.cuts[c];
        if (t <= c1.from || t >= c1.end) continue;
        final double w1 = (t - c1.from) / c1.open, t2 = t - c1.from - c1.open - c1.hold, w2 = t2 / c1.shut;
        if (w1 < 1) {
          cutA = c1.most * w1 * w1 * (3 - 2 * w1);
          cutV = c1.most * 6 * w1 * (1 - w1) / c1.open;
          cutR = cutA;
          cutRV = cutV;
        } else if (t2 <= 0) {
          cutA = cutR = c1.most;
        } else {
          if (w2 < 1) {
            cutA = c1.most * (1 - w2 * w2 * (3 - 2 * w2));
            cutV = -c1.most * 6 * w2 * (1 - w2) / c1.shut;
          }
          cutRV = -s.regain / (2 * s.lagT);
          cutR = c1.most + cutRV * t2;
          if (cutR < 0) {
            cutR = cutRV = 0.0;
          }
        }
        cutZ = c1.at;
      }
    }
    if (cutR > 0) {
      // where it parts: so far from the middle of the stream, measured by how far the birds are spread along it
      // at this moment, so that each part gets its share of them whatever the flock's length is. A flock that is
      // short along its stream parts by less (s.cutLong: the spread from which a break has its whole depth; the
      // spread without the gap is taken from the two sides of that place).
      double sum2 = 0.0, sA = 0.0, qA = 0.0, sB = 0.0, qB = 0.0, xl = 0.0;
      int nA = 0, nB = 0;
      for (i = 0; i < n; i++) {
        xl = (place[i] - lead) * lagT1 - mid;
        sum2 += xl * xl;
      }
      cutX = cutZ * math.sqrt(sum2 / n);
      for (i = 0; i < n; i++) {
        xl = (place[i] - lead) * lagT1 - mid;
        if (xl < cutX) {
          nA++;
          sA += xl;
          qA += xl * xl;
        } else {
          nB++;
          sB += xl;
          qB += xl * xl;
        }
      }
      final double pA = nA / n, pB = nB / n;
      double by1 = (nA != 0 ? qA - sA * sA / nA : 0.0) + (nB != 0 ? qB - sB * sB / nB : 0.0);
      by1 = by1 > 0 ? math.sqrt(by1 / n / (pA * pA * pA + pB * pB * pB)) / s.cutLong : 0.0; // (birds all at one place: no spread, not the root of a hair under nought)
      by1 = by1 < s.cutShort ? s.cutShort : (by1 > 1 ? 1.0 : by1);
      cutA *= by1;
      cutV *= by1;
      cutR *= by1;
      cutRV *= by1;
      lean = pA - pB;
    }
    // How loose it may be at this moment (ease). A flock flies its turns wider than its point and so farther, and
    // makes that up by flying faster: the tighter its track and its room, the more, and the farther behind its
    // point it sits by itself. A flock that sits far behind has no speed and no turn to spare, and the track is
    // read only so far behind the point. So it is as loose as it sits near its point: by where its middle is,
    // less what is asked of it here. All of the looseness up to s.easeFrom lengths behind, none from s.easeTo.
    // And it is as loose as the turn it is in leaves it room to be (pressed): how hard the track turns over the
    // stretch the stream lies on, against the hardest turn the flock is laid out for, by the speed, squared, that
    // it flies at where it sits by itself. All of the looseness up to s.pressFrom, none from s.pressTo. The less
    // of the two counts. (s.eased: for the checks, which report how loose the flocks were let be.)
    ease = (s.easeTo - (mid - s.heads * longer - held - 2 * cutR + cutA * (1 + lean))) / (s.easeTo - s.easeFrom);
    ease = ease < 0 ? 0.0 : (ease > 1 ? 1.0 : ease);
    final double pace0 = 1 + s.gather * (mid - s.heads * longer - held - 2 * cutR + cutA * (1 + lean));
    double turns = 0.0;
    for (j = 0; j < lags; j++) {
      q = j * 9;
      turns += math.sqrt(tr[q + 6] * tr[q + 6] + tr[q + 7] * tr[q + 7] + tr[q + 8] * tr[q + 8]);
    }
    final double pressed = pace0 * pace0 * turns / (lags * s.hard), ease2 = (s.pressTo - pressed) / (s.pressTo - s.pressFrom);
    if (ease2 < ease) ease = ease2 < 0 ? 0.0 : ease2;
    s.eased = ease;
    lam = 1 + ease * longer;
    lamV = ease * s.lenBy * (0.55 + 0.9 * u1) * d1;
    cutA *= ease;
    cutV *= ease;
    cutR *= ease;
    cutRV *= ease;
    held *= ease;
    heldV *= ease;
    // never wider than it is laid out: the room beside its track, in the turns and at the frame's edges, is
    // measured for that. It is thinner or fuller by being narrower or longer.
    double vol = 1 + ease * s.volBy * u2 * (0.75 + 0.25 * u2);
    vol = vol < 0.4 ? 0.4 : vol;
    thin = math.sqrt(vol / lam);
    thin = thin < 0.55 ? 0.55 : (thin > 1 ? 1.0 : thin);
    vol = lam * thin * thin;
    for (c = 0; c < 8; c++) {
      wider = (2 * wider + vol / (wider * wider)) / 3;
    }
    if (cutA > 0) {
      cutW = cutA > 0.02 ? cutA : 0.02;
      final double w0 = cutA / 0.1;
      cutE = w0 >= 1 ? 1.0 : w0 * w0 * (3 - 2 * w0);
      // the middle of what is ahead of the break and of what is behind it, each from where it is asked to be
      double sS = 0.0, sF = 0.0, nF = 0.0, sR = 0.0, nR = 0.0;
      for (i = 0; i < n; i++) {
        double xl = (place[i] - lead) * lagT1 - mid;
        double s1 = (xl - cutX) / cutW;
        s1 = s1 < -1 ? -1.0 : (s1 > 1 ? 1.0 : s1);
        sS += s1;
        xl -= cutA * s1;
        sF += (1 - s1) * xl;
        nF += 1 - s1;
        sR += (1 + s1) * xl;
        nR += 1 + s1;
      }
      cutM = -sS / n;
      gF = nF > 1e-9 ? (sF / nF - cutA * cutM) / lam : 0.0;
      gR = nR > 1e-9 ? (sR / nR - cutA * cutM) / lam : 0.0;
    }
    // how much farther behind the point the middle of the stream is asked to be: the head keeps its place as the
    // stream is drawn out, the flock is held back by what it has yet to regain, and by its break (the rear part
    // by all of that, the part ahead by what the break has closed by)
    behind = s.heads * (lam - 1) + held + 2 * cutR - cutA * (1 + cutM);
    behindV = s.heads * lamV + heldV + 2 * cutRV - cutV * (1 + cutM);
    // how the outline narrows along the stream, and which way it bends, at each of the track's moments
    final Float64List br = s.bulgeRate, ba = s.bulgeAt, bt = s.bulgeTurn; // JavaScript: BR, BA, BT
    bulge = ease * s.bulge;
    for (j = 0; j < lags; j++) {
      final double bl = (j - lead) * each / s.lagT;
      swell[j * 3] = 0.6 * skyBirdSin(br[0] * t - bt[0] * bl + ba[0]) + 0.4 * skyBirdSin(br[1] * t - bt[1] * bl + ba[1]);
      swell[j * 3 + 1] = 0.6 * skyBirdSin(br[2] * t - bt[2] * bl + ba[2]) + 0.4 * skyBirdSin(br[3] * t - bt[3] * bl + ba[3]);
      swell[j * 3 + 2] = 0.6 * skyBirdSin(br[4] * t - bt[4] * bl + ba[4]) + 0.4 * skyBirdSin(br[5] * t - bt[5] * bl + ba[5]);
    }
  }
  // the birds near each bird. They are sorted into cells as wide as a bird looks round it (s.reach: farther in a
  // loose flock that has more room at this moment), so that a bird is compared only with the birds of its own
  // cell and of the cells round it: the cost grows with the number of birds, not with its square. The order they
  // are taken in is fixed by where they are, so the sums are the same on every machine.
  acc.fillRange(0, acc.length, 0.0);
  sumP.fillRange(0, sumP.length, 0.0);
  sumV.fillRange(0, sumV.length, 0.0);
  count.fillRange(0, count.length, 0.0);
  double cell = s.near * wider, x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
  for (i = 0; i < n; i++) {
    o = i * 7;
    if (a[o] < x0) x0 = a[o];
    if (a[o] > x1) x1 = a[o];
    if (a[o + 1] < y0) y0 = a[o + 1];
    if (a[o + 1] > y1) y1 = a[o + 1];
    if (a[o + 2] < z0) z0 = a[o + 2];
    if (a[o + 2] > z1) z1 = a[o + 2];
  }
  double nxD = 0.0, nyD = 0.0, nzD = 0.0; // the JavaScript's nx, ny, nz while they are being found: numbers, so that no count can pass what a whole number holds
  for (c = 0; c < 64; c++) {
    // (64 doublings hold any flock: the search ends whatever it is given)
    nxD = ((x1 - x0) / cell).floorToDouble() + 1;
    nyD = ((y1 - y0) / cell).floorToDouble() + 1;
    nzD = ((z1 - z0) / cell).floorToDouble() + 1;
    if (nxD * nyD * nzD <= _birdCells) break;
    cell *= 2;
  }
  final double nearBy = s.near * wider, near2 = nearBy * nearBy, half = s.apart / 2 * wider, push = s.push;
  s.reach = nearBy;
  Int32List pairs = s.pairs;
  Float64List gaps = s.gaps;
  int most2 = pairs.length >> 1, m = 0, w = 0;
  // A flock whose places are no longer numbers, or one of no birds, has no cells (in JavaScript the loops below
  // then do not run, and no bird is near another): the same here, without asking a whole number of what is not one.
  if (nxD * nyD * nzD <= _birdCells && nxD >= 1 && nyD >= 1 && nzD >= 1) {
    final int nx = nxD.toInt(), ny = nyD.toInt(), nz = nzD.toInt(), cells = nx * ny * nz;
    final Int32List start = s.cellStart, next = s.cellNext, cellOf = s.cellOf, order = s.order;
    int cx = 0, cy = 0, cz = 0, ii = 0, jj = 0;
    for (c = 0; c <= cells; c++) {
      start[c] = 0;
    }
    for (i = 0; i < n; i++) {
      o = i * 7;
      c = (((a[o + 2] - z0) / cell).floor() * ny + ((a[o + 1] - y0) / cell).floor()) * nx + ((a[o] - x0) / cell).floor();
      cellOf[i] = c;
      start[c + 1]++;
    }
    for (c = 0; c < cells; c++) {
      start[c + 1] += start[c];
      next[c] = start[c];
    }
    for (i = 0; i < n; i++) {
      c = cellOf[i];
      order[next[c]] = i;
      next[c]++;
    }
    for (cz = 0; cz < nz; cz++) {
      for (cy = 0; cy < ny; cy++) {
        for (cx = 0; cx < nx; cx++) {
          c = (cz * ny + cy) * nx + cx;
          final int s0 = start[c], e0 = start[c + 1];
          if (s0 == e0) continue;
          for (w = 0; w < 42; w += 3) {
            final int xc = cx + _birdRoundCells[w], yc = cy + _birdRoundCells[w + 1], zc = cz + _birdRoundCells[w + 2]; // JavaScript: X, Y, Z
            if (xc < 0 || xc >= nx || yc < 0 || yc >= ny || zc >= nz) continue;
            final int c2 = (zc * ny + yc) * nx + xc, s2 = start[c2], e2 = start[c2 + 1];
            if (s2 == e2) continue;
            for (ii = s0; ii < e0; ii++) {
              i = order[ii];
              o = i * 7;
              i3 = i * 3;
              final double xi = a[o], yi = a[o + 1], zi = a[o + 2];
              for (jj = w != 0 ? s2 : ii + 1; jj < e2; jj++) {
                j = order[jj];
                q = j * 7;
                final double dx = a[q] - xi, dy = a[q + 1] - yi, dz = a[q + 2] - zi, d2 = dx * dx + dy * dy + dz * dz;
                if (d2 >= near2) continue;
                final double by = 1 - d2 / near2, d = math.sqrt(d2) + 1e-9;
                j3 = j * 3;
                count[i] += by;
                count[j] += by;
                final double ex = by * (a[q + 3] - a[o + 3]), ey = by * (a[q + 4] - a[o + 4]), ez = by * (a[q + 5] - a[o + 5]);
                sumV[i3] += ex;
                sumV[i3 + 1] += ey;
                sumV[i3 + 2] += ez;
                sumV[j3] -= ex;
                sumV[j3 + 1] -= ey;
                sumV[j3 + 2] -= ez;
                if (m == most2) {
                  // the list of pairs is full: twice as long
                  most2 *= 2;
                  final Int32List morePairs = Int32List(most2 * 2);
                  morePairs.setRange(0, pairs.length, pairs);
                  s.pairs = morePairs;
                  pairs = morePairs;
                  final Float64List moreGaps = Float64List(most2 * 4);
                  moreGaps.setRange(0, gaps.length, gaps);
                  s.gaps = moreGaps;
                  gaps = moreGaps;
                }
                pairs[m * 2] = i;
                pairs[m * 2 + 1] = j;
                gaps[m * 4] = dx / d;
                gaps[m * 4 + 1] = dy / d;
                gaps[m * 4 + 2] = dz / d;
                gaps[m * 4 + 3] = 1 - d / nearBy;
                m++;
                final double apart = half * (room[i] + room[j]);
                if (d2 < apart * apart) {
                  final double v = 1 - d / apart, f = push * v * (1 + 3 * v * v) / d;
                  acc[i3] -= dx * f;
                  acc[i3 + 1] -= dy * f;
                  acc[i3 + 2] -= dz * f;
                  acc[j3] += dx * f;
                  acc[j3 + 1] += dy * f;
                  acc[j3 + 2] += dz * f;
                }
              }
            }
          }
        }
      }
    }
  }
  // the room each bird has: with more birds near it than it wants it is pressed away from each of them, with
  // fewer it is drawn to them. Two birds press on each other by what both feel, so the push is the same on both:
  // the flock is squeezed where it is led into a turn and spreads again after it, as a body of water would.
  final double full = s.full, press = s.press, draw = -s.draw;
  final Float64List tight = s.tight;
  for (i = 0; i < n; i++) {
    final double cnt = (count[i] - full) / full;
    sumP[i * 3] = sumP[i * 3 + 1] = sumP[i * 3 + 2] = 0.0;
    tight[i] = cnt < draw ? draw : (cnt > 3 ? 3.0 : cnt);
  }
  for (w = 0; w < m; w++) {
    i = pairs[w * 2];
    j = pairs[w * 2 + 1];
    i3 = i * 3;
    j3 = j * 3;
    final double u = gaps[w * 4 + 3], f = press * (tight[i] + tight[j]) * u * u, fx = gaps[w * 4] * f, fy = gaps[w * 4 + 1] * f, fz = gaps[w * 4 + 2] * f;
    sumP[i3] -= fx;
    sumP[i3 + 1] -= fy;
    sumP[i3 + 2] -= fz;
    sumP[j3] += fx;
    sumP[j3 + 1] += fy;
    sumP[j3 + 2] += fz;
  }
  final double margin = s.margin, wall = s.wall, far = s.far, deep = s.deep, most = s.most, wide2 = s.wide * s.wide, flat = wide2 / (s.tall * s.tall); // margin: JavaScript's M
  double gust = s.gust, wave = s.wave, e = 0.0;
  if (loose) {
    // more unrest in a loose flock, and a higher wave
    gust *= 1 + s.gustBy * ease;
    final double top = s.waveTop * s.hard;
    wave *= 1 + s.waveBy * ease;
    if (wave > top) wave = top > s.wave ? top : s.wave;
  }
  final double wave0 = s.waveRate[0] * t + s.waveAt[0], wave1 = s.waveRate[1] * t + s.waveAt[1];
  double back(double edge) {
    final double r = 1 - edge / margin;
    return wall * (r > 2 ? 4.0 : r * r);
  }

  final Float64List gustRate = s.gustRate, gustAt = s.gustAt; // JavaScript: R3, Q
  for (i = 0; i < n; i++) {
    o = i * 7;
    i3 = i * 3;
    final double x = a[o], y = a[o + 1], z = a[o + 2];
    double vx = a[o + 3], vy = a[o + 4], vz = a[o + 5], ax = 0.0, ay = 0.0, az = 0.0;
    // what a bird chooses to do: keep the room it wants, fly the way the birds near it fly ...
    final double cnt = count[i];
    if (cnt > 1e-9) {
      ax = sumP[i3] + s.same * sumV[i3] / cnt;
      ay = sumP[i3 + 1] + s.same * sumV[i3 + 1] / cnt;
      az = sumP[i3 + 2] + s.same * sumV[i3 + 2] / cnt;
    }
    // ... keep to the track. It goes by the track at its place in the stream: where it runs, which way, and how
    // it turns. So a turn passes down the stream from its head to its tail, as the stream reaches it.
    double p = place[i];
    final double lag = (p - lead) * each;
    j = p.floor();
    p -= j;
    q = j * 9;
    final double rx = tr[q] + (tr[q + 9] - tr[q]) * p, ry = tr[q + 1] + (tr[q + 10] - tr[q + 1]) * p, rz = tr[q + 2] + (tr[q + 11] - tr[q + 2]) * p;
    final double rvx = tr[q + 3] + (tr[q + 12] - tr[q + 3]) * p, rvy = tr[q + 4] + (tr[q + 13] - tr[q + 4]) * p, rvz = tr[q + 5] + (tr[q + 14] - tr[q + 5]) * p;
    final double rax = tr[q + 6] + (tr[q + 15] - tr[q + 6]) * p, ray = tr[q + 7] + (tr[q + 16] - tr[q + 7]) * p, raz = tr[q + 8] + (tr[q + 17] - tr[q + 8]) * p;
    double ox = x - rx, oy = y - ry, oz = z - rz;
    final double rv2 = rvx * rvx + rvy * rvy + rvz * rvz + 1e-18;
    final double onTrack = (ox * rvx + oy * rvy + oz * rvz) / rv2; // JavaScript: on
    ox -= onTrack * rvx;
    oy -= onTrack * rvy;
    oz -= onTrack * rvz; // off the track: sideways and up or down, not along it
    // the stream is wider than it is tall, and banked as its birds are: across it (level, to the right of the
    // track, the inside of a turn lower) and up through it
    final double rh = math.sqrt(rvx * rvx + rvy * rvy) + 1e-12, nx0 = rvy / rh, ny0 = -rvx / rh, lean0 = (rax * nx0 + ray * ny0) * s.roll, cb = 1 / math.sqrt(1 + lean0 * lean0), sb = lean0 * cb;
    final double os = (ox * nx0 + oy * ny0) * cb - oz * sb, ou = (ox * nx0 + oy * ny0) * sb + oz * cb;
    double out = math.sqrt((os * os + ou * ou * flat) / wide2) / thin + 1e-9; // how far out it is, in half-widths of the stream as it is now
    if (loose) {
      // ... and there: its outline swells and narrows along it, and bends to one side or up
      final double ro = math.sqrt(os * os + ou * ou * flat) + 1e-12;
      double sw = 1 + bulge * (0.6 * (swell[j * 3] + (swell[j * 3 + 3] - swell[j * 3]) * p) + 0.4 * ((swell[j * 3 + 1] + (swell[j * 3 + 4] - swell[j * 3 + 1]) * p) * os + (swell[j * 3 + 2] + (swell[j * 3 + 5] - swell[j * 3 + 2]) * p) * ou * math.sqrt(flat)) / ro);
      if (sw * thin > 1) sw = 1 / thin;
      out /= sw;
    }
    final double lost = out > s.lost ? (out < s.lostBy ? (out - s.lost) / (s.lostBy - s.lost) : 1.0) : 0.0;
    final double hold = out > s.free ? s.hold * (1 - s.free / out) * (s.keen[i] + 2 * lost) : 0.0;
    final double hs = hold * os, hu = hold * ou * flat;
    // its own speed: a bird behind the middle of the stream flies faster and one ahead of it slower, the more
    // the farther: the stream keeps its length, and a bird left behind catches up
    final double later = lag / s.lagT; // JavaScript: late
    double from = later, drive = 0.0, ahead = s.ahead, sc1 = 0.0;
    if (loose) {
      // a loose flock: where the bird would be in the flock as it is laid out, and how fast the place it is asked
      // to be at moves along the stream
      double xs = later - mid;
      if (cutA > 0) {
        sc1 = (xs - cutX) / cutW;
        sc1 = sc1 < -1 ? -1.0 : (sc1 > 1 ? 1.0 : sc1);
      }
      xs = (xs - cutA * (sc1 + cutM)) / lam;
      drive = s.lagT * (lamV * xs + cutV * (sc1 + cutM) + behindV);
      from = mid - behind + xs + s.partHold * cutE * 0.5 * ((1 - sc1) * gF + (1 + sc1) * gR);
    }
    double pace = 1 + s.gather * (from < -1.5 ? -1.5 : (from > 3 ? 3.0 : from)) - drive;
    if (loose) {
      if (cutA > 0 && sc1 > -1 && sc1 < 1) pace -= s.cutPush * cutE * sc1 * (2 - (sc1 < 0 ? -sc1 : sc1)); // in the gap of a break: out of it, to the nearer side
      pace = pace < 0.55 ? 0.55 : (pace > 1.6 ? 1.6 : pace);
      // The parts of a loose flock fly at very different speeds (one falling back, one regaining its place), and
      // a turn costs by the speed, squared: so each bird makes its share of the track's turn by its own speed.
      ahead *= pace * pace;
    }
    final double own = s.speed * s.fast[i] * pace, fo = own / math.sqrt(rv2);
    ax += (rvx * fo - vx) * s.follow - (hs * cb + hu * sb) * nx0;
    ay += (rvy * fo - vy) * s.follow - (hs * cb + hu * sb) * ny0;
    az += (rvz * fo - vz) * s.follow + hs * sb - hu * cb;
    // ... its own gusts: a slow drift through the flock, and quicker ones ...
    final int g9 = i * 9;
    final double g0 = gustRate[i * 3] * t, g1 = gustRate[i * 3 + 1] * t, g2 = gustRate[i * 3 + 2] * t;
    ax += gust * (0.35 * skyBirdSin(g0 + gustAt[g9]) + skyBirdSin(g1 + gustAt[g9 + 3]) + 0.6 * skyBirdSin(g2 + gustAt[g9 + 6]));
    ay += gust * (0.35 * skyBirdSin(g0 + gustAt[g9 + 1]) + skyBirdSin(g1 + gustAt[g9 + 4]) + 0.6 * skyBirdSin(g2 + gustAt[g9 + 7]));
    az += 0.3 * gust * (0.35 * skyBirdSin(g0 + gustAt[g9 + 2]) + skyBirdSin(g1 + gustAt[g9 + 5]) + 0.6 * skyBirdSin(g2 + gustAt[g9 + 8]));
    // ... and level flight: no more of all that than a bird turns of its own accord
    az -= s.level * (vz - rvz);
    double am = math.sqrt(ax * ax + ay * ay + az * az);
    if (am > most * (1 + lost)) {
      // a bird that has lost the flock turns harder
      am = most * (1 + lost) / am;
      ax *= am;
      ay *= am;
      az *= am;
    }
    // what it has to do comes on top, whole: keep apart ...
    double px = acc[i3], py = acc[i3 + 1], pz = acc[i3 + 2], pm = math.sqrt(px * px + py * py + pz * pz);
    if (pm > 3 * most) {
      pm = 3 * most / pm;
      px *= pm;
      py *= pm;
      pz *= pm;
    }
    ax += px;
    ay += py;
    az += pz;
    // ... turn back from the frame's edges and from the horizon, as the camera sees them, and from the near and far ends ...
    if (!s.dome) {
      final double sc = far / math.max(y, 0.2), wx = x * sc, wy = z * sc;
      e = s.a / 2 + wx;
      if (e < margin) ax += back(e);
      e = s.a / 2 - wx;
      if (e < margin) ax -= back(e);
      e = wy - s.floor;
      if (e < margin) az += back(e);
      e = s.b - wy;
      if (e < margin) az -= back(e);
      e = y - (far - deep);
      if (e < margin) ay += back(e);
      e = far + deep - y;
      if (e < margin) ay -= back(e);
    } else {
      final double sd = far / math.max(z, 0.2), dx2 = x * sd, dy2 = y * sd, rr = math.sqrt(dx2 * dx2 + dy2 * dy2) + 1e-9;
      e = s.a / 2 - rr;
      if (e < margin) {
        final double inw = back(e) / rr;
        ax -= dx2 * inw;
        ay -= dy2 * inw;
      }
      e = z - (far - deep);
      if (e < margin) az += back(e);
      e = far + deep - z;
      if (e < margin) az -= back(e);
    }
    // ... turn as the track turns where it is, and ride the wave that runs down the stream
    final double side = wave * (skyBirdSin(wave0 - s.waveTurn[0] * later) + 0.6 * skyBirdSin(wave1 - s.waveTurn[1] * later));
    ax += ahead * rax + side * nx0;
    ay += ahead * ray + side * ny0;
    az += ahead * raz + 0.4 * wave * skyBirdSin(wave1 - s.waveTurn[0] * later + 1.3);
    // a turn banks the bird: how hard it is pushed to its right, in the level plane (an arctangent, near enough)
    final double vh = math.sqrt(vx * vx + vy * vy) + 1e-12, leanB = (ax * vy - ay * vx) / vh / s.g; // leanB: the JavaScript's second `lean`
    double bank = leanB / (1 + 0.28 * leanB * leanB);
    if (leanB > 1) {
      bank = 1.5707963 - leanB / (leanB * leanB + 0.28);
    } else if (leanB < -1) {
      bank = -1.5707963 - leanB / (leanB * leanB + 0.28);
    }
    // that speed is the speed it makes along the track, so that a bird that weaves or swings wide keeps its place in the stream
    final double v0 = math.sqrt(vx * vx + vy * vy + vz * vz) + 1e-12, along = (vx * rvx + vy * rvy + vz * rvz) / math.sqrt(rv2), kv = s.pace * (own - (along > 0.6 * v0 ? along : 0.6 * v0)) / v0;
    vx += (ax + vx * kv) * dt;
    vy += (ay + vy * kv) * dt;
    vz += (az + vz * kv) * dt;
    final double v1 = math.sqrt(vx * vx + vy * vy + vz * vz) + 1e-12, lim = v1 < 0.7 * own ? 0.7 * own / v1 : (v1 > 1.5 * own ? 1.5 * own / v1 : 1.0);
    vx *= lim;
    vy *= lim;
    vz *= lim;
    b[o] = x + vx * dt;
    b[o + 1] = y + vy * dt;
    b[o + 2] = z + vz * dt;
    b[o + 3] = vx;
    b[o + 4] = vy;
    b[o + 5] = vz;
    b[o + 6] = a[o + 6] + (bank - a[o + 6]) * math.min(1.0, 3.5 * dt);
  }
}

/// flockSeek: brings a reader of the flock (the round itself, or its lead-in) to step k: r.a is the flock at k,
/// r.b at k + 1. Forwards it steps; backwards, or far ahead, it starts again from the nearest state that was kept.
void _flockSeek(SkyFlock s, _FlockReader r, int k) {
  if (r.ready && r.k == k) return;
  if (!r.ready || r.k > k || k - r.k > _birdKeep) {
    int origin = k >= 0 ? (k / _birdKeep).floor() * _birdKeep : (k >= -s.kf ? -s.kf : s.k0); // JavaScript: base
    while (s.kept[origin] == null) {
      origin = origin > 0 ? origin - _birdKeep : (origin > -s.kf ? -s.kf : s.k0);
    }
    if (!r.ready || r.k > k || r.k < origin) {
      final Float64List? from = s.kept[origin];
      if (from != null) r.a.setRange(0, r.a.length, from);
      r.k = origin;
      r.ready = true;
      _flockStep(s, r.a, r.b, origin);
    }
  }
  while (r.k < k) {
    final Float64List was = r.a;
    r.a = r.b;
    r.b = was;
    r.k++;
    if ((r.k == -s.kf || (r.k >= 0 && r.k % _birdKeep == 0)) && s.kept[r.k] == null) s.kept[r.k] = Float64List.fromList(r.a);
    _flockStep(s, r.a, r.b, r.k);
  }
}

/// Sorts list[lo..hi) by [order], in place: what a JavaScript typed array's subarray(lo, hi).sort(order) does.
/// The orders given to it here never call two different entries equal, so every way of sorting gives one result.
void _sortRange(Int32List list, int lo, int hi, _Order order) {
  final Int32List piece = list.sublist(lo, hi);
  piece.sort(order);
  list.setRange(lo, hi, piece);
}

/// flockPairs: which bird of the lead-in each bird is eased to when a round closes. The birds of a flock change
/// places all the time, so a round later a bird is somewhere else in the flock: easing each one back to its own
/// old place would draw the whole flock together and let it out again. Instead each is eased to the bird that is
/// nearest to it, halfway through the closing stretch: the two flocks are cut in two along their widest way,
/// half the birds to either side, each half in two again, and so on down to single birds, which are paired.
Int32List _flockPairs(SkyFlock s) {
  final Int32List? made = s._pair;
  if (made != null) return made;
  final int n = s.n;
  final _FlockReader r = _FlockReader(Float64List(n * 7), Float64List(n * 7));
  final int mid = s.kk - (s.kf >> 1);
  _flockSeek(s, r, mid);
  final Float64List fa = Float64List.fromList(r.a); // JavaScript: A
  _flockSeek(s, r, mid - s.kk);
  final Float64List fb = r.a; // JavaScript: B
  final Int32List ia = Int32List(n), ib = Int32List(n), pair = Int32List(n);
  int way = 0;
  for (int i = 0; i < n; i++) {
    ia[i] = ib[i] = i;
  }
  // by where they are along `way`, and two at the same place by their number: no two birds count as equal
  int byA(int p, int q) {
    final double d = fa[p * 7 + way] - fa[q * 7 + way];
    return d < 0 ? -1 : (d > 0 ? 1 : p - q);
  }

  int byB(int p, int q) {
    final double d = fb[p * 7 + way] - fb[q * 7 + way];
    return d < 0 ? -1 : (d > 0 ? 1 : p - q);
  }

  void cut(int lo, int hi) {
    if (hi - lo < 2) {
      if (hi > lo) pair[ia[lo]] = ib[lo];
      return;
    }
    double most = -1.0;
    for (int c = 0; c < 3; c++) {
      double least = 1e30, top = -1e30;
      for (int i = lo; i < hi; i++) {
        final double v = fa[ia[i] * 7 + c];
        if (v < least) least = v;
        if (v > top) top = v;
      }
      if (top - least > most) {
        most = top - least;
        way = c;
      }
    }
    _sortRange(ia, lo, hi, byA);
    _sortRange(ib, lo, hi, byB);
    final int half = (lo + hi) >> 1;
    cut(lo, half);
    cut(half, hi);
  }

  cut(0, n);
  s._pair = pair;
  return pair;
}

/// flockAt: the flock at time t (seconds, any size, either sign), into out: seven numbers a bird, as in flockStep.
/// s.ease says how far the round's closing has gone at that moment, 0..1: the birds are drawn by it too.
void _flockAt(SkyFlock s, double t, Float64List out) {
  final int kk = s.kk, n = s.n;
  final double u = t / s.round, kAt = (u - u.floorToDouble()) * kk; // kAt: JavaScript's kf
  final int k = math.min(kk - 1, kAt.floor());
  final double f = kAt - k;
  int i = 0, c = 0;
  _flockSeek(s, s._mainRead, k);
  final Float64List a = s._mainRead.a, b = s._mainRead.b;
  for (i = 0; i < n * 7; i++) {
    out[i] = a[i] + (b[i] - a[i]) * f;
  }
  s.ease = 0.0;
  if (kAt <= kk - s.kf) return;
  // the end of the round: each bird eased towards its partner at the same moment of the lead-in, one round earlier
  final double w = (kAt - (kk - s.kf)) / s.kf, h = w * w * w * (w * (6 * w - 15) + 10), dh = 30 * w * w * (1 - w) * (1 - w) / (s.kf * s.dt);
  final Int32List pair = _flockPairs(s);
  _flockSeek(s, s._leadRead, k - kk);
  s.ease = h;
  final Float64List la = s._leadRead.a, lb = s._leadRead.b;
  for (i = 0; i < n; i++) {
    final int o = i * 7, p = pair[i] * 7;
    for (c = 0; c < 3; c++) {
      final double dp = la[p + c] + (lb[p + c] - la[p + c]) * f - out[o + c], dv = la[p + 3 + c] + (lb[p + 3 + c] - la[p + 3 + c]) * f - out[o + 3 + c];
      out[o + c] += h * dp;
      out[o + 3 + c] += h * dv + dh * dp; // the heading is where the bird really goes
    }
    out[o + 6] += h * (la[p + 6] + (lb[p + 6] - la[p + 6]) * f - out[o + 6]);
  }
}

/// flockShape: the shape of the room a frame gives its flock, the frame's longer side over its shorter, taken down
/// to a step of _birdShapes. The room is not the frame's to the pixel, because a small preview is a pixel or so off
/// the proportions of the frame it previews, and a flock magnifies the smallest difference. With the steps where
/// they are, a preview shows the flight of the frame itself, and the room is never larger than the frame.
double skyFlockShape(double width, double height) {
  final double longer = width > height ? width / height : height / width;
  if (longer == double.infinity) return 1.0; // a frame with no width or no height has no shape (JavaScript would not come back from the steps below)
  double rung = 1.0, next = _birdShapes[0];
  while (next <= longer) {
    rung = next;
    next *= _birdShapes[1];
  }
  return rung;
}
