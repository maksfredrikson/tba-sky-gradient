#!/usr/bin/env node
'use strict';
/* Contact sheets on the CPU, for judging the model without a browser.
   node tools/sheet.cjs [out-folder] ['{"look":"tba","view":{"compass":270}}']
   - day.png:   the day as columns, one per sun elevation. Three bands: facing the sun, side on, facing away.
   - domes.png: the whole sky as a disc at chosen sun elevations.
   - frames.png: phone-shaped frames at chosen hours of the design day. */
const path = require('path'), fs = require('fs');
const Sky = require('../src/sky-core.js'), png = require('./png.cjs');
const OUT = path.resolve(process.argv[2] || path.join(__dirname, '..', 'out', 'sheets'));
const ARG = process.argv[3] ? JSON.parse(process.argv[3]) : {};
const LOOK = ARG.look === undefined && ARG.view === undefined && process.argv[3] ? ARG : (typeof ARG.look === 'string' ? Sky.LOOKS[ARG.look] : ARG.look);
const VIEW = ARG.view || {};
fs.mkdirSync(OUT, { recursive: true });
const BG = [0.102, 0.118, 0.137];

function blit(dst, dw, src, sw, sh, ox, oy) { for (let y = 0; y < sh; y++) dst.set(src.subarray(y * sw * 4, (y + 1) * sw * 4), ((oy + y) * dw + ox) * 4); }
function canvas(w, h) { const d = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) { d[i * 4] = BG[0] * 255; d[i * 4 + 1] = BG[1] * 255; d[i * 4 + 2] = BG[2] * 255; d[i * 4 + 3] = 255; } return d; }

/* 1. the day as columns */
{
  const els = []; for (let h = -20; h <= 12; h += 1) els.push(h); els.push(15, 20, 30, 45, 60);
  const cw = 34, ch = 300, gap = 2, pad = 12, W = pad * 2 + els.length * (cw + gap), H = pad * 2 + 3 * (ch + 10);
  const img = canvas(W, H);
  [0, 90, 180].forEach((heading, row) => els.forEach((el, i) => {
    const sky = Sky.prepare(el, LOOK), U = Sky.uniforms(sky, { mode: 'window', heading, span: 6 }, cw, ch);
    blit(img, W, Sky.render(U, BG), cw, ch, pad + i * (cw + gap), pad + row * (ch + 10));
  }));
  png.write(path.join(OUT, 'day.png'), W, H, img);
  console.log('day.png: sun elevation ' + els.join(', ') + ' (rows: facing the sun, side on, facing away)');
}

/* 2. domes */
{
  const els = [-18, -12, -8, -5, -3, -1, 0, 2, 5, 10, 25, 50], s = 220, gap = 10, cols = 6, rows = 2;
  const W = gap + cols * (s + gap), H = gap + rows * (s + gap), img = canvas(W, H);
  els.forEach((el, i) => {
    const sky = Sky.prepare(el, LOOK), U = Sky.uniforms(sky, { mode: 'dome' }, s, s, 180);
    blit(img, W, Sky.render(U, BG), s, s, gap + (i % cols) * (s + gap), gap + Math.floor(i / cols) * (s + gap));
  });
  png.write(path.join(OUT, 'domes.png'), W, H, img);
  console.log('domes.png: sun elevation ' + els.join(', ') + ' (sun towards the bottom of each disc)');
}

/* 3. phone frames through the design day (equinox, 40 N), framed as asked (default: facing the sun) */
{
  const hours = [0, 4.5, 5.25, 5.6, 5.85, 6.1, 6.5, 8, 12, 16, 17.5, 17.9, 18.15, 18.4, 18.75, 19.5], fw = 150, fh = 325, gap = 8, cols = 8;
  const W = gap + cols * (fw + gap), H = gap + 2 * (fh + gap), img = canvas(W, H);
  hours.forEach((hour, i) => {
    const U = Sky.frame({ hour, latitude: 40, dayOfYear: 80, look: LOOK, view: Object.assign({ mode: 'window', heading: 0, span: 40 }, VIEW) }, fw, fh);
    blit(img, W, Sky.render(U, BG), fw, fh, gap + (i % cols) * (fw + gap), gap + Math.floor(i / cols) * (fh + gap));
  });
  png.write(path.join(OUT, 'frames.png'), W, H, img);
  console.log('frames.png: solar hours ' + hours.join(', ') + ' at 40 N on the equinox, view ' + JSON.stringify(VIEW));
}
