/* TBA Sky core: the clear sky of a whole day as one function of the sun's elevation.

   No DOM, no WebGL. Works in a browser (global TBASky), in Node (require) and is mirrored by
   flutter/lib/sky/sky_model.dart. The colours come from data/sky-table.bin (see tools/bake.cjs).

   One call:  frame(scene, width, height)  -> everything a pixel needs (pass it to TBASkyGL or to render()),
                                              and the night's stars as a list of soft dots (see "the stars" below).

   Or the three steps, each usable alone:
     1. sunPosition({hour, latitude, dayOfYear})  or  sunAt(date, latitude, longitude)   -> where the sun is
     2. prepare(sunElevation, look)                                                      -> the sky at that moment
     3. uniforms(sky, view, width, height, sunAzimuth)  then  shade(U, x, y, out)        -> a pixel
        or  stops(sky, view, n)  /  css(sky, view, n)                                    -> a plain gradient

   shade() is the reference picture. src/sky-gl.js and flutter/shaders/sky.frag draw the same arithmetic on the GPU. */
(function (root, factory) {
  var node = typeof module === 'object' && module.exports;
  var api = factory(node ? require('./sky-table.js') : root.TBASkyTable);
  if (node) module.exports = api; else root.TBASky = api;
})(typeof self !== 'undefined' ? self : this, function (RAW) {
  'use strict';
  var DEG = Math.PI / 180;
  var N_EL = 16;          // heights per column: elevation 90 * (i / 15)^2 degrees
  var N_AZ = 9;           // columns around the horizon: 0 (towards the sun) to 180 degrees, the far half mirrors

  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function mix(a, b, t) { return a + (b - a) * t; }
  function smoothstep(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function elevOf(i) { var t = i / (N_EL - 1); return 90 * t * t; }
  function merge(base, over) { var o = {}, k; for (k in base) o[k] = base[k]; if (over) for (k in over) if (over[k] !== undefined) o[k] = over[k]; return o; }

  /* ---------- the baked table ---------- */
  function decode(T) {
    var m = T.meta, s = atob(T.b64), u = new Uint8Array(s.length), i;
    for (i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    var f = new Float32Array(u.buffer), o = 0;
    function take(n) { var a = f.subarray(o, o + n); o += n; return a; }
    return { meta: m, nSun: m.nSun, nAz: m.nAz, nEl: m.nEl, sunEl: take(m.nSun), lref: take(m.nSun),
      smooth: take(m.nSun * m.nAz * m.nEl * 3), mie: take(m.nSun * m.nEl * 3), sun: take(m.nSun * 3),
      mieG: m.mieG, mieCap: m.mieCap };
  }
  var TB = decode(RAW);
  if (TB.nEl !== N_EL || TB.nAz !== N_AZ || !(TB.mieCap > 0)) throw new Error('TBA Sky: this table does not fit this code. Run tools/bake.cjs.');

  /* ---------- where the sun is ---------- */
  function solar(dayOfYear, hour) {                       // NOAA's short series
    var g = 2 * Math.PI / 365 * (dayOfYear - 1 + (hour - 12) / 24);
    return {
      decl: 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g),
      eqMin: 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g))
    };
  }
  function fromHourAngle(H, decl, latitude) {
    var lat = latitude * DEG, sinEl = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(H);
    var el = Math.asin(clamp(sinEl, -1, 1));
    var az = Math.atan2(-Math.sin(H) * Math.cos(decl), (Math.sin(decl) - sinEl * Math.sin(lat)) / Math.max(1e-6, Math.cos(lat)));
    return { elevation: el / DEG, azimuth: (az / DEG + 360) % 360 };       // azimuth clockwise from north
  }
  /* A design day: hour is local solar time (12 = the sun at its highest), no time zone, no daylight saving. */
  function sunPosition(o) {
    var hour = o.hour, doy = o.dayOfYear === undefined ? 80 : o.dayOfYear, lat = o.latitude === undefined ? 40 : o.latitude;
    var p = fromHourAngle((hour - 12) * 15 * DEG, solar(doy, 12).decl, lat);
    p.rising = ((hour % 24) + 24) % 24 < 12;
    return p;
  }
  /* The real sun for a Date and a place (longitude east positive). Good to a few tenths of a degree. */
  function sunAt(date, latitude, longitude) {
    var y = date.getUTCFullYear(), doy = Math.floor((Date.UTC(y, date.getUTCMonth(), date.getUTCDate()) - Date.UTC(y, 0, 0)) / 86400000);
    var h = date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600, s = solar(doy, h);
    var solarHour = (((h * 60 + s.eqMin + 4 * longitude) / 60) % 24 + 24) % 24;
    var p = fromHourAngle((solarHour - 12) * 15 * DEG, s.decl, latitude);
    p.rising = solarHour < 12; p.solarHour = solarHour;
    return p;
  }
  /* The scene of a real moment at a place: pass it to frame(), with a look and a view added, for the sky as it is now. */
  function sceneAt(date, latitude, longitude) {
    var y = date.getUTCFullYear(), doy = Math.floor((Date.UTC(y, date.getUTCMonth(), date.getUTCDate()) - Date.UTC(y, 0, 0)) / 86400000);
    var h = date.getUTCHours() + date.getUTCMinutes() / 60 + (date.getUTCSeconds() + date.getUTCMilliseconds() / 1000) / 3600;
    /* the day carries the time of day as its fraction (noon = a whole number): the sun's place among the stars then
       moves on evenly through the night, with no step where the date changes */
    return { hour: (((h * 60 + solar(doy, h).eqMin + 4 * longitude) / 60) % 24 + 24) % 24, latitude: latitude, dayOfYear: doy + (h - 12) / 24 };
  }
  /* When the day's stages begin and end, in solar hours (null where the sun never crosses that line). */
  function dayEvents(latitude, dayOfYear) {
    var lines = { sun: 0, civil: -6, nautical: -12, astronomical: -18 }, out = { noon: sunPosition({ hour: 12, latitude: latitude, dayOfYear: dayOfYear }).elevation,
      midnight: sunPosition({ hour: 0, latitude: latitude, dayOfYear: dayOfYear }).elevation }, name;
    for (name in lines) {
      var up = null, down = null, prev = sunPosition({ hour: 0, latitude: latitude, dayOfYear: dayOfYear }).elevation - lines[name], i;
      for (i = 1; i <= 1440; i++) {
        var cur = sunPosition({ hour: i / 60, latitude: latitude, dayOfYear: dayOfYear }).elevation - lines[name];
        if (prev < 0 && cur >= 0) up = (i - 1 + prev / (prev - cur)) / 60;
        if (prev >= 0 && cur < 0) down = (i - 1 + prev / (prev - cur)) / 60;
        prev = cur;
      }
      out[name] = { up: up, down: down };
    }
    return out;
  }
  function phase(elevation, rising) {
    if (elevation >= 6) return 'Day';
    if (elevation >= 0.8) return 'Golden hour';
    if (elevation > -0.8) return rising ? 'Sunrise' : 'Sunset';
    if (elevation >= -4) return 'Civil twilight';
    if (elevation >= -8) return 'Blue hour';
    if (elevation >= -12) return 'Nautical twilight';
    if (elevation >= -18) return 'Astronomical twilight';
    return 'Night';
  }

  /* ---------- the look: everything here is art direction, none of it needs a new bake ---------- */
  var LOOK = {
    exposure: 0,                    // stops, on top of the three brightness keys below
    dayKey: 0.40,                   // how bright the average sky is drawn at midday (scene value before the tone curve)
    duskKey: 0.30,                  // ... with the sun on the horizon
    nightKey: 0.016,                // ... at night
    dayContrast: 0.9,               // 1 = the sky's true brightness range; lower pulls zenith and horizon together
    duskContrast: 0.55,             // twilight spans 100:1 and more: the eye evens that out, and so does this
    nightOnset: -15,                // sun elevation at which the night's own light equals what is left of twilight
    nightZenith: [0.30, 0.50, 1.0], // colour of the night sky overhead (linear sRGB, relative)
    nightHorizon: [0.52, 0.66, 1.0],// ... and near the horizon
    glow: 1,                        // the glow close to the sun: 1 = as computed, 0 = only a broad soft brightening
    saturation: 1,                  // 1 = measured colour. Photographs and the brand sit above 1.
    teal: 0,                        // 0 = measured hue (periwinkle by day, blue-violet at dusk); 1 = towards the brand's sea blue
    mesopic: 1,                     // in dim light the eye loses colour and shifts to blue (Purkinje): 1 = on, 0 = camera-like
    grain: 0,                       // film grain, 0..0.1 of full scale
    dither: 1,                      // 1 = break up banding with noise of one 8-bit step
    stars: 0.7,                     // how deep the night's stars go: 0 = none, 1 = everything the eye could see on a dark night
    twinkle: 0.6,                   // how much they shimmer: 0 = still, 1 = as on an ordinary clear night
    starSize: 1,                    // radius (sigma) of a faint star, in device pixels at full size; bright ones grow to twice that
    aurora: 0,                      // the polar lights: 0 = none (and nothing is drawn or worked out for them), 1 = a bright display
    auroraActivity: 0.4,            // their shape: 0 = one quiet, even arc; 1 = rayed, folded bands, taller and quicker
    auroraHeight: 0.5,              // where they stand: 0 = low over the horizon towards the pole, 1 = up to the zenith
    auroraFringe: 0.5,              // the red above the green, and the pink under it when they are active: 0 = green only
    auroraShift: 0,                 // which stretch of the arcs is in view: slides them along, in km (as if you walked east)
    auroraPace: 1                   // how fast they move: 1 = as in nature, which is slow; 30 = as in a time-lapse; 0 = they stand still
  };

  /* Named looks. "measured" is the colour the physics gives. "tba" leans to the brand: sea-blue blues, deeper orange,
     and only a hint of the glare around the sun, so the sky stays a gradient when the sun is in the frame. */
  var LOOKS = {
    measured: {},
    tba: { saturation: 1.2, teal: 0.6, glow: 0.25 }
  };

  function pchip(xs, ys) {                                // monotone cubic through the points (Fritsch and Carlson)
    var n = xs.length, d = [], m = [], i;
    for (i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
    m.push(d[0]);
    for (i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
    m.push(d[n - 2]);
    for (i = 0; i < n - 1; i++) {
      if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
      var a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
      if (s > 9) { var t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
    }
    return function (x) {
      if (x <= xs[0]) return ys[0];
      if (x >= xs[n - 1]) return ys[n - 1];
      var k = 0; while (k < n - 2 && xs[k + 1] <= x) k++;
      var h = xs[k + 1] - xs[k], u = (x - xs[k]) / h, u2 = u * u, u3 = u2 * u;
      return (2 * u3 - 3 * u2 + 1) * ys[k] + (u3 - 2 * u2 + u) * h * m[k] + (-2 * u3 + 3 * u2) * ys[k + 1] + (u3 - u2) * h * m[k + 1];
    };
  }
  var KEY_X = [-90, -18, -12, -6, -3, 0, 6, 15, 30, 90];
  var KEY_NIGHT_TO_DUSK = [0, 0, 0.22, 0.6, 0.82, 1];     // share of the way from the night key to the dusk key
  var KEY_DUSK_TO_DAY = [0.5, 0.85, 1, 1];                // share of the way from the dusk key to the day key
  function keyAt(h, look) {
    var ln = Math.log(look.nightKey), ls = Math.log(look.duskKey), ld = Math.log(look.dayKey), ys = [], i;
    for (i = 0; i < KEY_NIGHT_TO_DUSK.length; i++) ys.push(mix(ln, ls, KEY_NIGHT_TO_DUSK[i]));
    for (i = 0; i < KEY_DUSK_TO_DAY.length; i++) ys.push(mix(ls, ld, KEY_DUSK_TO_DAY[i]));
    return Math.exp(pchip(KEY_X, ys)(h)) * Math.pow(2, look.exposure);
  }

  /* the night's own light: brighter towards the horizon, never black */
  function nightShape(e) { return 1 + 1.6 * Math.exp(-e / 14) - 0.5 * Math.exp(-e / 2.5); }
  function nightTint(e, look, c) { return mix(look.nightHorizon[c], look.nightZenith[c], smoothstep(0, 50, e)); }
  function nightNorm(look) {                               // makes the dome's geometric-mean luminance 1
    var sw = 0, sl = 0, i;
    for (i = 0; i < N_EL; i++) {
      var e = elevOf(i), w = Math.cos(e * DEG) * (elevOf(Math.min(N_EL - 1, i + 1)) - elevOf(Math.max(0, i - 1))) + 1e-6;
      var y = nightShape(e) * (0.2126 * nightTint(e, look, 0) + 0.7152 * nightTint(e, look, 1) + 0.0722 * nightTint(e, look, 2));
      sw += w; sl += w * Math.log(y);
    }
    return 1 / Math.exp(sl / sw);
  }
  /* ---------- between the stored sun elevations ----------
     A monotone cubic (Fritsch and Butland): it passes through the stored values, never overshoots them and keeps its
     pace across them, so nothing ticks or changes speed as the sun crosses a stored elevation. */
  function sunSlot(h) {
    var x = TB.sunEl, n = TB.nSun, k = 0;
    while (k < n - 2 && x[k + 1] <= h) k++;
    var hb = x[k + 1] - x[k], u = clamp((h - x[k]) / hb, 0, 1), u2 = u * u, u3 = u2 * u;
    return { k: k, before: Math.max(k - 1, 0), after: Math.min(k + 2, n - 1),
      ha: k > 0 ? x[k] - x[k - 1] : 0, hb: hb, hc: k < n - 2 ? x[k + 2] - x[k + 1] : 0,
      b0: 2 * u3 - 3 * u2 + 1, b1: (u3 - 2 * u2 + u) * hb, b2: 3 * u2 - 2 * u3, b3: (u3 - u2) * hb };
  }
  function paceAt(da, db, ha, hb) {                        // the pace at a stored value, from the paces either side of it
    if (da * db <= 0) return 0;
    var w1 = 2 * hb + ha, w2 = hb + 2 * ha;
    return (w1 + w2) / (w1 / da + w2 / db);
  }
  /* y0..y3: what is stored at slots before, k, k + 1 and after (y0 and y3 do not count at the ends of the table) */
  function between(s, y0, y1, y2, y3) {
    var db = (y2 - y1) / s.hb;
    var m1 = s.ha > 0 ? paceAt((y1 - y0) / s.ha, db, s.ha, s.hb) : db;
    var m2 = s.hc > 0 ? paceAt(db, (y3 - y2) / s.hc, s.hb, s.hc) : db;
    return s.b0 * y1 + s.b1 * m1 + s.b2 * y2 + s.b3 * m2;
  }
  function logRef(i) { return Math.log(Math.max(TB.lref[i], 1e-12)); }
  function lrefIn(s) { return Math.exp(between(s, logRef(s.before), logRef(s.k), logRef(s.k + 1), logRef(s.after))); }

  /* Neighbouring heights may differ by a factor of e^STEEP (about 12) at most. A value far below its neighbours makes
     the curve drawn through them swing, and makes it jump in time when that value lifts off zero (the low sun's glow
     has no blue at all near the horizon). The low one is raised: what that adds is under a twelfth of its neighbour. */
  var STEEP = 2.5;
  function soften(a, start, stride, n) {
    var i, o;
    for (i = 1; i < n; i++) { o = start + i * stride; if (a[o] < a[o - stride] - STEEP) a[o] = a[o - stride] - STEEP; }
    for (i = n - 2; i >= 0; i--) { o = start + i * stride; if (a[o] < a[o + stride] - STEEP) a[o] = a[o + stride] - STEEP; }
  }

  /* ---------- the sky at one moment ----------
     Returns log-colours: 9 columns around the horizon x 16 heights (sky), and the aerosol glow column (mie).
     Both are already exposed: after exp() the dome's average sits at `key`. */
  function contrastAt(h, look) { return mix(look.duskContrast, look.dayContrast, smoothstep(-1, 12, h)); }
  function prepare(sunElevation, lookIn) {
    if (typeof lookIn === 'string') lookIn = LOOKS[lookIn];
    var look = merge(LOOK, lookIn), h = clamp(sunElevation, -90, 90), s = sunSlot(h), k = s.k, kb = s.before, ka = s.after;
    var lr = lrefIn(s), ln = lrefIn(sunSlot(look.nightOnset)), key = keyAt(h, look);
    var ws = key * lr / (lr + ln), wn = key * ln / (lr + ln), nn = nightNorm(look);
    var sky = new Float32Array(N_AZ * N_EL * 4), mie = new Float32Array(N_EL * 4), i, a, c;
    var S = TB.smooth, M = TB.mie, ns3 = N_AZ * N_EL * 3, nm3 = N_EL * 3;
    for (i = 0; i < N_EL; i++) {
      var e = elevOf(i), ns = nightShape(e) * nn * wn;
      for (c = 0; c < 3; c++) {
        var night = ns * nightTint(e, look, c);
        for (a = 0; a < N_AZ; a++) {
          var q = (a * N_EL + i) * 3 + c;
          sky[(a * N_EL + i) * 4 + c] = Math.log(Math.max(between(s, S[kb * ns3 + q], S[k * ns3 + q], S[(k + 1) * ns3 + q], S[ka * ns3 + q]) * ws + night, 1e-7));
        }
        var qm = i * 3 + c;
        mie[i * 4 + c] = Math.log(Math.max(between(s, M[kb * nm3 + qm], M[k * nm3 + qm], M[(k + 1) * nm3 + qm], M[ka * nm3 + qm]) * ws, 1e-9));
      }
    }
    for (c = 0; c < 3; c++) {
      for (a = 0; a < N_AZ; a++) soften(sky, a * N_EL * 4 + c, 4, N_EL);
      soften(mie, c, 4, N_EL);
    }
    var sun = [0, 0, 0];
    for (c = 0; c < 3; c++) sun[c] = between(s, TB.sun[kb * 3 + c], TB.sun[k * 3 + c], TB.sun[(k + 1) * 3 + c], TB.sun[ka * 3 + c]);
    var tint = look.nightZenith, ty = 0.2126 * tint[0] + 0.7152 * tint[1] + 0.0722 * tint[2];
    return { sunElevation: h, sky: sky, mie: mie, look: look, key: key, contrast: contrastAt(h, look), twilightShare: ws / key, sunColor: sun,
      cdPerUnit: (lr + ln) / key,                                // cd/m2 that one exposed unit stands for
      nightCd: ln,                                               // cd/m2 of the night's own light (what the stars are set against)
      dimTint: [tint[0] / ty, tint[1] / ty, tint[2] / ty] };     // the colour dim light is drawn in, at luminance 1
  }

  /* ---------- how the sky is framed ---------- */
  var VIEW = {
    mode: 'window',     // 'window': a flat gradient, zenith at the top. 'dome': the whole sky as a disc, zenith in the middle.
    heading: 0,         // window: degrees away from the sun's direction. 0 faces the sun, 180 has it behind you.
    compass: null,      // window: or a fixed bearing to look along (0 north, 90 east, 180 south, 270 west). The sun then
                        // travels past, and dawn and dusk differ: one has the glow, the other the pink band.
    span: 40,           // window: degrees of horizon across the frame
    top: 90,            // window: elevation at the top edge, degrees
    horizon: 1,         // window: where the horizon sits, as a share of the height from the top (1 = the bottom edge)
    curve: 1.5,         // above 1 gives the low sky more room
    ground: [0.102, 0.118, 0.137],  // what lies beyond the horizon, display sRGB 0..1 (the app's black #1A1E23)
    groundMix: 1,       // 0 = keep the horizon colour beyond the horizon, 1 = fade to the ground colour
    groundSoft: 0.12,   // how far the fade to the ground runs: share of the height (window) or of the radius (dome)
    cx: 0.5, cy: 0.5,   // dome: centre, as shares of the width and the height
    radius: 0.5,        // dome: radius as a share of the smaller side
    rim: 0.06,          // dome: the part of the radius beyond the horizon, where the disc fades out
    north: 0            // dome: degrees to turn the disc. 0 puts north at the top, east at the right.
  };
  function toLinear(v) { return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
  function toDisplay(v) { return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055; }

  /* Everything a pixel needs, packed the way the shaders take it. sunAzimuth (compass degrees) matters in dome mode only. */
  function uniforms(sky, viewIn, width, height, sunAzimuth, timeSeed) {
    var v = merge(VIEW, viewIn), dome = v.mode === 'dome', h = sky.sunElevation * DEG, g = TB.mieG;
    var sunAz = sunAzimuth === undefined ? 180 : sunAzimuth, az = (sunAz - v.north) * DEG, R = v.radius * Math.min(width, height);
    var heading = v.compass === null || v.compass === undefined ? v.heading : v.compass - sunAz;
    return {
      width: width, height: height,
      options: v, viewAzimuth: sunAz + heading,      // the view as asked for, and the compass bearing a window looks along
      res: [width, height],
      view: dome ? [v.cx * width, v.cy * height, R, v.rim] : [heading * DEG, v.span * DEG, v.top, v.horizon],
      view2: [dome ? 1 : 0, v.curve, Math.max(1e-4, v.groundSoft), 0],
      sun: [Math.sin(h), Math.cos(h), Math.sin(az), -Math.cos(az)],
      look: [0, sky.look.grain, sky.look.dither, timeSeed || 0],
      ground: [toLinear(v.ground[0]), toLinear(v.ground[1]), toLinear(v.ground[2]), v.groundMix],
      mieK: [3 / (8 * Math.PI) * (1 - g * g) / (2 + g * g), g, TB.mieCap, sky.look.glow],
      tone: [sky.key, sky.contrast - 1, sky.cdPerUnit, sky.look.mesopic],
      dim: [sky.dimTint[0], sky.dimTint[1], sky.dimTint[2], 0],
      grade: gradeMatrix(sky.look.saturation, sky.look.teal),
      sky: sky.sky, mie: sky.mie
    };
  }
  /* Colour grade as one 3x3 matrix on scene-linear RGB (rows, each padded to 4): saturation about luminance, then
     "teal": blue leans to sea blue and orange deepens, in proportion to how blue or how warm the colour is. */
  function gradeMatrix(sat, teal) {
    var L = [0.2126, 0.7152, 0.0722], a = 0.36 * teal, b = 0.09 * teal, r, c, k;
    var T = [[1 + a / 2, a / 2, -a], [-b / 2, 1 - b / 2, b], [0, 0, 1]], M = [];
    for (r = 0; r < 3; r++) {
      var row = [0, 0, 0, 0];
      for (c = 0; c < 3; c++) { var v = 0; for (k = 0; k < 3; k++) v += ((1 - sat) * L[k] + (r === k ? sat : 0)) * T[k][c]; row[c] = v; }
      M.push(row);
    }
    return M;
  }

  /* ---------- one pixel: the reference for the shaders ---------- */
  function kernel(d) { d = Math.abs(d); return d < 1 ? (1.5 * d - 2.5) * d * d + 1 : d < 2 ? ((-0.5 * d + 2.5) * d - 4) * d + 2 : 0; }
  var wAz = new Float64Array(N_AZ), LUMA = [0.2126, 0.7152, 0.0722], KNEE = 0.04;
  /* x, y in pixels from the top left. out = [r, g, b, a], display sRGB 0..1, not premultiplied, without dither or grain. */
  function shade(U, x, y, out) {
    var ux = x / U.width, uy = y / U.height, e, cphi, alpha = 1, below = 0, i, c, k;
    if (U.view2[0] < 0.5) {
      var t = (U.view[3] - uy) / U.view[3];
      e = t > 0 ? U.view[2] * Math.pow(t, U.view2[1]) : 0;
      below = Math.max(uy - U.view[3], 0);
      cphi = Math.cos(U.view[0] + (ux - 0.5) * U.view[1]);
    } else {
      var px = (x - U.view[0]) / U.view[2], py = (y - U.view[1]) / U.view[2], rho = Math.sqrt(px * px + py * py), rh = 1 - U.view[3], q = Math.max(rho, 1e-5);
      e = 90 * Math.pow(Math.max(1 - rho / rh, 0), U.view2[1]);
      below = Math.max(rho - rh, 0);
      cphi = (px * U.sun[2] + py * U.sun[3]) / q;
      alpha = 1 - smoothstep(rh, 1, rho);
    }
    cphi = clamp(cphi, -1, 1);
    var xe = Math.sqrt(clamp(e / 90, 0, 1)) * (N_EL - 1), xa = Math.acos(cphi) / Math.PI * (N_AZ - 1);
    for (k = 0; k < N_AZ; k++) {                                   // around the horizon: the far half mirrors the near half
      var wa = kernel(xa - k);
      if (k === 1) wa += kernel(xa + 1);
      if (k === N_AZ - 2) wa += kernel(xa - N_AZ);
      wAz[k] = wa;
    }
    var ls0 = 0, ls1 = 0, ls2 = 0, lm0 = 0, lm1 = 0, lm2 = 0, S = U.sky, M = U.mie;
    for (i = 0; i < N_EL; i++) {
      var w = kernel(xe - i);
      if (i === 0) w += kernel(xe + 1);
      if (i === N_EL - 1) w += kernel(xe - N_EL);
      if (w === 0) continue;
      for (k = 0; k < N_AZ; k++) { var o = (k * N_EL + i) * 4, ww = w * wAz[k]; ls0 += ww * S[o]; ls1 += ww * S[o + 1]; ls2 += ww * S[o + 2]; }
      lm0 += w * M[i * 4]; lm1 += w * M[i * 4 + 1]; lm2 += w * M[i * 4 + 2];
    }
    /* the glow close to the sun: the part of the haze's forward peak that the table leaves out */
    var er = e * DEG, cg = Math.sin(er) * U.sun[0] + Math.cos(er) * U.sun[1] * cphi, g = U.mieK[1];
    var p0 = U.mieK[0] * (1 + cg * cg) / Math.pow(1 + g * g - 2 * g * cg, 1.5);
    var pm = p0 * p0 / (p0 + U.mieK[2]) * smoothstep(0, 0.70710678, cg) * U.mieK[3];
    var col = [Math.exp(ls0) + Math.exp(lm0) * pm, Math.exp(ls1) + Math.exp(lm1) * pm, Math.exp(ls2) + Math.exp(lm2) * pm];
    /* dim light: below a few cd/m2 the eye's rods take over; colour fades towards the night's blue */
    var Y = LUMA[0] * col[0] + LUMA[1] * col[1] + LUMA[2] * col[2];
    var rod = 0.02 * col[0] + 0.55 * col[1] + 0.43 * col[2];
    var dimK = (1 - smoothstep(-2.5, 0.5, Math.log(Math.max(Y * U.tone[2], 1e-9)) * 0.4342945)) * U.tone[3];
    for (c = 0; c < 3; c++) col[c] = mix(col[c], rod * U.dim[c], dimK);
    /* contrast: pull brightness towards the dome's average, in log space, keeping the hue */
    Y = LUMA[0] * col[0] + LUMA[1] * col[1] + LUMA[2] * col[2];
    var kc = Math.pow(Math.max(Y, 1e-6) / U.tone[0], U.tone[1]);
    col[0] *= kc; col[1] *= kc; col[2] *= kc;
    var gm = smoothstep(0, U.view2[2], below) * U.ground[3];
    var gr = [0, 0, 0];
    /* grade. Where it pushes a channel below zero (the deepest oranges of the brand look are outside sRGB) the channel
       is eased in instead of cut off: a cut leaves a crease, and a crease shows as a line in a smooth gradient. */
    var knee = KNEE * (LUMA[0] * col[0] + LUMA[1] * col[1] + LUMA[2] * col[2]);
    for (c = 0; c < 3; c++) { var G = U.grade[c], gx = G[0] * col[0] + G[1] * col[1] + G[2] * col[2]; gr[c] = 0.5 * (gx + Math.sqrt(gx * gx + knee * knee)); }
    /* very bright light loses its colour on the way to white, as it does in the eye and on film */
    var Yg = LUMA[0] * gr[0] + LUMA[1] * gr[1] + LUMA[2] * gr[2], hot = Yg * Yg / (Yg * Yg + 9);
    for (c = 0; c < 3; c++) {
      var v = mix(gr[c], Yg, hot);
      v = 1 - Math.exp(-v);                                                         // tone curve
      v = mix(v, U.ground[c], gm);                                                  // beyond the horizon
      out[c] = clamp(toDisplay(v), 0, 1);
    }
    out[3] = alpha;
    return out;
  }

  /* A whole picture on the CPU, with the same dither and grain statistics as the shaders. Returns RGBA bytes.
     background: [r, g, b] display sRGB 0..1 to put behind a dome, or null to keep transparency. */
  function render(U, background) {
    var w = U.width, h = U.height, data = new Uint8ClampedArray(w * h * 4), px = [0, 0, 0, 1], x, y, c, seed = 0x9E3779B9 ^ Math.floor((U.look[3] || 0) * 977);
    function rnd() { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; }
    var amp = U.look[2] / 255 + U.look[1];
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      shade(U, x + 0.5, y + 0.5, px);
      var n = (rnd() + rnd() - 1) * amp, o = (y * w + x) * 4, a = px[3];
      for (c = 0; c < 3; c++) {
        var v = clamp(px[c] + n, 0, 1);
        data[o + c] = Math.round(255 * (background ? v * a + background[c] * (1 - a) : v));
      }
      data[o + 3] = background ? 255 : Math.round(255 * a);
    }
    if (U.stars) starsOnto(data, w, h, U.stars);
    if (U.aurora) auroraOnto(data, w, h, U.aurora, rnd);
    return data;
  }

  /* ---------- the stars ----------
     A layer of soft dots over the sky. The field is generated, not a catalogue: it has as many stars of each brightness
     as the real sky (one of magnitude -1.5, fifteen brighter than 1, nine thousand down to 6.5) and their range of
     colours, scattered evenly over the whole sphere. They are not the real constellations.

     What is real is how they behave. They turn about the celestial pole with the hour, for the latitude. They dim and
     redden towards the horizon by the table's own air. They come out at dusk brightest first, because their light is
     exposed like the sky's and is set against the sky that is drawn behind them. They shimmer, more so low down.

     stars(U) -> { count, data, live }: seven numbers a dot: x, y, sigma (pixels), r, g, b (display sRGB 0..1), alpha.
     A dot is drawn over the sky with ordinary alpha: alpha * starDot(squared distance in sigmas). The alpha is worked
     out against the sky under the star, so that the blend lands where adding the star's light to the sky's would.
     null when no star would show (by day, or with look.stars at 0).
     live: whether the shimmer can be seen in this frame (the look has some, and a dot is strong enough to show it).
     A frame that is not live looks the same a moment later: nothing needs to redraw it for the stars.

     The scene's own fields for them (see SCENE): time, timeLoop, trail, pixelScale. */
  var STAR_RANK = [0, 0.602, 1.176, 1.681, 2.233, 2.71, 3.205, 3.681, 3.954];    // log10 of how many stars are brighter than ...
  var STAR_MAG = [-1.46, 0, 1, 2, 3, 4, 5, 6, 6.5];                               // ... this magnitude, over the whole sky
  var STAR_BV = [-0.3, -0.15, 0, 0.15, 0.3, 0.45, 0.6, 0.82, 1.15, 1.4, 1.65, 1.9];   // colour index, blue-white to red ...
  var STAR_RGB = [0.361, 0.527, 1, 0.462, 0.61, 1, 0.604, 0.708, 1, 0.767, 0.815, 1, 0.87, 0.87, 1, 1, 0.948, 0.982,
    1, 0.89, 0.85, 1, 0.776, 0.617, 1, 0.69, 0.46, 1, 0.638, 0.367, 1, 0.553, 0.25, 1, 0.456, 0.147];   // ... and its colour (linear)
  var N_STARS = 9000, STAR_SEED = 20261215, STARS = null, EXT = null;
  var STAR_X = 0.04;           // exposed value of a star that only just shows against the night sky
  var STAR_EASE = 0.7;         // how fast stars go out as the sky brightens: 1 = as a camera loses them (late to come out at
                               // dusk); the eye holds on to points of light better than that, about 0.55. 0.7 keeps dusk clean.
  var STAR_SCALE = 1528;       // pixels per radian of sky in the frame the stars are tuned on: a 1170 x 2532 window, horizon to zenith
  var STAR_CLOSE = 1.5;        // a frame that shows less sky than that one brightens its stars by this much at most
  var STAR_CUT = 0.002;        // a dot with less alpha than this (half an 8-bit step) is left out
  var STAR_SMALLEST = 0.6;     // sigma in pixels: a smaller dot would flicker as it crosses the pixel grid
  var STAR_COLOUR = 0.55;      // how much of a star's own colour the dot keeps (the eye sees little of it)
  var STAR_SHIMMER = 0.9;      // the most a star's brightness swings, as a power of e
  var STAR_STEEP = 12.92 * Math.exp(STAR_SHIMMER);   // no dot's alpha is more than this times its exposed light
  var STAR_EDGE = 3.5, STAR_FLOOR = Math.exp(-0.5 * STAR_EDGE * STAR_EDGE);   // a dot ends 3.5 sigma out, faded to nothing
  var STAR_DOTS = 32;          // most dots along one star's trail
  var STAR_LIVE = 0.012;       // with no dot stronger than this (three 8-bit steps), no star's shimmer changes a pixel that could be seen

  /* a dot's profile: 1 in the middle, 0 from STAR_EDGE sigma outwards. d2: squared distance in sigmas */
  function starDot(d2) { var g = (Math.exp(-0.5 * d2) - STAR_FLOOR) / (1 - STAR_FLOOR); return g > 0 ? g : 0; }

  function starField() {
    if (STARS) return STARS;
    var n = N_STARS, pos = new Float32Array(n * 3), mag = new Float32Array(n), flux = new Float32Array(n), tint = new Float32Array(n * 3), tw = new Float32Array(n * 4);
    var seed = STAR_SEED, i, c, k;
    function rnd() { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; }
    for (i = 0; i < n; i++) {
      /* brightness by rank: the i-th brightest star of the real sky */
      var lr = Math.log(i + 0.5) / Math.LN10;
      k = 0; while (k < STAR_RANK.length - 2 && STAR_RANK[k + 1] <= lr) k++;
      mag[i] = lr <= STAR_RANK[0] ? STAR_MAG[0] : mix(STAR_MAG[k], STAR_MAG[k + 1], Math.min(1, (lr - STAR_RANK[k]) / (STAR_RANK[k + 1] - STAR_RANK[k])));
      flux[i] = Math.pow(10, -0.4 * mag[i]);
      /* anywhere on the sphere, as a unit vector: x towards the March equinox, z towards the north celestial pole */
      var z = 2 * rnd() - 1, phi = 2 * Math.PI * rnd(), rxy = Math.sqrt(1 - z * z);
      pos[i * 3] = rxy * Math.cos(phi); pos[i * 3 + 1] = rxy * Math.sin(phi); pos[i * 3 + 2] = z;
      /* colour: most naked-eye stars are blue-white or orange, fewer in between */
      var u = rnd(), g = (rnd() + rnd() + rnd() - 1.5) * 2;
      var bv = clamp(u < 0.42 ? 0.02 + 0.16 * g : u < 0.62 ? 0.45 + 0.16 * g : 1.08 + 0.25 * g, STAR_BV[0], STAR_BV[STAR_BV.length - 1]);
      k = 0; while (k < STAR_BV.length - 2 && STAR_BV[k + 1] <= bv) k++;
      var f = (bv - STAR_BV[k]) / (STAR_BV[k + 1] - STAR_BV[k]), rgb = [0, 0, 0];
      for (c = 0; c < 3; c++) rgb[c] = mix(STAR_RGB[k * 3 + c], STAR_RGB[k * 3 + 3 + c], f);
      var Y = LUMA[0] * rgb[0] + LUMA[1] * rgb[1] + LUMA[2] * rgb[2];
      for (c = 0; c < 3; c++) tint[i * 3 + c] = rgb[c] / Y;
      /* shimmer: three phases and its own pace */
      tw[i * 4] = 2 * Math.PI * rnd(); tw[i * 4 + 1] = 2 * Math.PI * rnd(); tw[i * 4 + 2] = 2 * Math.PI * rnd(); tw[i * 4 + 3] = 0.75 + 0.5 * rnd();
    }
    STARS = { count: n, pos: pos, mag: mag, flux: flux, tint: tint, twinkle: tw };
    return STARS;
  }

  /* how much starlight is left at each stored height, against straight up: the table's direct sunlight says */
  function extinction() {
    if (EXT) return EXT;
    EXT = new Float32Array(N_EL * 3);
    var top = TB.nSun - 1, i, c;
    for (i = 0; i < N_EL; i++) {
      var s = sunSlot(elevOf(i));
      for (c = 0; c < 3; c++) EXT[i * 3 + c] = i === 0 ? 0 : Math.max(0, between(s, TB.sun[s.before * 3 + c], TB.sun[s.k * 3 + c], TB.sun[(s.k + 1) * 3 + c], TB.sun[s.after * 3 + c])) / TB.sun[top * 3 + c];
    }
    return EXT;       // nothing at the horizon itself: a star fades out there, it is not cut off
  }
  function airmass(e) { return 1 / (Math.sin(e * DEG) + 0.50572 * Math.pow(e + 6.07995, -1.6364)); }    // Kasten and Young

  /* the sun's right ascension, radians: with the hour it gives how far the star field has turned */
  function sunRightAscension(dayOfYear) {
    var g = (357.5 + 0.9856 * (dayOfYear - 1)) * DEG, lam = (280.46 + 0.98565 * (dayOfYear - 1) + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * DEG;
    return Math.atan2(Math.cos(23.44 * DEG) * Math.sin(lam), Math.cos(lam));
  }
  /* Rows that turn a star's fixed direction into the frame's own axes at one moment.
     dome: east, north, up. window: right, up, forward of a camera that looks along `bearing`, tilted up by `pitch`. */
  function starTurn(siderealAngle, latitude, dome, bearing, pitch) {
    var sl = Math.sin(siderealAngle), cl = Math.cos(siderealAngle), sp = Math.sin(latitude * DEG), cp = Math.cos(latitude * DEG);
    var E = [-sl, cl, 0], N = [-sp * cl, -sp * sl, cp], Z = [cp * cl, cp * sl, sp];
    if (dome) return E.concat(N, Z);
    var sb = Math.sin(bearing * DEG), cb = Math.cos(bearing * DEG), st = Math.sin(pitch * DEG), ct = Math.cos(pitch * DEG);
    var rows = [[cb, -sb, 0], [-sb * st, -cb * st, ct], [sb * ct, cb * ct, st]], m = [], r, j;
    for (r = 0; r < 3; r++) for (j = 0; j < 3; j++) m.push(rows[r][0] * E[j] + rows[r][1] * N[j] + rows[r][2] * Z[j]);
    return m;
  }
  /* Where the frame puts its stars.
     dome: the disc's own map of the sky. window: the gradient is not a camera's picture (its rows are heights, spread
     by `curve`), so the stars get a camera of their own: it looks along the same bearing, sees the horizon at the
     frame's horizon line and the top elevation at the top edge, and keeps star patterns and their paths in shape
     (stereographic). How much air a star is seen through is read from the gradient's row it lands on. */
  function starFrame(U) {
    var v = U.options, W = U.width, H = U.height;
    if (v.mode === 'dome') {
      var R = v.radius * Math.min(W, H), rh = 1 - v.rim;
      return { dome: true, cx: v.cx * W, cy: v.cy * H, R: R, rh: rh, curve: v.curve, sn: Math.sin(v.north * DEG), cn: Math.cos(v.north * DEG), scale: R * rh / (Math.PI / 2) };
    }
    var S = v.horizon * H / 2 / (2 * Math.tan(v.top * DEG / 4));
    return { dome: false, cx: W / 2, cy: v.horizon * H / 2, hy: v.horizon * H, S: S, top: v.top, curve: v.curve, scale: S };
  }
  /* out = [x, y, elevation in degrees]; false when the star is out of sight */
  function starPlace(m, x, y, z, G, out) {
    var a = m[0] * x + m[1] * y + m[2] * z, b = m[3] * x + m[4] * y + m[5] * z, c = m[6] * x + m[7] * y + m[8] * z;
    if (G.dome) {
      if (c <= 0) return false;                                                    // below the horizon
      var h = Math.sqrt(a * a + b * b) || 1e-9, el = Math.asin(Math.min(1, c)) / DEG, rho = G.R * G.rh * (1 - Math.pow(el / 90, 1 / G.curve));
      out[0] = G.cx + rho * (a * G.cn - b * G.sn) / h; out[1] = G.cy - rho * (b * G.cn + a * G.sn) / h; out[2] = el;
      return true;
    }
    if (c < -0.3) return false;                                                    // behind the viewer
    var k = G.S * 2 / (1 + c);
    out[0] = G.cx + k * a; out[1] = G.cy - k * b;
    var t = (G.hy - out[1]) / G.hy;
    if (t <= 0) return false;                                                      // at or below the horizon line
    out[2] = Math.min(90, G.top * Math.pow(t, G.curve));
    return true;
  }

  var starQ = [0, 0, 0], starA = [0, 0, 0], starB = [0, 0, 0], starPx = [0, 0, 0, 1];
  /* trace: for tools. An array that receives, for every dot, the number of its star in the field. */
  function stars(U, trace) {
    var sky = U.prepared, sc = U.scene;
    if (!sky || !sc || !(sky.look.stars > 0)) return null;
    var look = sky.look, W = U.width, H = U.height;
    /* brightness: a star of magnitude `limit` overhead on a full night gets the exposed value STAR_X. Exposure does
       the rest: in twilight the same light is worth less, so the stars fade as the sky brightens.
       And the picture's scale: a frame that takes in more sky per pixel shows fewer stars, as a wider lens does (a
       star's light goes with the square of the scale). That keeps the field as fine in a square post or in the disc
       as it is on the phone, instead of crowding ten times the stars into fewer pixels. */
    var G = starFrame(U), limit = mix(2.5, 6.5, clamp(look.stars, 0, 1)), zoom = G.scale / (sc.pixelScale || 1) / STAR_SCALE;
    var gain = STAR_X * Math.pow(10, 0.4 * limit) * Math.pow(sky.nightCd / LOOK.nightKey / sky.cdPerUnit, STAR_EASE) * Math.min(STAR_CLOSE, zoom * zoom);
    var faintest = -2.5 * Math.log(STAR_CUT / (STAR_STEEP * gain)) / Math.LN10;    // fainter than this cannot reach STAR_CUT
    if (faintest < STAR_MAG[0]) return null;                                        // not even the brightest would show: day
    var F = starField(), X = extinction(), P = F.pos, TW = F.twinkle;
    var lst = sunRightAscension(sc.dayOfYear) + (sc.hour - 12) * 15 * DEG, half = (sc.trail || 0) * 15 * DEG / 2;
    var pitch = U.options.top / 2, M = starTurn(lst, sc.latitude, G.dome, U.viewAzimuth, pitch);
    var M0 = half > 0 ? starTurn(lst - half, sc.latitude, G.dome, U.viewAzimuth, pitch) : null, M1 = half > 0 ? starTurn(lst + half, sc.latitude, G.dome, U.viewAzimuth, pitch) : null;
    var size = look.starSize * (sc.pixelScale || 1), pad = STAR_EDGE * Math.max(STAR_SMALLEST, size * 2) + 1;
    var time = sc.time || 0, loop = sc.timeLoop || 0, shimmer = clamp(look.twinkle, 0, 1), out = [], peak = 0, i, j;
    for (i = 0; i < F.count && F.mag[i] <= faintest; i++) {
      var i3 = i * 3;
      if (!starPlace(M, P[i3], P[i3 + 1], P[i3 + 2], G, starQ)) continue;
      var x = starQ[0], y = starQ[1], e = starQ[2];
      if (x < -pad || x > W + pad || y < -pad || y > H + pad) continue;
      /* the air: dimmer and redder towards the horizon */
      var xe = Math.sqrt(e / 90) * (N_EL - 1), i0 = Math.min(N_EL - 2, Math.floor(xe)), fe = xe - i0, fl = gain * F.flux[i];
      var r = fl * F.tint[i3] * mix(X[i0 * 3], X[i0 * 3 + 3], fe), g = fl * F.tint[i3 + 1] * mix(X[i0 * 3 + 1], X[i0 * 3 + 4], fe), b = fl * F.tint[i3 + 2] * mix(X[i0 * 3 + 2], X[i0 * 3 + 5], fe);
      var Ys = LUMA[0] * r + LUMA[1] * g + LUMA[2] * b;
      if (Ys * STAR_STEEP < STAR_CUT) continue;
      /* a moving star: where it was at the start and at the end of the frame's time */
      var len = 0;
      if (M0 && starPlace(M0, P[i3], P[i3 + 1], P[i3 + 2], G, starA) && starPlace(M1, P[i3], P[i3 + 1], P[i3 + 2], G, starB))
        len = Math.sqrt((x - starA[0]) * (x - starA[0]) + (y - starA[1]) * (y - starA[1])) + Math.sqrt((starB[0] - x) * (starB[0] - x) + (starB[1] - y) * (starB[1] - y));
      /* size: bright stars are drawn larger, as they look; none smaller than the pixel grid can hold still */
      var sg = Math.max(STAR_SMALLEST, size * (1 + 0.42 * clamp(Math.log(Ys / 0.05) / Math.LN10, 0, 2.2)));
      /* shimmer: three slow waves of its own, stronger through more air, calming down as the star starts to streak */
      if (shimmer > 0) {
        var amp = shimmer * Math.min(STAR_SHIMMER, 0.22 + 0.14 * (airmass(e) - 1)) / (1 + (len / (2 * sg)) * (len / (2 * sg))), o4 = i * 4, wave = 0;
        for (j = 0; j < 3; j++) {
          var hz = STAR_HZ[j] * TW[o4 + 3];
          if (loop > 0) hz = Math.max(1, Math.round(hz * loop)) / loop;            // a whole number of waves in a loop
          wave += STAR_WAVE[j] * Math.sin(2 * Math.PI * hz * time + TW[o4 + j]);
        }
        var tw = Math.exp(amp * wave / 2);
        r *= tw; g *= tw; b *= tw; Ys *= tw;
      }
      if (len > 0.5) Ys *= 2.5066 * sg / (len + 2.5066 * sg);                       // the same light, spread along its path
      /* how much the dot lifts the sky it is drawn on. Light adds before the tone curve; this is that sum, measured
         in the display values a dot is blended in. */
      shade(U, clamp(x, 0.5, W - 0.5), clamp(y, 0.5, H - 0.5), starPx);
      var L0 = LUMA[0] * toLinear(starPx[0]) + LUMA[1] * toLinear(starPx[1]) + LUMA[2] * toLinear(starPx[2]), d0 = toDisplay(L0);
      if (d0 >= 0.999) continue;
      var alpha = (toDisplay(L0 + (1 - L0) * (1 - Math.exp(-Ys))) - d0) / (1 - d0) * starPx[3];
      if (alpha < STAR_CUT) continue;
      var mx = Math.max(r, g, b);
      var cr = toDisplay(mix(1, r / mx, STAR_COLOUR)), cg = toDisplay(mix(1, g / mx, STAR_COLOUR)), cb = toDisplay(mix(1, b / mx, STAR_COLOUR));
      if (len <= 0.5) { if (alpha > peak) peak = alpha; out.push(x, y, sg, cr, cg, cb, Math.min(1, alpha)); if (trace) trace.push(i); continue; }
      /* a trail: dots close enough to read as a line, through the three places the star was seen at */
      var n = Math.max(2, Math.min(STAR_DOTS, Math.ceil(len / (1.5 * sg)) + 1)), gap = len / (n - 1), each = Math.min(1, alpha * Math.min(1, gap / (2.5066 * sg)));
      if (each < STAR_CUT) continue;
      if (each > peak) peak = each;
      for (j = 0; j < n; j++) {
        var q = j / (n - 1), w0 = (1 - q) * (1 - 2 * q), w1 = 4 * q * (1 - q), w2 = q * (2 * q - 1);
        out.push(w0 * starA[0] + w1 * x + w2 * starB[0], w0 * starA[1] + w1 * y + w2 * starB[1], sg, cr, cg, cb, each);
        if (trace) trace.push(i);
      }
    }
    return out.length ? { count: out.length / 7, data: new Float32Array(out), live: shimmer > 0 && peak >= STAR_LIVE } : null;
  }
  var STAR_HZ = [0.7, 1.9, 4.3], STAR_WAVE = [1, 0.6, 0.4];     // the three waves of a star's shimmer: cycles a second, weight

  /* Draws the dots into RGBA bytes, the way the GPU blends them: the reference for the star layer. */
  function starsOnto(data, w, h, S) {
    var d = S.data, i, x, y, c;
    for (i = 0; i < S.count; i++) {
      var o = i * 7, sx = d[o], sy = d[o + 1], sg = d[o + 2], al = d[o + 6], R = STAR_EDGE * sg;
      var x0 = Math.max(0, Math.floor(sx - R)), x1 = Math.min(w - 1, Math.ceil(sx + R)), y0 = Math.max(0, Math.floor(sy - R)), y1 = Math.min(h - 1, Math.ceil(sy + R));
      for (y = y0; y <= y1; y++) for (x = x0; x <= x1; x++) {
        var dx = (x + 0.5 - sx) / sg, dy = (y + 0.5 - sy) / sg, a = al * starDot(dx * dx + dy * dy);
        if (a <= 0) continue;
        var p = (y * w + x) * 4;
        for (c = 0; c < 3; c++) data[p + c] = Math.round(data[p + c] + a * (d[o + 3 + c] * 255 - data[p + c]));
      }
    }
  }

  /* ---------- the polar lights ----------
     A layer of light over the sky and its stars. Nothing of it exists while look.aurora is 0, which is the default.

     What is modelled is where the light is, not a texture. The lights are thin curtains that hang along arcs towards
     the pole: each stands on a line on the ground, wanders from it in slow folds, and shines between about 100 and
     300 km up. A pixel's line of sight is followed to where it passes through each curtain; what it meets there (how
     high up it is, how much of the curtain it passes through, how bright the curtain is at that place along its
     length) gives the light. From that come, without being drawn: the sharp lower border and the soft top, rays that
     run up along the Earth's field and lean together towards the magnetic zenith, folds that brighten where a curtain
     is seen edge on, arcs that sink to the horizon at both ends, and a band that is thin far away and tall overhead.

     The colours are the real ones: the green of oxygen at 557.7 nm with nitrogen's blue-violet in it, oxygen's red
     (630 nm) above about 200 km, nitrogen's pink along the lower border of an active curtain. They go through the
     look's grade as the sky's light does, and where the light is dim it loses colour as the sky does (look.mesopic).
     The light is exposed like the sky's and is added to the sky under it before the tone curve, as the stars are, so
     it fades in twilight as they do and never shows by day. The air dims and reddens it towards the horizon.

     Not modelled: where and when lights really appear (the auroral oval, the solar wind, the hour of the night).
     They are drawn wherever they are asked for, towards the pole of the scene's hemisphere.

     aurora(U) -> everything a pixel needs (the shader's uniforms), or null when nothing would show.
     auroraPixel(A, x, y, out) -> the layer at one pixel: display values 0..1 that are *screened* over the picture
     (result = picture + (1 - picture) * value). The reference for the shader in sky-gl.js.
     The scene's time and timeLoop move them (see SCENE); with time left at 0 they are one still picture. */
  var AUR_KR = 100;            // look.aurora = 1: the green line in the brightest curtain, seen side on, in kilorayleigh.
                               // 100 is a bright display (class III, "as bright as moonlit cloud"); strength counts squared
  var KR_CD = 1.93e-4;         // cd/m2 of one kilorayleigh at 557.7 nm
  var AUR_EASE = STAR_EASE;    // they go out in twilight at the stars' pace
  var AUR_FASTEST = 0.45, AUR_BREATH = 0.12;   // turns a second: the quickest any wave of the lights is driven at a faster pace, and the quickest their brightness swells
  var AUR_PEAK = 4;            // the brightest point of a display, against the main curtain seen side on (in the checks it stays under 2)
  var AUR_CUT = 0.5 / 255;     // what that point would add to the picture at most: below this the layer is left out ...
  var AUR_LIVE = 2 / 255;      // ... and below this it is a still picture, because no movement could be seen
  var AUR_SHEETS = 4;          // curtains: the main arc, one beyond it, one on this side of it, and the diffuse glow
  var AUR_SLOTS = 11;          // numbers a curtain is described by, in fours (see aurora() for the order)
  var AUR_ROWS = 16;           // heights at which the sky under the lights is sampled
  var AUR_PATH = 5;            // the most a curtain seen edge on gains over the same curtain seen side on
  var AUR_ENDS = [700, 1500];  // km from the middle of an arc along it: between these it fades out
  var AUR_MOST = 1.8;          // the light never passes this (in display units before the tone curve): bright, not white
  var AUR_FINE = 1.6;          // detail finer than about four pixels is faded out instead of flickering (radians of phase a pixel)
  var AUR_WARP = [0.5, 0.3];   // how unevenly the rays are spaced: they bunch and spread by these shares (together below 1)
  var AUR_DIM = 0.6;           // how much colour dim light loses at look.mesopic = 1 ...
  var AUR_DIM_AT = 0.06;       // ... and the light (in display units) that keeps half of it
  var EARTH = 6371;            // km
  var AUR_SEED = 20261220;
  var AUR_GREEN = [0.14, 1, 0.36], AUR_RED = [1, 0.06, 0.22], AUR_PINK = [1, 0.3, 0.62];    // linear sRGB, before the grade
  var AUR_RED_AT = 235, AUR_RED_BELOW = 32, AUR_RED_ABOVE = 75;                              // the red: its height and how it fades, km
  var AUR_MEANDER = [780, 210, 64];      // km: the wavelengths of a curtain's folds
  var AUR_PATCH = [1500, 520];           // km: ... of the stretches along it that are brighter or dimmer
  var AUR_RAYS = [62, 27, 12, 5.5];      // km: ... of its rays
  var AUR_RAY_WEIGHT = [0.6, 0.5, 0.35, 0.22];
  var AUR_BUNCH = [330, 104];            // km: ... of the bunching of the rays
  var AUR_FIELD = null, AUR_AIR = null;

  /* what does not change: each curtain's own phases, directions and small departures from the wavelengths above */
  function auroraField() {
    if (AUR_FIELD) return AUR_FIELD;
    var seed = AUR_SEED, out = [], j, i;
    function rnd() { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; }
    for (j = 0; j < AUR_SHEETS; j++) { var r = []; for (i = 0; i < 40; i++) r.push(rnd()); out.push(r); }
    AUR_FIELD = out;
    return out;
  }
  /* how much the air takes per air mass beyond the one overhead, by colour: from the table, as for the stars */
  function auroraAir() {
    if (AUR_AIR) return AUR_AIR;
    var X = extinction(), i = 5, m = airmass(elevOf(i)) - 1;
    AUR_AIR = [-Math.log(X[i * 3]) / m, -Math.log(X[i * 3 + 1]) / m, -Math.log(X[i * 3 + 2]) / m];
    return AUR_AIR;
  }
  /* How far a wave has come, in turns, at `hz` turns a second. In a loop a wave that would make at least half a turn
     makes a whole number of them; a slower one goes a little way and comes back, never faster than it would move
     freely. Either way the loop closes, and time 0 is the same picture with and without a loop. */
  function auroraTurn(hz, time, loop, atLeastOne, at) {
    if (!(loop > 0)) return hz * time;
    var n = Math.round(hz * loop), T = 2 * Math.PI;
    if (n < 1 && atLeastOne) n = 1;
    if (n >= 1) return n * time / loop;
    return hz * loop / T * (Math.sin(T * (time / loop + at)) - Math.sin(T * at));
  }
  var auroraPx = [0, 0, 0, 1];
  function aurora(U) {
    var sky = U.prepared, sc = U.scene;
    if (!sky || !sc || !(sky.look.aurora > 0)) return null;
    var look = sky.look, strength = clamp(look.aurora, 0, 1), act = clamp(look.auroraActivity, 0, 1), hgt = clamp(look.auroraHeight, 0, 1), fringe = clamp(look.auroraFringe, 0, 1);
    /* brightness: so many cd/m2, exposed as the night sky is; in twilight the same light is worth less */
    var night = sky.nightCd / LOOK.nightKey, gain = strength * strength * AUR_KR * KR_CD / night * Math.pow(night / sky.cdPerUnit, AUR_EASE);
    if (gain < 1e-8) return null;
    var G = starFrame(U), F = auroraField(), W = U.width, H = U.height, TAU = 2 * Math.PI, j, i, k, c;
    var time = sc.time || 0, loop = sc.timeLoop || 0;
    /* their pace on the scene's clock. A quicker pace is a time-lapse: the slow, large shapes gain all of it; what is
       quick already gains little, because nothing is driven past about half a turn a second, where movement turns
       into flicker. At pace 1 every rate is its own. */
    var pace = look.auroraPace === undefined ? 1 : clamp(look.auroraPace, 0, 200);
    function rate(hz, most) { return hz * pace / (1 + hz * Math.max(0, pace - 1) / most); }
    var A = { live: false, gain: gain, width: W, height: H };
    /* the frame: the stars' own camera (a window) or the disc's map */
    if (G.dome) {
      A.frame = [G.cx, G.cy, G.R, G.rh];
      A.camR = [G.cn, G.sn, 0, 0]; A.camU = [0, 0, 0, 0]; A.camF = [0, 0, 0, 0];
    } else {
      var sb = Math.sin(U.viewAzimuth * DEG), cb = Math.cos(U.viewAzimuth * DEG), st = Math.sin(G.top / 2 * DEG), ct = Math.cos(G.top / 2 * DEG);
      A.frame = [G.cx, G.cy, 2 * G.S, G.hy];
      A.camR = [cb, -sb, 0, 0]; A.camU = [-sb * st, -cb * st, ct, 0]; A.camF = [sb * ct, cb * ct, st, 0];
    }
    A.frame2 = [G.dome ? 90 : G.top, G.curve, sky.look.dither / 255, U.look[3]];
    /* towards the pole, and how far the Earth's field leans from the vertical there (a dipole's, by the latitude) */
    var lean = Math.min(0.5, 0.5 / Math.tan(Math.max(Math.abs(sc.latitude), 25) * DEG));
    A.pole = [0, sc.latitude < 0 ? -1 : 1, lean, G.dome ? 1 : 0];
    var air = auroraAir();
    A.air = [air[0], air[1], air[2], sky.look.grain];
    A.tint = [gain, fringe * (0.1 + 0.2 * act), fringe * 0.5 * smoothstep(0.35, 1, act), AUR_DIM * clamp(look.mesopic, 0, 1)];   // light; red and pink against the green; colour lost when dim
    /* the colours, through the look's grade */
    function graded(col) {
      var o = [0, 0, 0, 0];
      for (c = 0; c < 3; c++) o[c] = Math.max(0, U.grade[c][0] * col[0] + U.grade[c][1] * col[1] + U.grade[c][2] * col[2]);
      return o;
    }
    A.colG = graded(AUR_GREEN); A.colR = graded(AUR_RED); A.colP = graded(AUR_PINK);
    A.dimc = graded(sky.dimTint);
    var dy = LUMA[0] * A.dimc[0] + LUMA[1] * A.dimc[1] + LUMA[2] * A.dimc[2];
    for (c = 0; c < 3; c++) A.dimc[c] /= dy;
    /* the sky under the lights, down the middle of the frame: what their light is added to */
    A.under = new Float32Array(AUR_ROWS * 4);
    for (k = 0; k < AUR_ROWS; k++) {
      var t = k / (AUR_ROWS - 1);
      if (G.dome) { var rho = G.R * G.rh * (1 - t); shade(U, clamp(G.cx - U.sun[3] * rho, 0.5, W - 0.5), clamp(G.cy + U.sun[2] * rho, 0.5, H - 0.5), auroraPx); }
      else shade(U, W / 2, clamp(G.hy * (1 - t), 0.5, H - 0.5), auroraPx);
      for (c = 0; c < 3; c++) A.under[k * 4 + c] = toLinear(auroraPx[c]);
    }
    /* could any of it be seen? What the brightest point would add over the sky as it is now: by day and through
       most of twilight that is nothing, and then there is no layer at all */
    var seen = 0;
    for (k = 0; k < AUR_ROWS * 4; k++) if (k % 4 < 3) {
      c = k % 4;
      var u0 = A.under[k], peak = 1 - Math.exp(-Math.min(AUR_MOST, gain * AUR_PEAK) * (A.colG[c] + A.tint[1] * A.colR[c] + A.tint[2] * A.colP[c]));
      seen = Math.max(seen, toDisplay(u0 + (1 - u0) * peak) - toDisplay(u0));
    }
    if (seen < AUR_CUT) return null;
    A.seen = seen;                                        // the most they could add to the picture, of full scale
    A.live = seen >= AUR_LIVE && pace > 0;
    /* the curtains. Y: how far off the arc passes, km. w: how thick the curtain is. Then how bright, the height of
       its brightest part, how fast it fades below and above that, how strong its rays are, how much red it has. */
    var Y0 = 900 * Math.pow(0.11, hgt), quick = 0.5 + act;
    var defs = [
      { Y: Y0, w: 2, bright: 1, at: 105 - 5 * act, below: 2.6, above: 20 + 10 * act, rays: 1, red: 1 },
      { Y: Y0 * 1.5 + 70, w: 2, bright: 0.35 * smoothstep(0.55, 0.95, act), at: 106, below: 3, above: 18 + 8 * act, rays: 0.8, red: 0.9 },        // beyond: lower in the sky
      { Y: Math.max(55, Y0 * 0.62), w: 3, bright: 0.55 * smoothstep(0.25, 0.7, act), at: 108, below: 4, above: 26 + 12 * act, rays: 1.25, red: 1.3 },  // on this side: higher
      { Y: Y0 * 0.82, w: 55, bright: 0.16, at: 112, below: 9, above: 36, rays: 0, red: 1.2 }
    ];
    var shift = (look.auroraShift || 0) / TAU;
    function phase(turns, perKm) { var p = turns + perKm * shift; return TAU * (p - Math.floor(p)); }      // 0..2 pi, however long the clock has run
    var S = A.sheets = new Float32Array(AUR_SHEETS * AUR_SLOTS * 4);
    for (j = 0; j < AUR_SHEETS; j++) {
      var d = defs[j], r = F[j], o = j * AUR_SLOTS * 4, fold = Math.min(1, d.Y / 250), g2 = d.rays * (0.12 + 0.75 * act), sum = 0;
      var breath = 1 + 0.12 * Math.sin(phase(r[1] + auroraTurn(rate(1 / (13 + 18 * r[0]), AUR_BREATH), time, loop, true, 0), 0));
      /* 0: where, how thick, how bright, the height of the brightest part
         1: how fast it fades below and above; how uneven it is along its length; how strong the rays are
         2: how much taller a bright ray is; how much lower it reaches, km; the red; how much redder a tall ray is */
      S.set([d.Y, d.w, d.bright * breath, d.at, d.below, d.above, 0.3 + 0.4 * act, g2, 0.3 * d.rays * (0.4 + act), d.rays * (0.6 + 1.6 * act), d.red, 0.35 * d.rays * (0.3 + act)], o);
      /* 3..5: the folds: how far, how often (radians a km), where they are now */
      var amps = [30 + 50 * act, 6 + 34 * act, 0.5 + 9 * act], speeds = [0.03, 0.12, 0.3];
      for (i = 0; i < 3; i++) {
        var L = AUR_MEANDER[i] * (0.8 + 0.45 * r[2 + i]), way = r[5 + i] < 0.5 ? -1 : 1;
        S[o + 12 + i] = d.rays > 0 || i === 0 ? amps[i] * fold : 0;
        S[o + 16 + i] = TAU / L;
        S[o + 20 + i] = phase(r[8 + i] + way * auroraTurn(rate(speeds[i] * quick / L, AUR_FASTEST), time, loop, false, r[24 + i]), TAU / L);
      }
      S[o + 19] = d.w < 20 ? 1 : 0;                         // the pink border belongs to a thin curtain only
      /* 6: the brighter and dimmer stretches: how often, where */
      for (i = 0; i < 2; i++) {
        var Lp = AUR_PATCH[i] * (0.8 + 0.45 * r[11 + i]);
        S[o + 24 + i] = TAU / Lp;
        S[o + 26 + i] = phase(r[13 + i] + (i ? -1 : 1) * auroraTurn(rate(0.08 * quick / Lp, AUR_FASTEST), time, loop, false, r[27 + i]), TAU / Lp);
      }
      /* 7..9: the rays: how often, where, how strong each scale is */
      var rayWay = r[15] < 0.5 ? -1 : 1, raySpeeds = [0.25, 0.45, 0.8, 1.3];
      for (i = 0; i < 4; i++) {
        var Lr = AUR_RAYS[i] * (0.85 + 0.3 * r[16 + i]);
        S[o + 28 + i] = TAU / Lr;
        S[o + 32 + i] = phase(r[20 + i] + (i === 1 ? -rayWay : rayWay) * auroraTurn(rate(raySpeeds[i] * quick / Lr, AUR_FASTEST), time, loop, i === 3, r[29 + i]), TAU / Lr);
        S[o + 36 + i] = AUR_RAY_WEIGHT[i];
        sum += AUR_RAY_WEIGHT[i] * AUR_RAY_WEIGHT[i];
      }
      S[o + 15] = Math.exp(-g2 * g2 * sum / 4);             // keeps a rayed curtain as bright on average as an even one
      /* 10: where the rays bunch: how often, where */
      for (i = 0; i < 2; i++) {
        var Lb = AUR_BUNCH[i] * (0.8 + 0.45 * r[33 + i]);
        S[o + 40 + i] = TAU / Lb;
        S[o + 42 + i] = phase(r[35 + i] + (i ? 1 : -1) * auroraTurn(rate(0.1 * quick / Lb, AUR_FASTEST), time, loop, false, r[37 + i]), TAU / Lb);
      }
    }
    return A;
  }

  /* where a pixel looks, as the slope of its line of sight (east and north per unit of height), measured from the
     magnetic zenith instead of the zenith: in that measure a curtain that hangs along the field stands upright.
     o = [east, north, the frame's own height for the pixel (0 at the horizon line, 1 at the top), how far it looks up].
     false: the pixel does not look at the sky. */
  function auroraLook(A, x, y, o) {
    var dE, dN, dZ, t;
    if (A.pole[3] < 0.5) {
      var p = (x - A.frame[0]) / A.frame[2], q = (A.frame[1] - y) / A.frame[2], k = 2 / (1 + p * p + q * q), a = k * p, b = k * q, c = k - 1;
      dE = a * A.camR[0] + b * A.camU[0] + c * A.camF[0]; dN = a * A.camR[1] + b * A.camU[1] + c * A.camF[1]; dZ = a * A.camR[2] + b * A.camU[2] + c * A.camF[2];
      t = (A.frame[3] - y) / A.frame[3];
    } else {
      var px = (x - A.frame[0]) / A.frame[2], py = (y - A.frame[1]) / A.frame[2], rho = Math.max(Math.sqrt(px * px + py * py), 1e-6);
      t = 1 - rho / A.frame[3];
      var el = 1.5707963 * Math.pow(Math.max(t, 0), A.frame2[1]), ce = Math.cos(el), ux = px / rho, uy = -py / rho;
      dE = ce * (A.camR[0] * ux + A.camR[1] * uy); dN = ce * (A.camR[0] * uy - A.camR[1] * ux); dZ = Math.sin(el);
    }
    o[2] = t; o[3] = dZ;
    if (dZ < 0.001 || t <= 0) return false;
    o[0] = dE / dZ + A.pole[2] * A.pole[0]; o[1] = dN / dZ + A.pole[2] * A.pole[1];
    return true;
  }
  function auroraShape(z, below, above) {                  // 1 at z = 0, fading at its own pace to either side
    var q = above / below;
    return (1 + q) / (Math.exp(Math.min(-z / below, 60)) + q * Math.exp(Math.min(z / above, 60)));
  }
  var aurV = [0, 0, 0, 0], aurVx = [0, 0, 0, 0], aurVy = [0, 0, 0, 0];
  function auroraPixel(A, x, y, out) {
    out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 0;
    if (!auroraLook(A, x, y, aurV)) return out;
    var nx = A.pole[0], ny = A.pole[1], vx = aurV[0], vy = aurV[1], t = aurV[2], vv = Math.sqrt(vx * vx + vy * vy), vn = vx * nx + vy * ny;
    if (vn <= 0.03 * vv) return out;                                 // looking along the arcs, past their ends, or away from the pole
    var cosA = vn / vv, tanA = (vx * ny - vy * nx) / vn, far = smoothstep(0.001, 0.03, aurV[3]), S = A.sheets, j, i, c;
    /* how far along a curtain one pixel reaches: detail finer than that is faded out */
    var tx = tanA, ty = tanA;
    if (auroraLook(A, x + 1, y, aurVx)) { var nX = aurVx[0] * nx + aurVx[1] * ny; if (nX > 0) tx = (aurVx[0] * ny - aurVx[1] * nx) / nX; }
    if (auroraLook(A, x, y + 1, aurVy)) { var nY = aurVy[0] * nx + aurVy[1] * ny; if (nY > 0) ty = (aurVy[0] * ny - aurVy[1] * nx) / nY; }
    var dT = Math.sqrt((tx - tanA) * (tx - tanA) + (ty - tanA) * (ty - tanA)) / AUR_FINE, even = 1 / (1 + tanA * tanA / 6.25), green = 0, red = 0, pink = 0;
    for (j = 0; j < AUR_SHEETS; j++) {
      var o = j * AUR_SLOTS * 4, Y = S[o], bright = S[o + 2];
      if (bright <= 0) continue;
      /* the folds: how far the curtain has wandered here, and how steeply. Towards its far ends a curtain is seen
         along its length, fold behind fold: there they merge into an even band, so they are let go */
      var u = Y * tanA, du = Y * dT, M = 0, Mu = 0, f, ph;
      if (Math.abs(u) >= AUR_ENDS[1]) continue;                      // past the end of the arc
      for (i = 0; i < 3; i++) {
        f = S[o + 16 + i] * du; f = S[o + 12 + i] * even * Math.exp(-f * f); ph = S[o + 16 + i] * u + S[o + 20 + i];
        M += f * Math.sin(ph); Mu += f * S[o + 16 + i] * Math.cos(ph);
      }
      var s = (Y + M) / cosA, psi = s / EARTH, sp = Math.sin(psi), cp = Math.cos(psi), q = cp - sp / vv;
      if (q <= 0.9) continue;                                        // the line of sight is some 700 km up before it gets there
      var h = EARTH * (1 / q - 1);
      if (h >= 700) continue;                                        // above the lights: they thin out from 450 km
      var cg = tanA + Mu * (Y / (Y + M)) * (1 + tanA * tanA), edge = Math.sqrt(1 + cg * cg);      // 1 / sine of the angle the sight line crosses the curtain at
      var path = Math.sqrt(1 + vv * vv) * edge / (vv * q);
      path = path / (1 + path / AUR_PATH);
      var spread = S[o + 1] * edge * (cp + vv * sp) / (vv * q);       // km of height the sight line passes through inside the curtain
      var below = Math.sqrt(S[o + 4] * S[o + 4] + spread * spread), z = h - S[o + 3];
      if (z < -14 * below) continue;                                 // under the curtain
      /* along the curtain: brighter and dimmer stretches ... */
      f = S[o + 24] * du; var n1 = Math.exp(-f * f) * Math.sin(S[o + 24] * u + S[o + 26]);
      f = S[o + 25] * du; n1 += 0.6 * Math.exp(-f * f) * Math.sin(S[o + 25] * u + S[o + 27]);
      /* ... and the rays, which bunch and spread along it */
      var n2 = 0, nt = 0, rayed = 0;
      if (S[o + 7] > 0) {
        var b1 = S[o + 40] * u + S[o + 42], b2 = S[o + 41] * u + S[o + 43];
        var uw = u + AUR_WARP[0] / S[o + 40] * Math.sin(b1) + AUR_WARP[1] / S[o + 41] * Math.sin(b2), dw = du * (1 + AUR_WARP[0] * Math.cos(b1) + AUR_WARP[1] * Math.cos(b2));
        for (i = 0; i < 4; i++) {
          f = S[o + 28 + i] * dw; f = S[o + 36 + i] * Math.exp(-f * f) * Math.sin(S[o + 28 + i] * uw + S[o + 32 + i]);
          n2 += f; if (i < 2) nt += f;
        }
        /* a curtain is rayed where it is bright and even where it is dim, and its rays show above the border, which stays even */
        rayed = S[o + 7] * clamp(0.7 + 0.5 * n1, 0.2, 1.5) * (0.3 + 0.7 * smoothstep(0, 1.5 * S[o + 5], z));
      }
      var E = bright * path * Math.exp(S[o + 6] * n1 + rayed * n2) * S[o + 15] * (1 - smoothstep(AUR_ENDS[0], AUR_ENDS[1], Math.abs(u))) * (1 - smoothstep(450, 700, h));
      z += S[o + 9] * nt;                                            // a bright ray reaches lower ...
      var above = Math.sqrt(S[o + 5] * S[o + 5] * Math.exp(2 * S[o + 8] * nt) + spread * spread);   // ... and higher
      green += E * (S[o + 4] + S[o + 5]) / (below + above) * auroraShape(z, below, above);
      var rb = Math.sqrt(AUR_RED_BELOW * AUR_RED_BELOW + spread * spread), ra = Math.sqrt(AUR_RED_ABOVE * AUR_RED_ABOVE + spread * spread);
      red += E * S[o + 10] * Math.exp(S[o + 11] * nt) * (AUR_RED_BELOW + AUR_RED_ABOVE) / (rb + ra) * auroraShape(h - AUR_RED_AT, rb, ra);   // tall rays are redder
      if (S[o + 19] > 0) {
        var pb = Math.sqrt(3.2 + spread * spread), pa = Math.sqrt(16 + spread * spread);
        pink += E * Math.exp(rayed * n2) * 5.8 / (pb + pa) * auroraShape(z + 2.5 * S[o + 4], pb, pa);
      }
    }
    if (green + red + pink <= 0) return out;
    /* the air between: dimmer and redder towards the frame's horizon */
    var e = A.frame2[0] * Math.pow(t, A.frame2[1]), X = 1 / (Math.sin(e * DEG) + 0.50572 * Math.pow(e + 6.07995, -1.6364)) - 1;
    var light = [0, 0, 0], Yl = 0;
    for (c = 0; c < 3; c++) {
      light[c] = A.tint[0] * far * (green * A.colG[c] + A.tint[1] * red * A.colR[c] + A.tint[2] * pink * A.colP[c]) * Math.exp(-A.air[c] * X);
      Yl += LUMA[c] * light[c];
    }
    /* the brightest light is held back, so that it stays a colour; dim light loses its colour, as the sky's does */
    var held = Yl > 1e-6 ? AUR_MOST * (1 - Math.exp(-Yl / AUR_MOST)) / Yl : 1;
    for (c = 0; c < 3; c++) light[c] *= held;
    Yl *= held;
    var keep = 1 - A.tint[3] * AUR_DIM_AT / (Yl + AUR_DIM_AT);
    var xr = Math.min(t, 1) * (AUR_ROWS - 1), k0 = Math.min(AUR_ROWS - 2, Math.floor(xr)), fr = xr - k0;
    for (c = 0; c < 3; c++) {
      var L = mix(Yl * A.dimc[c], light[c], keep);
      /* added to the sky's own light before the tone curve; what is returned is the display value that, screened
         over the sky as it was drawn, lands there */
      var sky = mix(A.under[k0 * 4 + c], A.under[k0 * 4 + 4 + c], fr), d0 = toDisplay(sky);
      out[c] = (toDisplay(sky + (1 - sky) * (1 - Math.exp(-L))) - d0) / Math.max(1 - d0, 1e-4);
      if (out[c] > out[3]) out[3] = out[c];
    }
    return out;
  }
  /* Screens the layer over RGBA bytes, the way the GPU blends it: the reference for the lights' pass. The noise
     against banding is its own here too (the first pass has rounded the sky already); where there is film grain,
     the GPU keeps it whole under the lights and this keeps it nearly so. */
  var aurOut = [0, 0, 0, 0];
  function auroraOnto(data, w, h, A, rnd) {
    var x, y, c, dither = A.frame2[2], grain = A.air[3];
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      auroraPixel(A, x + 0.5, y + 0.5, aurOut);
      var n = dither > 0 || grain > 0 ? rnd() + rnd() - 1 : 0;
      if (!(aurOut[3] > 0)) continue;
      var p = (y * w + x) * 4, ramp = dither * smoothstep(0, 0.001, aurOut[3]);
      for (c = 0; c < 3; c++) { var v = clamp(aurOut[c] + n * (ramp + grain * aurOut[c]), 0, 1); data[p + c] = Math.round(v * 255 + data[p + c] * (1 - v)); }
    }
  }

  /* ---------- plain gradients, for CSS, Figma, a Flutter LinearGradient ----------
     n colours from the top edge of the frame to the bottom edge, down the middle, without the glow close to the sun
     (a flat gradient cannot hold a glow that has a centre). sunAzimuth is needed only when the view has a compass. */
  function stops(sky, viewIn, n, sunAzimuth) {
    n = n || 24;
    var calm = merge(sky, { look: merge(sky.look, { glow: 0 }) });
    var U = uniforms(calm, merge(viewIn, { mode: 'window' }), 2, 1, sunAzimuth), out = [], px = [0, 0, 0, 1], i;
    for (i = 0; i < n; i++) {
      shade(U, 1, n === 1 ? 0.5 : i / (n - 1), px);
      var r = Math.round(px[0] * 255), g = Math.round(px[1] * 255), b = Math.round(px[2] * 255);
      out.push({ offset: n === 1 ? 0 : i / (n - 1), r: r, g: g, b: b, hex: '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1) });
    }
    return out;
  }
  function css(sky, view, n, sunAzimuth) {
    return 'linear-gradient(180deg, ' + stops(sky, view, n, sunAzimuth).map(function (s) { return s.hex + ' ' + (s.offset * 100).toFixed(1) + '%'; }).join(', ') + ')';
  }

  /* ---------- a scene: when, where, how it looks, how it is framed. Plain data, so it can be saved and passed around. ---------- */
  var SCENE = { hour: 12, latitude: 40, dayOfYear: 80, look: null, view: null,
    /* for the stars and the polar lights only */
    time: 0,          // seconds: what the stars' shimmer and the lights' movement run on. Leave at 0 for a still.
    timeLoop: 0,      // seconds after which `time` starts again: both then repeat without a seam (0 = they need not)
    trail: 0,         // hours of sky that pass during one frame. A fast run draws each star as a streak that long,
                      // as a camera's shutter would; without it stars jump from frame to frame.
    pixelScale: 1 };  // for a small preview of a larger frame: its width over the full width. Star sizes shrink with it.
  function frame(sceneIn, width, height, timeSeed) {
    var s = merge(SCENE, sceneIn), sun = sunPosition(s), sky = prepare(sun.elevation, s.look);
    var U = uniforms(sky, s.view, width, height, sun.azimuth, timeSeed);
    U.sunPosition = sun; U.prepared = sky; U.scene = s; U.stars = stars(U); U.aurora = aurora(U);
    return U;
  }

  /* ---------- pacing: a run through the day that slows down while the sky is changing ----------
     pacing({latitude, dayOfYear, from, to, linger}) -> { hourAt(u), uAt(hour) }, u = 0..1 through the run.
     linger 0 = the clock runs evenly. 1 = the run slows down, up to eight times, while the sun is between 20 degrees
     below the horizon and 13 above: there the picture changes about seven times as fast per degree of sun as it does
     at midday (tools/check-smooth.cjs --rate measures it). At 40 degrees north dawn and dusk then take about two
     thirds of a whole day's run, and day and night about a sixth each. */
  function lingerAt(el) { return smoothstep(-20, -13, el) * (1 - smoothstep(-1, 13, el)); }
  function pacing(o) {
    o = o || {};
    var from = o.from === undefined ? 0 : o.from, to = o.to === undefined ? from + 24 : o.to, linger = o.linger === undefined ? 1 : o.linger;
    if (to <= from) to += 24;
    var n = Math.max(2, Math.round((to - from) * 60)), step = (to - from) / n, cum = new Float64Array(n + 1), i;
    for (i = 0; i < n; i++) {
      var el = sunPosition({ hour: from + (i + 0.5) * step, latitude: o.latitude, dayOfYear: o.dayOfYear }).elevation;
      cum[i + 1] = cum[i] + 1 + 7 * linger * lingerAt(el);
    }
    return {
      from: from, to: to, loops: Math.abs(to - from - 24) < 1e-9,
      hourAt: function (u) {
        u = this.loops ? u - Math.floor(u) : clamp(u, 0, 1);
        var target = u * cum[n], lo = 0, hi = n;
        while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (cum[mid] <= target) lo = mid; else hi = mid; }
        return from + (lo + (target - cum[lo]) / (cum[lo + 1] - cum[lo])) * step;
      },
      uAt: function (hour) {
        var x = (hour - from) / step;
        if (this.loops) x = ((x % n) + n) % n; else x = clamp(x, 0, n);
        var k = Math.min(n - 1, Math.floor(x));
        return (cum[k] + (cum[k + 1] - cum[k]) * (x - k)) / cum[n];
      }
    };
  }

  return {
    version: 1, table: TB, SCENE: SCENE, frame: frame, pacing: pacing, N_EL: N_EL, N_AZ: N_AZ, LOOK: LOOK, LOOKS: LOOKS, VIEW: VIEW,
    sunPosition: sunPosition, sunAt: sunAt, sceneAt: sceneAt, dayEvents: dayEvents, phase: phase,
    prepare: prepare, uniforms: uniforms, shade: shade, render: render, stops: stops, css: css,
    stars: stars, starDot: starDot, starField: starField, STAR_EDGE: STAR_EDGE, STAR_FLOOR: STAR_FLOOR,
    aurora: aurora, auroraPixel: auroraPixel, AURORA: { sheets: AUR_SHEETS, slots: AUR_SLOTS, rows: AUR_ROWS, path: AUR_PATH, ends: AUR_ENDS, most: AUR_MOST, fine: AUR_FINE, warp: AUR_WARP, dimAt: AUR_DIM_AT, earth: EARTH, redAt: AUR_RED_AT, redBelow: AUR_RED_BELOW, redAbove: AUR_RED_ABOVE },
    keyAt: function (h, look) { return keyAt(h, merge(LOOK, look)); }, toLinear: toLinear, toDisplay: toDisplay, merge: merge
  };
});
