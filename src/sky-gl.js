/* TBA Sky on the GPU. One fragment shader, the same arithmetic as TBASky.shade() in sky-core.js.

   TBASkyGL.SHADER is the shader body. tools/build.cjs wraps the same text for Flutter (flutter/shaders/sky.frag),
   so the web and the app draw from one source.

   var view = TBASkyGL.create(canvas);          // WebGL if it is there, otherwise the CPU (slower, same picture)
   view.draw(TBASky.uniforms(sky, viewOptions, canvas.width, canvas.height, sunAzimuth, seed)); */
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
  var FRAG = 'precision highp float;\n' + SHADER + '\nvoid main() { gl_FragColor = tbaSky(vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y)); }\n';
  var FLUTTER = '#version 460 core\n\n// Generated from src/sky-gl.js by tools/build.cjs. Do not edit here.\n\n#include <flutter/runtime_effect.glsl>\n\nprecision highp float;\n\nout vec4 fragColor;\n\n' +
    SHADER + '\n\nvoid main() {\n  fragColor = tbaSky(FlutterFragCoord().xy);\n}\n';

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
    var vs = sh(gl.VERTEX_SHADER, VERT), fs = sh(gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return null;
    var pr = gl.createProgram(); gl.attachShader(pr, vs); gl.attachShader(pr, fs); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) { api.lastError = gl.getProgramInfoLog(pr); return null; }
    gl.useProgram(pr);
    var buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    var loc = gl.getAttribLocation(pr, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    var L = {};
    UNIFORMS.forEach(function (u) { L[u[0]] = gl.getUniformLocation(pr, u[1] > 1 ? u[0] + '[0]' : u[0]); });
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    return {
      kind: 'webgl', gl: gl,
      draw: function (U) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.uniform4f(L.u_res, U.width, U.height, 0, 0);
        gl.uniform4fv(L.u_view, U.view); gl.uniform4fv(L.u_view2, U.view2); gl.uniform4fv(L.u_sun, U.sun); gl.uniform4fv(L.u_look, U.look);
        gl.uniform4fv(L.u_ground, U.ground); gl.uniform4fv(L.u_mieK, U.mieK); gl.uniform4fv(L.u_tone, U.tone); gl.uniform4fv(L.u_dim, U.dim);
        gl.uniform4fv(L.u_grade0, U.grade[0]); gl.uniform4fv(L.u_grade1, U.grade[1]); gl.uniform4fv(L.u_grade2, U.grade[2]);
        gl.uniform4fv(L.u_sky, U.sky); gl.uniform4fv(L.u_mie, U.mie);
        gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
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
        if (!small) small = document.createElement('canvas');
        small.width = w; small.height = h;
        small.getContext('2d').putImageData(new ImageData(Sky.render(V, null), w, h), 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(small, 0, 0, canvas.width, canvas.height);
      }
    };
  }

  var api = {
    SHADER: SHADER, FRAGMENT_WEBGL: FRAG, FRAGMENT_FLUTTER: FLUTTER, UNIFORMS: UNIFORMS, pack: pack, lastError: null,
    create: function (canvas, opts) { return (!(opts && opts.cpu) && createGL(canvas, opts)) || createCPU(canvas); }
  };
  return api;
});
