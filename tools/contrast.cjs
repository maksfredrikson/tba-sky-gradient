#!/usr/bin/env node
'use strict';
/* How well white (or any) text will read over a part of a picture: the lowest contrast in that zone.
   node tools/contrast.cjs picture.png... [--zone 0,0.5,0.75,0.92] [--text ffffff] [--stroke 8] [--need 4.5]

   --zone    left, top, right, bottom as shares of the picture (default: the lower left, where a card's words stand)
   --text    the colour of the words (default white)
   --stroke  the width of a letter's stroke in this picture's pixels: contrast is also given for the picture averaged
             over squares of that size, which is what a stroke lies on. A single star behind a letter lowers the
             per-pixel figure and not this one.
   --need    the contrast asked for: 4.5 for small text (WCAG AA), 3 for large

   Contrast is WCAG's: (L1 + 0.05) / (L2 + 0.05), with L the relative luminance of the sRGB colour. */
const path = require('path'), png = require('./png.cjs');
const argv = process.argv.slice(2), opt = { zone: '0,0.5,0.75,0.92', text: 'ffffff', stroke: 8, need: 4.5 }, files = [];
for (let i = 0; i < argv.length; i++) { if (argv[i].startsWith('--')) opt[argv[i].slice(2)] = argv[++i]; else files.push(argv[i]); }
const lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
const LIN = Array.from({ length: 256 }, (_, i) => lin(i));
const lum = (r, g, b) => 0.2126 * LIN[r] + 0.7152 * LIN[g] + 0.0722 * LIN[b];
const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/* -> the figures for one picture */
function measure(file, o) {
  const img = png.read(file), W = img.width, H = img.height, d = img.data, z = String(o.zone).split(',').map(Number), box = Math.max(1, Math.round(+o.stroke)), need = +o.need;
  const x0 = Math.round(z[0] * W), y0 = Math.round(z[1] * H), x1 = Math.round(z[2] * W), y1 = Math.round(z[3] * H), t = parseInt(o.text, 16), Lt = lum(t >> 16 & 255, t >> 8 & 255, t & 255);
  let worst = Infinity, at = null, under = 0, n = 0, sum = 0;
  const L = new Float64Array((x1 - x0) * (y1 - y0));
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const p = (y * W + x) * 4, l = lum(d[p], d[p + 1], d[p + 2]), c = ratio(Lt, l);
    L[(y - y0) * (x1 - x0) + (x - x0)] = l; sum += l; n++;
    if (c < worst) { worst = c; at = [x, y]; }
    if (c < need) under++;
  }
  /* the same over squares the size of a stroke, stepping half a square */
  let worstBox = Infinity, atBox = null; const w = x1 - x0, h = y1 - y0, step = Math.max(1, box >> 1);
  for (let y = 0; y + box <= h; y += step) for (let x = 0; x + box <= w; x += step) {
    let s = 0; for (let j = 0; j < box; j++) for (let i = 0; i < box; i++) s += L[(y + j) * w + x + i];
    const c = ratio(Lt, s / (box * box));
    if (c < worstBox) { worstBox = c; atBox = [x0 + x, y0 + y]; }
  }
  return { file, width: W, height: H, zone: [x0, y0, x1, y1], pixel: worst, pixelAt: at, stroke: worstBox, strokeAt: atBox, box, mean: ratio(Lt, sum / n), under: under / n, need };
}
module.exports = { measure };
if (require.main === module) {
  if (!files.length) { console.log(require('fs').readFileSync(__filename, 'utf8').split('*/')[0].split('\n').slice(2).join('\n')); process.exit(0); }
  let ok = true;
  for (const f of files) {
    const m = measure(f, opt);
    console.log('  ' + path.basename(f) + '  ' + m.width + ' x ' + m.height + ', zone ' + m.zone.join(',') + ': lowest contrast ' + m.stroke.toFixed(1) + ' : 1 over a ' + m.box + ' px stroke (at ' + m.strokeAt.join(',') + '), ' +
      m.pixel.toFixed(1) + ' : 1 at a single pixel (at ' + m.pixelAt.join(',') + '), ' + m.mean.toFixed(1) + ' : 1 on average; pixels under ' + m.need + ' : 1: ' + (m.under * 100).toFixed(3) + ' %');
    if (m.stroke < m.need) ok = false;
  }
  process.exitCode = ok ? 0 : 1;
}
