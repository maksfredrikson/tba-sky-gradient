/* TBA Sky on the GPU. One fragment shader, the same arithmetic as TBASky.shade() in sky-core.js.

   TBASkyGL.SHADER is the shader body. tools/build.cjs wraps the same text for Flutter (flutter/shaders/sky.frag),
   so the web and the app draw from one source.

   var view = TBASkyGL.create(canvas);          // WebGL if it is there, otherwise the CPU (slower, same picture)
   view.draw(TBASky.frame(scene, canvas.width, canvas.height, seed));

   The stars are a second, small pass over the sky: one soft dot each, from TBASky.stars() (the frame carries them).

   var sky = TBASkyGL.background(canvas, { scene: {...} });    // a live background for a page: see below */
(function (root, factory) {
  var node = typeof module === 'object' && module.exports;
  var api = factory(node ? require('./sky-core.js') : root.TBASky);
  if (node) module.exports = api; else root.TBASkyGL = api;
})(typeof self !== 'undefined' ? self : this, function (Sky) {
  'use strict';

  /* Every uniform is a vec4, in this order. TBASkyGL.pack() writes them out flat in the same order,
     which is the order Flutter's FragmentShader.setFloat() counts in. */
  var UNIFORMS = [['u_res', 1], ['u_view', 1], ['u_view2', 1], ['u_sun', 1], ['u_look', 1], ['u_ground', 1], ['u_mieK', 1],
    ['u_tone', 1], ['u_dim', 1], ['u_grade0', 1], ['u_grade1', 1], ['u_grade2', 1], ['u_sky', 144], ['u_mie', 16]];

  var SHADER = [
    'uniform vec4 u_res;      // width, height in pixels',
    'uniform vec4 u_view;     // window: heading (rad), span (rad), top elevation (deg), horizon (share of height)',
    '                         // dome:   centre x, centre y, radius (pixels), rim (share of radius)',
    'uniform vec4 u_view2;    // 0 window or 1 dome, curve, softness of the fade beyond the horizon',
    'uniform vec4 u_sun;      // sin and cos of the sun elevation; dome: unit vector towards the sun on the disc',
    'uniform vec4 u_look;     // -, grain, dither, seed',
    'uniform vec4 u_ground;   // colour beyond the horizon (linear), how much of it',
    'uniform vec4 u_mieK;     // glow: phase constant, g, where the table caps the phase function, strength',
    'uniform vec4 u_tone;     // key, contrast - 1, cd/m2 per unit, strength of the dim-light shift',
    'uniform vec4 u_dim;      // colour of dim light at luminance 1',
    'uniform vec4 u_grade0;   // grade matrix, row by row',
    'uniform vec4 u_grade1;',
    'uniform vec4 u_grade2;',
    'uniform vec4 u_sky[144]; // log colour, [column around the horizon * 16 + height]',
    'uniform vec4 u_mie[16];  // log colour of the glow column',
    '',
    'float tbaKernel(float d) {            // Catmull-Rom weight',
    '  d = abs(d);',
    '  if (d < 1.0) return (1.5 * d - 2.5) * d * d + 1.0;',
    '  if (d < 2.0) return ((-0.5 * d + 2.5) * d - 4.0) * d + 2.0;',
    '  return 0.0;',
    '}',
    'float tbaHash(vec2 p) {',
    '  vec3 p3 = fract(vec3(p.xyx) * 0.1031);',
    '  p3 += dot(p3, p3.yzx + 33.33);',
    '  return fract((p3.x + p3.y) * p3.z);',
    '}',
    '',
    '/* frag: pixel position from the top left, y down. Returns premultiplied sRGB. */',
    'vec4 tbaSky(vec2 frag) {',
    '  vec2 uv = frag / u_res.xy;',
    '  float e = 0.0;        // elevation above the horizon, degrees',
    '  float cphi = 1.0;     // cosine of the angle around the horizon, away from the sun',
    '  float alpha = 1.0;',
    '  float below = 0.0;    // how far beyond the horizon',
    '  if (u_view2.x < 0.5) {',
    '    float t = (u_view.w - uv.y) / u_view.w;',
    '    if (t > 0.0) e = u_view.z * pow(t, u_view2.y);',
    '    below = max(uv.y - u_view.w, 0.0);',
    '    cphi = cos(u_view.x + (uv.x - 0.5) * u_view.y);',
    '  } else {',
    '    vec2 p = (frag - u_view.xy) / u_view.z;',
    '    float rho = length(p);',
    '    float rh = 1.0 - u_view.w;',
    '    e = 90.0 * pow(max(1.0 - rho / rh, 0.0), u_view2.y);',
    '    below = max(rho - rh, 0.0);',
    '    cphi = dot(p, u_sun.zw) / max(rho, 0.00001);',
    '    alpha = 1.0 - smoothstep(rh, 1.0, rho);',
    '  }',
    '  cphi = clamp(cphi, -1.0, 1.0);',
    '  float xe = sqrt(clamp(e / 90.0, 0.0, 1.0)) * 15.0;',
    '  float xa = acos(cphi) / 3.14159265359 * 8.0;',
    '  float wa[9];',
    '  for (int k = 0; k < 9; k++) {      // around the horizon: the far half mirrors the near half',
    '    float w = tbaKernel(xa - float(k));',
    '    if (k == 1) w += tbaKernel(xa + 1.0);',
    '    if (k == 7) w += tbaKernel(xa - 9.0);',
    '    wa[k] = w;',
    '  }',
    '  vec3 ls = vec3(0.0);',
    '  vec3 lm = vec3(0.0);',
    '  for (int i = 0; i < 16; i++) {',
    '    float w = tbaKernel(xe - float(i));',
    '    if (i == 0) w += tbaKernel(xe + 1.0);',
    '    if (i == 15) w += tbaKernel(xe - 16.0);',
    '    if (w != 0.0) {                  // only the four heights around this pixel count: the other twelve are skipped',
    '      vec3 row = vec3(0.0);',
    '      for (int k = 0; k < 9; k++) row += wa[k] * u_sky[k * 16 + i].xyz;',
    '      ls += w * row;',
    '      lm += w * u_mie[i].xyz;',
    '    }',
    '  }',
    '  /* the glow close to the sun: the part of the forward peak that the table leaves out */',
    '  float er = e * 0.01745329252;',
    '  float cg = sin(er) * u_sun.x + cos(er) * u_sun.y * cphi;',
    '  float g = u_mieK.y;',
    '  float p0 = u_mieK.x * (1.0 + cg * cg) / pow(1.0 + g * g - 2.0 * g * cg, 1.5);',
    '  float pm = p0 * p0 / (p0 + u_mieK.z) * smoothstep(0.0, 0.70710678, cg) * u_mieK.w;',
    '  vec3 col = exp(ls) + exp(lm) * pm;',
    '  vec3 luma = vec3(0.2126, 0.7152, 0.0722);',
    '  /* dim light: the eye loses colour and shifts to blue */',
    '  float Y = dot(col, luma);',
    '  float rod = dot(col, vec3(0.02, 0.55, 0.43));',
    '  float dimK = (1.0 - smoothstep(-2.5, 0.5, log(max(Y * u_tone.z, 0.000000001)) * 0.4342945)) * u_tone.w;',
    '  col = mix(col, rod * u_dim.xyz, dimK);',
    '  /* contrast: pull brightness towards the dome average, keeping the hue */',
    '  Y = dot(col, luma);',
    '  col *= pow(max(Y, 0.000001) / u_tone.x, u_tone.y);',
    '  /* grade: a channel it pushes below zero (the deepest oranges) is eased in, not cut off, so no crease shows;',
    '     then the way to white for very bright light, then the tone curve */',
    '  vec3 gx = vec3(dot(u_grade0.xyz, col), dot(u_grade1.xyz, col), dot(u_grade2.xyz, col));',
    '  float knee = 0.04 * dot(col, luma);',
    '  vec3 gr = 0.5 * (gx + sqrt(gx * gx + knee * knee));',
    '  float Yg = dot(gr, luma);',
    '  gr = mix(gr, vec3(Yg), Yg * Yg / (Yg * Yg + 9.0));',
    '  gr = 1.0 - exp(-gr);',
    '  gr = mix(gr, u_ground.xyz, smoothstep(0.0, u_view2.z, below) * u_ground.w);',
    '  /* sRGB, then noise of one 8-bit step against banding, plus grain */',
    '  vec3 srgb = mix(gr * 12.92, 1.055 * pow(max(gr, 0.0), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), gr));',
    '  float n = tbaHash(frag + u_look.w) + tbaHash(frag + u_look.w + 61.7) - 1.0;',
    '  srgb = clamp(srgb + n * (u_look.z / 255.0 + u_look.y), 0.0, 1.0);',
    '  return vec4(srgb * alpha, alpha);',
    '}'
  ].join('\n');

  var VERT = 'attribute vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }';
  /* The stars. Every dot is a small square, two triangles; its profile is worked out per pixel, as TBASky.starDot() does. */
  var STAR_VERT = [
    'attribute vec4 a_dot;     // centre x, y (pixels from the top left), sigma (pixels), alpha',
    'attribute vec4 a_tint;    // r, g, b (display sRGB), which corner of the square: 0..3',
    'uniform vec4 u_res;',
    'varying vec2 v_d;         // distance from the centre, in sigmas',
    'varying vec4 v_col;',
    'void main() {',
    '  v_d = (vec2(mod(a_tint.w, 2.0), floor(a_tint.w * 0.5)) * 2.0 - 1.0) * ' + Sky.STAR_EDGE.toFixed(2) + ';',
    '  v_col = vec4(a_tint.rgb, a_dot.w);',
    '  vec2 p = a_dot.xy + v_d * a_dot.z;',
    '  gl_Position = vec4(p.x / u_res.x * 2.0 - 1.0, 1.0 - p.y / u_res.y * 2.0, 0.0, 1.0);',
    '}'].join('\n');
  var STAR_FRAG = [
    'precision highp float;',
    'varying vec2 v_d;',
    'varying vec4 v_col;',
    'void main() {',
    '  float g = (exp(-0.5 * dot(v_d, v_d)) - ' + Sky.STAR_FLOOR.toFixed(8) + ') / ' + (1 - Sky.STAR_FLOOR).toFixed(8) + ';',
    '  gl_FragColor = vec4(v_col.rgb, v_col.a * max(g, 0.0));',
    '}'].join('\n');
  var CORNERS = [0, 1, 2, 2, 1, 3];
  var FRAG = 'precision highp float;\n' + SHADER + '\nvoid main() { gl_FragColor = tbaSky(vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y)); }\n';
  var FLUTTER = '#version 460 core\n\n// Generated from src/sky-gl.js by tools/build.cjs. Do not edit here.\n\n#include <flutter/runtime_effect.glsl>\n\nprecision highp float;\n\nout vec4 fragColor;\n\n' +
    SHADER + '\n\nvoid main() {\n  fragColor = tbaSky(FlutterFragCoord().xy);\n}\n';

  /* The birds, when the look asks for them, are the last pass, over everything else a picture has. Every bird is a
     small rectangle, two triangles, round its seven points; how much of a pixel its strokes cover is worked out per
     pixel, as TBASky.birdCover() does. The sky's shader knows nothing of them, and neither do the Flutter files:
     see "The birds" in the README. */
  var BIRD_VERT = [
    'attribute vec4 a_p0;      // left wing tip, left wrist: x, y in pixels from the top left',
    'attribute vec4 a_p1;      // shoulders, right wrist',
    'attribute vec4 a_p2;      // right wing tip, tail',
    'attribute vec4 a_p3;      // head; half-widths at the left wing tip and the left wrist, in pixels',
    'attribute vec4 a_w;       // half-widths at the shoulders, the right wrist, the right wing tip; of the body',
    'attribute vec4 a_col;     // r, g, b (display sRGB), alpha',
    'attribute float a_corner; // which corner of the rectangle: 0..3',
    'uniform vec4 u_res;',
    'varying vec4 v_p0;',
    'varying vec4 v_p1;',
    'varying vec4 v_p2;',
    'varying vec4 v_p3;',
    'varying vec4 v_w;',
    'varying vec4 v_col;',
    'void main() {',
    '  v_p0 = a_p0; v_p1 = a_p1; v_p2 = a_p2; v_p3 = a_p3; v_w = a_w; v_col = a_col;',
    '  vec2 lo = min(min(min(a_p0.xy, a_p0.zw), min(a_p1.xy, a_p1.zw)), min(min(a_p2.xy, a_p2.zw), a_p3.xy));',
    '  vec2 hi = max(max(max(a_p0.xy, a_p0.zw), max(a_p1.xy, a_p1.zw)), max(max(a_p2.xy, a_p2.zw), a_p3.xy));',
    '  float pad = max(max(max(a_p3.z, a_p3.w), max(a_w.x, a_w.y)), max(a_w.z, a_w.w)) + 1.0;',
    '  vec2 p = mix(lo - pad, hi + pad, vec2(mod(a_corner, 2.0), floor(a_corner * 0.5)));',
    '  gl_Position = vec4(p.x / u_res.x * 2.0 - 1.0, 1.0 - p.y / u_res.y * 2.0, 0.0, 1.0);',
    '}'].join('\n');
  var BIRD_FRAG = [
    'precision highp float;',
    'uniform vec4 u_res;',
    'uniform vec4 u_clip;      // 1 for the disc and 0 for a window; the centre x, y; the horizon: the disc\'s radius, or the line\'s y',
    'varying vec4 v_p0;',
    'varying vec4 v_p1;',
    'varying vec4 v_p2;',
    'varying vec4 v_p3;',
    'varying vec4 v_w;',
    'varying vec4 v_col;',
    '/* how much of the pixel at p a stroke from a to b covers, with half-widths ra and rb at its ends */',
    'float tbaStroke(vec2 p, vec2 a, vec2 b, float ra, float rb) {',
    '  vec2 ab = b - a;',
    '  vec2 pa = p - a;',
    '  float h = clamp(dot(pa, ab) / max(dot(ab, ab), 0.000001), 0.0, 1.0);',
    '  float d = length(pa - ab * h);',
    '  float r = mix(ra, rb, h);',
    '  return min(r, d + 0.5) - max(-r, d - 0.5);',
    '}',
    'void main() {',
    '  vec2 p = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);',
    '  float c = tbaStroke(p, v_p0.xy, v_p0.zw, v_p3.z, v_p3.w);',
    '  c = max(c, tbaStroke(p, v_p0.zw, v_p1.xy, v_p3.w, v_w.x));',
    '  c = max(c, tbaStroke(p, v_p1.xy, v_p1.zw, v_w.x, v_w.y));',
    '  c = max(c, tbaStroke(p, v_p1.zw, v_p2.xy, v_w.y, v_w.z));',
    '  c = max(c, tbaStroke(p, v_p2.zw, v_p3.xy, v_w.w * ' + Sky.BIRD.tail.toFixed(3) + ', v_w.w));',
    '  float edge = u_clip.x > 0.5 ? u_clip.w - distance(p, u_clip.yz) : u_clip.w - p.y;',
    '  gl_FragColor = vec4(v_col.rgb, v_col.a * clamp(c, 0.0, 1.0) * clamp(edge + 0.5, 0.0, 1.0));',
    '}'].join('\n');
  /* The birds' pass for one WebGL context: returns draw(U), or null if the program does not build. */
  function birdPass(gl) {
    function shader(type, src) {
      var sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { api.lastError = gl.getShaderInfoLog(sh); return null; }
      return sh;
    }
    var vs = shader(gl.VERTEX_SHADER, BIRD_VERT), fs = shader(gl.FRAGMENT_SHADER, BIRD_FRAG), names = ['a_p0', 'a_p1', 'a_p2', 'a_p3', 'a_w', 'a_col', 'a_corner'];
    if (!vs || !fs) return null;
    var pr = gl.createProgram(); gl.attachShader(pr, vs); gl.attachShader(pr, fs);
    names.forEach(function (name, i) { gl.bindAttribLocation(pr, i, name); });
    gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) { api.lastError = gl.getProgramInfoLog(pr); return null; }
    var res = gl.getUniformLocation(pr, 'u_res'), clip = gl.getUniformLocation(pr, 'u_clip'), buf = gl.createBuffer(), data = new Float32Array(0);
    var N = Sky.BIRD.numbers, STEP = N + 1;
    return function (U) {
      var B = U.birds, n = B.count, d = B.data, need = n * 6 * STEP, i, k, j, o = 0;
      if (data.length < need) data = new Float32Array(Math.max(need, data.length * 2, 6 * STEP * 64));
      for (i = 0; i < n; i++) for (k = 0; k < 6; k++) {
        for (j = 0; j < N; j++) data[o++] = d[i * N + j];
        data[o++] = CORNERS[k];
      }
      gl.useProgram(pr);
      gl.uniform4f(res, U.width, U.height, 0, 0);
      gl.uniform4f(clip, B.clip[0], B.clip[1], B.clip[2], B.clip[3]);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, need), gl.DYNAMIC_DRAW);
      for (j = 0; j < 7; j++) { gl.enableVertexAttribArray(j); gl.vertexAttribPointer(j, j < 6 ? 4 : 1, gl.FLOAT, false, STEP * 4, j * 16); }
      /* over the picture with ordinary alpha, as the stars are; the picture's own alpha stays as it is */
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
      gl.drawArrays(gl.TRIANGLES, 0, n * 6);
      gl.disable(gl.BLEND);
      for (j = 1; j < 7; j++) gl.disableVertexAttribArray(j);
    };
  }
  /* A view that draws the birds after everything else it draws. Their program is built the first time a frame has
     birds; if it does not build, the picture is drawn without them. The view without WebGL needs nothing: its
     picture comes from TBASky.render(), which has them. */
  function withBirds(view) {
    if (view.kind !== 'webgl') return view;
    var rest = view.draw, pass = null, tried = false;
    view.draw = function (U) {
      rest.call(view, U);
      if (!U.birds || !U.birds.count) return;
      if (!tried) { tried = true; pass = birdPass(view.gl); }
      if (pass) pass(U);
    };
    return view;
  }

  /* All uniforms as one flat list of floats, in declaration order (688 of them). */
  function pack(U) {
    var out = new Float32Array(12 * 4 + 144 * 4 + 16 * 4), o = 0, G = U.grade;
    function put(v) { for (var i = 0; i < 4; i++) out[o++] = v[i] || 0; }
    put([U.width, U.height, 0, 0]); put(U.view); put(U.view2); put(U.sun); put(U.look); put(U.ground); put(U.mieK); put(U.tone); put(U.dim);
    put(G[0]); put(G[1]); put(G[2]);
    out.set(U.sky, o); o += U.sky.length; out.set(U.mie, o);
    return out;
  }

  function createGL(canvas, opts) {
    var gl = null;
    try { gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: !!(opts && opts.preserve) }); } catch (e) { gl = null; }
    if (!gl) return null;
    var hp = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    if (!hp || !hp.precision) return null;
    function sh(type, src) {
      var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { api.lastError = gl.getShaderInfoLog(s); return null; }
      return s;
    }
    function program(vsrc, fsrc, attributes) {
      var vs = sh(gl.VERTEX_SHADER, vsrc), fs = sh(gl.FRAGMENT_SHADER, fsrc);
      if (!vs || !fs) return null;
      var p = gl.createProgram(); gl.attachShader(p, vs); gl.attachShader(p, fs);
      attributes.forEach(function (name, i) { gl.bindAttribLocation(p, i, name); });
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { api.lastError = gl.getProgramInfoLog(p); return null; }
      return p;
    }
    var pr = program(VERT, FRAG, ['a']);
    if (!pr) return null;
    var buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    var L = {};
    UNIFORMS.forEach(function (u) { L[u[0]] = gl.getUniformLocation(pr, u[1] > 1 ? u[0] + '[0]' : u[0]); });
    /* the stars' own small program; if it does not build, the sky is drawn without them */
    var sp = program(STAR_VERT, STAR_FRAG, ['a_dot', 'a_tint']), sres = sp && gl.getUniformLocation(sp, 'u_res'), sbuf = sp && gl.createBuffer(), sdata = new Float32Array(0);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    gl.enableVertexAttribArray(0);
    function drawStars(U) {
      var S = U.stars, n = S.count, d = S.data, need = n * 48, i, k, o = 0;
      if (sdata.length < need) sdata = new Float32Array(Math.max(need, sdata.length * 2, 48 * 256));
      for (i = 0; i < n; i++) for (k = 0; k < 6; k++) {
        var q = i * 7;
        sdata[o++] = d[q]; sdata[o++] = d[q + 1]; sdata[o++] = d[q + 2]; sdata[o++] = d[q + 6];
        sdata[o++] = d[q + 3]; sdata[o++] = d[q + 4]; sdata[o++] = d[q + 5]; sdata[o++] = CORNERS[k];
      }
      gl.useProgram(sp);
      gl.uniform4f(sres, U.width, U.height, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, sbuf);
      gl.bufferData(gl.ARRAY_BUFFER, sdata.subarray(0, need), gl.DYNAMIC_DRAW);
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
      /* over the sky with ordinary alpha; the sky's own alpha (a dome's edge) stays as it is */
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
      gl.drawArrays(gl.TRIANGLES, 0, n * 6);
      gl.disable(gl.BLEND); gl.disableVertexAttribArray(1);
    }
    return {
      kind: 'webgl', gl: gl,
      draw: function (U) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.useProgram(pr);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.uniform4f(L.u_res, U.width, U.height, 0, 0);
        gl.uniform4fv(L.u_view, U.view); gl.uniform4fv(L.u_view2, U.view2); gl.uniform4fv(L.u_sun, U.sun); gl.uniform4fv(L.u_look, U.look);
        gl.uniform4fv(L.u_ground, U.ground); gl.uniform4fv(L.u_mieK, U.mieK); gl.uniform4fv(L.u_tone, U.tone); gl.uniform4fv(L.u_dim, U.dim);
        gl.uniform4fv(L.u_grade0, U.grade[0]); gl.uniform4fv(L.u_grade1, U.grade[1]); gl.uniform4fv(L.u_grade2, U.grade[2]);
        gl.uniform4fv(L.u_sky, U.sky); gl.uniform4fv(L.u_mie, U.mie);
        gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        if (sp && U.stars && U.stars.count) drawStars(U);
      }
    };
  }

  /* Without WebGL: the same picture from TBASky.render(). `scale` below 1 draws fewer pixels and stretches them. */
  function createCPU(canvas) {
    var ctx = canvas.getContext('2d'), small = null;
    return {
      kind: 'cpu', scale: 1,
      draw: function (U) {
        var s = this.scale, w = Math.max(2, Math.round(U.width * s)), h = Math.max(2, Math.round(U.height * s));
        if (s >= 1) { ctx.putImageData(new ImageData(Sky.render(U, null), U.width, U.height), 0, 0); return; }
        /* a smaller picture needs its pixel measures scaled with it */
        var V = {}; for (var k in U) V[k] = U[k];
        V.width = w; V.height = h;
        if (U.view2[0] > 0.5) V.view = [U.view[0] * s, U.view[1] * s, U.view[2] * s, U.view[3]];
        if (U.stars) { V.scene = Sky.merge(U.scene, { pixelScale: (U.scene.pixelScale || 1) * s }); V.stars = Sky.stars(V); }
        if (!small) small = document.createElement('canvas');
        small.width = w; small.height = h;
        small.getContext('2d').putImageData(new ImageData(Sky.render(V, null), w, h), 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(small, 0, 0, canvas.width, canvas.height);
      }
    };
  }

  /* A live background for a page. Give it a canvas that CSS sizes, for example
       canvas { position: fixed; inset: 0; width: 100%; height: 100%; }
     and it keeps the canvas sharp, draws again only when something changed, and stays alive only where that costs
     little: the stars shimmer at about thirty pictures a second, and a followed clock moves the sky by itself.

       var sky = TBASkyGL.background(canvas, { scene: { hour: 23, look: 'tba', view: { compass: 270 } } });
       sky.set({ hour: 4 });     // change the scene: only the fields given
       sky.stop();

     options: scene        what to draw (see TBASky.SCENE). Its hour is used as it is ...
              place        ... unless a place is given: { latitude, longitude } follows the real time of day there
              pixelRatio   the most device pixels per CSS pixel to draw at (default 2; the stars are finer at 3)
              fps          pictures a second while the stars shimmer (default 30)
     The shimmer is left out for people who ask their system for less motion. A hidden page draws nothing. */
  function background(canvas, options) {
    var o = options || {}, view = api.create(canvas), scene = Sky.merge(Sky.SCENE, o.scene), stopped = false, dirty = true, last = -1e9, shimmer = false, raf = 0;
    var calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (view.kind === 'cpu') view.scale = 0.25;
    var flying = false;       // birds in the picture: it is drawn again, at the same rate as for the stars' shimmer
    var clock = Sky.flockClock();     // and a flock that is new to the page starts at the start of its round
    function fit() {
      var own = window.devicePixelRatio || 1, dpr = Math.min(own, o.pixelRatio || 2);
      var w = Math.max(2, Math.round(canvas.clientWidth * dpr)), h = Math.max(2, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; dirty = true; }
      return dpr / own;
    }
    function tick(now) {
      if (stopped) return;
      raf = requestAnimationFrame(tick);
      var scale = fit(), since = now - last;
      if (!dirty && !((shimmer || flying) && since >= 1000 / (o.fps || 30) - 2) && !(o.place && since > 20000)) return;
      var s = o.place ? Sky.merge(scene, Sky.sceneAt(new Date(), o.place.latitude, o.place.longitude)) : scene;
      var U = Sky.frame(Sky.merge(s, { time: calm ? 0 : clock(s, canvas.width, canvas.height, now / 1000), pixelScale: scale }), canvas.width, canvas.height, 0);
      flying = !calm && !!U.birds && U.birds.live;
      view.draw(U);
      shimmer = !calm && !!U.stars && U.stars.live; dirty = false; last = now;
    }
    raf = requestAnimationFrame(tick);
    return {
      view: view,
      set: function (changes) { scene = Sky.merge(scene, changes); dirty = true; },
      stop: function () { stopped = true; cancelAnimationFrame(raf); }
    };
  }

  var api = {
    SHADER: SHADER, FRAGMENT_WEBGL: FRAG, FRAGMENT_FLUTTER: FLUTTER, UNIFORMS: UNIFORMS, pack: pack, lastError: null,
    create: function (canvas, opts) { return (!(opts && opts.cpu) && createGL(canvas, opts)) || createCPU(canvas); },
    background: background
  };
  var plainView = api.create;
  api.create = function (canvas, opts) { return withBirds(plainView(canvas, opts)); };
  api.BIRD_VERTEX_WEBGL = BIRD_VERT; api.BIRD_FRAGMENT_WEBGL = BIRD_FRAG;
  return api;
});
