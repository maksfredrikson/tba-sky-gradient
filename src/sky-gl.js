/* TBA Sky on the GPU. One fragment shader, the same arithmetic as TBASky.shade() in sky-core.js.

   TBASkyGL.SHADER is the shader body. tools/build.cjs wraps the same text for Flutter (flutter/shaders/sky.frag),
   so the web and the app draw from one source.

   var view = TBASkyGL.create(canvas);          // WebGL if it is there, otherwise the CPU (slower, same picture)
   view.draw(TBASky.frame(scene, canvas.width, canvas.height, seed));

   The stars are a second, small pass over the sky: one soft dot each, from TBASky.stars() (the frame carries them).
   The polar lights, when the look asks for them, are a third: one more shader over the whole picture, the same
   arithmetic as TBASky.auroraPixel(), screened over the sky and its stars. The sky's own shader knows nothing of either.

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
    'uniform vec4 u_view2;    // 0 window or 1 dome, curve, softness of the fade beyond the horizon, lift of the band (0 off)',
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
    '/* The colour of the sky at elevation e (degrees) and angle cosine cphi, after the tone curve, linear. */',
    'vec3 tbaColour(float e, float cphi) {',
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
    '  return gr;',
    '}',
    '',
    '/* OKLab, for the band under the horizon (lift) */',
    'vec3 tbaLab(vec3 c) {',
    '  vec3 l = vec3(dot(c, vec3(0.4122214708, 0.5363325363, 0.0514459929)),',
    '                dot(c, vec3(0.2119034982, 0.6806995451, 0.1073969566)),',
    '                dot(c, vec3(0.0883024619, 0.2817188376, 0.6299787005)));',
    '  l = pow(max(l, 0.0), vec3(1.0 / 3.0));',
    '  return vec3(dot(l, vec3(0.2104542553, 0.7936177850, -0.0040720468)),',
    '              dot(l, vec3(1.9779984951, -2.4285922050, 0.4505937099)),',
    '              dot(l, vec3(0.0259040371, 0.7827717662, -0.8086757660)));',
    '}',
    'vec3 tbaRgb(vec3 lab) {',
    '  vec3 l = vec3(dot(lab, vec3(1.0, 0.3963377774, 0.2158037573)),',
    '                dot(lab, vec3(1.0, -0.1055613458, -0.0638541728)),',
    '                dot(lab, vec3(1.0, -0.0894841775, -1.2914855480)));',
    '  l = l * l * l;',
    '  return clamp(vec3(dot(l, vec3(4.0767416621, -3.3077115913, 0.2309699292)),',
    '                    dot(l, vec3(-1.2684380046, 2.6097574011, -0.3413193965)),',
    '                    dot(l, vec3(-0.0041960863, -0.7034186147, 1.7076147010))), 0.0, 1.0);',
    '}',
    '/* lift (window only, u_view2.w, 0 = off): in the band from groundSoft above the horizon to groundSoft below it,',
    '   the colour keeps at least the lightness and the chroma of a straight path in OKLab from the band\'s top row to',
    '   its bottom row, so the haze near the horizon does not turn it grey on its way to the ground. Its hue and chroma',
    '   are the two colours\' a, b weighted by their chroma: they change smoothly, with no edge where one becomes the',
    '   stronger and no sweep through other hues where the two disagree. */',
    'vec3 tbaLift(vec3 c, float y, float cphi) {',
    '  float top = u_view.w - u_view2.z;',
    '  float s = (y - top) / (2.0 * u_view2.z);',
    '  if (s <= 0.0 || s >= 1.0) return c;',
    '  float et = top > 0.0 ? u_view.z * pow(u_view2.z / u_view.w, u_view2.y) : u_view.z;',
    '  vec3 a = tbaLab(c);',
    '  vec3 b = mix(tbaLab(tbaColour(et, cphi)), tbaLab(mix(tbaColour(0.0, cphi), u_ground.xyz, u_ground.w)), s);',
    '  float ca = length(a.yz);',
    '  float cb = length(b.yz);',
    '  float cs = ca + cb;',
    '  vec2 ab = cs > 0.000000001 ? (a.yz * ca + b.yz * cb) / cs : vec2(0.0);',
    '  vec3 lifted = vec3(max(a.x, b.x), ab);',
    '  return tbaRgb(mix(a, lifted, u_view2.w));',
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
    '  vec3 gr = tbaColour(e, cphi);',
    '  gr = mix(gr, u_ground.xyz, smoothstep(0.0, u_view2.z, below) * u_ground.w);',
    '  if (u_view2.w > 0.0 && u_view2.x < 0.5) gr = tbaLift(gr, uv.y, cphi);',
    '  /* sRGB, then noise of one 8-bit step against banding, plus grain */',
    '  vec3 srgb = mix(gr * 12.92, 1.055 * pow(max(gr, 0.0), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), gr));',
    '  float n = tbaHash(frag + u_look.w) + tbaHash(frag + u_look.w + 61.7) - 1.0;',
    '  srgb = clamp(srgb + n * (u_look.z / 255.0 + u_look.y), 0.0, 1.0);',
    '  return vec4(srgb * alpha, alpha);',
    '}',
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

  /* The polar lights: TBASky.auroraPixel() in GLSL, line for line. Its uniforms are the fields of TBASky.aurora(). */
  var AU = Sky.AURORA, AURORA_UNIFORMS = [['u_res', 1], ['u_frame', 1], ['u_frame2', 1], ['u_camR', 1], ['u_camU', 1], ['u_camF', 1], ['u_pole', 1], ['u_air', 1],
    ['u_tint', 1], ['u_colG', 1], ['u_colR', 1], ['u_colP', 1], ['u_dimc', 1], ['u_under', AU.rows], ['u_sheet', AU.sheets * AU.slots]];
  function fl(v) { var t = String(v); return /[.e]/.test(t) ? t : t + '.0'; }
  var AURORA_SHADER = [
    'uniform vec4 u_res;      // width, height in pixels',
    'uniform vec4 u_frame;    // window: the centre of the stars\' camera x, y, twice its scale, the horizon line (pixels)',
    '                         // dome:   centre x, centre y, radius (pixels), where the rim starts (share of the radius)',
    'uniform vec4 u_frame2;   // elevation at the top of the frame (deg), curve, one 8-bit step of noise, seed',
    'uniform vec4 u_camR;     // window: the camera\'s right, up and forward, each in (east, north, up)',
    'uniform vec4 u_camU;     // dome: cos and sin of where north is, in u_camR.xy',
    'uniform vec4 u_camF;',
    'uniform vec4 u_pole;     // towards the pole (east, north), how far the field leans from the vertical, 0 window or 1 dome',
    'uniform vec4 u_air;      // what the air takes per air mass (r, g, b), film grain',
    'uniform vec4 u_tint;     // light, red and pink against the green, how much colour dim light loses',
    'uniform vec4 u_colG;     // the green, the red and the pink, and the colour of dim light (linear, graded)',
    'uniform vec4 u_colR;',
    'uniform vec4 u_colP;',
    'uniform vec4 u_dimc;',
    'uniform vec4 u_under[' + AU.rows + '];   // the sky under the lights, from the horizon up (linear display values)',
    'uniform vec4 u_sheet[' + (AU.sheets * AU.slots) + '];   // the curtains, ' + AU.slots + ' fours each: see TBASky.aurora()',
    '',
    'float tbaHash(vec2 p) {',
    '  vec3 p3 = fract(vec3(p.xyx) * 0.1031);',
    '  p3 += dot(p3, p3.yzx + 33.33);',
    '  return fract((p3.x + p3.y) * p3.z);',
    '}',
    'vec3 tbaSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }',
    '/* where a pixel looks: the slope of its line of sight from the magnetic zenith, its height in the frame, how far it looks up */',
    'bool tbaAuroraLook(vec2 frag, out vec4 o) {',
    '  vec3 d;',
    '  float t;',
    '  if (u_pole.w < 0.5) {',
    '    vec2 pq = vec2(frag.x - u_frame.x, u_frame.y - frag.y) / u_frame.z;',
    '    float k = 2.0 / (1.0 + dot(pq, pq));',
    '    d = k * pq.x * u_camR.xyz + k * pq.y * u_camU.xyz + (k - 1.0) * u_camF.xyz;',
    '    t = (u_frame.w - frag.y) / u_frame.w;',
    '  } else {',
    '    vec2 p = (frag - u_frame.xy) / u_frame.z;',
    '    float rho = max(length(p), 0.000001);',
    '    t = 1.0 - rho / u_frame.w;',
    '    float el = 1.5707963 * pow(max(t, 0.0), u_frame2.y);',
    '    vec2 u = vec2(p.x, -p.y) / rho;',
    '    d = vec3(cos(el) * (u_camR.x * u.x + u_camR.y * u.y), cos(el) * (u_camR.x * u.y - u_camR.y * u.x), sin(el));',
    '  }',
    '  o = vec4(0.0, 0.0, t, d.z);',
    '  if (d.z < 0.001 || t <= 0.0) return false;',
    '  o.xy = d.xy / d.z + u_pole.z * u_pole.xy;',
    '  return true;',
    '}',
    'float tbaAuroraShape(float z, float below, float above) {',
    '  float q = above / below;',
    '  return (1.0 + q) / (exp(min(-z / below, 60.0)) + q * exp(min(z / above, 60.0)));',
    '}',
    '/* frag: pixel position from the top left, y down. Returns what is screened over the picture, and the largest of the three. */',
    'vec4 tbaAurora(vec2 frag) {',
    '  vec4 v;',
    '  vec4 vx;',
    '  vec4 vy;',
    '  if (!tbaAuroraLook(frag, v)) return vec4(0.0);',
    '  vec2 n = u_pole.xy;',
    '  float t = v.z;',
    '  float vv = length(v.xy);',
    '  float vn = dot(v.xy, n);',
    '  if (vn <= 0.03 * vv) return vec4(0.0);',
    '  float cosA = vn / vv;',
    '  float tanA = (v.x * n.y - v.y * n.x) / vn;',
    '  float far = smoothstep(0.001, 0.03, v.w);',
    '  float tx = tanA;',
    '  float ty = tanA;',
    '  if (tbaAuroraLook(frag + vec2(1.0, 0.0), vx)) { float nX = dot(vx.xy, n); if (nX > 0.0) tx = (vx.x * n.y - vx.y * n.x) / nX; }',
    '  if (tbaAuroraLook(frag + vec2(0.0, 1.0), vy)) { float nY = dot(vy.xy, n); if (nY > 0.0) ty = (vy.x * n.y - vy.y * n.x) / nY; }',
    '  float dT = length(vec2(tx - tanA, ty - tanA)) / ' + fl(AU.fine) + ';',
    '  float even = 1.0 / (1.0 + tanA * tanA / 6.25);',
    '  float green = 0.0;',
    '  float red = 0.0;',
    '  float pink = 0.0;',
    '  for (int j = 0; j < ' + AU.sheets + '; j++) {',
    '    vec4 s0 = u_sheet[j * ' + AU.slots + '];',
    '    if (s0.z <= 0.0) continue;',
    '    vec4 s1 = u_sheet[j * ' + AU.slots + ' + 1];',
    '    vec4 s2 = u_sheet[j * ' + AU.slots + ' + 2];',
    '    vec4 s3 = u_sheet[j * ' + AU.slots + ' + 3];',
    '    vec4 s4 = u_sheet[j * ' + AU.slots + ' + 4];',
    '    vec4 s5 = u_sheet[j * ' + AU.slots + ' + 5];',
    '    vec4 s6 = u_sheet[j * ' + AU.slots + ' + 6];',
    '    float Y = s0.x;',
    '    float u = Y * tanA;',
    '    float du = Y * dT;',
    '    if (abs(u) >= ' + fl(AU.ends[1]) + ') continue;',
    '    vec3 f3 = s4.xyz * du;',
    '    vec3 a3 = s3.xyz * even * exp(-f3 * f3);',
    '    vec3 ph = s4.xyz * u + s5.xyz;',
    '    float M = dot(a3, sin(ph));',
    '    float Mu = dot(a3 * s4.xyz, cos(ph));',
    '    float s = (Y + M) / cosA;',
    '    float psi = s / ' + fl(AU.earth) + ';',
    '    float sp = sin(psi);',
    '    float cp = cos(psi);',
    '    float q = cp - sp / vv;',
    '    if (q <= 0.9) continue;',
    '    float h = ' + fl(AU.earth) + ' * (1.0 / q - 1.0);',
    '    if (h >= 700.0) continue;',
    '    float cg = tanA + Mu * (Y / (Y + M)) * (1.0 + tanA * tanA);',
    '    float edge = sqrt(1.0 + cg * cg);',
    '    float path = sqrt(1.0 + vv * vv) * edge / (vv * q);',
    '    path = path / (1.0 + path / ' + fl(AU.path) + ');',
    '    float spread = s0.y * edge * (cp + vv * sp) / (vv * q);',
    '    float below = sqrt(s1.x * s1.x + spread * spread);',
    '    float z = h - s0.w;',
    '    if (z < -14.0 * below) continue;',
    '    vec2 f2 = s6.xy * du;',
    '    vec2 p2 = exp(-f2 * f2) * sin(s6.xy * u + s6.zw);',
    '    float n1 = p2.x + 0.6 * p2.y;',
    '    float n2 = 0.0;',
    '    float nt = 0.0;',
    '    float rayed = 0.0;',
    '    if (s1.w > 0.0) {',
    '      vec4 s7 = u_sheet[j * ' + AU.slots + ' + 7];',
    '      vec4 s8 = u_sheet[j * ' + AU.slots + ' + 8];',
    '      vec4 s9 = u_sheet[j * ' + AU.slots + ' + 9];',
    '      vec4 s10 = u_sheet[j * ' + AU.slots + ' + 10];',
    '      vec2 b = s10.xy * u + s10.zw;',
    '      float uw = u + ' + fl(AU.warp[0]) + ' / s10.x * sin(b.x) + ' + fl(AU.warp[1]) + ' / s10.y * sin(b.y);',
    '      float dw = du * (1.0 + ' + fl(AU.warp[0]) + ' * cos(b.x) + ' + fl(AU.warp[1]) + ' * cos(b.y));',
    '      vec4 f4 = s7 * dw;',
    '      vec4 r4 = s9 * exp(-f4 * f4) * sin(s7 * uw + s8);',
    '      n2 = r4.x + r4.y + r4.z + r4.w;',
    '      nt = r4.x + r4.y;',
    '      rayed = s1.w * clamp(0.7 + 0.5 * n1, 0.2, 1.5) * (0.3 + 0.7 * smoothstep(0.0, 1.5 * s1.y, z));',
    '    }',
    '    float E = s0.z * path * exp(s1.z * n1 + rayed * n2) * s3.w * (1.0 - smoothstep(' + fl(AU.ends[0]) + ', ' + fl(AU.ends[1]) + ', abs(u))) * (1.0 - smoothstep(450.0, 700.0, h));',
    '    z += s2.y * nt;',
    '    float above = sqrt(s1.y * s1.y * exp(2.0 * s2.x * nt) + spread * spread);',
    '    green += E * (s1.x + s1.y) / (below + above) * tbaAuroraShape(z, below, above);',
    '    float rb = sqrt(' + fl(AU.redBelow * AU.redBelow) + ' + spread * spread);',
    '    float ra = sqrt(' + fl(AU.redAbove * AU.redAbove) + ' + spread * spread);',
    '    red += E * s2.z * exp(s2.w * nt) * ' + fl(AU.redBelow + AU.redAbove) + ' / (rb + ra) * tbaAuroraShape(h - ' + fl(AU.redAt) + ', rb, ra);',
    '    if (s4.w > 0.0) {',
    '      float pb = sqrt(3.2 + spread * spread);',
    '      float pa = sqrt(16.0 + spread * spread);',
    '      pink += E * exp(rayed * n2) * 5.8 / (pb + pa) * tbaAuroraShape(z + 2.5 * s1.x, pb, pa);',
    '    }',
    '  }',
    '  if (green + red + pink <= 0.0) return vec4(0.0);',
    '  float e = u_frame2.x * pow(t, u_frame2.y);',
    '  float X = 1.0 / (sin(e * 0.01745329252) + 0.50572 * pow(e + 6.07995, -1.6364)) - 1.0;',
    '  vec3 light = u_tint.x * far * (green * u_colG.xyz + u_tint.y * red * u_colR.xyz + u_tint.z * pink * u_colP.xyz) * exp(-u_air.xyz * X);',
    '  float Yl = dot(light, vec3(0.2126, 0.7152, 0.0722));',
    '  float held = Yl > 0.000001 ? ' + fl(AU.most) + ' * (1.0 - exp(-Yl / ' + fl(AU.most) + ')) / Yl : 1.0;',
    '  light *= held;',
    '  Yl *= held;',
    '  light = mix(Yl * u_dimc.xyz, light, 1.0 - u_tint.w * ' + fl(AU.dimAt) + ' / (Yl + ' + fl(AU.dimAt) + '));',
    '  float xr = min(t, 1.0) * ' + fl(AU.rows - 1) + ';',
    '  vec3 sky = vec3(0.0);',
    '  for (int k = 0; k < ' + AU.rows + '; k++) sky += max(0.0, 1.0 - abs(xr - float(k))) * u_under[k].xyz;',
    '  vec3 d0 = tbaSrgb(sky);',
    '  vec3 a = (tbaSrgb(sky + (1.0 - sky) * (1.0 - exp(-light))) - d0) / max(1.0 - d0, vec3(0.0001));',
    '  return vec4(a, max(a.r, max(a.g, a.b)));',
    '}',
    '/* with the noise: its own against banding where the lights are, and the sky\'s own grain kept whole under them */',
    'vec4 tbaAuroraLayer(vec2 frag) {',
    '  vec4 a = tbaAurora(frag);',
    '  if (a.w <= 0.0) return vec4(0.0);',
    '  float n2 = tbaHash(frag + u_frame2.w + 17.3) + tbaHash(frag + u_frame2.w + 78.9) - 1.0;',
    '  float n1 = tbaHash(frag + u_frame2.w) + tbaHash(frag + u_frame2.w + 61.7) - 1.0;',
    '  return vec4(clamp(a.rgb + n2 * u_frame2.z * smoothstep(0.0, 0.001, a.w) + n1 * u_air.w * a.rgb, 0.0, 1.0), 0.0);',
    '}'
  ].join('\n');
  var AURORA_FRAG = 'precision highp float;\n' + AURORA_SHADER + '\nvoid main() { gl_FragColor = tbaAuroraLayer(vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y)); }\n';
  var FRAG = 'precision highp float;\n' + SHADER + '\nvoid main() { gl_FragColor = tbaSky(vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y)); }\n';
  var FLUTTER = '#version 460 core\n\n// Generated from src/sky-gl.js by tools/build.cjs. Do not edit here.\n\n#include <flutter/runtime_effect.glsl>\n\nprecision highp float;\n\nout vec4 fragColor;\n\n' +
    SHADER + '\n\nvoid main() {\n  fragColor = tbaSky(FlutterFragCoord().xy);\n}\n';
  /* The polar lights for Flutter: the same code, with another last step. The web screens the layer over the picture
     (picture + (1 - picture) * value). A Flutter canvas has that blend too, but pays for it with a copy of the
     picture every frame, and it wants a colour with an alpha, which the web's layer is not. So this form gives one:
       alpha = the largest of the value's three, colour = value * (1 - sky) + sky * alpha
     where sky is the sky the model expects at that height of the frame. Drawn over the picture the ordinary way,
     that lands exactly where the screen does wherever the picture is that sky. Where it is not (to the side of the
     frame's middle in twilight; on a star) the two differ a little: tools/flutter-lights.cjs measures it.
     u_res is read here because nothing else in this form reads it, and a uniform that is never read may be dropped,
     which would shift every number after it. */
  var AURORA_FLUTTER = '#version 460 core\n\n// Generated from src/sky-gl.js by tools/build.cjs. Do not edit here.\n// The polar lights, as a colour with an alpha: draw it over the sky and its stars with an ordinary Paint.\n\n#include <flutter/runtime_effect.glsl>\n\nprecision highp float;\n\nout vec4 fragColor;\n\n' +
    AURORA_SHADER + [
      '',
      '',
      'void main() {',
      '  vec2 frag = min(FlutterFragCoord().xy, u_res.xy);',
      '  vec3 v = tbaAuroraLayer(frag).rgb;',
      '  float al = max(v.r, max(v.g, v.b));',
      '  float t = u_pole.w < 0.5 ? (u_frame.w - frag.y) / u_frame.w : 1.0 - length((frag - u_frame.xy) / u_frame.z) / u_frame.w;',
      '  float xr = clamp(t, 0.0, 1.0) * ' + (AU.rows - 1).toFixed(1) + ';',
      '  vec3 sky = vec3(0.0);',
      '  for (int k = 0; k < ' + AU.rows + '; k++) sky += max(0.0, 1.0 - abs(xr - float(k))) * u_under[k].xyz;',
      '  vec3 d0 = tbaSrgb(sky);',
      '  fragColor = vec4(v * (1.0 - d0) + d0 * al, al);',
      '}',
      ''].join('\n');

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
    /* the polar lights' program: built the first time a frame asks for it; if it does not build, there are none */
    var ap = null, AL = null, lightsTried = false;
    function drawAurora(U) {
      var A = U.aurora;
      if (!lightsTried) {
        lightsTried = true;
        ap = program(VERT, AURORA_FRAG, ['a']);
        if (ap) { AL = {}; AURORA_UNIFORMS.forEach(function (u) { AL[u[0]] = gl.getUniformLocation(ap, u[1] > 1 ? u[0] + '[0]' : u[0]); }); }
      }
      if (!ap) return false;
      gl.useProgram(ap);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.uniform4f(AL.u_res, U.width, U.height, 0, 0);
      gl.uniform4fv(AL.u_frame, A.frame); gl.uniform4fv(AL.u_frame2, A.frame2); gl.uniform4fv(AL.u_camR, A.camR); gl.uniform4fv(AL.u_camU, A.camU); gl.uniform4fv(AL.u_camF, A.camF);
      gl.uniform4fv(AL.u_pole, A.pole); gl.uniform4fv(AL.u_air, A.air); gl.uniform4fv(AL.u_tint, A.tint);
      gl.uniform4fv(AL.u_colG, A.colG); gl.uniform4fv(AL.u_colR, A.colR); gl.uniform4fv(AL.u_colP, A.colP); gl.uniform4fv(AL.u_dimc, A.dimc);
      gl.uniform4fv(AL.u_under, A.under); gl.uniform4fv(AL.u_sheet, A.sheets);
      /* screened over the sky and its stars: what is there + (1 - what is there) * the lights; the alpha stays */
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_COLOR, gl.ZERO, gl.ONE);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.BLEND);
      return true;
    }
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
      kind: 'webgl', gl: gl, lights: false,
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
        this.lights = U.aurora ? drawAurora(U) : false;       // true when this picture has the polar lights in it
      }
    };
  }

  /* Without WebGL: the same picture from TBASky.render(). `scale` below 1 draws fewer pixels and stretches them. */
  function createCPU(canvas) {
    var ctx = canvas.getContext('2d'), small = null;
    return {
      kind: 'cpu', scale: 1, lights: false,
      draw: function (U) {
        var s = this.scale, w = Math.max(2, Math.round(U.width * s)), h = Math.max(2, Math.round(U.height * s));
        this.lights = !!U.aurora;
        if (s >= 1) { ctx.putImageData(new ImageData(Sky.render(U, null), U.width, U.height), 0, 0); return; }
        /* a smaller picture needs its pixel measures scaled with it */
        var V = {}; for (var k in U) V[k] = U[k];
        V.width = w; V.height = h;
        if (U.view2[0] > 0.5) V.view = [U.view[0] * s, U.view[1] * s, U.view[2] * s, U.view[3]];
        if (U.stars) { V.scene = Sky.merge(U.scene, { pixelScale: (U.scene.pixelScale || 1) * s }); V.stars = Sky.stars(V); }
        if (U.aurora) V.aurora = Sky.aurora(V);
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
     little: the stars shimmer and the polar lights move at about thirty pictures a second, and a followed clock moves
     the sky by itself.

       var sky = TBASkyGL.background(canvas, { scene: { hour: 23, look: 'tba', view: { compass: 270 } } });
       sky.set({ hour: 4 });     // change the scene: only the fields given
       sky.stop();

     options: scene        what to draw (see TBASky.SCENE). Its hour is used as it is ...
              place        ... unless a place is given: { latitude, longitude } follows the real time of day there
              pixelRatio   the most device pixels per CSS pixel to draw at (default 2; the stars are finer at 3)
              fps          pictures a second while the stars shimmer or the lights move (default 30)
     Both stand still for people who ask their system for less motion. A hidden page draws nothing. */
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
      /* alive while the stars shimmer or the polar lights move; without a graphics card the lights are a still picture */
      shimmer = !calm && ((!!U.stars && U.stars.live) || (!!U.aurora && U.aurora.live)) && !(view.kind === 'cpu' && U.aurora); dirty = false; last = now;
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
    AURORA_SHADER: AURORA_SHADER, AURORA_FRAGMENT_WEBGL: AURORA_FRAG, AURORA_FRAGMENT_FLUTTER: AURORA_FLUTTER, AURORA_UNIFORMS: AURORA_UNIFORMS,
    create: function (canvas, opts) { return (!(opts && opts.cpu) && createGL(canvas, opts)) || createCPU(canvas); },
    background: background
  };
  var plainView = api.create;
  api.create = function (canvas, opts) { return withBirds(plainView(canvas, opts)); };
  api.BIRD_VERTEX_WEBGL = BIRD_VERT; api.BIRD_FRAGMENT_WEBGL = BIRD_FRAG;
  return api;
});
