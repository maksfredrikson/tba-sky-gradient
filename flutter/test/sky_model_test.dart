// Checks the Dart port against numbers written by the JavaScript model (tools/build.cjs -> test/sky_vectors.json).
// Run from the folder that holds assets/sky/sky-table.bin and test/sky_vectors.json:
//   flutter test test/sky_model_test.dart
// Change the import below to where sky_model.dart lives in the app.

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' show Offset;

import 'package:flutter_test/flutter_test.dart';

import '../lib/sky/sky_model.dart';

double _d(dynamic v) => (v as num).toDouble();

// A look is written as its name, or as its base and what is changed in it (the polar lights and the birds).
SkyLook _look(dynamic v) {
  if (v is! Map<String, dynamic>) return v == 'measured' ? SkyLook.measured : SkyLook.tba;
  final SkyLook base = v['base'] == 'measured' ? SkyLook.measured : SkyLook.tba;
  double? d(String k) => v[k] == null ? null : _d(v[k]);
  int? n(String k) => v[k] == null ? null : (v[k] as num).toInt();
  Offset? at(String k) => v[k] == null ? null : Offset(_d((v[k] as List<dynamic>)[0]), _d((v[k] as List<dynamic>)[1]));
  return base.copyWith(
    aurora: d('aurora'),
    auroraActivity: d('auroraActivity'),
    auroraHeight: d('auroraHeight'),
    auroraFringe: d('auroraFringe'),
    auroraShift: d('auroraShift'),
    auroraPace: d('auroraPace'),
    auroraAt: at('auroraAt'),
    birds: n('birds'),
    birdSize: d('birdSize'),
    birdActivity: d('birdActivity'),
    birdChaos: d('birdChaos'),
    birdSeed: n('birdSeed'),
    birdAt: at('birdAt'),
    birdRange: d('birdRange'),
  );
}

SkyView _view(Map<String, dynamic>? v) {
  if (v == null) return const SkyView();
  return SkyView(
    mode: v['mode'] == 'dome' ? SkyViewMode.dome : SkyViewMode.window,
    heading: v['heading'] == null ? 0.0 : _d(v['heading']),
    compass: v['compass'] == null ? null : _d(v['compass']),
    top: v['top'] == null ? 90.0 : _d(v['top']),
    horizon: v['horizon'] == null ? 1.0 : _d(v['horizon']),
    ground: v['ground'] == null ? const <double>[0.102, 0.118, 0.137] : (v['ground'] as List<dynamic>).map(_d).toList(),
    groundSoft: v['groundSoft'] == null ? 0.12 : _d(v['groundSoft']),
    lift: v['lift'] == null ? 0.0 : _d(v['lift']),
  );
}

SkyScene _scene(Map<String, dynamic> sc) {
  return SkyScene(
    hour: _d(sc['hour']),
    latitude: sc['latitude'] == null ? 40.0 : _d(sc['latitude']),
    dayOfYear: sc['dayOfYear'] == null ? 80 : (sc['dayOfYear'] as num).toInt(),
    look: _look(sc['look']),
    view: _view(sc['view'] as Map<String, dynamic>?),
    time: sc['time'] == null ? 0.0 : _d(sc['time']),
    timeLoop: sc['timeLoop'] == null ? 0.0 : _d(sc['timeLoop']),
    trail: sc['trail'] == null ? 0.0 : _d(sc['trail']),
  );
}

Matcher _near(double expected, [double slack = 2e-5]) => closeTo(expected, slack + expected.abs() * slack);

void main() {
  final Uint8List bytes = File('assets/sky/sky-table.bin').readAsBytesSync();
  final SkyModel model = SkyModel.fromBytes(ByteData.sublistView(bytes));
  final Map<String, dynamic> vectors = jsonDecode(File('test/sky_vectors.json').readAsStringSync()) as Map<String, dynamic>;
  final List<dynamic> cases = vectors['cases'] as List<dynamic>;

  for (final dynamic raw in cases) {
    final Map<String, dynamic> c = raw as Map<String, dynamic>;
    final Map<String, dynamic> sc = c['scene'] as Map<String, dynamic>;
    test('the same numbers as the JavaScript for ${jsonEncode(sc)}', () {
      final SkyScene scene = _scene(sc);
      final double w = _d(c['width']), h = _d(c['height']);

      final SunPosition sun = SkyModel.sunPosition(hour: scene.hour, latitude: scene.latitude, dayOfYear: scene.dayOfYear);
      expect(sun.elevation, _near(_d(c['sun']['elevation'])));
      expect(sun.azimuth, _near(_d(c['sun']['azimuth'])));

      final SkyMoment moment = model.prepare(sun.elevation, scene.look);
      expect(moment.key, _near(_d(c['key'])));
      expect(moment.contrast, _near(_d(c['contrast'])));
      expect(moment.cdPerUnit, _near(_d(c['cdPerUnit']), 1e-4));
      final List<int> skyAt = <int>[0, 15, 16, 77, 143], mieAt = <int>[0, 8, 15];
      for (int i = 0; i < skyAt.length; i++) {
        expect(moment.sky[skyAt[i] * 4 + 2], _near(_d(c['skyLog'][i])), reason: 'sky log colour ${skyAt[i]}');
      }
      for (int i = 0; i < mieAt.length; i++) {
        expect(moment.mie[mieAt[i] * 4], _near(_d(c['mieLog'][i])), reason: 'glow log colour ${mieAt[i]}');
      }

      final SkyUniforms u = model.uniforms(moment, scene.view, w, h, sunAzimuth: sun.azimuth);
      final Float32List packed = u.pack();
      expect(packed.length, 688);
      final List<dynamic> wantPacked = c['packed'] as List<dynamic>;
      for (int i = 0; i < wantPacked.length; i++) {
        expect(packed[i], _near(_d(wantPacked[i]), 1e-4), reason: 'uniform float $i');
      }

      final List<double> px = <double>[0.0, 0.0, 0.0, 1.0];
      for (final dynamic p in c['pixels'] as List<dynamic>) {
        model.shade(u, _d(p['x']), _d(p['y']), px);
        for (int ch = 0; ch < 4; ch++) {
          expect(px[ch], closeTo(_d(p['rgba'][ch]), 2e-5), reason: 'pixel ${p['x']}, ${p['y']} channel $ch');
        }
      }

      if (c['stops'] != null) {
        final List<dynamic> want = c['stops'] as List<dynamic>;
        final List<SkyStop> got = model.stops(moment, scene.view, count: want.length, sunAzimuth: sun.azimuth);
        for (int i = 0; i < want.length; i++) {
          final int rgb = int.parse((want[i] as String).substring(1), radix: 16);
          // a channel may differ by one where the value sits on a rounding edge
          expect(((got[i].color.r * 255).round() - ((rgb >> 16) & 255)).abs(), lessThanOrEqualTo(1), reason: 'stop $i red');
          expect(((got[i].color.g * 255).round() - ((rgb >> 8) & 255)).abs(), lessThanOrEqualTo(1), reason: 'stop $i green');
          expect(((got[i].color.b * 255).round() - (rgb & 255)).abs(), lessThanOrEqualTo(1), reason: 'stop $i blue');
        }
      }
    });
  }

  // The stars: how many dots a frame has, and where, how large, what colour and how strong a sample of them is.
  // x, y and sigma are in logical pixels; the frame's device pixel ratio is part of the case.
  for (final dynamic raw in vectors['stars'] as List<dynamic>) {
    final Map<String, dynamic> c = raw as Map<String, dynamic>;
    final Map<String, dynamic> sc = c['scene'] as Map<String, dynamic>;
    test('the same stars as the JavaScript for ${jsonEncode(sc)} at ${c['width']} x ${c['height']}', () {
      final SkyStars? stars = model.starsOf(_scene(sc), _d(c['width']), _d(c['height']), pixelRatio: _d(c['pixelRatio']));
      expect(stars?.count ?? 0, (c['count'] as num).toInt(), reason: 'how many dots');
      if (stars == null) return;
      expect(stars.live, c['live'] as bool, reason: 'whether the shimmer can be seen');
      for (final dynamic entry in c['dots'] as List<dynamic>) {
        final Map<String, dynamic> dot = entry as Map<String, dynamic>;
        final int at = (dot['dot'] as num).toInt();
        final List<dynamic> want = dot['numbers'] as List<dynamic>;
        for (int k = 0; k < 7; k++) {
          expect(stars.data[at * 7 + k], _near(_d(want[k]), 1e-4), reason: 'dot $at, number $k (x, y, sigma, r, g, b, alpha)');
        }
      }
    });
  }

  // The polar lights: every number their shader takes, in its order. The frame's device pixel ratio is part of the
  // case: the lights are worked out in device pixels.
  for (final dynamic raw in vectors['lights'] as List<dynamic>) {
    final Map<String, dynamic> c = raw as Map<String, dynamic>;
    final Map<String, dynamic> sc = c['scene'] as Map<String, dynamic>;
    test('the same polar lights as the JavaScript for ${jsonEncode(sc)} at ${c['width']} x ${c['height']}', () {
      final SkyAurora? lights = model.auroraOf(_scene(sc), _d(c['width']), _d(c['height']), pixelRatio: _d(c['pixelRatio']));
      final List<dynamic>? want = c['packed'] as List<dynamic>?;
      expect(lights == null, want == null, reason: 'whether there are lights to draw');
      if (lights == null || want == null) return;
      expect(lights.live, c['live'] as bool, reason: 'whether their movement can be seen');
      expect(lights.seen, closeTo(_d(c['seen']), 1e-4), reason: 'the most they could add to the picture');
      final Float32List packed = lights.pack();
      expect(packed.length, SkyAurora.floatCount);
      expect(packed.length, want.length);
      for (int i = 0; i < want.length; i++) {
        expect(packed[i], _near(_d(want[i]), 1e-4), reason: 'uniform float $i');
      }
    });
  }

  // The birds. First the flight itself: seven numbers a bird (where it is, where it is heading, how it banks), which
  // have to come out the same to the last digits, because a flock magnifies the smallest difference. Then what is
  // drawn of it: 24 numbers a bird, in device pixels.
  for (final dynamic raw in vectors['flocks'] as List<dynamic>) {
    final Map<String, dynamic> c = raw as Map<String, dynamic>;
    final Map<String, dynamic> sc = c['scene'] as Map<String, dynamic>;
    test('the same birds as the JavaScript for ${jsonEncode(sc)} at ${c['width']} x ${c['height']}', () {
      final SkyScene scene = _scene(sc);
      final double w = _d(c['width']), h = _d(c['height']);
      final SkyFlockAsk? ask = SkyModel.flockAsk(scene.look, scene.view, w, h, timeLoop: scene.timeLoop);
      expect(ask, isNotNull);
      final SkyFlock flock = SkyModel.flockOf(ask!);
      expect(flock.n, (c['n'] as num).toInt(), reason: 'how many birds fly');
      expect(flock.round, closeTo(_d(c['round']), 1e-12), reason: 'the length of a round');
      final Float64List now = Float64List(flock.n * 7);
      for (final dynamic entry in c['flight'] as List<dynamic>) {
        final Map<String, dynamic> moment = entry as Map<String, dynamic>;
        flock.at(_d(moment['time']), now);
        expect(flock.ease, closeTo(_d(moment['ease']), 1e-12), reason: 'how far the round has closed at ${moment['time']} s');
        for (final dynamic b in moment['birds'] as List<dynamic>) {
          final int at = ((b as Map<String, dynamic>)['bird'] as num).toInt();
          final List<dynamic> want = b['numbers'] as List<dynamic>;
          for (int k = 0; k < 7; k++) {
            expect(now[at * 7 + k], closeTo(_d(want[k]), 1e-9), reason: 'bird $at at ${moment['time']} s, number $k (x, y, z, heading x, y, z, bank)');
          }
        }
      }
      final SkyBirds? birds = model.birdsOf(scene, w, h, pixelRatio: _d(c['pixelRatio']));
      expect(birds?.count ?? 0, (c['count'] as num).toInt(), reason: 'how many birds are drawn');
      if (birds == null) return;
      final List<dynamic> clip = c['clip'] as List<dynamic>;
      expect(birds.dome, _d(clip[0]) > 0.5, reason: 'a disc or a window');
      expect(birds.cx, _near(_d(clip[1]), 1e-5));
      expect(birds.cy, _near(_d(clip[2]), 1e-5));
      expect(birds.edge, _near(_d(clip[3]), 1e-5), reason: 'where the horizon cuts them off');
      for (final dynamic entry in c['drawn'] as List<dynamic>) {
        final int at = ((entry as Map<String, dynamic>)['bird'] as num).toInt();
        final List<dynamic> want = entry['numbers'] as List<dynamic>;
        for (int k = 0; k < kSkyBirdNumbers; k++) {
          expect(birds.data[at * kSkyBirdNumbers + k], _near(_d(want[k]), 2e-4), reason: 'bird $at, number $k (seven points, six half-widths, r, g, b, alpha)');
        }
      }
    });
  }

  // The birds as triangles: the corners and colours of a bird's mesh.
  test('the same triangles for a bird as the JavaScript', () {
    final List<dynamic> meshes = vectors['mesh'] as List<dynamic>;
    final Float32List positions = Float32List(kSkyBirdCorners * 2 * 2);
    final Int32List colors = Int32List(kSkyBirdCorners * 2);
    final Uint16List indices = Uint16List(kSkyBirdIndices * 2);
    for (int m = 0; m < meshes.length; m++) {
      // two birds in one call: this one and the next, so that the second bird's place in the lists is checked too
      final Map<String, dynamic> c = meshes[m] as Map<String, dynamic>, next = meshes[(m + 1) % meshes.length] as Map<String, dynamic>;
      final Float32List two = Float32List.fromList(<double>[
        for (final dynamic v in c['bird'] as List<dynamic>) _d(v),
        for (final dynamic v in next['bird'] as List<dynamic>) _d(v),
      ]);
      skyBirdMesh(two, 0, 2, positions, colors, indices);
      for (int bird = 0; bird < 2; bird++) {
        final Map<String, dynamic> want = bird == 0 ? c : next;
        final List<dynamic> wantPos = want['positions'] as List<dynamic>, wantCol = want['colors'] as List<dynamic>, wantIdx = want['indices'] as List<dynamic>;
        for (int i = 0; i < kSkyBirdCorners * 2; i++) {
          expect(positions[bird * kSkyBirdCorners * 2 + i], closeTo(_d(wantPos[i]), 1e-3), reason: 'mesh $m, bird $bird, corner ${i ~/ 2}, ${i.isEven ? 'x' : 'y'}');
        }
        for (int i = 0; i < kSkyBirdCorners; i++) {
          final int got = colors[bird * kSkyBirdCorners + i] & 0xFFFFFFFF, wanted = (wantCol[i] as num).toInt() & 0xFFFFFFFF;
          expect(got & 0xFFFFFF, wanted & 0xFFFFFF, reason: 'mesh $m, bird $bird, corner $i: its colour');
          expect(((got >> 24) - (wanted >> 24)).abs(), lessThanOrEqualTo(1), reason: 'mesh $m, bird $bird, corner $i: how strong it is');
        }
        for (int i = 0; i < wantIdx.length; i++) {
          expect(indices[bird * kSkyBirdIndices + i], (wantIdx[i] as num).toInt() + bird * kSkyBirdCorners, reason: 'mesh $m, bird $bird, index $i');
        }
      }
      for (int i = 0; i < indices.length; i++) {
        expect(indices[i], lessThan(2 * kSkyBirdCorners), reason: 'index $i points at a corner of the call');
      }
    }
  });

  // What a frame asks of its flock, and the clock a widget flies it on.
  test('the same flight for the same shape of frame, and a new flock starts at the start of its round', () {
    final SkyLook look = SkyLook.tba.copyWith(birds: 60);
    final SkyFlockAsk? a = SkyModel.flockAsk(look, const SkyView(), 390.0, 844.0);
    final SkyFlockAsk? b = SkyModel.flockAsk(look, const SkyView(), 780.0, 1688.0);
    final SkyFlockAsk? other = SkyModel.flockAsk(look.copyWith(birds: 61), const SkyView(), 390.0, 844.0);
    expect(SkyModel.flockAsk(SkyLook.tba, const SkyView(), 390.0, 844.0), isNull, reason: 'no birds in the look');
    expect(a, isNotNull);
    expect(a!.key, b!.key, reason: 'the same frame at twice the size shows the same flight');
    expect(a.key == other!.key, isFalse);
    final SkyFlockClock clock = SkyFlockClock();
    expect(clock.at(a, 100.0), 0.0);
    expect(clock.at(a, 100.5), closeTo(0.5, 1e-12));
    expect(clock.at(a, 110.0), closeTo(1.5, 1e-12), reason: 'nothing drawn for a while: the flight goes on from where it was, a second on');
    expect(clock.at(other, 111.0), 0.0, reason: 'another flock starts at the start of its round');
    expect(clock.at(null, 7.0), 7.0);
  });

  // A widget that is folded away has no height. The web's model, as first published, never came back from such a frame.
  test('a frame with no width or no height has no birds, and a loop without an end is no loop', () {
    final SkyLook look = SkyLook.tba.copyWith(birds: 60, birdAt: const Offset(0.3, 0.3), birdRange: 0.4);
    for (final List<double> size in const <List<double>>[<double>[390.0, 0.0], <double>[0.0, 844.0], <double>[0.0, 0.0], <double>[-5.0, 844.0], <double>[double.nan, 844.0], <double>[double.infinity, 844.0]]) {
      for (final SkyView view in const <SkyView>[SkyView(), SkyView(mode: SkyViewMode.dome)]) {
        expect(SkyModel.flockAsk(look, view, size[0], size[1]), isNull, reason: '${size[0]} by ${size[1]}');
        expect(model.birdsOf(SkyScene(hour: 17.0, look: look, view: view), size[0], size[1]), isNull, reason: '${size[0]} by ${size[1]}');
      }
    }
    final SkyFlockAsk? plain = SkyModel.flockAsk(look, const SkyView(), 390.0, 844.0);
    final SkyFlockAsk? endless = SkyModel.flockAsk(look, const SkyView(), 390.0, 844.0, timeLoop: double.infinity);
    expect(plain, isNotNull);
    expect(endless!.key, plain!.key, reason: 'a loop without an end is flown as no loop');
  });
}
