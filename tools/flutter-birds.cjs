#!/usr/bin/env node
'use strict';
/* The birds as triangles: how the Flutter form draws them.

   The web's pass works out, for every pixel, how much of it a bird's five strokes cover. A Flutter canvas cannot do
   that. It can draw triangles whose corners carry a colour, a whole flock in one call. So there a bird is 76 corners
   and 102 triangles, laid out so that what they cover is what the strokes cover:

     - a stroke is a ribbon. Across it there are four corners: the two inner ones are as strong as the stroke, the
       two outer ones have none of it, and they stand where the web's arithmetic has the stroke whole and where it
       has it gone. So the edge fades over a pixel, and a stroke thinner than a pixel is faint, as on the web.
     - the wings are one ribbon through tip, wrist, shoulders, wrist, tip, mitred at the joints; the body is another.
       Their ends are rounded with two more sections each.
     - where the body covers part of a pixel already, the wings add only what brings the two to the larger of them,
       which is what the web takes (it does not add the strokes up). Each inner corner of the wings is weakened by
       what the body covers at that very point, and the outer corner beyond it moves in to where the wing by itself
       is as faint as the body. Two more sections on each wing mark where the body's cover starts and where it has
       grown to the wing's own.

   This file is that mesh in JavaScript, the same arithmetic line for line as skyBirdMesh() in
   flutter/lib/sky/sky_model.dart. tools/build.cjs writes numbers from it into flutter/test/sky_vectors.json, which
   the Dart has to give too.

   node tools/flutter-birds.cjs              draws flocks both ways, the triangles as a GPU fills them, and says how far apart the pictures are
   node tools/flutter-birds.cjs --pictures   also writes magnified cuts into out/flutter-birds: the web's way, the mesh, the difference eight times over

   Exit code 1 when the mesh has drifted from the web's picture. */
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), Sky = require(path.join(ROOT, 'src', 'sky-core.js'));

const NUM = Sky.BIRD.numbers, TAIL = Sky.BIRD.tail;
const CORNERS = 76, INDICES = 306;     // of one bird: 13 sections of four corners for the wings and 6 for the body; 102 triangles
const WING_CORNERS = 52, WING_INDICES = 216;
const ROUND = Math.PI / 4;             // half way round an end the corners stand a little outside the circle: that makes up for the pieces cut off before and after them
const MITRE = 0.7;                     // a joint sharper than this (the cosine of half its turn) is not drawn out to a point

function byteOf(v) { return v <= 0 ? 0 : (v >= 1 ? 255 : Math.floor(v * 255 + 0.5)); }

/* Four corners across a stroke: the inner pair `inner` to either side of (cx, cy) along (nx, ny), with the stroke's
   colour; the outer pair `outer` to either side of (ox, oy), with none of it. */
function section(pos, col, v, cx, cy, ox, oy, nx, ny, inner, outer, rgb, alpha) {
  const p = v * 2;
  pos[p] = ox - nx * outer; pos[p + 1] = oy - ny * outer;
  pos[p + 2] = cx - nx * inner; pos[p + 3] = cy - ny * inner;
  pos[p + 4] = cx + nx * inner; pos[p + 5] = cy + ny * inner;
  pos[p + 6] = ox + nx * outer; pos[p + 7] = oy + ny * outer;
  col[v] = rgb; col[v + 1] = (alpha << 24) | rgb; col[v + 2] = (alpha << 24) | rgb; col[v + 3] = rgb;
}
const dirX = new Float64Array(8), dirY = new Float64Array(8);
/* One stroke through m points. At each point: how far to either side it is whole (inner), how far out it has faded
   to nothing (outer), and how strong it is where it is whole (al, 0..1).
   Writes (m + 4) * 4 corners from corner v, and (m + 3) * 18 indices from ix. */
function ribbon(xs, ys, inner, outer, al, m, rgb, pos, col, idx, v, ix) {
  let dx0 = 1, dy0 = 0, k;
  for (k = 0; k < m - 1; k++) {            // which way each piece runs; a piece of no length runs as the one before it
    const dx = xs[k + 1] - xs[k], dy = ys[k + 1] - ys[k], len = Math.sqrt(dx * dx + dy * dy);
    if (len > 1e-6) { dx0 = dx / len; dy0 = dy / len; }
    dirX[k] = dx0; dirY[k] = dy0;
  }
  // the first end, rounded: its tip, then half way round
  let ri = inner[0], ro = outer[0], tx = -dirX[0], ty = -dirY[0], nx = -dirY[0], ny = dirX[0], peak = byteOf(al[0]);
  section(pos, col, v, xs[0] + tx * ri, ys[0] + ty * ri, xs[0] + tx * ro, ys[0] + ty * ro, nx, ny, 0, 0, rgb, peak);
  section(pos, col, v + 4, xs[0] + tx * ri * ROUND, ys[0] + ty * ri * ROUND, xs[0] + tx * ro * ROUND, ys[0] + ty * ro * ROUND, nx, ny, ri * ROUND, ro * ROUND, rgb, peak);
  for (k = 0; k < m; k++) {
    // across the stroke here: square to it at an end, along the mitre of the two pieces at a joint
    const before = k > 0 ? k - 1 : 0, after = k < m - 1 ? k : m - 2;
    let mx = -dirY[before] - dirY[after], my = dirX[before] + dirX[after], reach = 1;
    const ml = Math.sqrt(mx * mx + my * my);
    if (ml > 1e-6) {
      mx /= ml; my /= ml;
      reach = 1 / Math.max(my * dirX[after] - mx * dirY[after], MITRE);
    } else { mx = -dirY[after]; my = dirX[after]; }   // folded back on itself
    section(pos, col, v + (k + 2) * 4, xs[k], ys[k], xs[k], ys[k], mx * reach, my * reach, inner[k], outer[k], rgb, byteOf(al[k]));
  }
  // the last end
  ri = inner[m - 1]; ro = outer[m - 1]; tx = dirX[m - 2]; ty = dirY[m - 2]; nx = -dirY[m - 2]; ny = dirX[m - 2]; peak = byteOf(al[m - 1]);
  section(pos, col, v + (m + 2) * 4, xs[m - 1] + tx * ri * ROUND, ys[m - 1] + ty * ri * ROUND, xs[m - 1] + tx * ro * ROUND, ys[m - 1] + ty * ro * ROUND, nx, ny, ri * ROUND, ro * ROUND, rgb, peak);
  section(pos, col, v + (m + 3) * 4, xs[m - 1] + tx * ri, ys[m - 1] + ty * ri, xs[m - 1] + tx * ro, ys[m - 1] + ty * ro, nx, ny, 0, 0, rgb, peak);
  // two triangles for each of the three bands between one section and the next
  let w = ix;
  for (let s = 0; s < m + 3; s++) {
    const a = v + s * 4, b = a + 4;
    for (let j = 0; j < 3; j++) {
      idx[w++] = a + j; idx[w++] = a + j + 1; idx[w++] = b + j;
      idx[w++] = a + j + 1; idx[w++] = b + j + 1; idx[w++] = b + j;
    }
  }
}
/* How much of the pixel at (x, y) the body's stroke covers: from the tail (tx, ty), half-width rt, to the head
   (hx, hy), half-width rh. The web's arithmetic for a stroke. */
function strokeCover(x, y, tx, ty, hx, hy, rt, rh) {
  const bx = hx - tx, by = hy - ty, px = x - tx, py = y - ty;
  let h = (px * bx + py * by) / Math.max(bx * bx + by * by, 1e-6);
  h = h < 0 ? 0 : (h > 1 ? 1 : h);
  const ex = px - bx * h, ey = py - by * h, dist = Math.sqrt(ex * ex + ey * ey), r = rt + (rh - rt) * h, c = Math.min(r, dist + 0.5) - Math.max(-r, dist - 0.5);
  return c < 0 ? 0 : (c > 1 ? 1 : c);
}
const xs = new Float64Array(9), ys = new Float64Array(9), rs = new Float64Array(9), inner = new Float64Array(9), outer = new Float64Array(9), al = new Float64Array(9);
/* `count` birds of the list d (24 numbers a bird, as TBASky.birds() gives them), from bird `from`, as triangles:
   pos takes x, y for each corner, col its colour (alpha, red, green, blue: a byte each), idx three corners a triangle,
   counted from the first corner of this call. `plain` leaves the wings as they are where they cross the body (for
   measuring what that is worth). */
function birdMesh(d, from, count, pos, col, idx, plain) {
  for (let i = 0; i < count; i++) {
    const o = (from + i) * NUM, v = i * CORNERS, ix = i * INDICES, alpha = d[o + 23];
    const rgb = (byteOf(d[o + 20]) << 16) | (byteOf(d[o + 21]) << 8) | byteOf(d[o + 22]);
    const tx = d[o + 10], ty = d[o + 11], hx = d[o + 12], hy = d[o + 13], rh = d[o + 19], rt = rh * TAIL;
    // the body's line, and how wide the body is where the wings leave it
    let bx = hx - tx, by = hy - ty;
    const bl = Math.sqrt(bx * bx + by * by);
    if (bl > 1e-6) { bx /= bl; by /= bl; } else { bx = 1; by = 0; }
    const sx = d[o + 4], sy = d[o + 5];
    let hs = bl > 1e-6 ? ((sx - tx) * bx + (sy - ty) * by) / bl : 0;
    hs = hs < 0 ? 0 : (hs > 1 ? 1 : hs);
    const rb = rt + (rh - rt) * hs, cb = rb < 0.5 ? 2 * rb : 1;
    // Nine places along the wings: tip, wrist, where the body's cover starts, where it has grown to the wing's own
    // (or to all it has), the shoulders, and the same four on the other side.
    for (let side = 0; side < 2; side++) {
      const tip = side === 0 ? 0 : 4, wrist = side === 0 ? 1 : 3, a = side === 0 ? 0 : 8, b = side === 0 ? 1 : 7, c1 = side === 0 ? 2 : 6, c2 = side === 0 ? 3 : 5;
      const wx = d[o + wrist * 2], wy = d[o + wrist * 2 + 1], rw = d[o + 14 + wrist], r2 = d[o + 16];
      xs[a] = d[o + tip * 2]; ys[a] = d[o + tip * 2 + 1]; rs[a] = d[o + 14 + tip];
      xs[b] = wx; ys[b] = wy; rs[b] = rw;
      let ex = wx - sx, ey = wy - sy;
      const len = Math.sqrt(ex * ex + ey * ey);
      if (len > 1e-6) { ex /= len; ey /= len; }
      const across = Math.abs(ex * by - ey * bx);     // how fast the wing leaves the body's line
      const cw = r2 < 0.5 ? 2 * r2 : 1, d1 = rb + 0.5, d2 = d1 - Math.min(cw, cb);
      const s1 = across * len > d1 ? d1 / across : len, s2 = across * len > d2 ? d2 / across : len;
      xs[c1] = sx + ex * s1; ys[c1] = sy + ey * s1; rs[c1] = r2 + (rw - r2) * (len > 1e-6 ? s1 / len : 0);
      xs[c2] = sx + ex * s2; ys[c2] = sy + ey * s2; rs[c2] = r2 + (rw - r2) * (len > 1e-6 ? s2 / len : 0);
    }
    xs[4] = sx; ys[4] = sy; rs[4] = d[o + 16];
    for (let k = 0; k < 9; k++) { const r = rs[k]; inner[k] = Math.abs(r - 0.5); outer[k] = r + 0.5; al[k] = alpha * (r < 0.5 ? 2 * r : 1); }
    ribbon(xs, ys, inner, outer, al, 9, rgb, pos, col, idx, v, ix);
    if (!plain) {
      // Where the body covers part of a pixel already, a wing adds only what brings the two to the larger of them.
      // So each corner where the wing is whole is as strong as that takes, by what the body covers there; and the
      // corner beyond it, where the wing has faded out, moves in to where the wing by itself is as faint as the body.
      for (let c = 0; c < 13; c++) {
        const q = v + c * 4, own = al[c < 2 ? 0 : (c > 10 ? 8 : c - 2)];
        if (own <= 0) continue;
        for (let side = 0; side < 2; side++) {
          const vi = side === 0 ? q + 1 : q + 2, vo = side === 0 ? q : q + 3;
          const ix0 = pos[vi * 2], iy0 = pos[vi * 2 + 1], ox0 = pos[vo * 2], oy0 = pos[vo * 2 + 1];
          const b0 = alpha * strokeCover(ix0, iy0, tx, ty, hx, hy, rt, rh), b1 = alpha * strokeCover(ox0, oy0, tx, ty, hx, hy, rt, rh);
          if (b0 <= 0 && b1 <= 0) continue;
          if (b0 >= own) { col[vi] = rgb; continue; }
          col[vi] = (byteOf((own - b0) / (1 - b0)) << 24) | rgb;
          if (b1 > 0) {
            const t0 = (own - b0) / (own + b1 - b0);
            pos[vo * 2] = ix0 + (ox0 - ix0) * t0; pos[vo * 2 + 1] = iy0 + (oy0 - iy0) * t0;
          }
        }
      }
    }
    // the body: tail to head, narrower at the tail
    for (let k = 0; k < 2; k++) {
      const r = k === 0 ? rt : rh;
      xs[k] = k === 0 ? tx : hx; ys[k] = k === 0 ? ty : hy; inner[k] = Math.abs(r - 0.5); outer[k] = r + 0.5; al[k] = alpha * (r < 0.5 ? 2 * r : 1);
    }
    ribbon(xs, ys, inner, outer, al, 2, rgb, pos, col, idx, v + WING_CORNERS, ix + WING_INDICES);
  }
}
/* A whole list of birds as one mesh. */
function meshOf(B, plain) {
  const pos = new Float32Array(B.count * CORNERS * 2), col = new Int32Array(B.count * CORNERS), idx = new Uint32Array(B.count * INDICES);
  birdMesh(B.data, 0, B.count, pos, col, idx, plain);
  return { pos, col, idx };
}

module.exports = { birdMesh, meshOf, CORNERS, INDICES };
if (require.main !== module) return;

// ---------- the measuring ----------

const PNG = require('./png.cjs');
const argv = process.argv.slice(2), PICTURES = argv.includes('--pictures');
function edgeOf(clip, px, py) {
  const e = clip[0] > 0.5 ? clip[3] - Math.sqrt((px - clip[1]) * (px - clip[1]) + (py - clip[2]) * (py - clip[2])) : clip[3] - py;
  return Math.min(1, Math.max(0, e + 0.5));
}
/* The triangles as a GPU fills them: one sample at the middle of a pixel, an edge shared by two triangles drawn
   once, the colour between the corners' own, blended over the picture and kept in 8 bits each time. */
function fill(data, w, h, M, clip) {
  const pos = M.pos, col = M.col, idx = M.idx;
  const first = (ax, ay, bx, by) => (ay === by && bx < ax) || (by < ay);
  for (let t = 0; t < idx.length; t += 3) {
    let i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
    let x0 = pos[i0 * 2], y0 = pos[i0 * 2 + 1], x1 = pos[i1 * 2], y1 = pos[i1 * 2 + 1], x2 = pos[i2 * 2], y2 = pos[i2 * 2 + 1];
    let area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0), s;
    if (area === 0) continue;
    if (area < 0) { s = i1; i1 = i2; i2 = s; s = x1; x1 = x2; x2 = s; s = y1; y1 = y2; y2 = s; area = -area; }
    const a0 = (col[i0] >>> 24) / 255, a1 = (col[i1] >>> 24) / 255, a2 = (col[i2] >>> 24) / 255;
    if (a0 + a1 + a2 === 0) continue;
    const cr = (col[i0] >> 16) & 255, cg = (col[i0] >> 8) & 255, cb = col[i0] & 255;
    const t0 = first(x1, y1, x2, y2), t1 = first(x2, y2, x0, y0), t2 = first(x0, y0, x1, y1);
    const xa = Math.max(0, Math.floor(Math.min(x0, x1, x2))), xb = Math.min(w - 1, Math.ceil(Math.max(x0, x1, x2)));
    const ya = Math.max(0, Math.floor(Math.min(y0, y1, y2))), yb = Math.min(h - 1, Math.ceil(Math.max(y0, y1, y2)));
    for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
      const px = x + 0.5, py = y + 0.5;
      const w0 = (x2 - x1) * (py - y1) - (y2 - y1) * (px - x1), w1 = (x0 - x2) * (py - y2) - (y0 - y2) * (px - x2), w2 = (x1 - x0) * (py - y0) - (y1 - y0) * (px - x0);
      if (w0 < 0 || w1 < 0 || w2 < 0 || (w0 === 0 && !t0) || (w1 === 0 && !t1) || (w2 === 0 && !t2)) continue;
      const a = (w0 * a0 + w1 * a1 + w2 * a2) / area * edgeOf(clip, px, py);
      if (a <= 0) continue;
      const p = (y * w + x) * 4;
      data[p] = Math.round(data[p] + a * (cr - data[p])); data[p + 1] = Math.round(data[p + 1] + a * (cg - data[p + 1])); data[p + 2] = Math.round(data[p + 2] + a * (cb - data[p + 2]));
    }
  }
}
/* The web's way, pixel by pixel: what TBASky.render() and the web's pass draw. */
function web(data, w, h, B) {
  const d = B.data;
  for (let i = 0; i < B.count; i++) {
    const o = i * NUM;
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, pad = 1, j;
    for (j = 0; j < 7; j++) { x0 = Math.min(x0, d[o + j * 2]); x1 = Math.max(x1, d[o + j * 2]); y0 = Math.min(y0, d[o + j * 2 + 1]); y1 = Math.max(y1, d[o + j * 2 + 1]); }
    for (j = 14; j < 20; j++) pad = Math.max(pad, d[o + j] + 1);
    x0 = Math.max(0, Math.floor(x0 - pad)); x1 = Math.min(w - 1, Math.ceil(x1 + pad)); y0 = Math.max(0, Math.floor(y0 - pad)); y1 = Math.min(h - 1, Math.ceil(y1 + pad));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5, a = Sky.birdCover(d, o, px, py) * d[o + 23] * edgeOf(B.clip, px, py);
      if (a <= 0) continue;
      const p = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) data[p + c] = Math.round(data[p + c] + a * (d[o + 20 + c] * 255 - data[p + c]));
    }
  }
}

const CASES = [
  ['a post', { hour: 17.2, look: { birds: 600 } }, 1080, 1350, 4],
  ['a phone, in its own pixels', { hour: 17.2, look: { birds: 600 } }, 1179, 2556, 7],
  ['the same, a third the size', { hour: 17.2, look: { birds: 600 } }, 393, 852, 7],
  ['2,000 small birds', { hour: 17.2, look: { birds: 2000, birdSize: 0.5 } }, 1179, 2556, 3],
  ['120 large birds', { hour: 17.2, look: { birds: 120, birdSize: 4 } }, 1179, 2556, 11],
  ['in the last light', { hour: 18.75, look: { birds: 600 } }, 1179, 2556, 5],
  ['the dome', { hour: 17, look: { birds: 600 }, view: { mode: 'dome' } }, 1200, 1200, 9],
  ['a place in a corner', { hour: 17.2, look: { birds: 600, birdAt: [0.2, 0.25], birdRange: 0 } }, 1080, 1350, 6],
];
const INK = [0.97, 1.03], MEAN = 4;       // what the mesh is held to: the ink of a flock, and the mean difference over the pixels it touches, of 255
let failed = 0;
console.log('The birds as triangles (the Flutter form) against the web\'s picture of them');
console.log('  ink: how much the flock darkens the picture in all, the mesh over the web. difference: over the pixels either touches, of 255.');
for (const [name, scene, w, h, time] of CASES) {
  scene.time = time;
  const U = Sky.frame(scene, w, h, 0), B = U.birds;
  if (!B) { console.log('  NOT  ' + name + ': no birds in the picture'); failed++; continue; }
  const sky = Sky.render(Object.assign({}, U, { birds: null })), ref = new Uint8ClampedArray(sky);
  web(ref, w, h, B);
  const line = [];
  let mine = null, ok = true;
  for (const plain of [true, false]) {
    mine = new Uint8ClampedArray(sky);
    fill(mine, w, h, meshOf(B, plain), B.clip);
    let touched = 0, sum = 0, most = 0, inkWeb = 0, inkMesh = 0;
    for (let p = 0; p < sky.length; p += 4) {
      const dr = Math.abs(ref[p + 1] - sky[p + 1]), dm = Math.abs(mine[p + 1] - sky[p + 1]);
      if (dr === 0 && dm === 0) continue;
      touched++; inkWeb += dr; inkMesh += dm;
      let dd = 0;
      for (let c = 0; c < 3; c++) dd = Math.max(dd, Math.abs(ref[p + c] - mine[p + c]));
      sum += dd; if (dd > most) most = dd;
    }
    const ink = inkMesh / inkWeb, mean = sum / touched;
    if (plain) line.push('if the strokes were only added up: ink ' + ink.toFixed(3) + ', mean ' + mean.toFixed(2));
    else { ok = ink >= INK[0] && ink <= INK[1] && mean <= MEAN; line.unshift('ink ' + ink.toFixed(3) + ', difference: mean ' + mean.toFixed(2) + ', largest ' + most); }
  }
  let span = [];
  for (let i = 0; i < B.count; i++) span.push(Math.hypot(B.data[i * NUM + 8] - B.data[i * NUM], B.data[i * NUM + 9] - B.data[i * NUM + 1]));
  span.sort((a, b) => a - b);
  console.log('  ' + (ok ? 'ok   ' : 'NOT  ') + name + ' (' + B.count + ' birds, wing tips ' + span[span.length >> 1].toFixed(1) + ' px apart at the median): ' + line[0] + '   [' + line[1] + ']');
  if (!ok) failed++;
  if (PICTURES) {
    // a magnified cut round the middle of the flock: the web's way, the mesh, the difference
    const out = path.join(ROOT, 'out', 'flutter-birds'), d = B.data, z = 8, cw = Math.min(64, w), ch = Math.min(72, h);
    fs.mkdirSync(out, { recursive: true });
    let mx = 0, my = 0;
    for (let i = 0; i < B.count; i++) { mx += d[i * NUM + 4]; my += d[i * NUM + 5]; }
    const x0 = Math.max(0, Math.min(w - cw, Math.round(mx / B.count - cw / 2))), y0 = Math.max(0, Math.min(h - ch, Math.round(my / B.count - ch / 2)));
    const W = cw * z * 3 + 20, H = ch * z, img = new Uint8ClampedArray(W * H * 4).fill(255);
    for (let y = 0; y < H; y++) for (let x = 0; x < cw * z; x++) {
      const s = ((y0 + Math.floor(y / z)) * w + x0 + Math.floor(x / z)) * 4, a = (y * W + x) * 4, b = a + (cw * z + 10) * 4, c3 = a + (cw * z + 10) * 8;
      for (let c = 0; c < 3; c++) { img[a + c] = ref[s + c]; img[b + c] = mine[s + c]; }
      const df = (mine[s + 1] - ref[s + 1]) * 8;      // red where the mesh is darker than the web's picture, blue where it is lighter
      img[c3] = 128 + Math.max(0, -df); img[c3 + 1] = 128 - Math.abs(df) / 2; img[c3 + 2] = 128 + Math.max(0, df);
    }
    PNG.write(path.join(out, name.replace(/[^a-z0-9]+/gi, '-') + '.png'), W, H, img);
  }
}
// what building it costs
{
  const U = Sky.frame({ hour: 17.2, look: { birds: 2000 }, time: 5 }, 1179, 2556, 0), B = U.birds;
  const pos = new Float32Array(B.count * CORNERS * 2), col = new Int32Array(B.count * CORNERS), idx = new Uint32Array(B.count * INDICES);
  for (let k = 0; k < 20; k++) birdMesh(B.data, 0, B.count, pos, col, idx);
  const t0 = process.hrtime.bigint();
  for (let k = 0; k < 50; k++) birdMesh(B.data, 0, B.count, pos, col, idx);
  console.log('  the mesh of ' + B.count + ' birds is built in ' + (Number(process.hrtime.bigint() - t0) / 50e6).toFixed(2) + ' ms here (' + (B.count * CORNERS) + ' corners, ' + (B.count * INDICES / 3) + ' triangles)');
}
if (PICTURES) console.log('  pictures in out/flutter-birds');
console.log(failed ? '\n' + failed + ' not as it should be.' : '\nAll as it should be.');
process.exit(failed ? 1 : 0);
