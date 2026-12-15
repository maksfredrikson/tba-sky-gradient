// Checks the Dart port against numbers written by the JavaScript model (tools/build.cjs -> test/sky_vectors.json).
// Run from the folder that holds assets/sky/sky-table.bin and test/sky_vectors.json:
//   flutter test test/sky_model_test.dart
// Change the import below to where sky_model.dart lives in the app.

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';

import '../lib/sky/sky_model.dart';

double _d(dynamic v) => (v as num).toDouble();

SkyLook _look(dynamic v) => v == 'measured' ? SkyLook.measured : SkyLook.tba;

SkyView _view(Map<String, dynamic>? v) {
  if (v == null) return const SkyView();
  return SkyView(
    mode: v['mode'] == 'dome' ? SkyViewMode.dome : SkyViewMode.window,
    heading: v['heading'] == null ? 0.0 : _d(v['heading']),
    compass: v['compass'] == null ? null : _d(v['compass']),
    top: v['top'] == null ? 90.0 : _d(v['top']),
    horizon: v['horizon'] == null ? 1.0 : _d(v['horizon']),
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
}
