/* TBA Sky exports: PNG stills and MP4 video, made in the browser from the same scene the screen shows.

   TBASkyExport.still({ scene, width, height })                         -> Promise<Blob>  (PNG)
   TBASkyExport.video({ scene, width, height, seconds, fps, ... })      -> Promise<{ blob, info }>  (MP4, H.264)

   Video needs WebCodecs (Chrome, Edge, Safari 16.4+, Firefox 130+). No server and no ffmpeg: the encoder is the
   browser's own, and the MP4 file is assembled below. */
(function (root, factory) {
  var node = typeof module === 'object' && module.exports;
  var api = node ? factory(require('./sky-core.js'), require('./sky-gl.js')) : factory(root.TBASky, root.TBASkyGL);
  if (node) module.exports = api; else root.TBASkyExport = api;
})(typeof self !== 'undefined' ? self : this, function (Sky, GL) {
  'use strict';

  /* The content kit's sizes, plus the phone the app is designed on. */
  var SIZES = [
    { id: 'phone', name: 'Phone', width: 1170, height: 2532 },
    { id: 'post', name: 'Post 4:5', width: 1080, height: 1350 },
    { id: 'square', name: 'Square 1:1', width: 1080, height: 1080 },
    { id: 'story', name: 'Story 9:16', width: 1080, height: 1920 },
    { id: 'wide', name: 'Wide 16:9', width: 1920, height: 1080 },
    { id: 'store65', name: 'App Store 6.5 inch', width: 1242, height: 2688 },
    { id: 'store69', name: 'App Store 6.9 inch', width: 1260, height: 2736 }
  ];

  /* ---------- drawing a scene at an exact size ---------- */
  var surface = null;
  function drawScene(scene, width, height, seed, background) {
    if (!surface || surface.cpu !== !!drawScene.cpu) {
      var gl = document.createElement('canvas');
      surface = { gl: gl, view: GL.create(gl, { preserve: true, cpu: drawScene.cpu }), flat: document.createElement('canvas'), cpu: !!drawScene.cpu };
    }
    var s = surface;
    if (s.gl.width !== width || s.gl.height !== height) { s.gl.width = width; s.gl.height = height; }
    s.view.draw(Sky.frame(scene, width, height, seed));
    if (!background) return s.gl;
    if (s.flat.width !== width || s.flat.height !== height) { s.flat.width = width; s.flat.height = height; }
    var ctx = s.flat.getContext('2d');
    ctx.globalCompositeOperation = 'copy'; ctx.fillStyle = background; ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'source-over'; ctx.drawImage(s.gl, 0, 0);
    return s.flat;
  }
  function rendererKind() { drawScene({ hour: 12 }, 4, 4, 0, null); return surface.view.kind; }
  function groundCss(scene) {
    var g = Sky.merge(Sky.VIEW, scene.view).ground;
    return 'rgb(' + Math.round(g[0] * 255) + ',' + Math.round(g[1] * 255) + ',' + Math.round(g[2] * 255) + ')';
  }
  function isDome(scene) { return !!(scene.view && scene.view.mode === 'dome'); }

  /* A PNG of one moment. A dome keeps its transparent surround unless `background` is given (a CSS colour). */
  function still(o) {
    var canvas = drawScene(o.scene, o.width, o.height, o.seed || 0, o.background || null);
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (b) { if (b) resolve(b); else reject(new Error('The browser could not make the PNG.')); }, 'image/png');
    });
  }

  /* ---------- MP4 container: H.264 samples in, one file out. One video track, no audio, no reordered frames. ---------- */
  function u32(n) { return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]; }
  function u16(n) { return [(n >>> 8) & 255, n & 255]; }
  function chars(s) { var a = [], i; for (i = 0; i < s.length; i++) a.push(s.charCodeAt(i)); return a; }
  function zeros(n) { var a = [], i; for (i = 0; i < n; i++) a.push(0); return a; }
  function box(type) {
    var size = 8, i;
    for (i = 1; i < arguments.length; i++) size += arguments[i].length;
    var out = new Uint8Array(size), o = 8;
    out.set(u32(size), 0); out.set(chars(type), 4);
    for (i = 1; i < arguments.length; i++) { out.set(arguments[i], o); o += arguments[i].length; }
    return out;
  }
  function table(values) { var out = new Uint8Array(values.length * 4), i; for (i = 0; i < values.length; i++) out.set(u32(values[i]), i * 4); return out; }
  var PRIMARIES = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 };
  var TRANSFER = { bt709: 1, smpte170m: 6, linear: 8, 'iec61966-2-1': 13, pq: 16, hlg: 18 };
  var MATRIX = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 };

  /* o: { width, height, fps, samples: [{ data: Uint8Array, key: boolean }], avcC: Uint8Array,
          color: { primaries, transfer, matrix, fullRange } (names as WebCodecs gives them) } */
  function mp4(o) {
    var n = o.samples.length, scale = 90000 % o.fps === 0 ? 90000 : o.fps * 1000, delta = scale / o.fps, duration = n * delta, i;
    var unity = [].concat(u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000));
    var sizes = [], keys = [], total = 0;
    for (i = 0; i < n; i++) { sizes.push(o.samples[i].data.length); total += o.samples[i].data.length; if (o.samples[i].key) keys.push(i + 1); }
    var c = o.color || {};
    var colr = box('colr', chars('nclx'), u16(PRIMARIES[c.primaries] || 1), u16(TRANSFER[c.transfer] || 1), u16(MATRIX[c.matrix] === undefined ? 1 : MATRIX[c.matrix]), [c.fullRange ? 0x80 : 0]);
    var avc1 = box('avc1', zeros(6), u16(1), zeros(16), u16(o.width), u16(o.height), u32(0x480000), u32(0x480000), zeros(4), u16(1),
      zeros(32), u16(0x18), u16(0xFFFF), box('avcC', o.avcC), colr, box('pasp', u32(1), u32(1)));
    function moov(offsets) {
      var stbl = box('stbl',
        box('stsd', zeros(4), u32(1), avc1),
        box('stts', zeros(4), u32(1), u32(n), u32(delta)),
        box('stss', zeros(4), u32(keys.length), table(keys)),
        box('stsc', zeros(4), u32(1), u32(1), u32(1), u32(1)),
        box('stsz', zeros(4), u32(0), u32(n), table(sizes)),
        box('stco', zeros(4), u32(n), table(offsets)));
      var minf = box('minf', box('vmhd', [0, 0, 0, 1], zeros(8)), box('dinf', box('dref', zeros(4), u32(1), box('url ', [0, 0, 0, 1]))), stbl);
      var mdia = box('mdia',
        box('mdhd', zeros(4), u32(0), u32(0), u32(scale), u32(duration), u16(0x55C4), u16(0)),
        box('hdlr', zeros(4), u32(0), chars('vide'), zeros(12), chars('TBA Sky'), [0]),
        minf);
      var trak = box('trak',
        box('tkhd', [0, 0, 0, 3], u32(0), u32(0), u32(1), u32(0), u32(duration), zeros(8), u16(0), u16(0), u16(0), u16(0), unity, u32(o.width * 65536), u32(o.height * 65536)),
        mdia);
      return box('moov',
        box('mvhd', zeros(4), u32(0), u32(0), u32(scale), u32(duration), u32(0x10000), u16(0x100), zeros(10), unity, zeros(24), u32(2)),
        trak);
    }
    var ftyp = box('ftyp', chars('isom'), u32(0x200), chars('isomiso2avc1mp41'));
    var first = ftyp.length + moov(new Array(n).fill(0)).length + 8, offsets = [], at = first;
    for (i = 0; i < n; i++) { offsets.push(at); at += sizes[i]; }
    if (at > 0xFFFFFFFF) throw new Error('The video is over 4 GB, which this writer does not handle. Make it shorter or smaller.');
    var parts = [ftyp, moov(offsets), new Uint8Array(u32(total + 8).concat(chars('mdat')))];
    for (i = 0; i < n; i++) parts.push(o.samples[i].data);
    return new Blob(parts, { type: 'video/mp4' });
  }

  /* The look a video is drawn with: the scene's own, with at least a little film grain. An 8-bit video cannot hold
     the fine noise that keeps a still free of bands, and its encoder flattens a dark smooth sky into steps.
     Grain of about 1% of full scale hides them. Pass grain 0 to switch this off. */
  var VIDEO_GRAIN = 0.01;
  function videoLook(scene, grain) {
    var look = Sky.merge(Sky.LOOK, typeof scene.look === 'string' ? Sky.LOOKS[scene.look] : scene.look);
    look.grain = grain === undefined || grain === null ? Math.max(look.grain, VIDEO_GRAIN) : grain;
    return look;
  }

  /* The scene of frame i of n in a run. Besides the hour it carries what the stars need: the time their shimmer runs
     on, and how much sky passes during the frame, so that a fast run draws them as short streaks instead of jumping
     dots. hold: the clock stands still and only the stars shimmer; such a run loops without a seam, as a whole day does. */
  function moment(scene, pace, i, n, fps, look, hold) {
    if (hold) return Sky.merge(scene, { look: look, time: i / fps, timeLoop: n / fps, trail: 0 });
    function at(k) { return pace.hourAt(pace.loops ? k / n : (n === 1 ? 0 : Math.min(Math.max(k / (n - 1), 0), 1))); }
    var passed = at(i + 0.5) - at(i - 0.5);
    if (passed < 0) passed += pace.to - pace.from;
    return Sky.merge(scene, { hour: at(i), look: look, time: i / fps, timeLoop: pace.loops ? n / fps : 0, trail: passed });
  }

  /* ---------- H.264 through WebCodecs ---------- */
  function levelFor(width, height, fps) {
    var mbs = Math.ceil(width / 16) * Math.ceil(height / 16), rate = mbs * fps;
    var levels = [[0x1F, 3600, 108000], [0x28, 8192, 245760], [0x2A, 8704, 522240], [0x32, 22080, 589824], [0x33, 36864, 983040], [0x34, 36864, 2073600]], i;
    for (i = 0; i < levels.length; i++) if (mbs <= levels[i][1] && rate <= levels[i][2]) return levels[i][0];
    return 0x34;
  }
  function hex2(n) { return (n < 16 ? '0' : '') + n.toString(16).toUpperCase(); }
  function canRecord() { return typeof VideoEncoder === 'function' && typeof VideoFrame === 'function'; }

  /* o: { scene, width, height, seconds, fps = 30, from, to, linger, hold, background, grain,
          quantizer (0..51, lower is finer and larger; default 16) or bitrate (bits a second, switches to a bitrate target),
          onProgress(done, total), signal: { cancelled } }
     The run goes from hour `from` to hour `to` (default: the whole day from scene.hour, a seamless loop).
     hold: true keeps the clock at scene.hour instead: a night whose stars shimmer, also a seamless loop.
     A sky is the hardest picture for a video encoder: smooth, dark, slowly changing. Two things keep it from breaking
     into bands: a fixed fine quantizer where the browser offers one, and film grain in the picture (see `grain`). */
  async function video(o) {
    if (!canRecord()) throw new Error('This browser cannot encode video (no WebCodecs). Use Chrome, Edge or Safari, or the PNG frames.');
    var width = o.width, height = o.height, fps = o.fps || 30, n = Math.max(1, Math.round(o.seconds * fps));
    if (width % 2 || height % 2) throw new Error('H.264 needs an even width and height.');
    var scene = Sky.merge(Sky.SCENE, o.scene), from = o.from === undefined ? scene.hour : o.from;
    var pace = Sky.pacing({ latitude: scene.latitude, dayOfYear: scene.dayOfYear, from: from, to: o.to, linger: o.linger === undefined ? 1 : o.linger });
    var level = levelFor(width, height, fps), bitrate = o.bitrate || Math.min(80e6, Math.round(width * height * fps * 0.35));
    var quantizer = o.bitrate ? null : (o.quantizer === undefined ? 16 : o.quantizer);
    var config = null, tries = ['64', '4D', '42'], modes = quantizer === null ? ['variable'] : ['quantizer', 'variable'], t, m;
    for (m = 0; m < modes.length && !config; m++) for (t = 0; t < tries.length && !config; t++) {
      var candidate = { codec: 'avc1.' + tries[t] + '00' + hex2(level), width: width, height: height, framerate: fps, avc: { format: 'avc' }, latencyMode: 'quality', bitrateMode: modes[m] };
      if (modes[m] !== 'quantizer') candidate.bitrate = bitrate;
      try { if ((await VideoEncoder.isConfigSupported(candidate)).supported) config = candidate; } catch (e) { /* try the next */ }
    }
    if (!config) throw new Error('This browser has no H.264 encoder for ' + width + ' x ' + height + '.');
    var fixed = config.bitrateMode === 'quantizer';
    var samples = [], description = null, color = null, failure = null, lastStamp = -1, reordered = false;
    var encoder = new VideoEncoder({
      output: function (chunk, meta) {
        var data = new Uint8Array(chunk.byteLength); chunk.copyTo(data);
        if (chunk.timestamp <= lastStamp) reordered = true;
        lastStamp = chunk.timestamp;
        samples.push({ data: data, key: chunk.type === 'key' });
        var dc = meta && meta.decoderConfig;
        if (dc && dc.description && !description) description = new Uint8Array(dc.description.buffer ? dc.description.buffer.slice(dc.description.byteOffset, dc.description.byteOffset + dc.description.byteLength) : dc.description.slice(0));
        if (dc && dc.colorSpace && !color) color = { primaries: dc.colorSpace.primaries, transfer: dc.colorSpace.transfer, matrix: dc.colorSpace.matrix, fullRange: dc.colorSpace.fullRange };
      },
      error: function (e) { failure = e; }
    });
    encoder.configure(config);
    var background = o.background || (isDome(scene) ? groundCss(scene) : null), look = videoLook(scene, o.grain), i;
    for (i = 0; i < n; i++) {
      if (failure) break;
      if (o.signal && o.signal.cancelled) { try { encoder.close(); } catch (e) { /* already closed */ } throw new Error('cancelled'); }
      var canvas = drawScene(moment(scene, pace, i, n, fps, look, o.hold), width, height, i + 1, background);
      var vf = new VideoFrame(canvas, { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps), alpha: 'discard' });
      encoder.encode(vf, fixed ? { keyFrame: i % fps === 0, avc: { quantizer: quantizer } } : { keyFrame: i % fps === 0 });
      vf.close();
      if (o.onProgress) o.onProgress(i + 1, n);
      while (encoder.encodeQueueSize > 3 && !failure) await new Promise(function (r) { setTimeout(r, 2); });
      if (i % 8 === 7) await new Promise(function (r) { setTimeout(r, 0); });        // let the page breathe
    }
    if (!failure) await encoder.flush();
    try { encoder.close(); } catch (e) { /* already closed */ }
    if (failure) throw new Error('The encoder stopped: ' + (failure.message || failure));
    if (reordered) throw new Error('The encoder reordered frames, which this writer does not handle.');
    if (!description) throw new Error('The encoder gave no stream description.');
    var blob = mp4({ width: width, height: height, fps: fps, samples: samples, avcC: description, color: color });
    return { blob: blob, info: { codec: config.codec, frames: n, fps: fps, seconds: n / fps, bytes: blob.size, megabitsPerSecond: Math.round(blob.size * 8 / (n / fps) / 1e5) / 10,
      rate: fixed ? 'quantizer ' + quantizer : 'target ' + Math.round(bitrate / 1e6) + ' Mbit/s', grain: look.grain, color: color, renderer: surface.view.kind, loops: pace.loops || !!o.hold } };
  }

  /* The frames of the same run as PNGs, for an editor that wants a lossless sequence. onFrame(blob, index, total) may return a promise. */
  async function frames(o) {
    var fps = o.fps || 30, n = Math.max(1, Math.round(o.seconds * fps)), scene = Sky.merge(Sky.SCENE, o.scene), i;
    var pace = Sky.pacing({ latitude: scene.latitude, dayOfYear: scene.dayOfYear, from: o.from === undefined ? scene.hour : o.from, to: o.to, linger: o.linger === undefined ? 1 : o.linger });
    var background = o.background || (isDome(scene) ? groundCss(scene) : null), look = videoLook(scene, o.grain);
    for (i = 0; i < n; i++) {
      if (o.signal && o.signal.cancelled) throw new Error('cancelled');
      await o.onFrame(await still({ scene: moment(scene, pace, i, n, fps, look, o.hold), width: o.width, height: o.height, seed: i + 1, background: background }), i, n);
    }
    return { frames: n, fps: fps, grain: look.grain };
  }

  return { SIZES: SIZES, VIDEO_GRAIN: VIDEO_GRAIN, still: still, video: video, frames: frames, moment: moment, videoLook: videoLook, mp4: mp4, canRecord: canRecord, rendererKind: rendererKind, drawScene: drawScene };
});
