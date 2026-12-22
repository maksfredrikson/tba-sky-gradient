#!/usr/bin/env node
'use strict';
/* The polar lights over the picture: how the Flutter form does it, measured against the web's way.

   The web screens the lights over the picture: picture + (1 - picture) * value. A Flutter canvas has that blend
   too, but pays for it with a copy of the picture every frame. So the Flutter shader (flutter/shaders/aurora.frag)
   ends in another step, which turns the value into an ordinary colour with an alpha:

     alpha = the largest of the value's three; colour = value * (1 - sky) + sky * alpha

   where sky is the sky the model expects at that height of the frame (the same sixteen samples down the middle of
   the frame that the lights are worked out against). Over that sky the two ways land on the same picture. They part
   where the picture is something else: to the side of the frame's middle while one side of the sky is brighter than
   the other, and on a star, which this way dims by the lights' strongest colour where the web dims each of the
   star's colours by the lights' own.

   This draws both ways on the same sky and stars, and says how far apart they are.

   node tools/flutter-lights.cjs              the figures
   node tools/flutter-lights.cjs --pictures   also writes into out/flutter-lights: the web's way, the Flutter form's, the difference eight times over

   Exit code 1 when, away from the stars, the two are further apart than 8 of 255 anywhere (at night they are the
   same to a step; the most is in twilight, in a frame turned from the glow). */
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), Sky = require(path.join(ROOT, 'src', 'sky-core.js')), PNG = require('./png.cjs');
const PICTURES = process.argv.includes('--pictures'), ROWS = Sky.AURORA.rows;

function L(o) { return Sky.merge(Sky.LOOKS.tba, o); }
const north = { hour: 22, latitude: 69, dayOfYear: 355 };
const SCENES = [
  ['a polar night, looking north', Object.assign({ time: 5, look: L({ aurora: 0.6 }), view: { compass: 0, top: 60 } }, north)],
  ['the brightest and most active', Object.assign({ time: 40, look: L({ aurora: 1, auroraActivity: 1, auroraHeight: 0.7 }), view: { compass: 40, top: 75 } }, north)],
  ['a quiet low arc', Object.assign({ look: L({ aurora: 0.5, auroraActivity: 0, auroraHeight: 0.15 }), view: { compass: 0 } }, north)],
  ['the disc', Object.assign({ time: 2, look: L({ aurora: 0.8, auroraActivity: 0.6, auroraHeight: 0.8 }), view: { mode: 'dome' } }, north)],
  ['the horizon inside the frame', { hour: 20, latitude: 69, dayOfYear: 355, time: 7.3, timeLoop: 12, look: L({ aurora: 0.7, auroraHeight: 0.35 }), view: { compass: 330, horizon: 0.8, top: 60 } }],
  ['the southern sky, all its fringe', { hour: 1, latitude: -45, dayOfYear: 172, time: 1, look: L({ aurora: 0.7, auroraFringe: 1 }), view: { compass: 180 } }],
  ['the measured look', { hour: 23, latitude: 64, dayOfYear: 60, time: 3, look: Sky.merge(Sky.LOOKS.measured, { aurora: 0.8, auroraActivity: 0.8 }), view: { compass: 20, top: 80 } }],
  ['placed, in a frame that looks west', Object.assign({ time: 4, look: L({ aurora: 0.7, auroraAt: [0.3, 0.6] }), view: { compass: 270 } }, north)],
  /* twilight, while the lights are coming out and one side of the sky is still brighter: the frame turned 40 degrees from the glow is where the two ways are furthest apart */
  ['twilight at 69 north (the sun 12 degrees down), turned from the glow', { hour: 16, latitude: 69, dayOfYear: 355, time: 3, look: L({ aurora: 1, auroraActivity: 0.8, auroraHeight: 0.6 }), view: { compass: 274 } }],
  ['twilight at 60 north (the sun 12 degrees down), turned from the glow', { hour: 18.5, latitude: 60, dayOfYear: 290, time: 3, look: L({ aurora: 1, auroraActivity: 0.8, auroraHeight: 0.6 }), view: { compass: 312 } }],
  ['twilight at 60 north, towards the glow, placed at its side', { hour: 18.5, latitude: 60, dayOfYear: 290, time: 3, look: L({ aurora: 1, auroraActivity: 0.8, auroraHeight: 0.6, auroraAt: [0.15, 0.4] }), view: { compass: 272 } }],
  ['twilight in the disc', { hour: 18.9, latitude: 60, dayOfYear: 290, time: 3, look: L({ aurora: 1, auroraActivity: 0.8, auroraHeight: 0.6, auroraAt: [0.7, 0.3] }), view: { mode: 'dome' } }]
];

/* the display value of the sky the model expects at a pixel: what the shader's last step works out */
const d0 = [0, 0, 0];
function expected(A, x, y) {
  let t;
  if (A.pole[3] < 0.5) t = (A.frame[3] - y) / A.frame[3];
  else { const px = (x - A.frame[0]) / A.frame[2], py = (y - A.frame[1]) / A.frame[2]; t = 1 - Math.sqrt(px * px + py * py) / A.frame[3]; }
  const xr = Math.min(Math.max(t, 0), 1) * (ROWS - 1), k0 = Math.min(ROWS - 2, Math.floor(xr)), fr = xr - k0;
  for (let c = 0; c < 3; c++) d0[c] = Sky.toDisplay(A.under[k0 * 4 + c] + (A.under[k0 * 4 + 4 + c] - A.under[k0 * 4 + c]) * fr);
}

let worst = 0;
const W = 390, H = 844, la = [0, 0, 0, 0];
console.log('  frames of ' + W + ' x ' + H + ', no noise. Differences in steps of 255, over the pixels the lights touch.');
SCENES.forEach(function (entry, at) {
  const name = entry[0], scene = Sky.merge(entry[1], { look: Sky.merge(entry[1].look, { dither: 0, grain: 0 }) });
  const U = Sky.frame(scene, W, H, 0), A = U.aurora, stars = U.stars;
  if (!A) { console.log('  ' + name + ': no lights to show'); return; }
  U.aurora = null; U.birds = null;
  const under = Sky.render(U, null);                 // the sky and its stars
  U.stars = null;
  const bare = Sky.render(U, null);                  // the sky alone, to tell where a star is
  const web = new Uint8ClampedArray(under), flutter = new Uint8ClampedArray(under);
  let lit = 0, most = 0, sumSky = 0, maxSky = 0, nSky = 0, sumStar = 0, maxStar = 0, nStar = 0, off = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    Sky.auroraPixel(A, x + 0.5, y + 0.5, la);
    if (!(la[3] > 0)) continue;
    const p = (y * W + x) * 4, v = [0, 0, 0];
    let al = 0, c, onStar = false;
    for (c = 0; c < 3; c++) { v[c] = Math.min(Math.max(la[c], 0), 1); if (v[c] > al) al = v[c]; if (Math.abs(under[p + c] - bare[p + c]) > 2) onStar = true; }
    expected(A, x + 0.5, y + 0.5);
    lit++; if (al > most) most = al;
    for (c = 0; c < 3; c++) {
      const a = Math.round(v[c] * 255 + under[p + c] * (1 - v[c]));                                   // the web: screened
      const b = Math.round((v[c] * (1 - d0[c]) + d0[c] * al) * 255 + under[p + c] * (1 - al));        // Flutter: a colour with an alpha, drawn over
      web[p + c] = a; flutter[p + c] = b;
      const d = Math.abs(a - b);
      if (onStar) { sumStar += d; nStar++; if (d > maxStar) maxStar = d; }
      else { sumSky += d; nSky++; if (d > maxSky) maxSky = d; if (d > 1) off++; }
    }
  }
  if (maxSky > worst) worst = maxSky;
  console.log('  ' + name + ': ' + Math.round(100 * lit / (W * H)) + ' % of the frame lit, up to ' + Math.round(most * 255) + ' of 255' + (stars ? ', ' + stars.count + ' stars' : '') +
    '. Away from the stars: mean ' + (nSky ? sumSky / nSky : 0).toFixed(3) + ', largest ' + maxSky + ', off by more than 1 in ' + (nSky ? (100 * off / nSky).toFixed(2) : '0') + ' %' +
    (nStar ? '. On the stars (' + Math.round(nStar / 3) + ' pixels): mean ' + (sumStar / nStar).toFixed(2) + ', largest ' + maxStar : ''));
  if (PICTURES) {
    const out = path.join(ROOT, 'out', 'flutter-lights'), sheet = new Uint8ClampedArray(W * 3 * H * 4);
    fs.mkdirSync(out, { recursive: true });
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      for (let c = 0; c < 4; c++) {
        sheet[(y * W * 3 + x) * 4 + c] = c < 3 ? web[p + c] : 255;
        sheet[(y * W * 3 + W + x) * 4 + c] = c < 3 ? flutter[p + c] : 255;
        sheet[(y * W * 3 + 2 * W + x) * 4 + c] = c < 3 ? Math.min(255, 8 * Math.abs(web[p + c] - flutter[p + c])) : 255;
      }
    }
    PNG.write(path.join(out, (at + 1) + '.png'), W * 3, H, sheet);
  }
});
if (PICTURES) console.log('  pictures in out/flutter-lights: the web, the Flutter form, the difference eight times over');
console.log(worst <= 8 ? '  All as it should be.' : '  AWAY FROM THE STARS THE TWO ARE ' + worst + ' OF 255 APART SOMEWHERE: look into it.');
process.exitCode = worst <= 8 ? 0 : 1;
