#version 460 core

// Generated from src/sky-gl.js by tools/build.cjs. Do not edit here.

#include <flutter/runtime_effect.glsl>

precision highp float;

out vec4 fragColor;

uniform vec4 u_res;      // width, height in pixels
uniform vec4 u_view;     // window: heading (rad), span (rad), top elevation (deg), horizon (share of height)
                         // dome:   centre x, centre y, radius (pixels), rim (share of radius)
uniform vec4 u_view2;    // 0 window or 1 dome, curve, softness of the fade beyond the horizon, lift of the band (0 off)
uniform vec4 u_sun;      // sin and cos of the sun elevation; dome: unit vector towards the sun on the disc
uniform vec4 u_look;     // -, grain, dither, seed
uniform vec4 u_ground;   // colour beyond the horizon (linear), how much of it
uniform vec4 u_mieK;     // glow: phase constant, g, where the table caps the phase function, strength
uniform vec4 u_tone;     // key, contrast - 1, cd/m2 per unit, strength of the dim-light shift
uniform vec4 u_dim;      // colour of dim light at luminance 1
uniform vec4 u_grade0;   // grade matrix, row by row
uniform vec4 u_grade1;
uniform vec4 u_grade2;
uniform vec4 u_sky[144]; // log colour, [column around the horizon * 16 + height]
uniform vec4 u_mie[16];  // log colour of the glow column

float tbaKernel(float d) {            // Catmull-Rom weight
  d = abs(d);
  if (d < 1.0) return (1.5 * d - 2.5) * d * d + 1.0;
  if (d < 2.0) return ((-0.5 * d + 2.5) * d - 4.0) * d + 2.0;
  return 0.0;
}
float tbaHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

/* The colour of the sky at elevation e (degrees) and angle cosine cphi, after the tone curve, linear. */
vec3 tbaColour(float e, float cphi) {
  float xe = sqrt(clamp(e / 90.0, 0.0, 1.0)) * 15.0;
  float xa = acos(cphi) / 3.14159265359 * 8.0;
  float wa[9];
  for (int k = 0; k < 9; k++) {      // around the horizon: the far half mirrors the near half
    float w = tbaKernel(xa - float(k));
    if (k == 1) w += tbaKernel(xa + 1.0);
    if (k == 7) w += tbaKernel(xa - 9.0);
    wa[k] = w;
  }
  vec3 ls = vec3(0.0);
  vec3 lm = vec3(0.0);
  for (int i = 0; i < 16; i++) {
    float w = tbaKernel(xe - float(i));
    if (i == 0) w += tbaKernel(xe + 1.0);
    if (i == 15) w += tbaKernel(xe - 16.0);
    if (w != 0.0) {                  // only the four heights around this pixel count: the other twelve are skipped
      vec3 row = vec3(0.0);
      for (int k = 0; k < 9; k++) row += wa[k] * u_sky[k * 16 + i].xyz;
      ls += w * row;
      lm += w * u_mie[i].xyz;
    }
  }
  /* the glow close to the sun: the part of the forward peak that the table leaves out */
  float er = e * 0.01745329252;
  float cg = sin(er) * u_sun.x + cos(er) * u_sun.y * cphi;
  float g = u_mieK.y;
  float p0 = u_mieK.x * (1.0 + cg * cg) / pow(1.0 + g * g - 2.0 * g * cg, 1.5);
  float pm = p0 * p0 / (p0 + u_mieK.z) * smoothstep(0.0, 0.70710678, cg) * u_mieK.w;
  vec3 col = exp(ls) + exp(lm) * pm;
  vec3 luma = vec3(0.2126, 0.7152, 0.0722);
  /* dim light: the eye loses colour and shifts to blue */
  float Y = dot(col, luma);
  float rod = dot(col, vec3(0.02, 0.55, 0.43));
  float dimK = (1.0 - smoothstep(-2.5, 0.5, log(max(Y * u_tone.z, 0.000000001)) * 0.4342945)) * u_tone.w;
  col = mix(col, rod * u_dim.xyz, dimK);
  /* contrast: pull brightness towards the dome average, keeping the hue */
  Y = dot(col, luma);
  col *= pow(max(Y, 0.000001) / u_tone.x, u_tone.y);
  /* grade: a channel it pushes below zero (the deepest oranges) is eased in, not cut off, so no crease shows;
     then the way to white for very bright light, then the tone curve */
  vec3 gx = vec3(dot(u_grade0.xyz, col), dot(u_grade1.xyz, col), dot(u_grade2.xyz, col));
  float knee = 0.04 * dot(col, luma);
  vec3 gr = 0.5 * (gx + sqrt(gx * gx + knee * knee));
  float Yg = dot(gr, luma);
  gr = mix(gr, vec3(Yg), Yg * Yg / (Yg * Yg + 9.0));
  gr = 1.0 - exp(-gr);
  return gr;
}

/* OKLab, for the band under the horizon (lift) */
vec3 tbaLab(vec3 c) {
  vec3 l = vec3(dot(c, vec3(0.4122214708, 0.5363325363, 0.0514459929)),
                dot(c, vec3(0.2119034982, 0.6806995451, 0.1073969566)),
                dot(c, vec3(0.0883024619, 0.2817188376, 0.6299787005)));
  l = pow(max(l, 0.0), vec3(1.0 / 3.0));
  return vec3(dot(l, vec3(0.2104542553, 0.7936177850, -0.0040720468)),
              dot(l, vec3(1.9779984951, -2.4285922050, 0.4505937099)),
              dot(l, vec3(0.0259040371, 0.7827717662, -0.8086757660)));
}
vec3 tbaRgb(vec3 lab) {
  vec3 l = vec3(dot(lab, vec3(1.0, 0.3963377774, 0.2158037573)),
                dot(lab, vec3(1.0, -0.1055613458, -0.0638541728)),
                dot(lab, vec3(1.0, -0.0894841775, -1.2914855480)));
  l = l * l * l;
  return clamp(vec3(dot(l, vec3(4.0767416621, -3.3077115913, 0.2309699292)),
                    dot(l, vec3(-1.2684380046, 2.6097574011, -0.3413193965)),
                    dot(l, vec3(-0.0041960863, -0.7034186147, 1.7076147010))), 0.0, 1.0);
}
/* lift (window only, u_view2.w, 0 = off): in the band from groundSoft above the horizon to groundSoft below it,
   the colour keeps at least the lightness and the chroma of a straight path in OKLab from the band's top row to
   its bottom row, so the haze near the horizon does not turn it grey on its way to the ground. Its hue and chroma
   are the two colours' a, b weighted by their chroma: they change smoothly, with no edge where one becomes the
   stronger and no sweep through other hues where the two disagree. */
vec3 tbaLift(vec3 c, float y, float cphi) {
  float top = u_view.w - u_view2.z;
  float s = (y - top) / (2.0 * u_view2.z);
  if (s <= 0.0 || s >= 1.0) return c;
  float et = top > 0.0 ? u_view.z * pow(u_view2.z / u_view.w, u_view2.y) : u_view.z;
  vec3 a = tbaLab(c);
  vec3 b = mix(tbaLab(tbaColour(et, cphi)), tbaLab(mix(tbaColour(0.0, cphi), u_ground.xyz, u_ground.w)), s);
  float ca = length(a.yz);
  float cb = length(b.yz);
  float cs = ca + cb;
  vec2 ab = cs > 0.000000001 ? (a.yz * ca + b.yz * cb) / cs : vec2(0.0);
  vec3 lifted = vec3(max(a.x, b.x), ab);
  return tbaRgb(mix(a, lifted, u_view2.w));
}

/* frag: pixel position from the top left, y down. Returns premultiplied sRGB. */
vec4 tbaSky(vec2 frag) {
  vec2 uv = frag / u_res.xy;
  float e = 0.0;        // elevation above the horizon, degrees
  float cphi = 1.0;     // cosine of the angle around the horizon, away from the sun
  float alpha = 1.0;
  float below = 0.0;    // how far beyond the horizon
  if (u_view2.x < 0.5) {
    float t = (u_view.w - uv.y) / u_view.w;
    if (t > 0.0) e = u_view.z * pow(t, u_view2.y);
    below = max(uv.y - u_view.w, 0.0);
    cphi = cos(u_view.x + (uv.x - 0.5) * u_view.y);
  } else {
    vec2 p = (frag - u_view.xy) / u_view.z;
    float rho = length(p);
    float rh = 1.0 - u_view.w;
    e = 90.0 * pow(max(1.0 - rho / rh, 0.0), u_view2.y);
    below = max(rho - rh, 0.0);
    cphi = dot(p, u_sun.zw) / max(rho, 0.00001);
    alpha = 1.0 - smoothstep(rh, 1.0, rho);
  }
  cphi = clamp(cphi, -1.0, 1.0);
  vec3 gr = tbaColour(e, cphi);
  gr = mix(gr, u_ground.xyz, smoothstep(0.0, u_view2.z, below) * u_ground.w);
  if (u_view2.w > 0.0 && u_view2.x < 0.5) gr = tbaLift(gr, uv.y, cphi);
  /* sRGB, then noise of one 8-bit step against banding, plus grain */
  vec3 srgb = mix(gr * 12.92, 1.055 * pow(max(gr, 0.0), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), gr));
  float n = tbaHash(frag + u_look.w) + tbaHash(frag + u_look.w + 61.7) - 1.0;
  srgb = clamp(srgb + n * (u_look.z / 255.0 + u_look.y), 0.0, 1.0);
  return vec4(srgb * alpha, alpha);
}

void main() {
  fragColor = tbaSky(FlutterFragCoord().xy);
}
