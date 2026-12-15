#!/usr/bin/env node
'use strict';
/* Is the animation free of steps? Four reports, all on the reference picture (no dither, no grain), in 8-bit levels.

   node tools/check-smooth.cjs [--seconds 60] [--fps 60] [--linger 1] [--facing W]
       walks a whole-day loop frame by frame: the largest change between neighbouring frames anywhere in the
       picture, and the largest sudden change of pace (a "kink")
   node tools/check-smooth.cjs --scan
       moves the sun in steps of 0.002 degrees from -30 to +12 and lists sudden jumps: a step several times larger
       than the steps around it. There should be none. Run it after any change to the table or to prepare().
   node tools/check-smooth.cjs --rate
       how fast the picture changes per degree of sun, degree by degree: what the pacing of a loop is shaped on
   node tools/check-smooth.cjs --stars [--size 1170x2532] [--facing W]
       follows every star through the evening and the night of a whole-day loop: none may come or go with a jump */
const Sky = require('../src/sky-core.js');
const has = name => process.argv.includes('--' + name);
const arg = (name, dflt) => { const i = process.argv.indexOf('--' + name); return i >= 0 ? process.argv[i + 1] : dflt; };
const FACING = { W: { compass: 270 }, E: { compass: 90 }, S: { compass: 180 }, N: { compass: 0 }, sun: { heading: 0 }, side: { heading: 90 }, away: { heading: 180 } };
const look = Sky.merge(Sky.LOOKS[arg('look', 'tba')], { dither: 0, grain: 0 }), px = [0, 0, 0, 1];
function picture(U, W, H) {
  const out = new Float64Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { Sky.shade(U, x + 0.5, y + 0.5, px); out.set([px[0] * 255, px[1] * 255, px[2] * 255], (y * W + x) * 3); }
  return out;
}
const atSun = (el, view, W, H) => picture(Sky.uniforms(Sky.prepare(el, look), view, W, H, 180), W, H);

if (has('scan')) {
  const W = 5, H = 24, from = -30, to = 12, step = 0.002, n = Math.round((to - from) / step);
  let total = 0;
  for (const name of ['sun', 'side', 'away']) {
    const ds = [], where = [];
    let prev = null;
    for (let i = 0; i <= n; i++) {
      const f = atSun(from + i * step, FACING[name], W, H);
      if (prev) { let d = 0, w = 0; for (let k = 0; k < f.length; k++) { const v = Math.abs(f[k] - prev[k]); if (v > d) { d = v; w = k; } } ds.push(d); where.push(w); }
      prev = f;
    }
    const jumps = [];
    let top = 0, at = 0;
    for (let i = 0; i < ds.length; i++) {
      if (ds[i] > top) { top = ds[i]; at = from + (i + 1) * step; }
      const near = [];
      for (let j = Math.max(0, i - 12); j <= Math.min(ds.length - 1, i + 12); j++) if (Math.abs(j - i) > 1) near.push(ds[j]);
      near.sort((a, b) => a - b);
      if (ds[i] > 0.08 && ds[i] > 5 * near[near.length >> 1]) jumps.push({ el: from + (i + 1) * step, size: ds[i], around: near[near.length >> 1], k: where[i] });
    }
    jumps.sort((a, b) => b.size - a.size); total += jumps.length;
    console.log(`facing ${name}: fastest change ${(top / step).toFixed(0)} levels per degree of sun (sun at ${at.toFixed(2)}); sudden jumps: ${jumps.length}`);
    for (const j of jumps.slice(0, 12)) { const p = Math.floor(j.k / 3); console.log(`   sun ${j.el.toFixed(3)}: ${j.size.toFixed(2)} in one step, ${j.around.toFixed(3)} in the steps around it (column ${p % W}, row ${Math.floor(p / W)}, channel ${j.k % 3})`); }
  }
  console.log(total ? 'PROBLEM: the picture jumps at the sun elevations listed.' : 'No jumps: the picture changes evenly as the sun moves.');
  process.exit(total ? 1 : 0);
}

if (has('stars')) {
  /* Shimmer and streaks are off, so that what is left is the star itself: where it is and how strongly it is drawn.
     A star is followed by its number in the field. It may come and go only while it is too faint to see, or by
     sliding over the frame's edge. */
  const m = /^(\d+)x(\d+)$/.exec(arg('size', '1170x2532')), W = +m[1], H = +m[2], facing = arg('facing', 'W');
  const seconds = +arg('seconds', 60), fps = +arg('fps', 60), n = Math.round(seconds * fps), pace = Sky.pacing({ latitude: 40, dayOfYear: 80, linger: +arg('linger', 1) });
  const still = Sky.merge(look, { twinkle: 0 }), edge = 12;
  let prev = null, frames = 0, most = 0, mostDots = 0, change = { size: 0 }, pop = { size: 0 }, move = 0;
  for (let i = 0; i < n; i++) {
    const hour = pace.hourAt(i / n), U = Sky.frame({ hour, look: still, view: FACING[facing] }, W, H), ids = [], S = Sky.stars(U, ids), now = new Map();
    if (U.sunPosition.elevation > -1) { prev = null; continue; }
    if (S) for (let k = 0; k < S.count; k++) now.set(ids[k], [S.data[k * 7 + 6], S.data[k * 7], S.data[k * 7 + 1]]);
    frames++; if (now.size > most) most = now.size; mostDots = Math.max(mostDots, S ? S.count : 0);
    if (prev) {
      const inside = p => p[1] > edge && p[1] < W - edge && p[2] > edge && p[2] < H - edge;
      for (const [id, p] of now) {
        const q = prev.get(id);
        if (q) { const d = Math.abs(p[0] - q[0]); if (d > change.size) change = { size: d, hour, alpha: p[0] }; move = Math.max(move, Math.hypot(p[1] - q[1], p[2] - q[2])); }
        else if (inside(p) && p[0] > pop.size) pop = { size: p[0], hour, what: 'came' };
      }
      for (const [id, q] of prev) if (!now.has(id) && inside(q) && q[0] > pop.size) pop = { size: q[0], hour, what: 'went' };
    }
    prev = now;
  }
  console.log(`${seconds} s loop at ${fps} frames a second, ${W} x ${H}, facing ${facing}: ${frames} frames with the sun below the horizon, up to ${most} stars in the frame`);
  console.log(`  largest change of one star's strength between two frames: ${(change.size * 255).toFixed(2)} of 255${change.size ? ` (at ${change.hour.toFixed(2)} h, a star drawn at ${(change.alpha * 255).toFixed(0)})` : ''}`);
  console.log(`  strongest star that came or went inside the frame: ${(pop.size * 255).toFixed(2)} of 255${pop.size ? ` (${pop.what} at ${pop.hour.toFixed(2)} h)` : ''}`);
  console.log(`  fastest star: ${move.toFixed(1)} pixels from one frame to the next`);
  const bad = pop.size * 255 > 1.5 || change.size * 255 > 8;
  console.log(bad ? 'PROBLEM: a star jumps.' : 'No jumps: every star fades in and out below what can be seen, and none changes abruptly.');
  process.exit(bad ? 1 : 0);
}

if (has('rate')) {
  const W = 5, H = 24, n = 10, rows = [];
  for (let el = -24; el < 30; el++) {
    const cells = [];
    for (const name of ['sun', 'side', 'away']) {
      let prev = atSun(el, FACING[name], W, H);
      const acc = new Float64Array(prev.length);
      for (let i = 1; i <= n; i++) { const f = atSun(el + i / n, FACING[name], W, H); for (let k = 0; k < f.length; k++) acc[k] += Math.abs(f[k] - prev[k]); prev = f; }
      let mean = 0, max = 0; for (let k = 0; k < acc.length; k++) { mean += acc[k]; if (acc[k] > max) max = acc[k]; }
      cells.push((mean / acc.length).toFixed(1).padStart(5) + ' /' + max.toFixed(0).padStart(3));
    }
    rows.push(`${String(el).padStart(4)} to ${String(el + 1).padEnd(4)}${cells.join('   ')}`);
  }
  console.log('levels of 255 per degree of sun: mean over the picture / largest anywhere\n    sun       towards it     side on        away');
  console.log(rows.join('\n'));
  process.exit(0);
}

const seconds = +arg('seconds', 60), fps = +arg('fps', 60), linger = +arg('linger', 1), facing = arg('facing', 'W');
const n = Math.round(seconds * fps), pace = Sky.pacing({ latitude: 40, dayOfYear: 80, linger });
const W = 9, H = 24;
const frameAt = i => picture(Sky.frame({ hour: pace.hourAt(i / n), look, view: FACING[facing] }, W, H), W, H);
let a = frameAt(n - 2), b = frameAt(n - 1), worst = { step: 0 }, kink = { size: 0 }, sum = 0;
for (let i = 0; i < n; i++) {
  const c = frameAt(i);
  let step = 0, bend = 0;
  for (let k = 0; k < c.length; k++) { step = Math.max(step, Math.abs(c[k] - b[k])); bend = Math.max(bend, Math.abs(c[k] - 2 * b[k] + a[k])); }
  sum += step;
  if (step > worst.step) worst = { step, hour: pace.hourAt(i / n) };
  if (bend > kink.size) kink = { size: bend, hour: pace.hourAt(i / n) };
  a = b; b = c;
}
console.log(`${seconds} s loop at ${fps} frames a second, facing ${facing}, linger ${linger}:`);
console.log(`  largest change between two frames: ${worst.step.toFixed(2)} of 255 (at ${worst.hour.toFixed(2)} h); average ${(sum / n).toFixed(2)}`);
console.log(`  largest change of pace between frames: ${kink.size.toFixed(3)} of 255 (at ${kink.hour.toFixed(2)} h)`);
