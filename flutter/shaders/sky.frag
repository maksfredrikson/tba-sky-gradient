#version 460 core

// Generated from src/sky-gl.js by tools/build.cjs. Do not edit here.

#include <flutter/runtime_effect.glsl>

precision highp float;

out vec4 fragColor;

uniform vec4 u_res;      // width, height in pixels
uniform vec4 u_view;     // window: heading (rad), span (rad), top elevation (deg), horizon (share of height)
                         // dome:   centre x, centre y, radius (pixels), rim (share of radius)
uniform vec4 u_view2;    // 0 window or 1 dome, curve, softness of the fade beyond the horizon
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
  gr = mix(gr, u_ground.xyz, smoothstep(0.0, u_view2.z, below) * u_ground.w);
  /* sRGB, then noise of one 8-bit step against banding, plus grain */
  vec3 srgb = mix(gr * 12.92, 1.055 * pow(max(gr, 0.0), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), gr));
  float n = tbaHash(frag + u_look.w) + tbaHash(frag + u_look.w + 61.7) - 1.0;
  srgb = clamp(srgb + n * (u_look.z / 255.0 + u_look.y), 0.0, 1.0);
  return vec4(srgb * alpha, alpha);
}

void main() {
  fragColor = tbaSky(FlutterFragCoord().xy);
}
