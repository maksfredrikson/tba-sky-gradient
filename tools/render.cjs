#!/usr/bin/env node
'use strict';
/* Stills and video of the sky from the command line, for marketing material.
   The pictures are drawn by the same code as the demo, in headless Chrome with its graphics card on.

   node tools/render.cjs still  [options]     one PNG
   node tools/render.cjs kit    [options]     the moments of the day, at each of the content kit's sizes
   node tools/render.cjs video  [options]     an MP4 (H.264). The whole day loops without a seam.
   node tools/render.cjs frames [options]     the same run as numbered PNGs, for an editor that wants lossless frames
   node tools/render.cjs shot   [options]     a picture of the demo page itself
   node tools/render.cjs check                the graphics card against the reference, pixel by pixel
   node tools/render.cjs speed  [--size phone] [--night] [--lights 0.7]   what one frame costs on this machine's graphics card

   What to draw
     --scene '{"hour":18.3,...}'   settings from the demo's "Copy these settings" button. The options below override it.
     --hour 18.3                   solar time, 12 = the sun at its highest
     --lat 40  --day 80            place and season (day of the year; 80 = March equinox, 172 = June, 355 = December)
     --look tba | measured
     --facing W | E | S | N | NE | NW | sun | side | away
     --mode window | dome
     --lights 0.6                  the polar lights: 0 = none (the default), 1 = a bright display. Look towards the pole (--facing N).
     --activity 0.4  --lights-height 0.5  --fringe 0.5      their shape, where they stand, the red above the green
     --lights-at 0.5,0.4           or a place on the frame for them, across and down as shares of it: the display is turned to
                                   stand there, whichever way the frame looks, and its lower edge is put at that height
     --lights-shift 0              which stretch of the arcs is in view, in km along them
     --lights-pace 1               how fast they move: 1 = as in nature (slow), 30 = as in a time-lapse, 0 = still
     --stars 0.7                   how bright the stars are: 0.7 is the look's own, 0 = none
     --time 0  --loop 0            the moment on the clock that the stars shimmer and the lights move on, in seconds, and the
                                   length of the loop that moment belongs to (0 = no loop). A still has no chance in it: the
                                   same options draw the same picture again. --time 3 --loop 12 is the moment three seconds
                                   into the loop that video --hold --seconds 12 shows.
     --dither 0                    without the fine noise against banding: for frames that go into a GIF (see tools/gif.cjs)
     --top 60  --compass 20        the elevation at the top of the frame, and the bearing the frame looks along, in degrees
   How large
     --size post | square | story | wide | phone | store65 | store69 | 1080x1350     (kit: a comma list, default all)
   A flock of birds
     --birds 600                   how many, up to 2,000: 0 = none (the default). A few dozen read as birds, hundreds as one body
     --bird-size 1  --bird-activity 0.4  --bird-seed 1      how near they are, how lively, which flock
     --bird-chaos 0.5              how loose the flock is: 0 = one body that only bends and rolls, 1 = it draws out, thins and breaks in two the most
     --bird-at 0.3,0.25            where it keeps to: across and down, as shares of the frame. Without it the flock has the whole sky
     --bird-range 1                how far it roams from there: 1 = as far as the frame lets it, 0 = as near as a flock of its size can keep
     --time 12  --loop 0           the moment the flock is at, in seconds, and the length of the loop that moment belongs to
                                   (0 = no loop). The same options draw the same picture again: a still at --time 3
                                   --loop 12 is the frame three seconds into a 12-second --hold video with the same
                                   settings. A loop under 4 seconds is too short for a flock to close: it flies on as
                                   if there were none, and jumps where the video starts again.
                                   speed --birds 60 measures a frame with the flock in it, and the same frame without.
   Video and frames
     --seconds 20  --fps 30
     --run day | dawn | dusk       or  --from 16.5 --to 20
     --hold                        the clock stands still at --hour and only the stars shimmer: a night that loops without a seam
     --linger 1                    0 = the clock runs evenly, 1 = slow down for dawn and dusk
     --grain 0.01                  film grain. Video gets at least 0.01 unless you say otherwise: without it an encoder
                                   turns a dark smooth sky into bands. --grain 0 switches it off.
     --quantizer 16                0..51, lower is finer and larger (default 16). Or a target instead: --bitrate 16000000
   Where
     --out file-or-folder          default: out/
   Other
     --cpu                         draw without the graphics card: slow, but it is the reference picture
     --at 1440x900 --scale 2 --eval "js" --wait 800      for shot */
const http = require('http'), fs = require('fs'), path = require('path');
const { launch } = require('./chrome.cjs');
const Sky = require('../src/sky-core.js');
const ROOT = path.join(__dirname, '..'), DIST = path.join(ROOT, 'dist');
const SIZES = { phone: [1170, 2532], post: [1080, 1350], square: [1080, 1080], story: [1080, 1920], wide: [1920, 1080], store65: [1242, 2688], store69: [1260, 2736] };
const KIT = ['post', 'square', 'story', 'wide', 'store65', 'store69'];
/* options that set one number of the look: the polar lights, and how bright the stars are */
const LIGHTS = { lights: 'aurora', activity: 'auroraActivity', 'lights-height': 'auroraHeight', fringe: 'auroraFringe', 'lights-shift': 'auroraShift', 'lights-pace': 'auroraPace', stars: 'stars' };
const FACING = { W: [0, 270], E: [0, 90], S: [0, 180], N: [0, 0], NE: [0, 45], NW: [0, 315], sun: [0, null], side: [90, null], away: [180, null] };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.bin': 'application/octet-stream', '.png': 'image/png', '.mp4': 'video/mp4' };
/* options that set one number of the flock of birds in the look */
const BIRDS = { birds: 'birds', 'bird-size': 'birdSize', 'bird-activity': 'birdActivity', 'bird-chaos': 'birdChaos', 'bird-range': 'birdRange', 'bird-seed': 'birdSeed' };
/* a place on the frame: "0.3,0.25" -> [0.3, 0.25], across and down as shares of it */
function placeOf(text, option) {
  const p = String(text).split(',').map(Number);
  if (p.length !== 2 || !p.every(isFinite)) throw new Error('--' + option + ' takes two numbers, across and down, such as 0.3,0.25');
  return p;
}

function parse(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) { const k = argv[i].slice(2), next = argv[i + 1]; if (next === undefined || next.startsWith('--')) o[k] = true; else { o[k] = next; i++; } }
    else o._.push(argv[i]);
  }
  return o;
}
function sizeOf(name) {
  if (SIZES[name]) return { id: name, width: SIZES[name][0], height: SIZES[name][1] };
  const m = /^(\d+)x(\d+)$/.exec(name || '');
  if (!m) throw new Error('Unknown size "' + name + '". Use one of ' + Object.keys(SIZES).join(', ') + ' or a size such as 1080x1350.');
  return { id: name, width: +m[1], height: +m[2] };
}
function sceneFrom(a) {
  const scene = a.scene ? JSON.parse(a.scene) : {};
  if (a.hour !== undefined) scene.hour = +a.hour;
  if (a.lat !== undefined) scene.latitude = +a.lat;
  if (a.day !== undefined) scene.dayOfYear = +a.day;
  if (a.look !== undefined) { if (!Sky.LOOKS[a.look]) throw new Error('Unknown look "' + a.look + '". Use tba or measured.'); scene.look = Sky.LOOKS[a.look]; }
  if (scene.look === undefined) scene.look = Sky.LOOKS.tba;
  Object.keys(BIRDS).forEach(k => { if (a[k] !== undefined) scene.look = Sky.merge(typeof scene.look === 'string' ? Sky.LOOKS[scene.look] : scene.look, { [BIRDS[k]]: +a[k] }); });
  if (a['bird-at'] !== undefined) scene.look = Sky.merge(typeof scene.look === 'string' ? Sky.LOOKS[scene.look] : scene.look, { birdAt: placeOf(a['bird-at'], 'bird-at') });
  if (a.time !== undefined) scene.time = +a.time;             // the moment the flock is at, in seconds ...
  if (a.loop !== undefined) scene.timeLoop = +a.loop;         // ... and the length of the loop that moment belongs to
  scene.view = Object.assign({ compass: 270 }, scene.view);
  if (a.facing !== undefined) { if (!FACING[a.facing]) throw new Error('Unknown facing "' + a.facing + '".'); scene.view.heading = FACING[a.facing][0]; scene.view.compass = FACING[a.facing][1]; }
  if (a.mode !== undefined) scene.view.mode = a.mode;
  if (a.top !== undefined) scene.view.top = +a.top;
  if (a.compass !== undefined) { scene.view.heading = 0; scene.view.compass = +a.compass; }
  Object.keys(LIGHTS).forEach(k => { if (a[k] !== undefined) scene.look = Sky.merge(typeof scene.look === 'string' ? Sky.LOOKS[scene.look] : scene.look, { [LIGHTS[k]]: +a[k] }); });
  if (a['lights-at'] !== undefined) scene.look = Sky.merge(typeof scene.look === 'string' ? Sky.LOOKS[scene.look] : scene.look, { auroraAt: placeOf(a['lights-at'], 'lights-at') });
  if (a.dither !== undefined) scene.look = Sky.merge(typeof scene.look === 'string' ? Sky.LOOKS[scene.look] : scene.look, { dither: +a.dither });
  if (a.time !== undefined) scene.time = +a.time;
  if (a.loop !== undefined) scene.timeLoop = +a.loop;
  if (scene.hour === undefined) scene.hour = 18.25;
  return Sky.merge(Sky.SCENE, scene);
}
function two(n) { return (n < 10 ? '0' : '') + n; }
function clock(hour) { const m = Math.round(hour * 60) % 1440; return two(Math.floor(m / 60)) + two(m % 60); }

/* the hour at which the sun passes an elevation, on the way up or on the way down */
function hourAtElevation(scene, elevation, rising) {
  const el = h => Sky.sunPosition({ hour: h, latitude: scene.latitude, dayOfYear: scene.dayOfYear }).elevation;
  for (let i = 0; i < 720; i++) {
    const h0 = (rising ? 0 : 12) + i / 60, h1 = h0 + 1 / 60, a = el(h0) - elevation, b = el(h1) - elevation;
    if ((rising && a < 0 && b >= 0) || (!rising && a >= 0 && b < 0)) return h0 + (a / (a - b)) / 60;
  }
  return null;
}
const MOMENTS = [['night', null, 0], ['dawn-blue-hour', -7, true], ['dawn-civil', -3, true], ['sunrise', 0.5, true], ['morning-golden', 5, true], ['morning', 20, true],
  ['noon', null, 12], ['afternoon', 20, false], ['evening-golden', 5, false], ['sunset', 0.5, false], ['dusk-civil', -3, false], ['dusk-blue-hour', -7, false], ['dusk-nautical', -11, false]];

/* ---------- a local page server that also takes the finished files back ---------- */
function serve(outDir, hooks) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://local');
    if (req.method === 'POST') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks), name = path.basename(url.searchParams.get('name') || '');
        try {
          if (url.pathname === '/__save' && name) { fs.writeFileSync(path.join(outDir, name), body); hooks.saved(name, body.length); }
          else if (url.pathname === '/__log') hooks.log(body.toString());
          else if (url.pathname === '/__done') hooks.done(JSON.parse(body.toString()));
          else if (url.pathname === '/__error') hooks.error(body.toString());
        } catch (e) { hooks.error(String(e)); }
        res.writeHead(204); res.end();
      });
      return;
    }
    /* /__out/name reads a finished file back (used to check a video after it is made) */
    const back = url.pathname.startsWith('/__out/'), base = back ? outDir : DIST;
    const file = path.join(base, path.normalize(back ? '/' + path.basename(url.pathname) : url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(base) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
    if (back && req.headers.range) {                       // a video element asks for parts of the file
      const size = fs.statSync(file).size, m = /bytes=(\d*)-(\d*)/.exec(req.headers.range), start = m && m[1] ? +m[1] : 0, end = m && m[2] ? Math.min(+m[2], size - 1) : size - 1;
      res.writeHead(206, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Content-Range': 'bytes ' + start + '-' + end + '/' + size, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
async function withPage(file, size, opts, work) {
  if (!fs.existsSync(path.join(DIST, 'tba-sky.js'))) throw new Error('dist/ is empty. Run: node tools/build.cjs');
  let finish, fail;
  const finished = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
  const hooks = { saved: (name, bytes) => console.log('  ' + path.join(path.relative(process.cwd(), opts.outDir), name) + '  ' + (bytes > 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : (bytes / 1024).toFixed(0) + ' KB')),
    log: text => console.log('  ' + text), done: finish, error: text => fail(new Error(text)) };
  fs.mkdirSync(opts.outDir, { recursive: true });
  const server = await serve(opts.outDir, hooks), chrome = await launch({ noGpu: !!opts.noGpu });
  try {
    const page = await chrome.page('http://127.0.0.1:' + server.address().port + '/' + file, size);
    const result = await work(page, finished);
    if (page.log.length) console.log('  page messages:\n    ' + page.log.join('\n    '));
    return result;
  } finally { await chrome.close(); server.close(); }
}
async function runJob(items, outDir, a) {
  const job = { items, cpu: !!a.cpu };
  const info = await withPage('render.html#' + encodeURIComponent(JSON.stringify(job)), null, { outDir }, (page, finished) => finished);
  console.log('  drawn ' + (info.renderer === 'webgl' ? 'on the graphics card' : 'on the CPU') + (info.video ? '; video: ' + JSON.stringify(info.video) : ''));
  return info;
}
function outParts(a, fallbackName) {
  const out = path.resolve(a.out && a.out !== true ? a.out : path.join(ROOT, 'out'));
  if (path.extname(out)) return { dir: path.dirname(out), name: path.basename(out) };
  return { dir: out, name: fallbackName };
}
function runOf(a, scene) {
  if (a.from !== undefined || a.to !== undefined) return { from: a.from === undefined ? undefined : +a.from, to: a.to === undefined ? undefined : +a.to, label: 'part' };
  const ev = Sky.dayEvents(scene.latitude, scene.dayOfYear);
  if (a.run === 'dawn' && ev.sun.up !== null) return { from: ev.sun.up - 1.9, to: ev.sun.up + 1.4, label: 'dawn' };
  if (a.run === 'dusk' && ev.sun.down !== null) return { from: ev.sun.down - 1.4, to: ev.sun.down + 1.9, label: 'dusk' };
  return { from: scene.hour, to: scene.hour + 24, label: 'day' };
}

/* What a frame with a flock in it costs: a day's run, mid-morning to mid-afternoon, drawn with the birds and then
   without them. Each frame is a thirtieth of a second after the last, so the flock takes one step a frame. */
const BIRD_SPEED = `(function (o) {
  var Sky = TBASky, GL = TBASkyGL, out = [];
  o.sizes.forEach(function (sz) {
    var c = document.createElement('canvas'); c.width = sz[0]; c.height = sz[1];
    var view = GL.create(c, { preserve: true });
    if (view.kind !== 'webgl') { out.push({ size: sz, error: 'no WebGL: ' + GL.lastError }); return; }
    var gl = view.gl, px = new Uint8Array(4), n = o.frames, i, row = { size: sz };
    [['flock', Sky.merge(Sky.LOOKS.tba, o.look)], ['bare', Sky.LOOKS.tba]].forEach(function (run) {
      function scene(i) { return { hour: 9 + 6 * i / n, time: i / 30, look: run[1], view: { compass: 180 } }; }
      function one(i) { var U = Sky.frame(scene(i), sz[0], sz[1], i); view.draw(U); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return U; }
      for (i = 0; i < 20; i++) one(i);
      var shown = 0, t0 = performance.now(); for (i = 0; i < n; i++) { var U = one(i); shown += U.birds ? U.birds.count : 0; } var t1 = performance.now();
      for (i = 0; i < n; i++) Sky.frame(scene(i), sz[0], sz[1], i); var t2 = performance.now();
      row[run[0]] = { ms: (t1 - t0) / n, prepareMs: (t2 - t1) / n, birds: shown / n };
    });
    out.push(row);
  });
  var probe = document.createElement('canvas').getContext('webgl'), dbg = probe && probe.getExtension('WEBGL_debug_renderer_info');
  return { results: out, gpu: dbg ? probe.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown' };
})`;

const CHECK = `(function () {
  var Sky = TBASky, GL = TBASkyGL, out = [];
  function L(o) { return Sky.merge(Sky.LOOKS.tba, o); }
  var scenes = [{ hour: 12 }, { hour: 6.05 }, { hour: 18.3, view: { compass: 270 } }, { hour: 18.3, view: { heading: 0 } }, { hour: 19.1, view: { heading: 180 } }, { hour: 0.5 },
    { hour: 17.7, view: { heading: 0, horizon: 0.8, top: 60 } }, { hour: 18.2, view: { mode: 'dome' } }, { hour: 9, view: { mode: 'dome' } }, { hour: 5.6, look: 'measured', view: { heading: 90 } },
    /* the birds, larger than they are meant to be so that the small test picture shows their strokes: a morning flock, a moment
       of a short loop at dusk, the disc, a horizon inside the frame, many at their own small size, a glide in the measured look */
    { hour: 8, time: 12.3, look: Sky.merge(Sky.LOOKS.tba, { birds: 60, birdSize: 3 }), view: { compass: 90 } },
    { hour: 18.4, time: 5.1, timeLoop: 8, look: Sky.merge(Sky.LOOKS.tba, { birds: 40, birdSize: 4, birdActivity: 1 }), view: { compass: 270 } },
    { hour: 10, time: 30, look: Sky.merge(Sky.LOOKS.tba, { birds: 80, birdSize: 3 }), view: { mode: 'dome' } },
    { hour: 17, time: 71.7, look: Sky.merge(Sky.LOOKS.tba, { birds: 50, birdSize: 3.5, birdSeed: 7 }), view: { heading: 0, horizon: 0.8, top: 60 } },
    { hour: 12, time: 3, look: Sky.merge(Sky.LOOKS.tba, { birds: 200 }), view: { compass: 180 } },
    { hour: 6.6, time: 200, look: Sky.merge(Sky.LOOKS.measured, { birds: 30, birdSize: 4, birdActivity: 0 }), view: { compass: 90 } },
    /* a large flock as it is meant to be seen, in the closing stretch of a loop */
    { hour: 18.3, time: 27, timeLoop: 30, look: Sky.merge(Sky.LOOKS.tba, { birds: 1200, birdActivity: 0.8 }), view: { compass: 270 } },
    /* the loosest flock, broken in two, and one that is not loose at all */
    { hour: 18.3, time: 8, timeLoop: 30, look: Sky.merge(Sky.LOOKS.tba, { birds: 800, birdActivity: 0.6, birdChaos: 1 }), view: { compass: 270 } },
    { hour: 9.5, time: 40, look: Sky.merge(Sky.LOOKS.tba, { birds: 300, birdSize: 2, birdChaos: 0 }), view: { compass: 90 } },
    /* the stars: a full night, streaks, shimmer at some moment, the disc, a horizon inside the frame, the first stars of dusk */
    { hour: 23, time: 3.7, view: { compass: 0 } }, { hour: 2, trail: 0.05, view: { compass: 90 } }, { hour: 22, view: { mode: 'dome' } },
    { hour: 21, time: 11.2, trail: 0.01, view: { compass: 180, horizon: 0.8, top: 60 } }, { hour: 19.1, time: 0.4, view: { compass: 270 } },
    /* the polar lights: a polar night looking north, a quiet low arc, an active one looking north-east, the disc, a moment of a loop
       with the horizon inside the frame, the southern sky, twilight taking them away, the measured look, and a moment of a loop at a
       time-lapse pace, seen up to the zenith */
    { hour: 22, latitude: 69, dayOfYear: 355, time: 5, look: L({ aurora: 0.6 }), view: { compass: 0, top: 60 } },
    { hour: 22, latitude: 69, dayOfYear: 355, look: L({ aurora: 0.5, auroraActivity: 0, auroraHeight: 0.15 }), view: { compass: 0 } },
    { hour: 22, latitude: 69, dayOfYear: 355, time: 40, look: L({ aurora: 1, auroraActivity: 1, auroraHeight: 0.7 }), view: { compass: 40, top: 75 } },
    { hour: 22, latitude: 69, dayOfYear: 355, time: 2, look: L({ aurora: 0.8, auroraActivity: 0.6, auroraHeight: 0.8 }), view: { mode: 'dome' } },
    { hour: 20, latitude: 69, dayOfYear: 355, time: 7.3, timeLoop: 12, look: L({ aurora: 0.7, auroraHeight: 0.35 }), view: { compass: 330, horizon: 0.8, top: 60 } },
    { hour: 1, latitude: -45, dayOfYear: 172, time: 1, look: L({ aurora: 0.7, auroraFringe: 1 }), view: { compass: 180 } },
    { hour: 15.2, latitude: 69, dayOfYear: 355, look: L({ aurora: 1 }), view: { compass: 0 } },
    { hour: 23, latitude: 64, dayOfYear: 60, time: 3, look: Sky.merge(Sky.LOOKS.measured, { aurora: 0.8, auroraActivity: 0.8 }), view: { compass: 20, top: 80 } },
    { hour: 22, latitude: 69, dayOfYear: 355, time: 3.3, timeLoop: 8, look: L({ aurora: 0.7, auroraActivity: 0.5, auroraHeight: 0.98, auroraPace: 40 }), view: { compass: 10, top: 85 } },
    /* the lights and the birds in one picture: deep twilight, the only time both are seen. The birds are drawn over the lights */
    { hour: 14.6, latitude: 69, dayOfYear: 355, time: 6, look: L({ aurora: 0.9, auroraHeight: 0.4, birds: 300, birdSize: 2.5 }), view: { compass: 0, top: 60 } },
    /* a place on the frame: the lights turned to stand in a frame that looks west, and in the disc; a flock kept to a corner, and one in the disc */
    { hour: 22, latitude: 69, dayOfYear: 355, time: 4, look: L({ aurora: 0.7, auroraAt: [0.3, 0.6] }), view: { compass: 270 } },
    { hour: 23, latitude: 40, dayOfYear: 80, time: 2, look: L({ aurora: 0.8, auroraActivity: 0.6, auroraAt: [0.7, 0.3] }), view: { mode: 'dome' } },
    { hour: 17.5, time: 9, look: L({ birds: 300, birdSize: 2, birdAt: [0.25, 0.3], birdRange: 0 }), view: { compass: 270 } },
    { hour: 10, time: 30, look: L({ birds: 150, birdSize: 2.5, birdAt: [0.7, 0.35], birdRange: 0.3 }), view: { mode: 'dome' } }];
  scenes.forEach(function (scene) {
    var W = 180, H = 320, c = document.createElement('canvas'); c.width = W; c.height = H;
    var view = GL.create(c, { preserve: true });
    var look = Sky.merge(typeof scene.look === 'string' ? Sky.LOOKS[scene.look] : (scene.look || Sky.LOOKS.tba), { dither: 0, grain: 0 });
    /* the stars of a full-size frame, so that the small test picture is crowded with them */
    var U = Sky.frame(Sky.merge(scene, { look: look, pixelScale: W / 1170 }), W, H, 0);
    view.draw(U);
    if (view.kind !== 'webgl') { out.push({ scene: scene, error: 'no WebGL: ' + GL.lastError }); return; }
    if (U.aurora && !view.lights) { out.push({ scene: scene, error: 'the polar lights were not drawn: ' + GL.lastError }); return; }
    var gl = view.gl, px = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    var ref = Sky.render(U, null), max = 0, sum = 0, over2 = 0, x, y, ch;
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
      var o = (y * W + x) * 4, g = ((H - 1 - y) * W + x) * 4, a = ref[o + 3] / 255;
      for (ch = 0; ch < 3; ch++) { var d = Math.abs(px[g + ch] - ref[o + ch] * a); if (d > max) max = d; if (d > 2) over2++; sum += d; }
      var da = Math.abs(px[g + 3] - ref[o + 3]); if (da > max) max = da;
    }
    /* how much of the picture the lights change, so that an empty frame cannot pass for agreement */
    var lit = 0, most = 0, la = [0, 0, 0, 0];
    if (U.aurora) for (y = 0; y < H; y++) for (x = 0; x < W; x++) { Sky.auroraPixel(U.aurora, x + 0.5, y + 0.5, la); if (la[3] > 0.004) lit++; if (la[3] > most) most = la[3]; }
    out.push({ scene: scene, max: Math.round(max * 100) / 100, mean: Math.round(sum / (W * H * 3) * 1000) / 1000, over2: over2, dots: U.stars ? U.stars.count : 0,
      lights: U.aurora ? Math.round(100 * lit / (W * H)) + ' % of the picture, up to ' + Math.round(most * 255) + ' of 255' : (scene.look && scene.look.aurora ? 'asked for, none to show' : '') });
    var done = gl.getExtension('WEBGL_lose_context'); if (done) done.loseContext();     // a browser keeps only so many contexts alive
    /* how many pixels the birds change, so that a frame without them cannot pass for agreement */
    if (scene.look && scene.look.birds) {
      var flock = U.birds, marked = 0; U.birds = null; var bare = Sky.render(U, null); U.birds = flock;
      for (o = 0; o < W * H * 4; o += 4) if (bare[o] !== ref[o] || bare[o + 1] !== ref[o + 1] || bare[o + 2] !== ref[o + 2]) marked++;
      out[out.length - 1].birds = (flock ? flock.count : 0) + ' birds in ' + marked + ' pixels'; out[out.length - 1].marked = marked;
    }
  });
  var probe = document.createElement('canvas').getContext('webgl'), dbg = probe && probe.getExtension('WEBGL_debug_renderer_info');
  return { results: out, gpu: dbg ? probe.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown', uniformVectors: probe ? probe.getParameter(probe.MAX_FRAGMENT_UNIFORM_VECTORS) : 0 };
})()`;

/* What a frame costs: draws a run of different moments and reads one pixel back after each, which makes the
   graphics card finish the frame before the clock is read. */
const SPEED = `(function (o) {
  var Sky = TBASky, GL = TBASkyGL, out = [];
  o.sizes.forEach(function (sz) {
    var c = document.createElement('canvas'); c.width = sz[0]; c.height = sz[1];
    var view = GL.create(c, { preserve: true });
    if (view.kind !== 'webgl') { out.push({ size: sz, error: 'no WebGL: ' + GL.lastError }); return; }
    var gl = view.gl, px = new Uint8Array(4), n = o.frames, i;
    var lit = Sky.merge(Sky.LOOKS.tba, { aurora: o.lights, auroraActivity: 0.7, auroraHeight: 0.6 });
    function scene(i) {
      if (o.lights) return { hour: 20 + 4 * i / n, latitude: 69, dayOfYear: 355, time: i / 30, look: o.without ? 'tba' : lit, view: { compass: 0 } };      // a polar night, looking north
      return o.night ? { hour: 22 + 4 * i / n, time: i / 60, look: 'tba', view: { compass: 270 } } : { hour: 16.5 + 3.5 * i / n, look: 'tba', view: { compass: 270 } };
    }
    function one(i) { view.draw(Sky.frame(scene(i), sz[0], sz[1], i)); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
    for (i = 0; i < 20; i++) one(i);
    var t0 = performance.now(); for (i = 0; i < n; i++) one(i); var t1 = performance.now();
    for (i = 0; i < n; i++) Sky.frame(scene(i), sz[0], sz[1], i); var t2 = performance.now();
    out.push({ size: sz, ms: (t1 - t0) / n, prepareMs: (t2 - t1) / n });
  });
  var probe = document.createElement('canvas').getContext('webgl'), dbg = probe && probe.getExtension('WEBGL_debug_renderer_info');
  return { results: out, gpu: dbg ? probe.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown' };
})`;

/* a look in a scene, as its name plus what the scene changes in it */
function lookBrief(look) {
  const name = ['tba', 'measured'].find(n => Object.keys(Sky.LOOKS[n]).every(k => look[k] === Sky.LOOKS[n][k]) && (n === 'tba' || Object.keys(Sky.LOOKS.tba).every(k => look[k] === undefined)));
  const base = name ? Sky.LOOKS[name] : {}, rest = Object.keys(look).filter(k => base[k] === undefined).map(k => k + ' ' + look[k]);
  return (name || 'custom') + (rest.length ? ' + ' + rest.join(', ') : '');
}

async function main() {
  const a = parse(process.argv.slice(2)), cmd = a._[0];
  if (!cmd || a.help) { console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].split('\n').slice(2).join('\n')); return; }
  if (cmd === 'check') {
    const r = await withPage('render.html#' + encodeURIComponent(JSON.stringify({ items: [] })), null, { outDir: path.join(ROOT, 'out') }, page => page.evaluate(CHECK));
    console.log('  graphics card: ' + r.gpu + ' (fragment uniform vectors: ' + r.uniformVectors + ', the shader needs 172)');
    let worst = 0;
    r.results.forEach(x => { console.log('  ' + JSON.stringify(x.scene, (k, v) => k === 'look' && v && typeof v === 'object' ? lookBrief(v) : v) + '  ' + (x.error || 'largest difference ' + x.max + ' of 255, mean ' + x.mean + ', pixels off by more than 2: ' + x.over2 + (x.dots ? ' (' + x.dots + ' star dots)' : '') + (x.lights ? '; polar lights: ' + x.lights : ''))); worst = Math.max(worst, x.error ? 999 : x.max); });
    console.log(worst <= 2 ? '  The graphics card draws the reference picture.' : '  DIFFERENT from the reference: look into it.');
    const flocks = r.results.filter(x => x.birds !== undefined), bare = flocks.filter(x => !x.marked);
    if (flocks.length) console.log('  The birds in those pictures: ' + flocks.map(x => x.birds).join('; ') + (bare.length ? '. A SCENE THAT ASKS FOR BIRDS SHOWS NONE: look into it.' : '.'));
    if (bare.length) worst = 999;
    process.exitCode = worst <= 2 ? 0 : 1;
    return;
  }
  if (cmd === 'speed' && a.birds !== undefined) {       // speed --birds 60: the cost of a frame with a flock in it, and of the same frame without
    const size = sizeOf(a.size || 'phone'), look = {};
    Object.keys(BIRDS).forEach(k => { if (a[k] !== undefined) look[BIRDS[k]] = a[k] === true ? 60 : +a[k]; });
    const r = await withPage('render.html#' + encodeURIComponent(JSON.stringify({ items: [] })), null, { outDir: path.join(ROOT, 'out') },
      page => page.evaluate(BIRD_SPEED + '(' + JSON.stringify({ sizes: [[size.width, size.height], [Math.round(size.width / 2), Math.round(size.height / 2)], [Math.round(size.width / 3), Math.round(size.height / 3)]], frames: +(a.frames || 300), look }) + ')'));
    console.log('  graphics card: ' + r.gpu + '; a day with ' + look.birds + ' birds in it, 09:00 to 15:00, one step of the flock a frame');
    r.results.forEach(x => console.log('  ' + x.size[0] + ' x ' + x.size[1] + ': ' + (x.error || x.flock.ms.toFixed(2) + ' ms a frame with the birds (' + Math.round(x.flock.birds) + ' in the picture), of that ' + x.flock.prepareMs.toFixed(3) +
      ' ms the arithmetic before drawing. Without them: ' + x.bare.ms.toFixed(2) + ' ms, of that ' + x.bare.prepareMs.toFixed(3) + ' ms')));
    console.log('  This is this machine. A phone is several times slower: measure there before animating at full size.');
    return;
  }
  if (cmd === 'speed') {
    const size = sizeOf(a.size || 'phone'), half = [Math.round(size.width / 2), Math.round(size.height / 2)], third = [Math.round(size.width / 3), Math.round(size.height / 3)];
    const lights = a.lights === undefined ? 0 : a.lights === true ? 0.7 : +a.lights, job = { sizes: [[size.width, size.height], half, third], frames: +(a.frames || 300), night: !!a.night, lights };
    const run = extra => withPage('render.html#' + encodeURIComponent(JSON.stringify({ items: [] })), null, { outDir: path.join(ROOT, 'out') }, page => page.evaluate(SPEED + '(' + JSON.stringify(Object.assign({}, job, extra)) + ')'));
    const r = await run({}), bare = lights ? await run({ without: true }) : null;
    console.log('  graphics card: ' + r.gpu + (lights ? '; a polar night looking north, the polar lights at strength ' + lights : a.night ? '; a night with its stars, 22:00 to 02:00' : '; late afternoon into dusk, 16:30 to 20:00'));
    r.results.forEach((x, i) => console.log('  ' + x.size[0] + ' x ' + x.size[1] + ': ' + (x.error || x.ms.toFixed(2) + ' ms a frame (' + Math.round(1000 / x.ms) + ' frames a second if it did nothing else); of that ' + x.prepareMs.toFixed(3) + ' ms is the arithmetic before drawing' +
      (bare && !bare.results[i].error ? '. The same night without the lights: ' + bare.results[i].ms.toFixed(2) + ' ms' : ''))));
    console.log('  This is this machine. A phone is several times slower: measure there before animating at full size.');
    return;
  }
  if (cmd === 'shot') {
    const at = /^(\d+)x(\d+)$/.exec(a.at || '1440x900'), out = outParts(a, 'demo_' + (a.at || '1440x900') + '.png');
    await withPage('index.html', { width: +at[1], height: +at[2], scale: +(a.scale || 1), mobile: !!a.mobile }, { outDir: out.dir, noGpu: !!a.cpu }, async page => {
      if (a.eval && a.eval !== true) console.log('  eval -> ' + JSON.stringify(await page.evaluate(a.eval)));
      await new Promise(r => setTimeout(r, +(a.wait || 800)));
      if (a.after && a.after !== true) console.log('  after -> ' + JSON.stringify(await page.evaluate(a.after)));
      await page.screenshot(path.join(out.dir, out.name));
      console.log('  ' + path.relative(process.cwd(), path.join(out.dir, out.name)));
    });
    return;
  }
  const scene = sceneFrom(a);
  if (cmd === 'still') {
    const size = sizeOf(a.size || 'post'), out = outParts(a, 'tba-sky_' + size.width + 'x' + size.height + '_' + clock(scene.hour) + '.png');
    await runJob([{ kind: 'still', scene, width: size.width, height: size.height, name: out.name, background: a.background && a.background !== true ? a.background : null }], out.dir, a);
  } else if (cmd === 'kit') {
    const sizes = (a.size && a.size !== true ? a.size.split(',') : KIT).map(sizeOf), out = outParts(a, ''), items = [];
    MOMENTS.forEach((m, i) => {
      const hour = m[1] === null ? m[2] : hourAtElevation(scene, m[1], m[2]);
      if (hour === null) { console.log('  skipped ' + m[0] + ': the sun does not reach ' + m[1] + ' degrees on this day'); return; }
      sizes.forEach(size => items.push({ kind: 'still', scene: Sky.merge(scene, { hour }), width: size.width, height: size.height,
        name: 'tba-sky_' + two(i + 1) + '_' + m[0] + '_' + clock(hour) + '_' + size.width + 'x' + size.height + '.png' }));
    });
    await runJob(items, path.join(out.dir, a.out && a.out !== true ? '' : 'kit'), a);
  } else if (cmd === 'video' || cmd === 'frames') {
    const size = sizeOf(a.size || 'story'), run = a.hold ? { label: 'hold-' + clock(scene.hour) } : runOf(a, scene), seconds = +(a.seconds || 20), fps = +(a.fps || 30);
    const base = 'tba-sky_' + size.width + 'x' + size.height + '_' + run.label + '_' + seconds + 's';
    const item = { scene, width: size.width, height: size.height, seconds, fps, from: run.from, to: run.to, linger: a.linger === undefined ? 1 : +a.linger };
    if (a.hold) item.hold = true;
    if (a.grain !== undefined) item.grain = +a.grain;
    if (a.bitrate !== undefined) item.bitrate = +a.bitrate;
    if (a.quantizer !== undefined) item.quantizer = +a.quantizer;
    if (a.grain === undefined) delete item.grain;
    if (cmd === 'video') { const out = outParts(a, base + '.mp4'); await runJob([Object.assign(item, { kind: 'video', name: out.name })], out.dir, a); }
    else { const out = outParts(a, ''); await runJob([Object.assign(item, { kind: 'frames', name: base + '_%.png' })], path.join(out.dir, a.out && a.out !== true ? '' : base), a); }
  } else throw new Error('Unknown command "' + cmd + '". Run with --help.');
}
if (require.main === module) main().catch(e => { console.error('render: ' + (e && e.message ? e.message : e)); process.exitCode = 1; });
module.exports = { withPage, sceneFrom, sizeOf, runOf, parse, ROOT };
