#version 460 core

// Generated from src/sky-gl.js by tools/build.cjs. Do not edit here.
// The polar lights, as a colour with an alpha: draw it over the sky and its stars with an ordinary Paint.

#include <flutter/runtime_effect.glsl>

precision highp float;

out vec4 fragColor;

uniform vec4 u_res;      // width, height in pixels
uniform vec4 u_frame;    // window: the centre of the stars' camera x, y, twice its scale, the horizon line (pixels)
                         // dome:   centre x, centre y, radius (pixels), where the rim starts (share of the radius)
uniform vec4 u_frame2;   // elevation at the top of the frame (deg), curve, one 8-bit step of noise, seed
uniform vec4 u_camR;     // window: the camera's right, up and forward, each in (east, north, up)
uniform vec4 u_camU;     // dome: cos and sin of where north is, in u_camR.xy
uniform vec4 u_camF;
uniform vec4 u_pole;     // towards the pole (east, north), how far the field leans from the vertical, 0 window or 1 dome
uniform vec4 u_air;      // what the air takes per air mass (r, g, b), film grain
uniform vec4 u_tint;     // light, red and pink against the green, how much colour dim light loses
uniform vec4 u_colG;     // the green, the red and the pink, and the colour of dim light (linear, graded)
uniform vec4 u_colR;
uniform vec4 u_colP;
uniform vec4 u_dimc;
uniform vec4 u_under[16];   // the sky under the lights, from the horizon up (linear display values)
uniform vec4 u_sheet[44];   // the curtains, 11 fours each: see TBASky.aurora()

float tbaHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec3 tbaSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
/* where a pixel looks: the slope of its line of sight from the magnetic zenith, its height in the frame, how far it looks up */
bool tbaAuroraLook(vec2 frag, out vec4 o) {
  vec3 d;
  float t;
  if (u_pole.w < 0.5) {
    vec2 pq = vec2(frag.x - u_frame.x, u_frame.y - frag.y) / u_frame.z;
    float k = 2.0 / (1.0 + dot(pq, pq));
    d = k * pq.x * u_camR.xyz + k * pq.y * u_camU.xyz + (k - 1.0) * u_camF.xyz;
    t = (u_frame.w - frag.y) / u_frame.w;
  } else {
    vec2 p = (frag - u_frame.xy) / u_frame.z;
    float rho = max(length(p), 0.000001);
    t = 1.0 - rho / u_frame.w;
    float el = 1.5707963 * pow(max(t, 0.0), u_frame2.y);
    vec2 u = vec2(p.x, -p.y) / rho;
    d = vec3(cos(el) * (u_camR.x * u.x + u_camR.y * u.y), cos(el) * (u_camR.x * u.y - u_camR.y * u.x), sin(el));
  }
  o = vec4(0.0, 0.0, t, d.z);
  if (d.z < 0.001 || t <= 0.0) return false;
  o.xy = d.xy / d.z + u_pole.z * u_pole.xy;
  return true;
}
float tbaAuroraShape(float z, float below, float above) {
  float q = above / below;
  return (1.0 + q) / (exp(min(-z / below, 60.0)) + q * exp(min(z / above, 60.0)));
}
/* frag: pixel position from the top left, y down. Returns what is screened over the picture, and the largest of the three. */
vec4 tbaAurora(vec2 frag) {
  vec4 v;
  vec4 vx;
  vec4 vy;
  if (!tbaAuroraLook(frag, v)) return vec4(0.0);
  vec2 n = u_pole.xy;
  float t = v.z;
  float vv = length(v.xy);
  float vn = dot(v.xy, n);
  if (vn <= 0.03 * vv) return vec4(0.0);
  float cosA = vn / vv;
  float tanA = (v.x * n.y - v.y * n.x) / vn;
  float far = smoothstep(0.001, 0.03, v.w);
  float tx = tanA;
  float ty = tanA;
  if (tbaAuroraLook(frag + vec2(1.0, 0.0), vx)) { float nX = dot(vx.xy, n); if (nX > 0.0) tx = (vx.x * n.y - vx.y * n.x) / nX; }
  if (tbaAuroraLook(frag + vec2(0.0, 1.0), vy)) { float nY = dot(vy.xy, n); if (nY > 0.0) ty = (vy.x * n.y - vy.y * n.x) / nY; }
  float dT = length(vec2(tx - tanA, ty - tanA)) / 1.6;
  float even = 1.0 / (1.0 + tanA * tanA / 6.25);
  float green = 0.0;
  float red = 0.0;
  float pink = 0.0;
  for (int j = 0; j < 4; j++) {
    vec4 s0 = u_sheet[j * 11];
    if (s0.z <= 0.0) continue;
    vec4 s1 = u_sheet[j * 11 + 1];
    vec4 s2 = u_sheet[j * 11 + 2];
    vec4 s3 = u_sheet[j * 11 + 3];
    vec4 s4 = u_sheet[j * 11 + 4];
    vec4 s5 = u_sheet[j * 11 + 5];
    vec4 s6 = u_sheet[j * 11 + 6];
    float Y = s0.x;
    float u = Y * tanA;
    float du = Y * dT;
    if (abs(u) >= 1500.0) continue;
    vec3 f3 = s4.xyz * du;
    vec3 a3 = s3.xyz * even * exp(-f3 * f3);
    vec3 ph = s4.xyz * u + s5.xyz;
    float M = dot(a3, sin(ph));
    float Mu = dot(a3 * s4.xyz, cos(ph));
    float s = (Y + M) / cosA;
    float psi = s / 6371.0;
    float sp = sin(psi);
    float cp = cos(psi);
    float q = cp - sp / vv;
    if (q <= 0.9) continue;
    float h = 6371.0 * (1.0 / q - 1.0);
    if (h >= 700.0) continue;
    float cg = tanA + Mu * (Y / (Y + M)) * (1.0 + tanA * tanA);
    float edge = sqrt(1.0 + cg * cg);
    float path = sqrt(1.0 + vv * vv) * edge / (vv * q);
    path = path / (1.0 + path / 5.0);
    float spread = s0.y * edge * (cp + vv * sp) / (vv * q);
    float below = sqrt(s1.x * s1.x + spread * spread);
    float z = h - s0.w;
    if (z < -14.0 * below) continue;
    vec2 f2 = s6.xy * du;
    vec2 p2 = exp(-f2 * f2) * sin(s6.xy * u + s6.zw);
    float n1 = p2.x + 0.6 * p2.y;
    float n2 = 0.0;
    float nt = 0.0;
    float rayed = 0.0;
    if (s1.w > 0.0) {
      vec4 s7 = u_sheet[j * 11 + 7];
      vec4 s8 = u_sheet[j * 11 + 8];
      vec4 s9 = u_sheet[j * 11 + 9];
      vec4 s10 = u_sheet[j * 11 + 10];
      vec2 b = s10.xy * u + s10.zw;
      float uw = u + 0.5 / s10.x * sin(b.x) + 0.3 / s10.y * sin(b.y);
      float dw = du * (1.0 + 0.5 * cos(b.x) + 0.3 * cos(b.y));
      vec4 f4 = s7 * dw;
      vec4 r4 = s9 * exp(-f4 * f4) * sin(s7 * uw + s8);
      n2 = r4.x + r4.y + r4.z + r4.w;
      nt = r4.x + r4.y;
      rayed = s1.w * clamp(0.7 + 0.5 * n1, 0.2, 1.5) * (0.3 + 0.7 * smoothstep(0.0, 1.5 * s1.y, z));
    }
    float E = s0.z * path * exp(s1.z * n1 + rayed * n2) * s3.w * (1.0 - smoothstep(700.0, 1500.0, abs(u))) * (1.0 - smoothstep(450.0, 700.0, h));
    z += s2.y * nt;
    float above = sqrt(s1.y * s1.y * exp(2.0 * s2.x * nt) + spread * spread);
    green += E * (s1.x + s1.y) / (below + above) * tbaAuroraShape(z, below, above);
    float rb = sqrt(1024.0 + spread * spread);
    float ra = sqrt(5625.0 + spread * spread);
    red += E * s2.z * exp(s2.w * nt) * 107.0 / (rb + ra) * tbaAuroraShape(h - 235.0, rb, ra);
    if (s4.w > 0.0) {
      float pb = sqrt(3.2 + spread * spread);
      float pa = sqrt(16.0 + spread * spread);
      pink += E * exp(rayed * n2) * 5.8 / (pb + pa) * tbaAuroraShape(z + 2.5 * s1.x, pb, pa);
    }
  }
  if (green + red + pink <= 0.0) return vec4(0.0);
  float e = u_frame2.x * pow(t, u_frame2.y);
  float X = 1.0 / (sin(e * 0.01745329252) + 0.50572 * pow(e + 6.07995, -1.6364)) - 1.0;
  vec3 light = u_tint.x * far * (green * u_colG.xyz + u_tint.y * red * u_colR.xyz + u_tint.z * pink * u_colP.xyz) * exp(-u_air.xyz * X);
  float Yl = dot(light, vec3(0.2126, 0.7152, 0.0722));
  float held = Yl > 0.000001 ? 1.8 * (1.0 - exp(-Yl / 1.8)) / Yl : 1.0;
  light *= held;
  Yl *= held;
  light = mix(Yl * u_dimc.xyz, light, 1.0 - u_tint.w * 0.06 / (Yl + 0.06));
  float xr = min(t, 1.0) * 15.0;
  vec3 sky = vec3(0.0);
  for (int k = 0; k < 16; k++) sky += max(0.0, 1.0 - abs(xr - float(k))) * u_under[k].xyz;
  vec3 d0 = tbaSrgb(sky);
  vec3 a = (tbaSrgb(sky + (1.0 - sky) * (1.0 - exp(-light))) - d0) / max(1.0 - d0, vec3(0.0001));
  return vec4(a, max(a.r, max(a.g, a.b)));
}
/* with the noise: its own against banding where the lights are, and the sky's own grain kept whole under them */
vec4 tbaAuroraLayer(vec2 frag) {
  vec4 a = tbaAurora(frag);
  if (a.w <= 0.0) return vec4(0.0);
  float n2 = tbaHash(frag + u_frame2.w + 17.3) + tbaHash(frag + u_frame2.w + 78.9) - 1.0;
  float n1 = tbaHash(frag + u_frame2.w) + tbaHash(frag + u_frame2.w + 61.7) - 1.0;
  return vec4(clamp(a.rgb + n2 * u_frame2.z * smoothstep(0.0, 0.001, a.w) + n1 * u_air.w * a.rgb, 0.0, 1.0), 0.0);
}

void main() {
  vec2 frag = min(FlutterFragCoord().xy, u_res.xy);
  vec3 v = tbaAuroraLayer(frag).rgb;
  float al = max(v.r, max(v.g, v.b));
  float t = u_pole.w < 0.5 ? (u_frame.w - frag.y) / u_frame.w : 1.0 - length((frag - u_frame.xy) / u_frame.z) / u_frame.w;
  float xr = clamp(t, 0.0, 1.0) * 15.0;
  vec3 sky = vec3(0.0);
  for (int k = 0; k < 16; k++) sky += max(0.0, 1.0 - abs(xr - float(k))) * u_under[k].xyz;
  vec3 d0 = tbaSrgb(sky);
  fragColor = vec4(v * (1.0 - d0) + d0 * al, al);
}
