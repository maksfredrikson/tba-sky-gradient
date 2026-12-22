#!/usr/bin/env node
'use strict';
/* An animated GIF from PNG frames. No dependencies.

   node tools/gif.cjs frames-folder-or-files... --out loop.gif [--fps 12.5] [--shrink 1] [--colors 256] [--dither 1] [--once]

   A GIF holds 256 colours, and a sky is a smooth gradient, so three things are done for it:
   - one palette for the whole run, fitted to every frame together, so that the colours do not flicker from frame
     to frame;
   - an ordered dither whose pattern stands still on the picture, so that it does not crawl either;
   - each frame stores only the pixels that changed since the one before, which keeps a slow sky small.
   Give it frames without noise of their own: render them with --grain 0 and "dither": 0 in the look, or the noise,
   new in every frame, makes the file many times larger.

   --fps     frames a second; a GIF counts in hundredths of a second, so 12.5, 10, 20 and 25 are exact (default 12.5)
   --shrink  an integer: average blocks of that many pixels each way first (frames rendered at twice the size give a
             finer result)
   --dither  0 = none (bands), 1 = as much as the palette needs (default), more = coarser but safer
   --once    play once instead of looping for ever */
const fs = require('fs'), path = require('path'), png = require('./png.cjs');

/* the pictures as RGB bytes, shrunk if asked */
function load(file, shrink) {
  const im = png.read(file), ch = im.data.length / (im.width * im.height), w = Math.floor(im.width / shrink), h = Math.floor(im.height / shrink);
  const out = new Uint8Array(w * h * 3), n = shrink * shrink;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < shrink; j++) for (let i = 0; i < shrink; i++) { const p = ((y * shrink + j) * im.width + x * shrink + i) * ch; r += im.data[p]; g += im.data[ch < 3 ? p : p + 1]; b += im.data[ch < 3 ? p : p + 2]; }
    const o = (y * w + x) * 3; out[o] = Math.round(r / n); out[o + 1] = Math.round(g / n); out[o + 2] = Math.round(b / n);
  }
  return { width: w, height: h, data: out };
}

/* The palette: boxes of colours split where the error is largest (median cut by squared error), then settled with a
   few rounds of k-means. colours: every distinct colour as r << 16 | g << 8 | b, counts: how often each occurs. */
function fitPalette(colours, counts, size) {
  const N = colours.length, ch = [new Uint8Array(N), new Uint8Array(N), new Uint8Array(N)];
  for (let i = 0; i < N; i++) { ch[0][i] = colours[i] >>> 16; ch[1][i] = (colours[i] >>> 8) & 255; ch[2][i] = colours[i] & 255; }
  function box(idx) {
    let w = 0; const s = [0, 0, 0], q = [0, 0, 0];
    for (const i of idx) { const c = counts[i]; w += c; for (let k = 0; k < 3; k++) { const v = ch[k][i]; s[k] += c * v; q[k] += c * v * v; } }
    let axis = 0, err = -1;
    for (let k = 0; k < 3; k++) { const e = q[k] - s[k] * s[k] / w; if (e > err) { err = e; axis = k; } }
    return { idx: idx, weight: w, mean: [s[0] / w, s[1] / w, s[2] / w], axis: axis, err: idx.length > 1 ? err : 0 };
  }
  const all = new Int32Array(N); for (let i = 0; i < N; i++) all[i] = i;
  let boxes = [box(all)];
  while (boxes.length < size) {
    let at = -1, worst = 0;
    for (let i = 0; i < boxes.length; i++) if (boxes[i].err > worst) { worst = boxes[i].err; at = i; }
    if (at < 0) break;
    const b = boxes[at], v = ch[b.axis], idx = Array.from(b.idx).sort((p, q) => v[p] - v[q]);
    /* cut at the mean along the axis, which is where the squared error falls most; never leave a side empty */
    let cut = 0; while (cut < idx.length && v[idx[cut]] <= b.mean[b.axis]) cut++;
    if (cut === 0) cut = 1; if (cut === idx.length) cut = idx.length - 1;
    boxes.splice(at, 1, box(Int32Array.from(idx.slice(0, cut))), box(Int32Array.from(idx.slice(cut))));
  }
  let pal = boxes.map(b => b.mean.slice());
  for (let round = 0; round < 4; round++) {
    const sum = pal.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < N; i++) {
      const r = ch[0][i], g = ch[1][i], b = ch[2][i]; let best = 0, bd = Infinity;
      for (let p = 0; p < pal.length; p++) { const dr = r - pal[p][0], dg = g - pal[p][1], db = b - pal[p][2], d = dr * dr + dg * dg + db * db; if (d < bd) { bd = d; best = p; } }
      const s = sum[best], c = counts[i]; s[0] += c * r; s[1] += c * g; s[2] += c * b; s[3] += c;
    }
    pal = pal.map((p, k) => sum[k][3] ? [sum[k][0] / sum[k][3], sum[k][1] / sum[k][3], sum[k][2] / sum[k][3]] : p);
  }
  return pal.map(p => p.map(v => Math.max(0, Math.min(255, Math.round(v)))));
}

/* GIF's LZW: codes of growing width, packed from the low bit, in blocks of at most 255 bytes */
function lzw(indices, minBits) {
  const out = [], clear = 1 << minBits, end = clear + 1, SIZE = 1 << 15, keys = new Int32Array(SIZE), vals = new Int32Array(SIZE);
  let block = [], acc = 0, bits = 0, width = minBits + 1, next = end + 1;
  const emit = code => {
    acc |= code << bits; bits += width;
    while (bits >= 8) { block.push(acc & 255); acc >>>= 8; bits -= 8; if (block.length === 255) { out.push(255, ...block); block = []; } }
  };
  const reset = () => { keys.fill(-1); width = minBits + 1; next = end + 1; };
  reset(); emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i], key = (prefix << 8) | k;
    let h = (Math.imul(key, 0x9E3779B1) >>> 17) & (SIZE - 1);
    while (keys[h] !== -1 && keys[h] !== key) h = (h + 1) & (SIZE - 1);
    if (keys[h] === key) { prefix = vals[h]; continue; }
    emit(prefix);
    if (next < 4096) { keys[h] = key; vals[h] = next++; if (next > (1 << width) && width < 12) width++; }
    else { emit(clear); reset(); }
    prefix = k;
  }
  emit(prefix); emit(end);
  if (bits > 0) block.push(acc & 255);
  if (block.length) out.push(block.length, ...block);
  out.push(0);
  return out;
}

const BAYER = (() => {      // 8 x 8, thresholds from -0.5 to just under 0.5
  let m = [[0]];
  for (let s = 1; s < 8; s *= 2) { const n = []; for (let y = 0; y < s * 2; y++) { n.push([]); for (let x = 0; x < s * 2; x++) n[y].push(4 * m[y % s][x % s] + [[0, 2], [3, 1]][Math.floor(y / s)][Math.floor(x / s)]); } m = n; }
  return m.map(row => row.map(v => (v + 0.5) / 64 - 0.5));
})();

/* frames: [{ width, height, data: RGB bytes }], all the same size. Returns the file's bytes and what was done. */
function encode(frames, o) {
  o = o || {};
  const W = frames[0].width, H = frames[0].height, n = frames.length, size = Math.max(2, Math.min(256, o.colors || 256)) - 1;      // one entry is kept for "unchanged"
  const delay = Math.max(2, Math.round(100 / (o.fps || 12.5))), amount = o.dither === undefined ? 1 : +o.dither;
  const seen = new Uint32Array(1 << 24);
  for (const f of frames) { if (f.width !== W || f.height !== H) throw new Error('The frames are not all the same size.'); for (let p = 0; p < f.data.length; p += 3) seen[(f.data[p] << 16) | (f.data[p + 1] << 8) | f.data[p + 2]]++; }
  let distinct = 0; for (let i = 0; i < seen.length; i++) if (seen[i]) distinct++;
  const colours = new Uint32Array(distinct), counts = new Float64Array(distinct);
  for (let i = 0, k = 0; i < seen.length; i++) if (seen[i]) { colours[k] = i; counts[k++] = seen[i]; }
  const pal = fitPalette(colours, counts, size);
  /* how far apart neighbouring palette colours are, where the picture mostly is: that is how much dither it needs */
  const gaps = pal.map((p, i) => { let d = Infinity; for (let j = 0; j < pal.length; j++) if (j !== i) { const e = Math.hypot(p[0] - pal[j][0], p[1] - pal[j][1], p[2] - pal[j][2]); if (e < d) d = e; } return d; }).sort((a, b) => a - b);
  const spread = amount * 0.75 * (gaps[Math.floor(gaps.length * 0.6)] || 0);
  const nearest = new Int16Array(1 << 24).fill(-1);
  const find = key => {
    let v = nearest[key]; if (v >= 0) return v;
    const r = key >>> 16, g = (key >>> 8) & 255, b = key & 255; let bd = Infinity; v = 0;
    for (let p = 0; p < pal.length; p++) { const dr = r - pal[p][0], dg = g - pal[p][1], db = b - pal[p][2], d = dr * dr + dg * dg + db * db; if (d < bd) { bd = d; v = p; } }
    return (nearest[key] = v);
  };
  const clampByte = v => v < 0 ? 0 : v > 255 ? 255 : Math.round(v), TRANSPARENT = 255;
  const bytes = [], push16 = v => bytes.push(v & 255, (v >> 8) & 255);
  bytes.push(...Buffer.from('GIF89a')); push16(W); push16(H); bytes.push(0xF7, 0, 0);
  for (let i = 0; i < 256; i++) { const p = pal[i] || [0, 0, 0]; bytes.push(p[0], p[1], p[2]); }
  if (!o.once) bytes.push(0x21, 0xFF, 11, ...Buffer.from('NETSCAPE2.0'), 3, 1, 0, 0, 0);
  let shown = null, kept = 0;
  const parts = [Buffer.from(bytes)];
  for (let f = 0; f < n; f++) {
    const d = frames[f].data, idx = new Uint8Array(W * H);
    for (let y = 0, p = 0, q = 0; y < H; y++) { const row = BAYER[y & 7]; for (let x = 0; x < W; x++, p += 3, q++) { const t = row[x & 7] * spread; idx[q] = find((clampByte(d[p] + t) << 16) | (clampByte(d[p + 1] + t) << 8) | clampByte(d[p + 2] + t)); } }
    let x0 = 0, y0 = 0, x1 = W - 1, y1 = H - 1, body = idx, clear = false;
    if (shown) {
      x0 = W; y0 = H; x1 = -1; y1 = -1;
      for (let y = 0, q = 0; y < H; y++) for (let x = 0; x < W; x++, q++) if (idx[q] !== shown[q]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 < 0) { x0 = y0 = x1 = y1 = 0; }      // nothing changed: one unchanged pixel keeps the frame's time
      const w = x1 - x0 + 1, h = y1 - y0 + 1; body = new Uint8Array(w * h); clear = true;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const q = (y0 + y) * W + x0 + x; if (idx[q] === shown[q]) { body[y * w + x] = TRANSPARENT; kept++; } else body[y * w + x] = idx[q]; }
      kept += W * H - w * h;
    }
    shown = idx;
    const head = [0x21, 0xF9, 4, (1 << 2) | (clear ? 1 : 0), delay & 255, delay >> 8, clear ? TRANSPARENT : 0, 0, 0x2C, x0 & 255, x0 >> 8, y0 & 255, y0 >> 8, (x1 - x0 + 1) & 255, (x1 - x0 + 1) >> 8, (y1 - y0 + 1) & 255, (y1 - y0 + 1) >> 8, 0, 8];
    parts.push(Buffer.from(head), Buffer.from(lzw(body, 8)));
  }
  parts.push(Buffer.from([0x3B]));
  const file = Buffer.concat(parts);
  return { bytes: file, info: { width: W, height: H, frames: n, fps: 100 / delay, seconds: n * delay / 100, colours: pal.length, distinct: distinct, dither: spread, unchanged: n > 1 ? kept / ((n - 1) * W * H) : 0 } };
}

module.exports = { encode, load };

if (require.main === module) {
  const argv = process.argv.slice(2), opt = { out: 'out/loop.gif', fps: 12.5, shrink: 1, colors: 256, dither: 1 }, given = [];
  for (let i = 0; i < argv.length; i++) { if (argv[i] === '--once') opt.once = true; else if (argv[i].startsWith('--')) opt[argv[i].slice(2)] = argv[++i]; else given.push(argv[i]); }
  const files = [];
  for (const f of given) { if (fs.statSync(f).isDirectory()) fs.readdirSync(f).sort().forEach(name => { if (/\.png$/i.test(name)) files.push(path.join(f, name)); }); else files.push(f); }
  if (!files.length) { console.error('gif: give a folder of PNG frames, or the frames themselves. See the top of this file.'); process.exit(1); }
  const r = encode(files.map(f => load(f, Math.max(1, Math.round(+opt.shrink)))), { fps: +opt.fps, colors: +opt.colors, dither: +opt.dither, once: !!opt.once });
  fs.mkdirSync(path.dirname(path.resolve(opt.out)), { recursive: true });
  fs.writeFileSync(opt.out, r.bytes);
  const i = r.info;
  console.log('  ' + opt.out + '  ' + i.width + ' x ' + i.height + ', ' + i.frames + ' frames at ' + i.fps + ' a second (' + i.seconds.toFixed(1) + ' s' + (opt.once ? '' : ', loops') + '), ' + (r.bytes.length / 1e6).toFixed(1) + ' MB');
  console.log('  ' + i.colours + ' colours fitted to ' + i.distinct + ' in the frames; dither of ' + i.dither.toFixed(1) + ' levels; ' + Math.round(i.unchanged * 100) + ' % of the pixels after the first frame are stored as unchanged');
}
