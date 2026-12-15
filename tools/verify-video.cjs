#!/usr/bin/env node
'use strict';
/* Checks a video made by tools/render.cjs: plays it back in Chrome, compares chosen frames with the same frames
   drawn fresh, and saves what it decoded so a person can look.

   node tools/verify-video.cjs --file out/x.mp4 [the same options the video was made with: --size --seconds --fps --run --hold --linger --grain ...]

   Prints, per frame: how far the decoded colours are from the source (mean, and the average shift per channel, which
   shows a colour or brightness shift), and how well the fine noise that hides banding survived the encoder. */
const path = require('path');
const R = require('./render.cjs'), Sky = require('../src/sky-core.js');

const PAGE = `(async function (o) {
  var Sky = TBASky, Ex = TBASkyExport;
  var v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = o.url;
  await new Promise(function (res, rej) { v.onloadeddata = res; v.onerror = function () { rej(new Error('the video did not load: ' + (v.error && v.error.message))); }; });
  var W = v.videoWidth, H = v.videoHeight, n = Math.round(o.seconds * o.fps);
  var c = document.createElement('canvas'); c.width = W; c.height = H; var ctx = c.getContext('2d', { willReadFrequently: true });
  var s = document.createElement('canvas'); s.width = W; s.height = H; var sctx = s.getContext('2d', { willReadFrequently: true });
  var pace = Sky.pacing({ latitude: o.scene.latitude, dayOfYear: o.scene.dayOfYear, from: o.from === null ? o.scene.hour : o.from, to: o.to === null ? undefined : o.to, linger: o.linger });
  var look = Ex.videoLook(o.scene, o.grain);
  var out = { width: W, height: H, duration: v.duration, frames: [] };
  function post(name, blob) { return fetch('/__save?name=' + encodeURIComponent(name), { method: 'POST', body: blob }); }
  function blobOf(canvas) { return new Promise(function (res) { canvas.toBlob(res, 'image/png'); }); }
  for (var k = 0; k < o.indices.length; k++) {
    var i = Math.min(n - 1, o.indices[k]);
    v.currentTime = (i + 0.5) / o.fps;
    await new Promise(function (res) { v.onseeked = res; });
    await new Promise(function (res) { requestAnimationFrame(function () { requestAnimationFrame(res); }); });
    ctx.drawImage(v, 0, 0);
    var got = ctx.getImageData(0, 0, W, H).data;
    var scene = Ex.moment(o.scene, pace, i, n, o.fps, look, o.hold), hour = scene.hour;      // the frame as the video made it: its hour, and its stars' time and streaks
    sctx.drawImage(Ex.drawScene(scene, W, H, i + 1, null), 0, 0);
    var src = sctx.getImageData(0, 0, W, H).data;
    var sum = [0, 0, 0], abs = 0, max = 0, x, y, ch;
    for (y = 0; y < H; y += 2) for (x = 0; x < W; x += 2) { var p = (y * W + x) * 4; for (ch = 0; ch < 3; ch++) { var d = got[p + ch] - src[p + ch]; sum[ch] += d; abs += Math.abs(d); if (Math.abs(d) > max) max = Math.abs(d); } }
    var cnt = (H / 2) * (W / 2);
    /* banding: the mean of each row (green), against the exact value the model gives for that row */
    var U = Sky.frame(Sky.merge(scene, { look: Sky.merge(look, { grain: 0, dither: 0 }) }), W, H, 0), px = [0, 0, 0, 1], eg = 0, es = 0, rows = 0;
    for (y = 8; y < H - 8; y += 3) {
      var tg = 0, ts = 0, tt = 0, m = 0;
      for (x = 16; x < W - 16; x += 4) { var q = (y * W + x) * 4; tg += got[q + 1]; ts += src[q + 1]; Sky.shade(U, x + 0.5, y + 0.5, px); tt += px[1] * 255; m++; }
      eg += Math.pow((tg - tt) / m, 2); es += Math.pow((ts - tt) / m, 2); rows++;
    }
    out.frames.push({ index: i, hour: Math.round(hour * 1000) / 1000, meanAbs: Math.round(abs / cnt / 3 * 100) / 100, max: max, shift: sum.map(function (t) { return Math.round(t / cnt * 100) / 100; }),
      rowErrorVideo: Math.round(Math.sqrt(eg / rows) * 1000) / 1000, rowErrorSource: Math.round(Math.sqrt(es / rows) * 1000) / 1000 });
    if (o.save) {
      await post(o.base + '_frame' + String(i).padStart(4, '0') + '_decoded.png', await blobOf(c));
      /* the darkest quarter of the frame, contrast x10, decoded on the left and source on the right: banding shows as contour lines */
      var cw = Math.min(480, W / 2), chh = Math.min(480, H / 2), amp = document.createElement('canvas'); amp.width = cw * 2 + 8; amp.height = chh; var actx = amp.getContext('2d');
      [got, src].forEach(function (data, side) {
        var img = actx.createImageData(cw, chh), mean = [0, 0, 0], t = 0;
        for (y = 0; y < chh; y += 4) for (x = 0; x < cw; x += 4) { var a = (y * W + x) * 4; mean[0] += data[a]; mean[1] += data[a + 1]; mean[2] += data[a + 2]; t++; }
        for (y = 0; y < chh; y++) for (x = 0; x < cw; x++) { var a2 = (y * W + x) * 4, b = (y * cw + x) * 4; for (ch = 0; ch < 3; ch++) img.data[b + ch] = (data[a2 + ch] - mean[ch] / t) * 10 + 128; img.data[b + 3] = 255; }
        actx.putImageData(img, side * (cw + 8), 0);
      });
      await post(o.base + '_frame' + String(i).padStart(4, '0') + '_contrast-x10.png', await blobOf(amp));
    }
  }
  return out;
})`;

async function main() {
  const a = R.parse(process.argv.slice(2));
  if (!a.file || a.file === true) { console.log('usage: node tools/verify-video.cjs --file out/x.mp4 [options the video was made with]'); return; }
  const file = path.resolve(a.file), outDir = path.dirname(file), scene = R.sceneFrom(a), run = R.runOf(a, scene);
  const seconds = +(a.seconds || 20), fps = +(a.fps || 30), n = Math.round(seconds * fps);
  const indices = a.frames && a.frames !== true ? a.frames.split(',').map(Number) : [0, Math.floor(n * 0.25), Math.floor(n * 0.5), Math.floor(n * 0.75), n - 1];
  const o = { url: '/__out/' + path.basename(file), scene, seconds, fps, from: run.from === undefined ? null : run.from, to: run.to === undefined ? null : run.to,
    linger: a.linger === undefined ? 1 : +a.linger, grain: a.grain === undefined ? null : +a.grain, hold: !!a.hold, indices, save: !a.nosave, base: path.basename(file, path.extname(file)) };
  const r = await R.withPage('render.html#' + encodeURIComponent(JSON.stringify({ items: [] })), null, { outDir }, page => page.evaluate(PAGE + '(' + JSON.stringify(o) + ')'));
  console.log('  plays back as ' + r.width + ' x ' + r.height + ', ' + r.duration.toFixed(3) + ' s');
  r.frames.forEach(f => console.log('  frame ' + String(f.index).padStart(4) + '  ' + f.hour.toFixed(2) + ' h  colours off by ' + f.meanAbs + ' of 255 on average (largest ' + f.max + '), shift r/g/b ' + f.shift.join(' / ') +
    '   row error ' + f.rowErrorVideo + ' in the video against ' + f.rowErrorSource + ' in the source'));
}
main().catch(e => { console.error('verify-video: ' + (e && e.message ? e.message : e)); process.exitCode = 1; });
