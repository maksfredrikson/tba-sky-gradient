/* TBA Sky core: the clear sky of a whole day as one function of the sun's elevation.

   No DOM, no WebGL. Works in a browser (global TBASky), in Node (require) and is mirrored by
   flutter/lib/sky/sky_model.dart. The colours come from data/sky-table.bin (see tools/bake.cjs).

   One call:  frame(scene, width, height)  -> everything a pixel needs (pass it to TBASkyGL or to render()).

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
    dither: 1                       // 1 = break up banding with noise of one 8-bit step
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
    return data;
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
  var SCENE = { hour: 12, latitude: 40, dayOfYear: 80, look: null, view: null };
  function frame(sceneIn, width, height, timeSeed) {
    var s = merge(SCENE, sceneIn), sun = sunPosition(s), sky = prepare(sun.elevation, s.look);
    var U = uniforms(sky, s.view, width, height, sun.azimuth, timeSeed);
    U.sunPosition = sun; U.prepared = sky;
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
    sunPosition: sunPosition, sunAt: sunAt, dayEvents: dayEvents, phase: phase,
    prepare: prepare, uniforms: uniforms, shade: shade, render: render, stops: stops, css: css,
    keyAt: function (h, look) { return keyAt(h, merge(LOOK, look)); }, toLinear: toLinear, toDisplay: toDisplay, merge: merge
  };
});
