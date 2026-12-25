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
    birds: 0,                       // a flock of birds: how many, up to 2,000. 0 = none, and nothing is worked out or drawn for them. A few dozen read as birds, hundreds as one body
    birdSize: 1,                    // how near they are: 1 = far away and small, more = nearer (larger, wider apart, quicker across the frame), as far as the frame has room for the flock
    birdActivity: 0.4,              // how lively: 0 = a slow, calm body that mostly glides, 1 = a quick one that ripples, swings wider through its turns and keeps beating its wings
    birdChaos: 0.5,                 // how loose: 0 = one body that only bends and rolls; more = it draws out into a ribbon and gathers again, grows denser and looser, and now and then breaks in two and closes up
    birdAt: null,                   // where it keeps to: [across, down], shares of the frame from its left and from its top. null = it has the whole sky
    birdRange: 1,                   // how far it roams from there: 1 = as far as the frame lets it around that place, 0 = as near as a flock of its size can keep
    birdSeed: 1,                    // which flock: another whole number gives other birds on another path
    stars: 0.7,                     // how deep the night's stars go: 0 = none, 1 = everything the eye could see on a dark night
    twinkle: 0.6,                   // how much they shimmer: 0 = still, 1 = as on an ordinary clear night
    starSize: 1,                    // radius (sigma) of a faint star, in device pixels at full size; bright ones grow to twice that
    aurora: 0,                      // the polar lights: 0 = none (and nothing is drawn or worked out for them), 1 = a bright display
    auroraActivity: 0.4,            // their shape: 0 = one quiet, even arc; 1 = rayed, folded bands, taller and quicker
    auroraHeight: 0.5,              // where they stand: 0 = low over the horizon towards the pole, 1 = up to the zenith
    auroraAt: null,                 // or a place on the frame: [across, down], shares of it from its left and from its top. The display is turned to stand there, whichever way the pole is, and its main arc's lower edge is put at that height. null = towards the pole, as high as auroraHeight says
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
    lift: 0,            // window: 0..1, how far the band from groundSoft above the horizon to groundSoft below it keeps the
                        // lightness and chroma of its top row on the way to the ground (no grey haze). 0 = off, the picture as before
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
      view2: [dome ? 1 : 0, v.curve, Math.max(1e-4, v.groundSoft), dome ? 0 : clamp(v.lift || 0, 0, 1)],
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
  /* The colour at elevation e (degrees) and angle cosine cphi, after the tone curve: linear, into out[0..2]. */
  function colourAt(U, e, cphi, out) {
    var i, c, k;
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
    var gr = [0, 0, 0];
    /* grade. Where it pushes a channel below zero (the deepest oranges of the brand look are outside sRGB) the channel
       is eased in instead of cut off: a cut leaves a crease, and a crease shows as a line in a smooth gradient. */
    var knee = KNEE * (LUMA[0] * col[0] + LUMA[1] * col[1] + LUMA[2] * col[2]);
    for (c = 0; c < 3; c++) { var G = U.grade[c], gx = G[0] * col[0] + G[1] * col[1] + G[2] * col[2]; gr[c] = 0.5 * (gx + Math.sqrt(gx * gx + knee * knee)); }
    /* very bright light loses its colour on the way to white, as it does in the eye and on film */
    var Yg = LUMA[0] * gr[0] + LUMA[1] * gr[1] + LUMA[2] * gr[2], hot = Yg * Yg / (Yg * Yg + 9);
    for (c = 0; c < 3; c++) {
      var v = mix(gr[c], Yg, hot);
      out[c] = 1 - Math.exp(-v);                                                    // tone curve
    }
  }
  /* OKLab, for the band under the horizon (lift) */
  function toLab(c, o) {
    var l = Math.cbrt(Math.max(0, 0.4122214708 * c[0] + 0.5363325363 * c[1] + 0.0514459929 * c[2]));
    var m = Math.cbrt(Math.max(0, 0.2119034982 * c[0] + 0.6806995451 * c[1] + 0.1073969566 * c[2]));
    var s = Math.cbrt(Math.max(0, 0.0883024619 * c[0] + 0.2817188376 * c[1] + 0.6299787005 * c[2]));
    o[0] = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
    o[1] = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
    o[2] = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
    return o;
  }
  function fromLab(o, c) {
    var l = o[0] + 0.3963377774 * o[1] + 0.2158037573 * o[2], m = o[0] - 0.1055613458 * o[1] - 0.0638541728 * o[2], s = o[0] - 0.0894841775 * o[1] - 1.2914855480 * o[2];
    l = l * l * l; m = m * m * m; s = s * s * s;
    c[0] = clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, 0, 1);
    c[1] = clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, 0, 1);
    c[2] = clamp(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s, 0, 1);
    return c;
  }
  /* lift (window only, view2[3]): in the band from groundSoft above the horizon to groundSoft below it, the colour
     keeps at least the lightness and the chroma of a straight path in OKLab from the band's top row to its bottom
     row, so the haze near the horizon does not turn it grey on its way to the ground. Its hue and chroma are the
     two colours' a, b weighted by their chroma: they change smoothly, with no edge where one becomes the stronger
     and no sweep through other hues where the two disagree. out: linear. */
  var liftT = [0, 0, 0], liftB = [0, 0, 0], liftA = [0, 0, 0], liftP = [0, 0, 0], liftQ = [0, 0, 0];
  function lift(U, uy, cphi, out) {
    var top = U.view[3] - U.view2[2], s = (uy - top) / (2 * U.view2[2]), c;
    if (s <= 0 || s >= 1) return;
    var et = top > 0 ? U.view[2] * Math.pow(U.view2[2] / U.view[3], U.view2[1]) : U.view[2];
    toLab(out, liftA);
    colourAt(U, et, cphi, liftT); toLab(liftT, liftP);
    colourAt(U, 0, cphi, liftB);
    for (c = 0; c < 3; c++) liftB[c] = mix(liftB[c], U.ground[c], U.ground[3]);
    toLab(liftB, liftQ);
    for (c = 0; c < 3; c++) liftP[c] = mix(liftP[c], liftQ[c], s);
    var ca = Math.hypot(liftA[1], liftA[2]), cb = Math.hypot(liftP[1], liftP[2]);
    var cs = ca + cb, k = U.view2[3];
    var m1 = cs > 1e-9 ? (liftA[1] * ca + liftP[1] * cb) / cs : 0, m2 = cs > 1e-9 ? (liftA[2] * ca + liftP[2] * cb) / cs : 0;
    liftQ[0] = mix(liftA[0], Math.max(liftA[0], liftP[0]), k);
    liftQ[1] = mix(liftA[1], m1, k);
    liftQ[2] = mix(liftA[2], m2, k);
    fromLab(liftQ, out);
  }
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
    colourAt(U, e, cphi, out);
    var gm = smoothstep(0, U.view2[2], below) * U.ground[3];
    for (c = 0; c < 3; c++) out[c] = mix(out[c], U.ground[c], gm);               // beyond the horizon
    if (U.view2[3] > 0 && U.view2[0] < 0.5) lift(U, uy, cphi, out);
    for (c = 0; c < 3; c++) out[c] = clamp(toDisplay(out[c]), 0, 1);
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
  var AUR_FAR = [900, 99];     // km: how far off the main arc passes at look.auroraHeight 0 and at 1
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
    /* how far off the main arc passes, km: from 900 (low over the horizon) to 99 (its border half way up, its rays at the zenith) */
    var Y0 = AUR_FAR[0] * Math.pow(AUR_FAR[1] / AUR_FAR[0], hgt), place = look.auroraAt;
    if (place && isFinite(place[0]) && isFinite(place[1])) {
      /* Or they are given a place on the frame (look.auroraAt). Then the display is turned about the vertical until
         its middle, where an arc comes nearest and stands highest, is seen in the direction that point of the frame
         looks in; and the main arc is as far off as puts its lower edge at the height that point looks up at. The
         arc is kept within the distances above, so a point higher than about half way up the sky gives the nearest
         one, and a point at the horizon or under it the farthest. */
      auroraSight(A, clamp(place[0], 0, 1) * W, clamp(place[1], 0, 1) * H, aurV);
      var run = Math.sqrt(aurV[0] * aurV[0] + aurV[1] * aurV[1]);
      if (run > 1e-6) { A.pole[0] = aurV[0] / run; A.pole[1] = aurV[1] / run; }
      var slope = 1 / (run / Math.max(aurV[2], 0.02) + lean), low = EARTH / (EARTH + 105 - 5 * act);
      Y0 = clamp(EARTH * (Math.acos(low / Math.sqrt(1 + slope * slope)) - Math.atan(slope)), AUR_FAR[1], AUR_FAR[0]);
    }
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
    var quick = 0.5 + act;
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

  /* where a point of the frame looks: o = east, north, up (a direction of length 1). The frame's own camera, as in
     auroraLook() below, which the pixels go through. */
  function auroraSight(A, x, y, o) {
    if (A.pole[3] < 0.5) {
      var p = (x - A.frame[0]) / A.frame[2], q = (A.frame[1] - y) / A.frame[2], k = 2 / (1 + p * p + q * q), a = k * p, b = k * q, c = k - 1;
      o[0] = a * A.camR[0] + b * A.camU[0] + c * A.camF[0]; o[1] = a * A.camR[1] + b * A.camU[1] + c * A.camF[1]; o[2] = a * A.camR[2] + b * A.camU[2] + c * A.camF[2];
    } else {
      var px = (x - A.frame[0]) / A.frame[2], py = (y - A.frame[1]) / A.frame[2], rho = Math.max(Math.sqrt(px * px + py * py), 1e-6);
      var el = 1.5707963 * Math.pow(Math.max(1 - rho / A.frame[3], 0), A.frame2[1]), ce = Math.cos(el), ux = px / rho, uy = -py / rho;
      o[0] = ce * (A.camR[0] * ux + A.camR[1] * uy); o[1] = ce * (A.camR[0] * uy - A.camR[1] * ux); o[2] = Math.sin(el);
    }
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

  /* ---------- the birds ----------
     A flock over the sky: the last layer, off by default. Nothing here runs while look.birds is 0.

     The flock is flown as one body of particles: a stream that pours along a track, the way a murmuration moves, or
     a school of fish. Three things make it.

     The track (flockPath) is a closed curve through the sky part of the frame, flown once a round: figures of eight
     where the round is long enough and the frame has the room, so that the flock turns both ways, and wheels where
     not. Every bird has a place along the stream, the point of the track nearest to it, and steers by the track
     there. So the head of the stream is in a turn that its tail has yet to reach, and the body bends through it.

     The birds make the stream a body (flockStep). Each goes by the birds near it, as in the flocking simulation
     Craig Reynolds described in 1987 ("boids"): keep apart, fly the same way. And each goes by how crowded it is:
     where the birds are closer than they like they press apart, and where they are sparser they draw together, as a
     liquid does. So the flock can be squeezed and stretched, and holds together. A wave runs down the stream from
     head to tail, each bird has small gusts of its own, they turn back from the frame's edges and from the horizon,
     and they prefer level flight. A bird behind the middle of the stream flies faster and one ahead of it slower,
     so the stream keeps its length, and a bird that has lost the flock turns harder to come back.

     And the flock is loose (look.birdChaos): it does not keep the one shape it is laid out in. Over a round it draws
     out into a ribbon and gathers again, it has more room and less, so it is now a small dense body and now a wide
     thin one, its outline swells and bends, and now and then it breaks in two and closes up. All of that is done by
     moving the place along the stream each bird is asked to keep, and by letting the stream be narrower than it is
     laid out (never wider): the birds still fly the same track, so a loose flock stays in the frame as a tight
     one does. Next to none of it asks a bird to fly faster than the flock flies by itself: what is drawn out or
     broken off falls back, the rest falls back to it, and the flock regains its place slowly. And where its
     track presses a flock hard, it is less loose for that while. At 0 none of it runs, and the flock is one body
     that only bends and rolls.

     Every pull is measured in the flock's own time and force: how fast its heading swings in its tightest turn, and
     how hard that turn is. So a flock of forty and one of two thousand, a slow one and a fast one, fly the same
     flight. And the flock is laid out (flockMake) no larger than lets the frame hold a track it can follow as one
     body: led through a turn tighter than about one and a half half-widths of its stream, a flock comes apart.
     That sets how much of the frame a flock can take up, and a flock of more birds is one of smaller birds. Birds
     asked for larger than that are drawn larger, up to twice, in a flock that is laid out no larger.

     They fly in a space of their own in front of a camera of their own (flockFrame): the unit is the frame's shorter
     side, far birds are smaller and paler, a level circle is seen as a flat ellipse, and each bird is seen from the
     side it shows. A bird is drawn as five soft strokes: a body, and two wings of two parts each, as wide as a wing
     seen from there is.

     The same picture for the same moment, whoever asks and however often. The flock is not moved by the pictures
     that are drawn. Its state is stepped in fixed steps (about fifteen a second) from a fixed start, and a moment
     between two steps is their mix: flockAt(). So a still of time T is frame T of a video, at any frame rate. The
     birds near a bird are found by sorting all of them into cells, in an order that their positions alone decide,
     so the sums come out the same in every engine and the cost grows with the number of birds, not its square.

     What that costs. The flock's motion is a round of fixed length: the scene's timeLoop when it has one (a long one
     is cut into equal rounds), BIRD_ROUND seconds otherwise. The time asked for is taken within the round, so a
     moment costs at most one pass over a round, however large its time. States are kept every few seconds, and a
     clock that runs on costs one step a step.

     How a round closes. A flock does not come back to where it was, so two things are done. What drives it repeats
     with the round: the track, the wave, each bird's gusts, its wing beats. And over the last stretch of the round
     (a fifth of it, 6 to 12 seconds; all of a shorter one) the flock is eased into the flock that began the round:
     the one flown in the lead-in to it. The birds of a body that flows change places, so a bird is not eased to its
     own old place, which would draw the whole flock through itself. Each bird is paired (flockPairs) with the bird
     of the lead-in flight nearest to it, one to one, and eased to that bird's place, size and wing beat. Position
     and heading meet exactly: the frame after the last is the first. That easing is a correction laid over the
     simulation: while it lasts a bird's path is a blend of two flights, and the rule that keeps birds apart is not
     enforced on the blend, so for those seconds the spacing is less even.

     birds(U) -> { count, data, clip, live }, or null when there is nothing to draw. BIRD.numbers numbers a bird: seven
     points (x, y in pixels: left wing tip, left wrist, shoulders, right wrist, right wing tip, tail, head), six
     half-widths in pixels (the five wing points, the body), then r, g, b (display sRGB 0..1) and alpha.
     birdCover() says how much of a pixel a bird covers; birdsOnto() draws them into RGBA bytes, as the GPU does. */
  var BIRD_MOST = 2000;        // more birds than this are not flown
  var BIRD_SPAN = 0.016;       // a wingspan at birdSize 1, in the flock's unit (the frame's shorter side), at the middle distance
  var BIRD_ROUND = 240;        // seconds: the length of the flock's round when the scene has no loop
  var BIRD_EASE = [6, 12];     // seconds at the end of a round over which the flock is eased into the one that began the round: a fifth of the round, within these
  var BIRD_SHORT = 4;          // seconds: a loop shorter than this is not flown as a loop
  var BIRD_LEAD = [8, 6, 15];  // how long the flock flies before the lead-in to a round begins, to settle: so many of its own measure of time, within so many seconds
  var BIRD_HZ = 15;            // steps a second (about: a round is a whole number of steps). A moment between two steps is their mix.
  var BIRD_KEEP = 150;         // steps between the states that are kept to start again from
  var BIRD_HELD = 4000;        // the flocks flown lately are kept, with their states: up to this many birds in all
  var BIRD_FAR = 1.5;          // the camera: how far the middle of the flock's range is, in units
  var BIRD_DEEP = 0.42;        // ... and how far that range reaches to either side of the middle, towards and away
  var BIRD_ROOM = 2.4;         // the room a bird keeps from the birds next to it, in wingspans, about
  var BIRD_WIDE = 3.75;        // a flock wider than this to either side of its middle, in wingspans, is a far one: its birds are smaller
  var BIRD_TURN = 1.7;         // the turns the flock is led through are laid out for this radius, in half-widths of its stream; none it is let fly is tighter than 0.88 of it
  var BIRD_EIGHT = 0.5;        // a figure of eight is this much as wide as it is long: two rounds side by side
  var BIRD_PACE = [1.65, 1.5]; // a round whose length no whole number of eights makes is flown on fewer of them, slower, or on more, faster: no more than so many times the one or the other, or on wheels
  var BIRD_CELLS = 65536;      // the cells the birds are sorted into to find the ones near each: no more than this
  var BIRD_ROUND_CELLS = [0, 0, 0, 1, 0, 0, -1, 1, 0, 0, 1, 0, 1, 1, 0, -1, -1, 1, 0, -1, 1, 1, -1, 1, -1, 0, 1, 0, 0, 1, 1, 0, 1, -1, 1, 1, 0, 1, 1, 1, 1, 1];      // a cell and half of the cells round it: every pair of cells once
  var BIRD_SHAPES = [1.0265, 1.075]; // the shapes of room a flock is given, longer side over shorter: 1, then this, then each this much longer. The usual formats (4:5, 9:16, 16:9, phone screens, 4:3, 3:2, 16:10, 2:1) are one in a hundred or more from a step
  var BIRD_PLACE = [3, 2];   // a flock that is given a place keeps a room of at least this many of its own half-widths to either side of it, and so many above and below
  var BIRD_SEED = 20261221;
  var BIRD_TONE = 0.05;        // a bird's own light against the sky's behind it: a dark shape, not a black one
  var BIRD_GREY = 0.35;        // how much of the sky's colour that dark shape loses
  var BIRD_HAZE = [0.03, 0.16]; // how much of the sky's light the air puts in front of the nearest and of the farthest bird
  var BIRD_ALPHA = 0.95;
  var BIRD_DARK = [-1.6, 0.2]; // log10 of the sky's light behind a bird, cd/m2: below the first it cannot be seen, above the second it is whole
  var BIRD_CUT = 0.004;        // a bird fainter than this (one 8-bit step) is left out
  var BIRD_FINE = 0.28;        // no stroke is thinner than this, in pixels (half-width): a thinner one would flicker
  var BIRD_NUM = 24;           // numbers a bird in the list: see above
  var BIRD_SEGS = [0, 1, 1, 2, 2, 3, 3, 4, 5, 6];      // the five strokes: which two points each joins ...
  var BIRD_RADS = [0, 1, 1, 2, 2, 3, 3, 4, 5, 5];      // ... and which half-widths it has at its two ends
  var BIRD_TAIL = 0.35;        // the body's stroke narrows to this share of its half-width at the tail
  var FLOCKS = [];             // the flocks flown lately, the last used first

  function birdRandom(seed) {
    var s = (seed | 0) || 1;
    function next() { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; }
    next.state = function (to) { if (to !== undefined) s = to; return s; };
    return next;
  }

  /* Where the frame puts its birds. The camera stands where the viewer is. In a window it looks level, straight
     into the frame, and sees the horizon at the frame's horizon line; in the disc it looks straight up.
     unit: pixels per unit. A, B: the width and the height of the sky part of the frame (the disc: its width), in units. */
  function flockFrame(U) {
    var v = U.options, W = U.width, H = U.height;
    if (v.mode === 'dome') {
      var R = v.radius * Math.min(W, H);
      return { dome: true, unit: 2 * R, cx: v.cx * W, cy: v.cy * H, A: 1 - v.rim, B: 1 - v.rim, edge: R * (1 - v.rim) };
    }
    var unit = Math.min(W, H);
    return { dome: false, unit: unit, cx: W / 2, cy: v.horizon * H, A: W / unit, B: v.horizon * H / unit, edge: v.horizon * H };
  }

  /* Sine and cosine for the flock, from additions, multiplications and divisions alone. A flock magnifies the
     smallest difference, and the sine a browser has may differ from another browser's in its last digit; these do
     not, so the flock is the same on every machine. Good to nine places, which is far more than a flock needs. */
  function birdSin(x) {
    x -= 6.283185307179586 * Math.floor(x / 6.283185307179586 + 0.5);
    if (x > 1.5707963267948966) x = 3.141592653589793 - x; else if (x < -1.5707963267948966) x = -3.141592653589793 - x;
    var q = x * x;
    return x * (1 - q / 6 * (1 - q / 20 * (1 - q / 42 * (1 - q / 72 * (1 - q / 110 * (1 - q / 156 * (1 - q / 210)))))));
  }
  function birdCos(x) { return birdSin(x + 1.5707963267948966); }

  /* The track of the point the flock follows: a closed curve, flown once a round at an even speed.
     It is made of figures of eight in the level plane, so the flock turns one way and then the other: each a little
     longer or shorter than the last, its long axis swinging as far as the room lets it, one half flown higher than
     the other, its middle drifting slowly through the room the flock has, with slow climbs and descents. A round too
     short for an eight is flown as wheels, all turned the same way. Every part of the track is a whole number of
     turns in a round. Its size is set so that it is as long as the flock flies in a round; if the room is too small
     for that, the point flies slower. */
  function flockPath(S, rnd, want) {
    var TAU = 2 * Math.PI, m = S.wheels, eight = S.eights, B = S.box, far = S.far, i;
    var way = rnd() < 0.5 ? -1 : 1, ph = [], egg = 0.85 + 0.15 * rnd(), lift = 1.4 * rnd() - 0.7, tip = (rnd() < 0.5 ? -1 : 1) * (0.5 + 0.5 * rnd());
    for (i = 0; i < 13; i++) ph.push(TAU * rnd());
    var uAll = B.wide, vAll = S.dome ? B.wide : B.deep, tall = S.dome ? B.deep : B.high, lie = uAll >= vAll ? 0 : Math.PI / 2;
    var full = eight ? Math.min(Math.max(uAll, vAll), Math.min(uAll, vAll) / BIRD_EIGHT) : Math.min(uAll, vAll);
    var size = 0, swing = 0, du = 0, dv = 0, hs = 0, ht = 0, h0 = 0, slow = clamp((m - 1) / 5, 0, 1);      // what changes from one figure to the next changes slowly: with few figures in a round, little
    /* out: x, y, z. u and v are the figure, in the level plane, and h the height, each within -1..1 of the room the
       flock has; the room is measured as the camera sees it, so it is wider where it is farther away. */
    function at(theta, out) {
      var w = m * theta + ph[2], r = 1 + (eight ? slow * (0.055 * birdSin(theta + ph[0]) + 0.03 * birdSin(2 * theta + ph[1])) : m > 1 ? 0.12 * birdSin(theta + ph[0]) + 0.06 * birdSin(2 * theta + ph[1]) : 0.07 * birdSin(theta + ph[0]));
      var e1 = birdSin(w), e2 = egg * way * birdCos(w);
      if (eight) { e2 = BIRD_EIGHT * birdSin(2 * w); e1 *= Math.sqrt((e1 * e1 + 0.0625) / 1.0625); }      // two rounds side by side, joined by a short straight: each half is nearly a circle
      var turn = lie + (eight ? swing * (0.7 * birdSin(theta + ph[10]) + 0.3 * birdSin(2 * theta + ph[11])) : 0), c = birdCos(turn), s = birdSin(turn);
      var u = du * (0.7 * birdSin(theta + ph[3]) + 0.3 * birdSin(2 * theta + ph[4])) + size * r * (e1 * c - e2 * s) / uAll;
      var v = dv * (0.7 * birdSin(theta + ph[5]) + 0.3 * birdSin(2 * theta + ph[6])) + size * r * (e1 * s + e2 * c) / vAll;
      var h = h0 + hs * (0.6 * birdSin(theta + ph[7]) + 0.3 * birdSin(2 * theta + ph[8]) + 0.1 * birdSin(3 * theta + ph[9])) + ht * birdSin(w + ph[12]);
      if (S.dome) { out[2] = far + B.deep * h; out[0] = B.wide * u * out[2] / far; out[1] = B.wide * v * out[2] / far; if (B.at) { out[0] += B.at[0] * out[2] / far; out[1] += B.at[1] * out[2] / far; } }
      else { out[1] = far + B.deep * v; out[0] = B.wide * u * out[1] / far; out[2] = (B.mid + B.high * h) * (1 + B.slope * (out[1] / far - 1)); if (B.at) out[0] += B.at[0] * out[1] / far; }
    }
    var M = (eight ? 256 : 128) * (m + 1), cum = new Float64Array(M + 1), pts = new Float64Array((M + 1) * 3), p = [0, 0, 0];
    function measure(s) {
      var len = 0, j, k, eu = 1.18 * s * full / uAll, ev = 1.18 * s * full / vAll;
      size = s * full; swing = 0;
      if (eight) {                              // how far the eight's long axis may swing from the long way of the room and still fit
        for (k = 0; k <= 12; k++) {
          var c = Math.abs(birdCos(lie + k * 0.1)), q = Math.abs(birdSin(lie + k * 0.1)), xu = 1.1 * size * (c + BIRD_EIGHT * q) / uAll, xv = 1.1 * size * (q + BIRD_EIGHT * c) / vAll;
          if (k && (xu > 1 || xv > 1)) break;
          swing = k * 0.1; if (!k || xu > eu) eu = xu; if (!k || xv > ev) ev = xv;
        }
        swing *= slow;
      }
      du = m > 1 ? Math.max(0, Math.min(1 - eu, 0.3 * m * eu)) : 0; dv = m > 1 ? Math.max(0, Math.min(1 - ev, 0.3 * m * ev)) : 0;      // a single figure stays where it is
      if (eight) { du *= slow; dv *= slow; }
      /* the heights: one half of an eight above the other, no steeper than about one in four, and the slow climbs
         and descents of the whole round, one or two of them, so a short round has little of either */
      ht = eight ? tip * Math.min(0.4, 0.25 * size / tall) : 0;
      hs = Math.min(1 - Math.abs(ht), S.cruise * S.L / 4 / (TAU * tall * 1.5)); h0 = (1 - hs - Math.abs(ht)) * lift;
      for (j = 0; j <= M; j++) {
        at(TAU * j / M, p); pts[j * 3] = p[0]; pts[j * 3 + 1] = p[1]; pts[j * 3 + 2] = p[2];
        if (j) { len += Math.sqrt((p[0] - pts[j * 3 - 3]) * (p[0] - pts[j * 3 - 3]) + (p[1] - pts[j * 3 - 2]) * (p[1] - pts[j * 3 - 2]) + (p[2] - pts[j * 3 - 1]) * (p[2] - pts[j * 3 - 1])); cum[j] = len; }
      }
      return len;
    }
    var lo = 0.06, hi = eight ? 0.88 : 0.74;
    if (eight && slow > 0) {                    // several eights in a round: a little smaller where that gives their long axis room to swing, so that no two are flown the same way
      for (var less = hi; less >= 0.8 * hi; less -= 0.01) {
        for (i = 0; i <= 6; i++) { var sc = Math.abs(birdCos(lie + i * 0.1)), sq = Math.abs(birdSin(lie + i * 0.1)); if (1.1 * less * full * (sc + BIRD_EIGHT * sq) > uAll || 1.1 * less * full * (sq + BIRD_EIGHT * sc) > vAll) break; }
        if (i > 6) { hi = less; break; }
      }
    }
    if (measure(hi) > want) { for (i = 0; i < 20; i++) { var mid = (lo + hi) / 2; if (measure(mid) > want) hi = mid; else lo = mid; } }
    else lo = hi;
    var length = measure(lo), bend = 0;
    /* the sharpest turn on it: how far the heading swings from one stretch to the next, for the length flown */
    for (i = 1; i < M; i++) {
      var ax = pts[i * 3] - pts[i * 3 - 3], ay = pts[i * 3 + 1] - pts[i * 3 - 2], az = pts[i * 3 + 2] - pts[i * 3 - 1], bx = pts[i * 3 + 3] - pts[i * 3], by = pts[i * 3 + 4] - pts[i * 3 + 1], bz = pts[i * 3 + 5] - pts[i * 3 + 2];
      var la = Math.sqrt(ax * ax + ay * ay + az * az), lb = Math.sqrt(bx * bx + by * by + bz * bz), cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
      var turn = Math.sqrt(cx * cx + cy * cy + cz * cz) / Math.max(la * lb, 1e-18) / Math.max((la + lb) / 2, 1e-12);
      if (turn > bend) bend = turn;
    }
    return {
      length: length, size: size, bend: bend, swing: swing,
      /* where the point is at time t, and its velocity: out = x, y, z, vx, vy, vz. Between two of the track's points
         it flies straight; they are close enough for that never to show. */
      at: function (t, L, out) {
        var u = t / L, s = (u - Math.floor(u)) * length, a = 0, b = M, speed = length / L;
        while (b - a > 1) { var mid = (a + b) >> 1; if (cum[mid] <= s) a = mid; else b = mid; }
        var seg = Math.max(cum[a + 1] - cum[a], 1e-12), f = (s - cum[a]) / seg, o = a * 3;
        for (var c = 0; c < 3; c++) { out[c] = pts[o + c] + (pts[o + 3 + c] - pts[o + c]) * f; out[c + 3] = (pts[o + 3 + c] - pts[o + c]) / seg * speed; }
      }
    };
  }

  /* How far from its middle a flock is seen to reach when it is as near as it comes, its middle seen `at` from the
     middle of the view: the line from the camera that just touches it. `across` is its reach across the view there
     and `along` its reach towards the camera. A near bird is seen farther out than a far one in the same direction,
     and the more so the farther out they are: in a tall frame the near side of a high flock rides well above its
     middle. */
  function flockSeen(at, across, along, nearest) { var e = at / BIRD_FAR; return BIRD_FAR / nearest * Math.sqrt(across * across + along * along * e * e); }

  /* A flock: everything that is fixed for one shape of frame, one set of settings and one length of round. */
  function flockMake(dome, A, B, n, near, act, seed, L, chaos, at) {
    var TAU = 2 * Math.PI, rnd = birdRandom(Math.imul(seed | 0, 0x9E3779B1) ^ BIRD_SEED), i, j;
    /* The flock is a stream: longer than it is wide and wider than it is tall. Its half-width, half-length and
       half-height in wingspans, for the room its birds keep (the cube root of their number, by Newton) */
    var root = Math.sqrt(Math.sqrt(n)) || 1;
    for (i = 0; i < 40; i++) root = (2 * root + n / (root * root)) / 3;
    var keep = BIRD_ROOM, wide = keep * (0.5 * root + 0.3), long = keep * (1 * root + 0.6), high = keep * (0.3 * root + 0.3);
    /* The flock's own measure, a wingspan: as large as asked for, but no larger than lets the frame hold the stream
       beside the tightest turn it is led through, across and in depth. Without that room a flock can only mill on
       the spot. A large flock is a far one: past BIRD_WIDE wingspans of half-width its birds are smaller, so that it
       keeps its place in the frame. Birds asked for larger than the frame allows are drawn larger, up to twice, in
       a flock that is laid out no larger. */
    var depth = (dome ? 0.6 : 0.75) * BIRD_DEEP, nearest = BIRD_FAR - depth, side = A / 2 - 0.04, tight = BIRD_TURN;
    var room = Math.min(side / (tight * wide + flockSeen(side, 1.4 * wide, 1.4 * (dome ? high : wide), nearest)), depth / (tight * wide));
    var asked = BIRD_SPAN * near * Math.min(1, BIRD_WIDE / wide);
    var K = Math.max(8, Math.round(L * BIRD_HZ)), dt = L / K, KF = Math.min(K, Math.max(1, Math.round(clamp(L / 5, BIRD_EASE[0], BIRD_EASE[1]) / dt)));
    var S = { dome: dome, A: A, B: B, n: n, L: L, K: K, dt: dt, KF: KF, far: BIRD_FAR, deep: BIRD_DEEP };
    var rnd0 = rnd.state(), wheel = mix(30, 13, act), own = wide * Math.min(asked, room);      // the stream's half-width as the whole frame would have it, in units
    function ok(p) { return p.bend * tight * S.wide <= 1 / 0.88; }             // no turn on it tighter than the flock can follow as one body
    /* The flock laid out for a wingspan of `span`: its measures, how it flies, the room it has and its track.
       Says whether the frame has room for a track it can fly. */
    function lay(span) {
      S.span = span; S.wide = wide * span; S.long = long * span; S.tall = high * span;
      var gap = keep * span, speed = (0.9 + 1.2 * act) * S.wide;      // how fast the flock flies, where the round leaves it the choice
      /* the room the wandering point has, as the camera sees it: `wide` to either side of the middle (the disc: from
         its middle), from `mid - high` to `mid + high` above the horizon, `deep` towards and away. It is the frame's
         sky, less what the stream is seen to take up beside its track (flockSeen): so the whole flock stays inside the
         edges by where it is led, and the edges themselves seldom have to turn a bird back. */
      /* A flock that is given a place (at: across and up from the middle of the room, in units, and a range) has
         less of it: the largest room about that place that the sky has, no more than `range` of the whole, and no
         less than a flock of its size needs to turn in (BIRD_PLACE). Where the place is too near an edge for that,
         the room is as near it as it fits. The frame's edges stay where they are: that room is where the flock
         is led, not a wall. */
      var out = 1.4 * S.wide, up = 1.4 * S.tall, all, least, reach, off = null;
      if (!dome) {
        var low = 0.14 * B, top = B - 0.06, lowest = low + flockSeen(low, up, out, nearest), highest = top - flockSeen(top, up, out, nearest);
        if (highest < lowest) lowest = highest = (lowest + highest) / 2;
        all = Math.max(0.03, side - flockSeen(side, out, out, nearest));
        if (at) {
          var ax = at[0] === null ? 0 : at[0], centre = (lowest + highest) / 2, tallAll = (highest - lowest) / 2, ay = at[1] === null ? centre : at[1];
          least = Math.min(all, BIRD_PLACE[0] * own); reach = Math.max(least, Math.min(at[2] * all, all - Math.abs(ax)));
          off = [clamp(ax, reach - all, all - reach), 0]; all = reach;
          least = Math.min(tallAll, BIRD_PLACE[1] * own); reach = Math.max(least, Math.min(at[2] * tallAll, tallAll - Math.abs(ay - centre)));
          ay = clamp(ay, lowest + reach, highest - reach); lowest = ay - reach; highest = ay + reach;
          S.placed = { x: off[0], y: ay, wide: all, tall: reach };      // where it is led: the middle of that room as the camera sees it, and how far it reaches
        }
        /* The track is level where the sky part of the frame is tall enough for that: a flock that comes nearer is
           then seen higher and one that goes away sinks towards the horizon, as they are. Where it is not, the
           track rises towards the camera's line of sight as it goes away, by the least share (slope) that fits. */
        var c = (lowest + highest) / 2, half = (highest - lowest) / 2, reachD = depth / BIRD_FAR, slope = 0, hn, hf;
        for (;;) { hn = (c + half) * (1 - reachD) / (1 - slope * reachD); hf = (c - half) * (1 + reachD) / (1 + slope * reachD); if (hn - hf >= 0.5 * half || slope >= 1) break; slope = Math.min(1, slope + 0.05); }
        S.box = { wide: all, mid: (hn + hf) / 2, high: Math.max(0, hn - hf) / 2, slope: slope, deep: depth, at: off };
        S.floor = 0.06 * B;
      } else {
        all = Math.max(0.03, side - flockSeen(side, out, up, nearest));
        if (at) {
          var bx = at[0] === null ? 0 : at[0], by = at[1] === null ? 0 : at[1], away = Math.sqrt(bx * bx + by * by);
          least = Math.min(all, BIRD_PLACE[0] * own); reach = Math.max(least, Math.min(at[2] * all, all - away));
          var held = away > all - reach ? (all - reach) / away : 1;
          off = [bx * held, by * held]; all = reach;
          S.placed = { x: off[0], y: off[1], wide: all, tall: all };
        }
        S.box = { wide: all, deep: depth, at: off };
      }
      /* The track: figures of eight where a round is long enough and the room wide enough for one whose halves the
         flock can follow, wheels otherwise. */
      var uAll = S.box.wide, vAll = dome ? S.box.wide : S.box.deep, fits = 0.88 * Math.min(Math.max(uAll, vAll), Math.min(uAll, vAll) / BIRD_EIGHT), least = tight * S.wide / 0.46;
      var want = speed * L, path = null, tries;
      S.cruise = want / L;
      if (fits >= 0.88 * least) {
        /* As many eights as make the round's length at that speed, each as large as the room has. Where no whole
           number of them does (one more, and their turns are too tight for the flock), the round is flown on the
           fewer, a little slower, or on one more of the smallest the flock can follow, a little faster: whichever
           is nearer its speed. Where neither is within reach of it, wheels. */
        var was = null, more = null, count, grow;
        S.eights = true;
        for (S.wheels = 1; ; S.wheels++) {
          rnd.state(rnd0); path = flockPath(S, rnd, want);
          if (path.length >= 0.93 * want || S.wheels >= want / (6.1 * 0.5 * least) + 2) break;
          was = path;
        }
        if (!ok(path) || path.length < 0.93 * want) {
          count = S.wheels;
          if (was && !ok(was)) was = null;
          for (tries = 1, grow = 1; tries <= 8 && !more; tries++) {
            grow *= 1.06; S.cruise = want * grow / L; rnd.state(rnd0); path = flockPath(S, rnd, S.cruise * L);
            if (ok(path)) more = path; else if (path.length < 0.93 * S.cruise * L) break;
          }
          var slower = was ? want / was.length : 1e9, faster = more ? more.length / want : 1e9;
          if (slower <= faster && slower <= BIRD_PACE[0]) { path = was; S.wheels = count - 1; S.cruise = want / L; }
          else if (faster < slower && faster <= BIRD_PACE[1]) { path = more; S.wheels = count; }
          else { path = null; S.cruise = want / L; }
        }
      }
      if (!path) {
        /* Wheels: so many seconds each, or more of them where the room is too small for wheels that wide. Where
           they come out too tight for the flock, it flies the same number of larger ones, faster: a short round
           cannot be flown calmly, because a closed track turns right round at least once. And where the room has
           none large enough, the flock itself is too large for the frame: it is laid out smaller. */
        S.eights = false; S.cruise = want / L;
        for (S.wheels = Math.max(1, Math.round(L / wheel)); ; S.wheels++) {
          rnd.state(rnd0); path = flockPath(S, rnd, want);
          if (path.length >= 0.93 * want || S.wheels >= 3 * L / wheel + 2) break;
        }
        for (tries = 0; tries < 60 && !ok(path) && path.length >= 0.93 * want; tries++) {
          want *= 1.05; S.cruise = want / L; rnd.state(rnd0); path = flockPath(S, rnd, want);
        }
      }
      S.path = path; S.speed = path.length / L;
      /* How it flies, from the speed it has: the flock's own measures of time and of force are how fast its heading
         swings in the tightest turn (rate, a second) and how hard that turn is (hard, units a second squared).
         Every pull below is so much of the one or the other, so a flock of any size, at any speed, flies the same
         flight: only larger or smaller, faster or slower. */
      speed = S.speed;
      var rate = speed / (0.88 * tight * S.wide), hard = speed * rate;
      S.near = 2 * gap;                             // a bird goes by the birds within this distance, the nearer the more ...
      S.apart = 0.87 * gap;                         // ... and keeps about this far from each of them (each bird has its own measure of it)
      S.push = 0.25 * speed * speed / S.apart;      // how hard two birds that touch push apart
      S.same = 3.5 * rate;                          // towards the heading of the birds near it
      S.full = 11;                                  // as many birds near it as this (the nearer ones counting more) and a bird has the room it wants ...
      S.press = 0.3 * hard;                         // ... with more it is pressed away from each of them, this hard; with fewer it is drawn to them,
      S.draw = 0.35;                                // no harder than this share of it: the flock is a body that can be squeezed and stretched, and holds together
      S.follow = 1.4 * rate;                        // towards the heading of the track where the bird is
      S.hold = 3.6 * rate * rate; S.free = 0.75;    // back towards the track, from this share of the stream's half-width outwards
      S.lost = 1.8; S.lostBy = 3;                   // so many half-widths out a bird is losing the flock, by the second it has: it comes back harder
      S.gust = 0.1 * (0.4 + 0.6 * act) * hard;      // each bird's own unrest
      S.level = 2.1 * rate; S.pace = 2.8 * rate;    // how fast climbing and sinking die away; how fast a bird returns to its own speed
      S.margin = Math.max(4 * span, 0.05);          // how near an edge of the frame a bird starts to turn back
      S.g = 1.6 * hard;                             // the pull of the Earth, which sets how far a turn banks a bird
      S.most = 1.8 * hard;                          // no harder a turn of its own than a bird makes ...
      S.wall = 2.5 * S.most;                        // ... but this hard back from an edge of the frame, at the edge itself
      S.gather = 0.2;                               // a bird flies this much faster for each half-length of the stream it is behind the stream's middle, and as much slower ahead of it: the stream keeps its length
      S.ahead = mix(0.45, 0.4, act);                // how much of a turn of the track a bird makes at once; the rest it makes as it is carried wide and comes back. A lively flock swings a little wider: much wider, and it enters the next turn so far to its inside that birds cut across it
      S.roll = 1.2 / hard;                          // the stream is flat, and rolls into a turn as its birds bank: so far for a turn as hard as the tightest
      S.wave = (0.4 + 0.8 * act) * hard;            // a wave that runs down the stream from its head to its tail, sideways and up and down
      S.rate = rate; S.hard = hard;
      return ok(path);
    }
    var span = Math.min(asked, room);
    for (i = 0; i < 24 && !lay(span); i++) span *= 0.93;
    S.drawn = Math.min(asked / S.span, 2); S.fits = i < 24;
    S.k0 = -(KF + Math.round(clamp(BIRD_LEAD[0] / S.rate, BIRD_LEAD[1], BIRD_LEAD[2]) / dt));        // the step the flight starts at
    /* the track is read at BIRD_LAGS moments: so many seconds ahead of the point and behind it. The stream reaches
       S.lagT seconds of flight to either side of the point. */
    S.lagT = S.long / S.speed; S.lagEach = 0.3 * S.wide / S.speed; S.lagOver = 0.35 * S.wide / S.speed;
    function whole(hz) { return TAU * Math.max(1, Math.round(hz * L)) / L; }
    /* How loose it is. A loose flock does not keep the one shape it is laid out in. Over a round
       - it draws out along its track into a ribbon and gathers again (lenBy),
       - it has more room and less (volBy): with little it is a small dense body, with much a large sparse one,
       - its outline swells and narrows along it, and bends (bulge),
       - and now and then it breaks in two across its track: a waist forms and gives, the rear part falls behind,
         the two fly a stretch apart, one after the other, and close up again (S.cuts).
       All of it is a matter of where along the stream a bird is asked to be, and of how wide the stream is there:
       so the flock stays on its track, and with it inside the frame. Its head keeps its place on the track; what
       is drawn out or broken off trails behind it. The numbers that say how (the random ones) are drawn from a
       source of their own, so that a loose flock is the same birds on the same track as the one that is not. */
    S.loose = chaos; S.place = new Float64Array(n); S.cuts = []; S.lenBy = 0;
    var trail = 3.6;    // how far behind the point the track is read, in half-lengths: a flock that is not loose is never that far behind
    if (chaos > 0) {
      var rnd2 = birdRandom(Math.imul(seed | 0, 0x85EBCA6B) ^ 0x5EED5), much = chaos * (1.6 - 0.6 * chaos);     // half way up the setting is two thirds of all of it
      S.heads = 0.26;     // of what the stream is drawn out by, so much goes behind its middle more than ahead of it: the head keeps its place, the tail trails
      S.turn = 2;         // a bird's place along the stream: how much the way the track runs counts beside how near it is (in half-widths, squared, for flying the opposite way)
      S.part = 1;         // each part of a broken flock is held at its place as a whole, so many times as firmly again as a bird is
      S.easeFrom = 1.7; S.easeTo = 2.3;   // a flock that is by itself so many lengths behind its point begins to close up, and from so many it is not loose at all (see flockStep)
      S.pressFrom = 1.25; S.pressTo = 1.55;   // and so does a flock that is pressed this hard by the turn it is in (see flockStep)
      S.regain = 0.08;    // a flock that was held back regains its place this much faster than it flies by itself, and no faster
      S.start = 0.85;     // so many half-lengths behind its point a loose flock is laid out at the start: about where flocks come to sit by themselves
      S.gustBy = 0.8 * chaos; S.waveBy = 0.5 * chaos;   // so much more unrest in each bird, and so much higher the wave down the stream ...
      S.waveTop = 1.2;    // ... but no higher than the liveliest flock's own (so much of how hard its tightest turn is): higher, and its birds weave too fast to take their turns
      /* its length and its room: each a slow swell and a quicker one, whole numbers of them a round */
      S.lenRate = [whole(0.035 * S.rate), whole(0.035 * 1.6 * S.rate)]; S.lenAt = [TAU * rnd2(), TAU * rnd2()];
      S.volRate = [whole(0.05 * S.rate), whole(0.05 * 2.3 * S.rate)]; S.volAt = [TAU * rnd2(), TAU * rnd2()];
      /* up to 1.4 times longer again than it is laid out, and no faster a stretch than lets the tail of the stream
         keep most of its speed (so a short loop, where the swell has to be quick, stretches less) */
      S.lenBy = Math.min(much * 1.4, 0.4 / ((0.65 + S.heads) * S.lagT * 1.45 * (0.62 * S.lenRate[0] + 0.38 * S.lenRate[1])));
      /* A loose flock asks next to none of its birds to fly faster than the flock flies by itself: a bird that has
         to catch up through a turn is thrown out of it. So the stream is drawn out by its tail falling back, and
         gathers again by its head falling back to the tail; and what the whole flock has fallen back by (S.back,
         in half-lengths, step by step of the round) it regains slowly, at S.regain of its speed. Beyond that only
         the tips of the stream are asked to hurry, by about a fifth of their speed at the most: the birds more
         than half a half-length ahead of its middle while it is drawn out (a sixth of them), and those more than
         0.65 behind it while it gathers (a twelfth). Where a round is too short for the flock to regain all of
         it, it is drawn out by less. */
      var lenV = function (k1) { var t1 = k1 * dt, a1 = S.lenRate[0] * t1 + S.lenAt[0], a2 = S.lenRate[1] * t1 + S.lenAt[1]; return (0.55 + 0.9 * (0.62 * birdSin(a1) + 0.38 * birdSin(a2))) * (0.62 * S.lenRate[0] * birdCos(a1) + 0.38 * S.lenRate[1] * birdCos(a2)); };
      var fall = function (v) { return v > 0 ? (0.5 - S.heads) * v : -(0.65 + S.heads) * v; }, falls = 0, regain = S.regain / S.lagT, held = 0;
      for (i = 0; i < K; i++) falls += fall(lenV(i)) * dt;
      if (S.lenBy * falls > 0.7 * regain * L) S.lenBy = 0.7 * regain * L / falls;
      S.back = new Float64Array(K);
      for (i = 0; i < 5 * K; i++) { S.back[i % K] = held; held += (S.lenBy * fall(lenV(i % K)) - regain) * dt; if (held < 0) held = 0; }
      for (i = 0, held = 0; i < K; i++) if (S.back[i] > held) held = S.back[i];
      S.volBy = much * 1.2;
      S.bulge = much * 0.3; S.bulgeRate = []; S.bulgeAt = []; S.bulgeTurn = [];
      for (i = 0; i < 6; i++) { S.bulgeRate.push((i & 1 ? -1 : 1) * whole(0.16 * S.rate * (0.7 + 0.6 * rnd2()))); S.bulgeAt.push(TAU * rnd2()); S.bulgeTurn.push(TAU / (0.9 + 0.9 * rnd2())); }
      /* The breaks: each opens, stays open a while and closes, over so many seconds as it is deep. It opens by
         the rear part falling back, and closes by the part ahead falling back to it; from then on the flock regains
         what it fell back by (until `end`). None in the lead-in or in the closing stretch of a round, none before
         the flock has its place again after the last one, and none so late that it would not have it when the
         closing begins. Where it parts (at) is counted in the spread of the birds along the stream: it leaves each
         part three birds in ten at the least, and three birds, so a flock under eight does not break. */
      var least = 3 / n < 0.3 ? 0.3 : 3 / n, zMost = least < 0.5 ? 1.7320508 * (1 - 2 * least) : 0;
      S.cutPush = 0.35;                   // how hard a bird in the gap is sent out of it, as a share of its speed
      S.cutLong = 0.2; S.cutShort = 0.5;  // a flock spread less than this along its stream (a small one) parts by less, in proportion: down to this share
      var pause = 12 / S.rate * (1.9 - chaos), at = (0.1 + 0.35 * rnd2()) * pause, end = L - KF * dt - 2.5 / S.rate, slow = 6 * S.lagT, deepest = 0;
      for (i = 0; i < 400 && n >= 8; i++) {
        var most = Math.min(0.6, much * (0.35 + 0.3 * rnd2())), stay = 0.2 + rnd2(), shut = 1.1 + 0.7 * rnd2(), where = (rnd2() - 0.5) * 2 * zMost, room2 = end - at;
        var gap1 = slow * (1 + stay + shut), all = slow * (1 + stay) + 2 * S.lagT / S.regain;      // for a break as deep as 1: until it is closed, and until the flock has its place again
        if (all < gap1) all = gap1;
        if (most * all > room2) most = room2 / all;                 // the last one before the closing: as large as there is time for ...
        if (most < 0.12) break;                                     // ... if that is a break at all
        S.cuts.push({ from: at, open: most * slow, hold: most * slow * stay, shut: most * slow * shut, to: at + most * gap1, end: at + most * all, most: most, at: where });
        if (most > deepest) deepest = most;
        at = Math.max(at + most * gap1 + (0.4 + 1.2 * rnd2()) * pause, at + most * all);
      }
      /* a loose flock: as far as its tail is when the flock is by itself as far behind as it may be and still be all
         that loose, drawn out, held back and with its deepest break open, all at once */
      trail = Math.max(trail, S.easeFrom + 0.95 + (0.65 + S.heads) * S.lenBy + held + 2 * deepest);
    }
    S.lagLead = Math.ceil((0.8 + 0.4 * S.lenBy) * S.lagT / S.lagEach) + 1; S.lags = S.lagLead + Math.ceil(trail * S.lagT / S.lagEach) + 2;
    S.track = new Float64Array(S.lags * 9); S.cost = new Float64Array(S.lags); S.swell = new Float64Array(S.lags * 3); S.dir = new Float64Array(S.lags * 3);
    /* the wave down the stream: so many turns a round */
    S.waveRate = [whole(0.365 * S.rate), whole(0.365 * S.rate * 1.62)]; S.waveTurn = [1.6, 2.24]; S.waveAt = [TAU * rnd(), TAU * rnd()];
    /* each bird: its size, its own speed, how much room it wants, how keenly it follows, its gusts, its wing beat,
       when it beats and when it glides. Every rate is a whole number of turns in a round. */
    S.size = new Float64Array(n); S.fast = new Float64Array(n); S.room = new Float64Array(n); S.keen = new Float64Array(n);
    S.gustRate = new Float64Array(n * 3); S.gustAt = new Float64Array(n * 9);
    S.beatRate = new Float64Array(n); S.beatAt = new Float64Array(n); S.restRate = new Float64Array(n * 2); S.restAt = new Float64Array(n * 2);
    S.beats = 2.6 * (act - 0.3);
    for (i = 0; i < n; i++) {
      S.size[i] = 0.86 + 0.28 * rnd(); S.fast[i] = 0.96 + 0.08 * rnd();
      S.room[i] = 0.45 + 1.1 * rnd() * rnd() + 0.35 * rnd(); S.keen[i] = 0.7 + 0.6 * rnd();
      S.gustRate[i * 3] = whole(0.035 + 0.05 * rnd()); S.gustRate[i * 3 + 1] = whole(0.1 + 0.12 * rnd()); S.gustRate[i * 3 + 2] = whole(0.25 + 0.2 * rnd());
      for (j = 0; j < 9; j++) S.gustAt[i * 9 + j] = TAU * rnd();
      for (j = 0; j < 2; j++) { S.restRate[i * 2 + j] = whole(1 / (5 + 7 * rnd())); S.restAt[i * 2 + j] = TAU * rnd(); }
      S.beatRate[i] = whole(3.1 * (0.9 + 0.2 * rnd()) / Math.sqrt(S.size[i])); S.beatAt[i] = TAU * rnd();
    }
    /* the start: a loose stream along the track, flying its way. A flock that is not loose is laid out round its
       point. A loose one is laid out where it will come to sit: behind its point (S.start), by as much more as it
       is asked to be at that moment. The lead-in to a round is short, and what a flock has not settled by the end
       of it, the closing of the round has to make up. */
    var first = new Float64Array(n * 7), T = S.T = new Float64Array(6), back0 = 0;
    S.T0 = new Float64Array(6); S.T1 = new Float64Array(6);
    if (chaos > 0) {
      var tS = S.k0 * dt, uS = 0.62 * birdSin(S.lenRate[0] * tS + S.lenAt[0]) + 0.38 * birdSin(S.lenRate[1] * tS + S.lenAt[1]);
      back0 = S.start + S.heads * S.lenBy * (0.55 * uS + 0.45 * uS * uS) + S.back[((S.k0 % K) + K) % K];
    }
    for (i = 0; i < n; i++) {
      var x, y, z;
      do { x = 2 * rnd() - 1; y = 2 * rnd() - 1; z = 2 * rnd() - 1; } while (x * x + y * y + z * z > 1);
      S.path.at(chaos > 0 ? S.k0 * dt - (0.8 * x + back0) * S.lagT : S.k0 * dt - 0.8 * S.lagT * x, L, T);
      var vh = Math.sqrt(T[3] * T[3] + T[4] * T[4]) + 1e-12, sx = 0.8 * S.wide * y * T[4] / vh, sy = -0.8 * S.wide * y * T[3] / vh;
      first.set([T[0] + sx, T[1] + sy, T[2] + 0.8 * S.tall * z, T[3] * S.fast[i], T[4] * S.fast[i], T[5] * S.fast[i], 0], i * 7);
    }
    S.kept = {}; S.kept[S.k0] = first;
    S.tight = new Float64Array(n); S.acc = new Float64Array(n * 3); S.sumP = new Float64Array(n * 3); S.sumV = new Float64Array(n * 3); S.count = new Float64Array(n);
    S.pairs = new Int32Array(n * 48); S.gaps = new Float64Array(n * 96);       // the pairs of birds near each other, and the way and the distance from one to the other: the lists grow if they have to
    S.cellOf = new Int32Array(n); S.order = new Int32Array(n); S.start = new Int32Array(BIRD_CELLS + 1); S.next = new Int32Array(BIRD_CELLS + 1);
    S.main = { k: null, a: new Float64Array(n * 7), b: new Float64Array(n * 7) };
    S.lead = { k: null, a: new Float64Array(n * 7), b: new Float64Array(n * 7) };
    S.now = new Float64Array(n * 7); S.steps = 0;
    return S;
  }

  /* One step: the flock at step k (a) becomes the flock at step k + 1 (b). Seven numbers a bird: where it is, its
     velocity, how far it is banked. Nothing but a, k and what flockMake() fixed goes into it, and nothing in it
     is left to a browser's own rounding: additions, multiplications, divisions and square roots only. */
  function flockStep(S, a, b, k) {
    var n = S.n, dt = S.dt, t = k * dt, T = S.T, T0 = S.T0, T1 = S.T1, acc = S.acc, sumP = S.sumP, sumV = S.sumV, count = S.count, room = S.room, i, j, o, q, c, i3, j3;
    S.steps++;
    /* the track round the point the flock follows: where it is, how it moves and how it turns (the last two taken
       over the time the flock flies two thirds of its half-width), at S.lags moments from ahead of the point to behind it */
    var G = S.track, J = S.lags, each = S.lagEach, lead = S.lagLead, h = S.lagOver;
    for (j = 0; j < J; j++) {
      var u = t + (lead - j) * each; o = j * 9;
      S.path.at(u - h, S.L, T0); S.path.at(u + h, S.L, T1); S.path.at(u, S.L, T);
      for (c = 0; c < 3; c++) { G[o + c] = T[c]; G[o + 3 + c] = (T1[c] - T0[c]) / (2 * h); G[o + 6 + c] = (T1[c] - 2 * T[c] + T0[c]) / (h * h); }
    }
    /* Where each bird is along the stream: the place on the track nearest to it, so many seconds of flight behind
       the point, or ahead of it. */
    var loose = S.loose > 0, last = J - 1.000001, cost = S.cost, place = S.place;
    if (loose) {
      /* A loose flock goes by which way the track runs as well: of two stretches of it that are about as near, a
         bird is on the one that runs its way. (The track turns round within a few half-widths of itself, and an
         eight crosses itself: to a bird far out of the stream the nearest stretch alone can be the wrong one.) */
      var D = S.dir, turn = S.turn * S.wide * S.wide;
      for (j = 0; j < J; j++) { q = j * 9; var dl = Math.sqrt(G[q + 3] * G[q + 3] + G[q + 4] * G[q + 4] + G[q + 5] * G[q + 5]) + 1e-18; D[j * 3] = G[q + 3] / dl; D[j * 3 + 1] = G[q + 4] / dl; D[j * 3 + 2] = G[q + 5] / dl; }
    }
    for (i = 0; i < n; i++) {
      o = i * 7;
      var bx = a[o], by2 = a[o + 1], bz = a[o + 2], best = 1e30, jb = 0, pl, gx, gy, gz, g2;
      if (loose) {
        var bv = turn / (Math.sqrt(a[o + 3] * a[o + 3] + a[o + 4] * a[o + 4] + a[o + 5] * a[o + 5]) + 1e-12), hx = a[o + 3] * bv, hy = a[o + 4] * bv, hz = a[o + 5] * bv;
        for (j = 0; j < J; j++) {
          q = j * 9; gx = G[q] - bx; gy = G[q + 1] - by2; gz = G[q + 2] - bz;
          g2 = gx * gx + gy * gy + gz * gz - (hx * D[j * 3] + hy * D[j * 3 + 1] + hz * D[j * 3 + 2]);
          cost[j] = g2; if (g2 < best) { best = g2; jb = j; }
        }
      } else for (j = 0; j < J; j++) {
        q = j * 9; gx = G[q] - bx; gy = G[q + 1] - by2; gz = G[q + 2] - bz; g2 = gx * gx + gy * gy + gz * gz;
        cost[j] = g2; if (g2 < best) { best = g2; jb = j; }
      }
      pl = jb;
      if (jb > 0 && jb < J - 1) { var bow = cost[jb - 1] - 2 * best + cost[jb + 1]; if (bow > 1e-30) pl += 0.5 * (cost[jb - 1] - cost[jb + 1]) / bow; }       // between two of the track's moments: where the three nearest say the least is
      place[i] = pl < 0 ? 0 : pl > last ? last : pl;
    }
    /* The shape a loose flock is let take at this moment: how long (lam, and how fast that changes: lamV), how thin,
       and with that how much room its birds keep (wider: the cube root of its volume, by Newton); the break that is
       open, if one is: how far (cutA, in half-lengths of the stream to either side, changing by cutV), how far its
       rear part is held back (cutR, cutRV), where (cutX, from the middle of the stream) and how wide the gap is with
       its edges (cutW, cutE); and how much farther behind its point the stream is asked to be (behind, behindV). */
    var lam = 1, lamV = 0, thin = 1, wider = 1, cutA = 0, cutV = 0, cutR = 0, cutRV = 0, cutZ = 0, cutX = 0, cutW = 1, cutE = 0, cutM = 0, mid = 0, gF = 0, gR = 0, behind = 0, behindV = 0, swell = S.swell, c1;
    if (loose) {
      /* the middle of the stream: a bird's place is taken from it, so the flock as a whole is where it would be anyway */
      var sum = 0, lagT1 = each / S.lagT;
      for (i = 0; i < n; i++) sum += place[i];
      mid = (sum / n - lead) * lagT1;
      /* what the round asks of it at this moment: so much longer, so much room, and the break that is open */
      var u1 = 0.62 * birdSin(S.lenRate[0] * t + S.lenAt[0]) + 0.38 * birdSin(S.lenRate[1] * t + S.lenAt[1]), d1 = 0.62 * S.lenRate[0] * birdCos(S.lenRate[0] * t + S.lenAt[0]) + 0.38 * S.lenRate[1] * birdCos(S.lenRate[1] * t + S.lenAt[1]);
      var u2 = 0.62 * birdSin(S.volRate[0] * t + S.volAt[0]) + 0.38 * birdSin(S.volRate[1] * t + S.volAt[1]);
      var longer = S.lenBy * (0.55 * u1 + 0.45 * u1 * u1), lean = 0, kk = ((k % S.K) + S.K) % S.K, held = S.back[kk], heldV = (S.back[kk + 1 < S.K ? kk + 1 : 0] - held) / dt;
      /* the break: how far it is open (cutA, in half-lengths of the stream to either side), and how far its rear
         part is held back (cutR). Opening, the rear part falls back by all of it. Closing, the rear part stays where
         it is and the part ahead falls back to it; and from then on both regain their place, slowly. */
      if (k >= 0) for (c = 0; c < S.cuts.length; c++) {
        c1 = S.cuts[c];
        if (t <= c1.from || t >= c1.end) continue;
        var w1 = (t - c1.from) / c1.open, t2 = t - c1.from - c1.open - c1.hold, w2 = t2 / c1.shut;
        if (w1 < 1) { cutA = c1.most * w1 * w1 * (3 - 2 * w1); cutV = c1.most * 6 * w1 * (1 - w1) / c1.open; cutR = cutA; cutRV = cutV; }
        else if (t2 <= 0) cutA = cutR = c1.most;
        else {
          if (w2 < 1) { cutA = c1.most * (1 - w2 * w2 * (3 - 2 * w2)); cutV = -c1.most * 6 * w2 * (1 - w2) / c1.shut; }
          cutRV = -S.regain / (2 * S.lagT); cutR = c1.most + cutRV * t2;
          if (cutR < 0) cutR = cutRV = 0;
        }
        cutZ = c1.at;
      }
      if (cutR > 0) {
        /* where it parts: so far from the middle of the stream, measured by how far the birds are spread along it
           at this moment, so that each part gets its share of them whatever the flock's length is. A flock that is
           short along its stream parts by less (S.cutLong: the spread from which a break has its whole depth; the
           spread without the gap is taken from the two sides of that place). */
        var sum2 = 0, nA = 0, sA = 0, qA = 0, nB = 0, sB = 0, qB = 0, xl;
        for (i = 0; i < n; i++) { xl = (place[i] - lead) * lagT1 - mid; sum2 += xl * xl; }
        cutX = cutZ * Math.sqrt(sum2 / n);
        for (i = 0; i < n; i++) { xl = (place[i] - lead) * lagT1 - mid; if (xl < cutX) { nA++; sA += xl; qA += xl * xl; } else { nB++; sB += xl; qB += xl * xl; } }
        var pA = nA / n, pB = nB / n, by1 = (nA ? qA - sA * sA / nA : 0) + (nB ? qB - sB * sB / nB : 0);
        by1 = by1 > 0 ? Math.sqrt(by1 / n / (pA * pA * pA + pB * pB * pB)) / S.cutLong : 0;      // (birds all at one place: no spread, not the root of a hair under nought)
        by1 = by1 < S.cutShort ? S.cutShort : by1 > 1 ? 1 : by1; cutA *= by1; cutV *= by1; cutR *= by1; cutRV *= by1; lean = pA - pB;
      }
      /* How loose it may be at this moment (ease). A flock flies its turns wider than its point and so farther, and
         makes that up by flying faster: the tighter its track and its room, the more, and the farther behind its
         point it sits by itself. A flock that sits far behind has no speed and no turn to spare, and the track is
         read only so far behind the point. So it is as loose as it sits near its point: by where its middle is,
         less what is asked of it here. All of the looseness up to S.easeFrom lengths behind, none from S.easeTo:
         then it flies as the flock that is not loose does.
         And it is as loose as the turn it is in leaves it room to be (pressed): how hard the track turns over the
         stretch the stream lies on, against the hardest turn the flock is laid out for, by the speed, squared, that
         it flies at where it sits by itself. All of the looseness up to S.pressFrom, none from S.pressTo. The less
         of the two counts. (S.eased: for the checks, which report how loose the flocks were let be.) */
      var ease = (S.easeTo - (mid - S.heads * longer - held - 2 * cutR + cutA * (1 + lean))) / (S.easeTo - S.easeFrom);
      ease = ease < 0 ? 0 : ease > 1 ? 1 : ease;
      var pace0 = 1 + S.gather * (mid - S.heads * longer - held - 2 * cutR + cutA * (1 + lean)), turns = 0;
      for (j = 0; j < J; j++) { q = j * 9; turns += Math.sqrt(G[q + 6] * G[q + 6] + G[q + 7] * G[q + 7] + G[q + 8] * G[q + 8]); }
      var pressed = pace0 * pace0 * turns / (J * S.hard), ease2 = (S.pressTo - pressed) / (S.pressTo - S.pressFrom);
      if (ease2 < ease) ease = ease2 < 0 ? 0 : ease2;
      S.eased = ease;
      lam = 1 + ease * longer; lamV = ease * S.lenBy * (0.55 + 0.9 * u1) * d1; cutA *= ease; cutV *= ease; cutR *= ease; cutRV *= ease; held *= ease; heldV *= ease;
      /* never wider than it is laid out: the room beside its track, in the turns and at the frame's edges, is
         measured for that. It is thinner or fuller by being narrower or longer. */
      var vol = 1 + ease * S.volBy * u2 * (0.75 + 0.25 * u2);
      vol = vol < 0.4 ? 0.4 : vol;
      thin = Math.sqrt(vol / lam); thin = thin < 0.55 ? 0.55 : thin > 1 ? 1 : thin; vol = lam * thin * thin;
      for (c = 0; c < 8; c++) wider = (2 * wider + vol / (wider * wider)) / 3;
      if (cutA > 0) {
        cutW = cutA > 0.02 ? cutA : 0.02;
        var w0 = cutA / 0.1; cutE = w0 >= 1 ? 1 : w0 * w0 * (3 - 2 * w0);
        /* the middle of what is ahead of the break and of what is behind it, each from where it is asked to be */
        var sS = 0, sF = 0, nF = 0, sR = 0, nR = 0;
        for (i = 0; i < n; i++) {
          xl = (place[i] - lead) * lagT1 - mid; var s1 = (xl - cutX) / cutW;
          s1 = s1 < -1 ? -1 : s1 > 1 ? 1 : s1;
          sS += s1; xl -= cutA * s1; sF += (1 - s1) * xl; nF += 1 - s1; sR += (1 + s1) * xl; nR += 1 + s1;
        }
        cutM = -sS / n;
        gF = nF > 1e-9 ? (sF / nF - cutA * cutM) / lam : 0; gR = nR > 1e-9 ? (sR / nR - cutA * cutM) / lam : 0;
      }
      /* how much farther behind the point the middle of the stream is asked to be: the head keeps its place as the
         stream is drawn out, the flock is held back by what it has yet to regain, and by its break (the rear part
         by all of that, the part ahead by what the break has closed by) */
      behind = S.heads * (lam - 1) + held + 2 * cutR - cutA * (1 + cutM); behindV = S.heads * lamV + heldV + 2 * cutRV - cutV * (1 + cutM);
      /* how the outline narrows along the stream, and which way it bends, at each of the track's moments */
      var BR = S.bulgeRate, BA = S.bulgeAt, BT = S.bulgeTurn, bulge = ease * S.bulge;
      for (j = 0; j < J; j++) {
        var bl = (j - lead) * each / S.lagT;
        swell[j * 3] = 0.6 * birdSin(BR[0] * t - BT[0] * bl + BA[0]) + 0.4 * birdSin(BR[1] * t - BT[1] * bl + BA[1]);
        swell[j * 3 + 1] = 0.6 * birdSin(BR[2] * t - BT[2] * bl + BA[2]) + 0.4 * birdSin(BR[3] * t - BT[3] * bl + BA[3]);
        swell[j * 3 + 2] = 0.6 * birdSin(BR[4] * t - BT[4] * bl + BA[4]) + 0.4 * birdSin(BR[5] * t - BT[5] * bl + BA[5]);
      }
    }
    /* the birds near each bird. They are sorted into cells as wide as a bird looks round it (S.reach: farther in a
       loose flock that has more room at this moment), so that a bird is compared only with the birds of its own
       cell and of the cells round it: the cost grows with the number of birds, not with its square. The order they
       are taken in is fixed by where they are, so the sums are the same on every machine. */
    acc.fill(0); sumP.fill(0); sumV.fill(0); count.fill(0);
    var cell = S.near * wider, x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9, nx, ny, nz;
    for (i = 0; i < n; i++) {
      o = i * 7;
      if (a[o] < x0) x0 = a[o]; if (a[o] > x1) x1 = a[o]; if (a[o + 1] < y0) y0 = a[o + 1]; if (a[o + 1] > y1) y1 = a[o + 1]; if (a[o + 2] < z0) z0 = a[o + 2]; if (a[o + 2] > z1) z1 = a[o + 2];
    }
    for (c = 0; c < 64; c++) {                       // (64 doublings hold any flock: the search ends whatever it is given)
      nx = Math.floor((x1 - x0) / cell) + 1; ny = Math.floor((y1 - y0) / cell) + 1; nz = Math.floor((z1 - z0) / cell) + 1;
      if (nx * ny * nz <= BIRD_CELLS) break;
      cell *= 2;
    }
    var cells = nx * ny * nz, start = S.start, next = S.next, cellOf = S.cellOf, order = S.order;
    for (c = 0; c <= cells; c++) start[c] = 0;
    for (i = 0; i < n; i++) {
      o = i * 7; c = (Math.floor((a[o + 2] - z0) / cell) * ny + Math.floor((a[o + 1] - y0) / cell)) * nx + Math.floor((a[o] - x0) / cell);
      cellOf[i] = c; start[c + 1]++;
    }
    for (c = 0; c < cells; c++) { start[c + 1] += start[c]; next[c] = start[c]; }
    for (i = 0; i < n; i++) order[next[cellOf[i]]++] = i;
    var nearBy = S.reach = S.near * wider, near2 = nearBy * nearBy, half = S.apart / 2 * wider, push = S.push, pairs = S.pairs, gaps = S.gaps, most2 = pairs.length >> 1, m = 0, cx, cy, cz, w, ii, jj;
    for (cz = 0; cz < nz; cz++) for (cy = 0; cy < ny; cy++) for (cx = 0; cx < nx; cx++) {
      c = (cz * ny + cy) * nx + cx;
      var s0 = start[c], e0 = start[c + 1];
      if (s0 === e0) continue;
      for (w = 0; w < 42; w += 3) {
        var X = cx + BIRD_ROUND_CELLS[w], Y = cy + BIRD_ROUND_CELLS[w + 1], Z = cz + BIRD_ROUND_CELLS[w + 2];
        if (X < 0 || X >= nx || Y < 0 || Y >= ny || Z >= nz) continue;
        var c2 = (Z * ny + Y) * nx + X, s2 = start[c2], e2 = start[c2 + 1];
        if (s2 === e2) continue;
        for (ii = s0; ii < e0; ii++) {
          i = order[ii]; o = i * 7; i3 = i * 3;
          var xi = a[o], yi = a[o + 1], zi = a[o + 2];
          for (jj = w ? s2 : ii + 1; jj < e2; jj++) {
            j = order[jj]; q = j * 7;
            var dx = a[q] - xi, dy = a[q + 1] - yi, dz = a[q + 2] - zi, d2 = dx * dx + dy * dy + dz * dz;
            if (d2 >= near2) continue;
            var by = 1 - d2 / near2, d = Math.sqrt(d2) + 1e-9;
            j3 = j * 3; count[i] += by; count[j] += by;
            var ex = by * (a[q + 3] - a[o + 3]), ey = by * (a[q + 4] - a[o + 4]), ez = by * (a[q + 5] - a[o + 5]);
            sumV[i3] += ex; sumV[i3 + 1] += ey; sumV[i3 + 2] += ez; sumV[j3] -= ex; sumV[j3 + 1] -= ey; sumV[j3 + 2] -= ez;
            if (m === most2) {                  // the list of pairs is full: twice as long
              most2 *= 2; S.pairs = new Int32Array(most2 * 2); S.pairs.set(pairs); pairs = S.pairs; S.gaps = new Float64Array(most2 * 4); S.gaps.set(gaps); gaps = S.gaps;
            }
            pairs[m * 2] = i; pairs[m * 2 + 1] = j; gaps[m * 4] = dx / d; gaps[m * 4 + 1] = dy / d; gaps[m * 4 + 2] = dz / d; gaps[m * 4 + 3] = 1 - d / nearBy; m++;
            var apart = half * (room[i] + room[j]);
            if (d2 < apart * apart) {
              var v = 1 - d / apart, f = push * v * (1 + 3 * v * v) / d;
              acc[i3] -= dx * f; acc[i3 + 1] -= dy * f; acc[i3 + 2] -= dz * f; acc[j3] += dx * f; acc[j3 + 1] += dy * f; acc[j3 + 2] += dz * f;
            }
          }
        }
      }
    }
    /* the room each bird has: with more birds near it than it wants it is pressed away from each of them, with
       fewer it is drawn to them. Two birds press on each other by what both feel, so the push is the same on both:
       the flock is squeezed where it is led into a turn and spreads again after it, as a body of water would. */
    var full = S.full, press = S.press, draw = -S.draw;
    for (i = 0; i < n; i++) { c = (count[i] - full) / full; sumP[i * 3] = sumP[i * 3 + 1] = sumP[i * 3 + 2] = 0; S.tight[i] = c < draw ? draw : c > 3 ? 3 : c; }
    var tight = S.tight;
    for (w = 0; w < m; w++) {
      i = pairs[w * 2]; j = pairs[w * 2 + 1]; i3 = i * 3; j3 = j * 3;
      var u = gaps[w * 4 + 3], f = press * (tight[i] + tight[j]) * u * u, fx = gaps[w * 4] * f, fy = gaps[w * 4 + 1] * f, fz = gaps[w * 4 + 2] * f;
      sumP[i3] -= fx; sumP[i3 + 1] -= fy; sumP[i3 + 2] -= fz; sumP[j3] += fx; sumP[j3 + 1] += fy; sumP[j3 + 2] += fz;
    }
    var M = S.margin, wall = S.wall, far = S.far, deep = S.deep, gust = S.gust, wave = S.wave, most = S.most, wide2 = S.wide * S.wide, flat = wide2 / (S.tall * S.tall), e, r, on;
    if (loose) {        // more unrest in a loose flock, and a higher wave
      gust *= 1 + S.gustBy * ease;
      var top = S.waveTop * S.hard; wave *= 1 + S.waveBy * ease;
      if (wave > top) wave = top > S.wave ? top : S.wave;
    }
    var wave0 = S.waveRate[0] * t + S.waveAt[0], wave1 = S.waveRate[1] * t + S.waveAt[1];
    function back(e) { r = 1 - e / M; return wall * (r > 2 ? 4 : r * r); }
    for (i = 0; i < n; i++) {
      o = i * 7; i3 = i * 3;
      var x = a[o], y = a[o + 1], z = a[o + 2], vx = a[o + 3], vy = a[o + 4], vz = a[o + 5], ax = 0, ay = 0, az = 0;
      /* what a bird chooses to do: keep the room it wants, fly the way the birds near it fly ... */
      c = count[i];
      if (c > 1e-9) { ax = sumP[i3] + S.same * sumV[i3] / c; ay = sumP[i3 + 1] + S.same * sumV[i3 + 1] / c; az = sumP[i3 + 2] + S.same * sumV[i3 + 2] / c; }
      /* ... keep to the track. It goes by the track at its place in the stream: where it runs, which way, and how
         it turns. So a turn passes down the stream from its head to its tail, as the stream reaches it. */
      var p = place[i], lag = (p - lead) * each;
      j = Math.floor(p); p -= j; q = j * 9;
      var rx = G[q] + (G[q + 9] - G[q]) * p, ry = G[q + 1] + (G[q + 10] - G[q + 1]) * p, rz = G[q + 2] + (G[q + 11] - G[q + 2]) * p;
      var rvx = G[q + 3] + (G[q + 12] - G[q + 3]) * p, rvy = G[q + 4] + (G[q + 13] - G[q + 4]) * p, rvz = G[q + 5] + (G[q + 14] - G[q + 5]) * p;
      var rax = G[q + 6] + (G[q + 15] - G[q + 6]) * p, ray = G[q + 7] + (G[q + 16] - G[q + 7]) * p, raz = G[q + 8] + (G[q + 17] - G[q + 8]) * p;
      var ox = x - rx, oy = y - ry, oz = z - rz, rv2 = rvx * rvx + rvy * rvy + rvz * rvz + 1e-18;
      on = (ox * rvx + oy * rvy + oz * rvz) / rv2; ox -= on * rvx; oy -= on * rvy; oz -= on * rvz;      // off the track: sideways and up or down, not along it
      /* the stream is wider than it is tall, and banked as its birds are: across it (level, to the right of the
         track, the inside of a turn lower) and up through it */
      var rh = Math.sqrt(rvx * rvx + rvy * rvy) + 1e-12, nx0 = rvy / rh, ny0 = -rvx / rh, lean0 = (rax * nx0 + ray * ny0) * S.roll, cb = 1 / Math.sqrt(1 + lean0 * lean0), sb = lean0 * cb;
      var os = (ox * nx0 + oy * ny0) * cb - oz * sb, ou = (ox * nx0 + oy * ny0) * sb + oz * cb;
      var out = Math.sqrt((os * os + ou * ou * flat) / wide2) / thin + 1e-9;    // how far out it is, in half-widths of the stream as it is now
      if (loose) {        // ... and there: its outline swells and narrows along it, and bends to one side or up
        var ro = Math.sqrt(os * os + ou * ou * flat) + 1e-12, sw = 1 + bulge * (0.6 * (swell[j * 3] + (swell[j * 3 + 3] - swell[j * 3]) * p) + 0.4 * ((swell[j * 3 + 1] + (swell[j * 3 + 4] - swell[j * 3 + 1]) * p) * os + (swell[j * 3 + 2] + (swell[j * 3 + 5] - swell[j * 3 + 2]) * p) * ou * Math.sqrt(flat)) / ro);
        if (sw * thin > 1) sw = 1 / thin;
        out /= sw;
      }
      var lost = out > S.lost ? (out < S.lostBy ? (out - S.lost) / (S.lostBy - S.lost) : 1) : 0, hold = out > S.free ? S.hold * (1 - S.free / out) * (S.keen[i] + 2 * lost) : 0;
      var hs = hold * os, hu = hold * ou * flat;
      /* its own speed: a bird behind the middle of the stream flies faster and one ahead of it slower, the more
         the farther: the stream keeps its length, and a bird left behind catches up */
      var late = lag / S.lagT, from = late, drive = 0, ahead = S.ahead;
      if (loose) {
        /* a loose flock: where the bird would be in the flock as it is laid out, and how fast the place it is asked
           to be at moves along the stream */
        var xs = late - mid, sc1 = 0;
        if (cutA > 0) { sc1 = (xs - cutX) / cutW; sc1 = sc1 < -1 ? -1 : sc1 > 1 ? 1 : sc1; }
        xs = (xs - cutA * (sc1 + cutM)) / lam;
        drive = S.lagT * (lamV * xs + cutV * (sc1 + cutM) + behindV);
        from = mid - behind + xs + S.part * cutE * 0.5 * ((1 - sc1) * gF + (1 + sc1) * gR);
      }
      var pace = 1 + S.gather * (from < -1.5 ? -1.5 : from > 3 ? 3 : from) - drive;
      if (loose) {
        if (cutA > 0 && sc1 > -1 && sc1 < 1) pace -= S.cutPush * cutE * sc1 * (2 - (sc1 < 0 ? -sc1 : sc1));       // in the gap of a break: out of it, to the nearer side
        pace = pace < 0.55 ? 0.55 : pace > 1.6 ? 1.6 : pace;
        /* The parts of a loose flock fly at very different speeds (one falling back, one regaining its place), and
           a turn costs by the speed, squared: so each bird makes its share of the track's turn by its own speed.
           A slow bird given the turn of a fast one cuts inside the turn, and a fast one given a slow one's is
           carried out of it. */
        ahead *= pace * pace;
      }
      var own = S.speed * S.fast[i] * pace, fo = own / Math.sqrt(rv2);
      ax += (rvx * fo - vx) * S.follow - (hs * cb + hu * sb) * nx0; ay += (rvy * fo - vy) * S.follow - (hs * cb + hu * sb) * ny0; az += (rvz * fo - vz) * S.follow + hs * sb - hu * cb;
      /* ... its own gusts: a slow drift through the flock, and quicker ones ... */
      var R3 = S.gustRate, Q = S.gustAt, g9 = i * 9, g0 = R3[i * 3] * t, g1 = R3[i * 3 + 1] * t, g2 = R3[i * 3 + 2] * t;
      ax += gust * (0.35 * birdSin(g0 + Q[g9]) + birdSin(g1 + Q[g9 + 3]) + 0.6 * birdSin(g2 + Q[g9 + 6]));
      ay += gust * (0.35 * birdSin(g0 + Q[g9 + 1]) + birdSin(g1 + Q[g9 + 4]) + 0.6 * birdSin(g2 + Q[g9 + 7]));
      az += 0.3 * gust * (0.35 * birdSin(g0 + Q[g9 + 2]) + birdSin(g1 + Q[g9 + 5]) + 0.6 * birdSin(g2 + Q[g9 + 8]));
      /* ... and level flight: no more of all that than a bird turns of its own accord */
      az -= S.level * (vz - rvz);
      var am = Math.sqrt(ax * ax + ay * ay + az * az);
      if (am > most * (1 + lost)) { am = most * (1 + lost) / am; ax *= am; ay *= am; az *= am; }       // a bird that has lost the flock turns harder
      /* what it has to do comes on top, whole: keep apart ... */
      var px = acc[i3], py = acc[i3 + 1], pz = acc[i3 + 2], pm = Math.sqrt(px * px + py * py + pz * pz);
      if (pm > 3 * most) { pm = 3 * most / pm; px *= pm; py *= pm; pz *= pm; }
      ax += px; ay += py; az += pz;
      /* ... turn back from the frame's edges and from the horizon, as the camera sees them, and from the near and far ends ... */
      if (!S.dome) {
        var sc = far / Math.max(y, 0.2), wx = x * sc, wy = z * sc;
        e = S.A / 2 + wx; if (e < M) ax += back(e);
        e = S.A / 2 - wx; if (e < M) ax -= back(e);
        e = wy - S.floor; if (e < M) az += back(e);
        e = S.B - wy; if (e < M) az -= back(e);
        e = y - (far - deep); if (e < M) ay += back(e);
        e = far + deep - y; if (e < M) ay -= back(e);
      } else {
        var sd = far / Math.max(z, 0.2), dx2 = x * sd, dy2 = y * sd, rr = Math.sqrt(dx2 * dx2 + dy2 * dy2) + 1e-9;
        e = S.A / 2 - rr; if (e < M) { var inw = back(e) / rr; ax -= dx2 * inw; ay -= dy2 * inw; }
        e = z - (far - deep); if (e < M) az += back(e);
        e = far + deep - z; if (e < M) az -= back(e);
      }
      /* ... turn as the track turns where it is, and ride the wave that runs down the stream */
      var side = wave * (birdSin(wave0 - S.waveTurn[0] * late) + 0.6 * birdSin(wave1 - S.waveTurn[1] * late));
      ax += ahead * rax + side * nx0; ay += ahead * ray + side * ny0; az += ahead * raz + 0.4 * wave * birdSin(wave1 - S.waveTurn[0] * late + 1.3);
      /* a turn banks the bird: how hard it is pushed to its right, in the level plane (an arctangent, near enough) */
      var vh = Math.sqrt(vx * vx + vy * vy) + 1e-12, lean = (ax * vy - ay * vx) / vh / S.g, bank = lean / (1 + 0.28 * lean * lean);
      if (lean > 1) bank = 1.5707963 - lean / (lean * lean + 0.28); else if (lean < -1) bank = -1.5707963 - lean / (lean * lean + 0.28);
      /* that speed is the speed it makes along the track, so that a bird that weaves or swings wide keeps its place in the stream */
      var v0 = Math.sqrt(vx * vx + vy * vy + vz * vz) + 1e-12, along = (vx * rvx + vy * rvy + vz * rvz) / Math.sqrt(rv2), kv = S.pace * (own - (along > 0.6 * v0 ? along : 0.6 * v0)) / v0;
      vx += (ax + vx * kv) * dt; vy += (ay + vy * kv) * dt; vz += (az + vz * kv) * dt;
      var v1 = Math.sqrt(vx * vx + vy * vy + vz * vz) + 1e-12, lim = v1 < 0.7 * own ? 0.7 * own / v1 : v1 > 1.5 * own ? 1.5 * own / v1 : 1;
      vx *= lim; vy *= lim; vz *= lim;
      b[o] = x + vx * dt; b[o + 1] = y + vy * dt; b[o + 2] = z + vz * dt; b[o + 3] = vx; b[o + 4] = vy; b[o + 5] = vz;
      b[o + 6] = a[o + 6] + (bank - a[o + 6]) * Math.min(1, 3.5 * dt);
    }
  }

  /* Brings a reader of the flock (the round itself, or its lead-in) to step k: C.a is the flock at k, C.b at k + 1.
     Forwards it steps; backwards, or far ahead, it starts again from the nearest state that was kept. */
  function flockSeek(S, C, k) {
    if (C.k === k) return;
    if (C.k === null || C.k > k || k - C.k > BIRD_KEEP) {
      var base = k >= 0 ? Math.floor(k / BIRD_KEEP) * BIRD_KEEP : k >= -S.KF ? -S.KF : S.k0;
      while (!S.kept[base]) base = base > 0 ? base - BIRD_KEEP : base > -S.KF ? -S.KF : S.k0;
      if (C.k === null || C.k > k || C.k < base) { C.a.set(S.kept[base]); C.k = base; flockStep(S, C.a, C.b, base); }
    }
    while (C.k < k) {
      var was = C.a; C.a = C.b; C.b = was; C.k++;
      if ((C.k === -S.KF || (C.k >= 0 && C.k % BIRD_KEEP === 0)) && !S.kept[C.k]) S.kept[C.k] = new Float64Array(C.a);
      flockStep(S, C.a, C.b, C.k);
    }
  }

  /* Which bird of the lead-in each bird is eased to when a round closes: S.pair. The birds of a flock change
     places all the time, so a round later a bird is somewhere else in the flock: easing each one back to its own
     old place would draw the whole flock together and let it out again. Instead each is eased to the bird that is
     nearest to it, halfway through the closing stretch: the two flocks are cut in two along their widest way,
     half the birds to either side, each half in two again, and so on down to single birds, which are paired.
     At the end of the round every bird has taken the place, the size and the wing beat of its partner: the same
     picture as the round's first, bird for bird. */
  function flockPairs(S) {
    if (S.pair) return S.pair;
    var n = S.n, R = { k: null, a: new Float64Array(n * 7), b: new Float64Array(n * 7) }, mid = S.K - (S.KF >> 1), i;
    flockSeek(S, R, mid);
    var A = new Float64Array(R.a);
    flockSeek(S, R, mid - S.K);
    var B = R.a, ia = new Int32Array(n), ib = new Int32Array(n), pair = new Int32Array(n), way = 0;
    for (i = 0; i < n; i++) ia[i] = ib[i] = i;
    function byA(p, q) { return A[p * 7 + way] - A[q * 7 + way] || p - q; }
    function byB(p, q) { return B[p * 7 + way] - B[q * 7 + way] || p - q; }
    function cut(lo, hi) {
      if (hi - lo < 2) { if (hi > lo) pair[ia[lo]] = ib[lo]; return; }
      var c, most = -1;
      for (c = 0; c < 3; c++) {
        var least = 1e30, top = -1e30;
        for (i = lo; i < hi; i++) { var v = A[ia[i] * 7 + c]; if (v < least) least = v; if (v > top) top = v; }
        if (top - least > most) { most = top - least; way = c; }
      }
      ia.subarray(lo, hi).sort(byA); ib.subarray(lo, hi).sort(byB);
      var half = (lo + hi) >> 1;
      cut(lo, half); cut(half, hi);
    }
    cut(0, n);
    return (S.pair = pair);
  }

  /* The flock at time t (seconds, any size, either sign), into out: seven numbers a bird, as in flockStep().
     S.ease says how far the round's closing has gone at that moment, 0..1: the birds are drawn by it too. */
  function flockAt(S, t, out) {
    var K = S.K, n = S.n, u = t / S.L, kf = (u - Math.floor(u)) * K, k = Math.min(K - 1, Math.floor(kf)), f = kf - k, i, c;
    flockSeek(S, S.main, k);
    var a = S.main.a, b = S.main.b;
    for (i = 0; i < n * 7; i++) out[i] = a[i] + (b[i] - a[i]) * f;
    S.ease = 0;
    if (kf <= K - S.KF) return;
    /* the end of the round: each bird eased towards its partner at the same moment of the lead-in, one round earlier */
    var w = (kf - (K - S.KF)) / S.KF, h = w * w * w * (w * (6 * w - 15) + 10), dh = 30 * w * w * (1 - w) * (1 - w) / (S.KF * S.dt), pair = flockPairs(S);
    flockSeek(S, S.lead, k - K);
    S.ease = h;
    var la = S.lead.a, lb = S.lead.b;
    for (i = 0; i < n; i++) {
      var o = i * 7, p = pair[i] * 7;
      for (c = 0; c < 3; c++) {
        var dp = la[p + c] + (lb[p + c] - la[p + c]) * f - out[o + c], dv = la[p + 3 + c] + (lb[p + 3 + c] - la[p + 3 + c]) * f - out[o + 3 + c];
        out[o + c] += h * dp; out[o + 3 + c] += h * dv + dh * dp;      // the heading is where the bird really goes
      }
      out[o + 6] += h * (la[p + 6] + (lb[p + 6] - la[p + 6]) * f - out[o + 6]);
    }
  }

  /* The shape of the room a frame gives its flock: the frame's longer side over its shorter, taken down to a step
     of BIRD_SHAPES. The room is not the frame's to the pixel, because a small preview is a pixel or so off the
     proportions of the frame it previews, and a flock magnifies the smallest difference. With the steps where they
     are, a preview shows the flight of the frame itself, and the room is never larger than the frame. */
  function flockShape(width, height) {
    var long = width > height ? width / height : height / width, rung = 1, next = BIRD_SHAPES[0];
    if (!(long < Infinity)) return 1;                                         // a frame with no width or no height has no shape (and the steps below would never end)
    while (next <= long) { rung = next; next *= BIRD_SHAPES[1]; }
    return rung;
  }
  /* Whether a frame has room for birds at all: a frame with no width or no height (a canvas that is folded away),
     or one whose size is not a number, shows none, and no flock is made for it. */
  function flockRoom(width, height) { return width > 0 && height > 0 && width < Infinity && height < Infinity; }

  /* What a frame asks of its flock: the shape of its room, the settings and the length of the round, and a key that
     names the flight: two frames with the same key show the same birds.
     A loop shorter than BIRD_SHORT seconds is not closed: its one wheel would have to be flown at about three times
     the flock's pace or more, and from two and a half seconds down a flock no longer holds together. Such a loop
     is flown as if there were none. */
  function flockAsk(U, G) {
    var look = U.prepared.look, loop = U.scene.timeLoop >= BIRD_SHORT && U.scene.timeLoop < Infinity ? U.scene.timeLoop : 0;      // a loop without an end is no loop
    var n = Math.min(BIRD_MOST, Math.round(look.birds)), near = clamp(+look.birdSize || 1, 0.25, 4), act = clamp(+look.birdActivity || 0, 0, 1), seed = Math.round(+look.birdSeed || 0), chaos = clamp(+look.birdChaos || 0, 0, 1);
    var L = loop > 0 ? loop / Math.ceil(loop / BIRD_ROUND) : BIRD_ROUND, A, B;
    if (G.dome) A = B = Math.floor(G.A * 100 + 1e-6) / 100;
    else {
      var wide = U.width > U.height, rung = flockShape(U.width, U.height);
      A = wide ? rung : 1; B = Math.floor(U.options.horizon * 100 + 1e-6) / 100 * (wide ? 1 : rung);     // the horizon line, to a hundredth of the height
    }
    /* its place, if it is given one: across and up from the middle of its room (the frame's middle and the horizon
       line; the disc's middle), in the flock's units, to a thousandth; and how far it roams, to a hundredth */
    var place = look.birdAt, range = look.birdRange === undefined || look.birdRange === null ? 1 : Math.round(clamp(+look.birdRange || 0, 0, 1) * 100) / 100, at = null;
    if (place && isFinite(place[0]) && isFinite(place[1])) at = [Math.round((clamp(place[0], 0, 1) * U.width - G.cx) / G.unit * 1000) / 1000, Math.round((G.cy - clamp(place[1], 0, 1) * U.height) / G.unit * 1000) / 1000, range];
    else if (range < 1) at = [null, null, range];
    return { dome: G.dome, A: A, B: B, n: n, near: near, act: act, seed: seed, L: L, chaos: chaos, at: at, key: [G.dome ? 1 : 0, A, B, n, near, act, seed, L, chaos].join(' ') + (at ? ' at ' + at.join(' ') : '') };
  }
  /* The flock of a frame: made once for each shape of room, set of settings and length of round, then kept. */
  function flockOf(U, G) {
    var ask = flockAsk(U, G), key = ask.key, i;
    for (i = 0; i < FLOCKS.length; i++) if (FLOCKS[i].key === key) { var S = FLOCKS.splice(i, 1)[0]; FLOCKS.unshift(S); return S; }
    var made = flockMake(ask.dome, ask.A, ask.B, ask.n, ask.near, ask.act, ask.seed, ask.L, ask.chaos, ask.at);
    made.key = key; FLOCKS.unshift(made);
    /* no more than eight are kept, and no more than BIRD_HELD birds in all, but always the one just made */
    var held = 0;
    for (i = 0; i < FLOCKS.length; i++) { held += FLOCKS[i].n; if (i > 0 && (i >= 8 || held > BIRD_HELD)) { FLOCKS.length = i; break; } }
    return made;
  }

  /* The name of the flight a scene shows in a frame of this size, without flying it; null with no birds, and in a
     frame with no width or no height. Two frames of one name show the same birds. */
  function flockName(sceneIn, width, height) {
    var s = merge(SCENE, sceneIn), look = merge(LOOK, typeof s.look === 'string' ? LOOKS[s.look] : s.look);
    if (!(look.birds >= 0.5) || !flockRoom(width, height)) return null;
    var U = { width: width, height: height, options: merge(VIEW, s.view), scene: s, prepared: { look: look } };
    return flockAsk(U, flockFrame(U)).key;
  }

  /* A clock for a page that keeps its flock flying, as the demo and TBASkyGL.background() do. A page's own clock
     runs on for as long as the page is open, and a flock that is new to the page (another number of birds, another
     shape of frame) would have to be flown from the start of its round up to that moment before its first picture:
     seconds, for a large flock late in a round. So the page starts each new flock at the start of its round, and
     does not run a flock on while it draws none of it (a hidden tab): then coming back costs no more either.
     flockClock() gives a function: clock(scene, width, height, seconds) is the time to put into the scene, where
     seconds is the page's own clock. With no birds in the scene it gives the page's seconds as they are. */
  function flockClock() {
    var name = null, from = 0, last = 0;
    return function (scene, width, height, seconds) {
      var asked = flockName(scene, width, height);
      if (asked === null) { name = null; return seconds; }
      if (asked !== name) { name = asked; from = seconds; }
      else if (seconds - last > 1) from += seconds - last - 1;        // nothing drawn for a while: the flight goes on from where it was
      last = seconds;
      return seconds - from;
    };
  }

  var birdPx = [0, 0, 0, 1], birdPt = new Float64Array(14), birdWing = [0, 0];
  /* how bird i holds its wings at time t: the angle of the inner part of a wing and of the outer, beating or held in a glide */
  function birdWings(S, i, t) {
    var beat = S.beatRate[i] * t + S.beatAt[i];
    var go = smoothstep(-0.25, 0.25, Math.sin(S.restRate[i * 2] * t + S.restAt[i * 2]) + 0.7 * Math.sin(S.restRate[i * 2 + 1] * t + S.restAt[i * 2 + 1]) + S.beats);
    birdWing[0] = mix(0.16, 0.1 + 0.55 * Math.sin(beat), go); birdWing[1] = mix(-0.1, 0.02 + 0.55 * Math.sin(beat) + 0.5 * Math.sin(beat - 1), go);
  }
  /* a stroke's half-width in pixels: half of what shows of the wing there, never less than the wing is thick */
  function birdWide(half, thin, k) { return Math.max(BIRD_FINE, Math.sqrt(half * half + thin * thin) * k); }
  function birds(U) {
    var sky = U.prepared, sc = U.scene;
    if (!sky || !sc || !(sky.look.birds >= 0.5) || !flockRoom(U.width, U.height)) return null;
    var G = flockFrame(U), S = flockOf(U, G), n = S.n, W = U.width, H = U.height, t = sc.time || 0, P = S.now, unit = G.unit, far = S.far, dome = G.dome;
    /* the moment within the round, taken off exactly: so a moment whole rounds later is the same moment to the last
       bit, in the flight and in the wing beats */
    t -= S.L * Math.floor(t / S.L);
    if (!(t >= 0 && t < S.L)) t = 0;
    flockAt(S, t, P);
    var out = new Float32Array(n * BIRD_NUM), m = 0, i, j, c;
    for (i = 0; i < n; i++) {
      var o = i * 7, x = P[o], y = P[o + 1], z = P[o + 2], depth = dome ? z : y;
      if (depth < 0.1) continue;
      /* its size and its wings: while a round closes, on the way to its partner's (flockPairs) */
      birdWings(S, i, t);
      var size = S.size[i], t1 = birdWing[0], t2 = birdWing[1];
      if (S.ease > 0) { j = S.pair[i]; birdWings(S, j, t); size += (S.size[j] - size) * S.ease; t1 += (birdWing[0] - t1) * S.ease; t2 += (birdWing[1] - t2) * S.ease; }
      var k = far / depth * unit, cx = G.cx + x * k, cy = G.cy - (dome ? y : z) * k, wing = S.span * S.drawn * size, reachPx = 0.6 * wing * k + 2;
      if (cx < -reachPx || cx > W + reachPx || cy < -reachPx || cy > H + reachPx) continue;
      /* the sky's light behind it: with little of it the bird cannot be told from the sky */
      shade(U, clamp(cx, 0.5, W - 0.5), clamp(cy, 0.5, H - 0.5), birdPx);
      var lr = toLinear(birdPx[0]), lg = toLinear(birdPx[1]), lb = toLinear(birdPx[2]), Y = LUMA[0] * lr + LUMA[1] * lg + LUMA[2] * lb;
      var cd = -Math.log(1 - Math.min(Y, 0.999)) * sky.cdPerUnit;
      var alpha = BIRD_ALPHA * birdPx[3] * smoothstep(BIRD_DARK[0], BIRD_DARK[1], Math.log(Math.max(cd, 1e-9)) * 0.4342945);
      if (alpha < BIRD_CUT) continue;
      /* which way it faces: forward, to its right, up, with the bank of its turn */
      var vx = P[o + 3], vy = P[o + 4], vz = P[o + 5], vl = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1, fx = vx / vl, fy = vy / vl, fz = vz / vl;
      var fh = Math.sqrt(fx * fx + fy * fy), rx = fh > 1e-6 ? fy / fh : 1, ry = fh > 1e-6 ? -fx / fh : 0;
      var ux = ry * fz, uy = -rx * fz, uz = rx * fy - ry * fx, cb = Math.cos(P[o + 6]), sb = Math.sin(P[o + 6]);
      var Rx = rx * cb - ux * sb, Ry = ry * cb - uy * sb, Rz = -uz * sb, Ux = ux * cb + rx * sb, Uy = uy * cb + ry * sb, Uz = uz * cb;
      var c1 = Math.cos(t1), s1 = Math.sin(t1), c2 = Math.cos(t2), s2 = Math.sin(t2);
      /* seven points in the flock's space, each put through the camera by itself. Lengths are shares of the
         wingspan: the wings leave the body ahead of its middle, reach a little forward to the wrist and sweep back
         from there; the body is a third as long as the wings are wide, the tail the longer end of it. */
      var dist = Math.sqrt(x * x + y * y + z * z), lx = x / dist, ly = y / dist, lz = z / dist;      // the line of sight
      var sx0 = x + 0.02 * wing * fx, sy0 = y + 0.02 * wing * fy, sz0 = z + 0.02 * wing * fz;
      for (j = 0; j < 7; j++) {
        var qx, qy, qz, side = j < 2 ? -1 : 1;
        if (j === 2) { qx = sx0; qy = sy0; qz = sz0; }
        else if (j === 5) { qx = x - 0.2 * wing * fx; qy = y - 0.2 * wing * fy; qz = z - 0.2 * wing * fz; }
        else if (j === 6) { qx = x + 0.13 * wing * fx; qy = y + 0.13 * wing * fy; qz = z + 0.13 * wing * fz; }
        else {
          var in1 = 0.23 * wing, a1 = side * c1 * in1, b1 = s1 * in1, f1 = 0.05 * wing;
          qx = sx0 + a1 * Rx + b1 * Ux + f1 * fx; qy = sy0 + a1 * Ry + b1 * Uy + f1 * fy; qz = sz0 + a1 * Rz + b1 * Uz + f1 * fz;
          if (j === 0 || j === 4) {
            var in2 = 0.27 * wing, a2 = side * c2 * in2, b2 = s2 * in2, f2 = -0.15 * wing;
            qx += a2 * Rx + b2 * Ux + f2 * fx; qy += a2 * Ry + b2 * Uy + f2 * fy; qz += a2 * Rz + b2 * Uz + f2 * fz;
          }
        }
        var kq = far / (dome ? qz : qy) * unit;
        birdPt[j * 2] = G.cx + qx * kq; birdPt[j * 2 + 1] = G.cy - (dome ? qy : qz) * kq;
      }
      /* how wide each part of a wing is from here: its chord, as far as its face is turned to the viewer */
      var upR = Rx * lx + Ry * ly + Rz * lz, upU = Ux * lx + Uy * ly + Uz * lz;
      var inL = Math.abs(s1 * upR + c1 * upU), inR = Math.abs(-s1 * upR + c1 * upU), outL = Math.abs(s2 * upR + c2 * upU), outR = Math.abs(-s2 * upR + c2 * upU);
      var thin = 0.014 * wing, e = m * BIRD_NUM;
      for (j = 0; j < 14; j++) out[e + j] = birdPt[j];
      out[e + 14] = birdWide(0.024 * wing * outL, thin, k); out[e + 15] = birdWide(0.08 * wing * (inL + outL) / 2, thin, k); out[e + 16] = birdWide(0.1 * wing * (inL + inR) / 2, thin, k);
      out[e + 17] = birdWide(0.08 * wing * (inR + outR) / 2, thin, k); out[e + 18] = birdWide(0.024 * wing * outR, thin, k); out[e + 19] = Math.max(BIRD_FINE * 1.4, 0.055 * wing * k);
      /* its tone: the sky's own light behind it, much darker and greyer, with the air's light over it by distance */
      var haze = clamp(mix(BIRD_HAZE[0], BIRD_HAZE[1], (depth - (far - S.deep)) / (2 * S.deep)), 0, 0.8), lin = [lr, lg, lb];
      for (c = 0; c < 3; c++) out[e + 20 + c] = toDisplay(mix(BIRD_TONE * mix(lin[c], Y, BIRD_GREY), lin[c], haze));
      out[e + 23] = alpha;
      m++;
    }
    return m ? { count: m, data: out.subarray(0, m * BIRD_NUM), clip: [dome ? 1 : 0, G.cx, G.cy, G.edge], live: true, width: W, height: H } : null;
  }

  /* How much of the pixel at x, y the bird at d[o] covers, 0..1: the widest of its five strokes there. A stroke
     thinner than a pixel covers its share of the pixel, so a far bird fades instead of breaking up. */
  function birdCover(d, o, x, y) {
    var cov = 0, s;
    for (s = 0; s < 10; s += 2) {
      var ia = o + BIRD_SEGS[s] * 2, ib = o + BIRD_SEGS[s + 1] * 2, bx = d[ib] - d[ia], by = d[ib + 1] - d[ia + 1], px = x - d[ia], py = y - d[ia + 1];
      var h = clamp((px * bx + py * by) / Math.max(bx * bx + by * by, 1e-6), 0, 1), ex = px - bx * h, ey = py - by * h, dist = Math.sqrt(ex * ex + ey * ey);
      var ra = d[o + 14 + BIRD_RADS[s]] * (s === 8 ? BIRD_TAIL : 1), r = ra + (d[o + 14 + BIRD_RADS[s + 1]] - ra) * h, c = Math.min(r, dist + 0.5) - Math.max(-r, dist - 0.5);
      if (c > cov) cov = c;
    }
    return cov > 1 ? 1 : cov;
  }
  /* Draws the birds into RGBA bytes, the way the GPU blends them: the reference for the birds' pass. Nothing is
     drawn beyond the horizon. */
  function birdsOnto(data, w, h, B) {
    var d = B.data, i, j, x, y, c;
    for (i = 0; i < B.count; i++) {
      var o = i * BIRD_NUM, x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, pad = 1;
      for (j = 0; j < 7; j++) { x0 = Math.min(x0, d[o + j * 2]); x1 = Math.max(x1, d[o + j * 2]); y0 = Math.min(y0, d[o + j * 2 + 1]); y1 = Math.max(y1, d[o + j * 2 + 1]); }
      for (j = 14; j < 20; j++) pad = Math.max(pad, d[o + j] + 1);
      x0 = Math.max(0, Math.floor(x0 - pad)); x1 = Math.min(w - 1, Math.ceil(x1 + pad)); y0 = Math.max(0, Math.floor(y0 - pad)); y1 = Math.min(h - 1, Math.ceil(y1 + pad));
      for (y = y0; y <= y1; y++) for (x = x0; x <= x1; x++) {
        var px = x + 0.5, py = y + 0.5, a = birdCover(d, o, px, py) * d[o + 23];
        if (a <= 0) continue;
        a *= B.clip[0] > 0.5 ? clamp(B.clip[3] - Math.sqrt((px - B.clip[1]) * (px - B.clip[1]) + (py - B.clip[2]) * (py - B.clip[2])) + 0.5, 0, 1) : clamp(B.clip[3] - py + 0.5, 0, 1);
        if (a <= 0) continue;
        var p = (y * w + x) * 4;
        for (c = 0; c < 3; c++) data[p + c] = Math.round(data[p + c] + a * (d[o + 20 + c] * 255 - data[p + c]));
      }
    }
  }

  /* The frame and the picture with the flock in them: the birds are the last layer, over the sky and everything
     else a frame carries. These are what the API below hands out as frame() and render(). */
  function frameAll(sceneIn, width, height, timeSeed) { var U = frame(sceneIn, width, height, timeSeed); U.birds = birds(U); return U; }
  function renderAll(U, background) {
    var data = render(U, background), B = U.birds;
    if (B && (B.width !== U.width || B.height !== U.height)) B = birds(U);      // a frame that was resized: its birds are made again for the size it has now
    if (B) birdsOnto(data, U.width, U.height, B);
    return data;
  }

  return {
    version: 1, table: TB, SCENE: SCENE, frame: frameAll, pacing: pacing, N_EL: N_EL, N_AZ: N_AZ, LOOK: LOOK, LOOKS: LOOKS, VIEW: VIEW,
    sunPosition: sunPosition, sunAt: sunAt, sceneAt: sceneAt, dayEvents: dayEvents, phase: phase,
    prepare: prepare, uniforms: uniforms, shade: shade, render: renderAll, stops: stops, css: css,
    birds: birds, birdCover: birdCover, flockAt: flockAt, flockPairs: flockPairs, flockOf: flockOf, flockFrame: flockFrame, flockShape: flockShape, flockName: flockName, flockClock: flockClock, BIRD: { numbers: BIRD_NUM, strokes: BIRD_SEGS, widths: BIRD_RADS, tail: BIRD_TAIL, round: BIRD_ROUND, ease: BIRD_EASE, hz: BIRD_HZ, shapes: BIRD_SHAPES, short: BIRD_SHORT, most: BIRD_MOST },
    stars: stars, starDot: starDot, starField: starField, STAR_EDGE: STAR_EDGE, STAR_FLOOR: STAR_FLOOR,
    aurora: aurora, auroraPixel: auroraPixel, AURORA: { sheets: AUR_SHEETS, slots: AUR_SLOTS, rows: AUR_ROWS, path: AUR_PATH, ends: AUR_ENDS, most: AUR_MOST, fine: AUR_FINE, warp: AUR_WARP, dimAt: AUR_DIM_AT, earth: EARTH, redAt: AUR_RED_AT, redBelow: AUR_RED_BELOW, redAbove: AUR_RED_ABOVE },
    keyAt: function (h, look) { return keyAt(h, merge(LOOK, look)); }, toLinear: toLinear, toDisplay: toDisplay, merge: merge
  };
});
