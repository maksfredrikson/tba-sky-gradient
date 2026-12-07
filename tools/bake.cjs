#!/usr/bin/env node
'use strict';
/* TBA Sky: bake the clear-sky table.

   What it computes, for a cloudless atmosphere on a spherical Earth:
   - single scattering by air (Rayleigh) and by a light aerosol haze (Mie), spectrally, 400-700 nm in 10 nm steps
   - absorption by ozone (this is what keeps the zenith blue through twilight: the "blue hour")
   - the Earth's shadow (so the dark band and the pink belt rise opposite the sun at dusk)
   - a multiple-scattering estimate after Hillaire 2020 (keeps twilight from going too dark and too neutral)

   What it stores, for each sun elevation, 9 directions around the horizon and 16 heights above it:
   - "smooth": the sky radiance without the sharp glow close to the sun, as linear sRGB, divided by that moment's
     reference brightness (the geometric mean over the whole dome). The haze's forward peak is capped here, so this
     part alone is a sky with a broad soft brightening towards the sun and no hole where the sun is.
   - "mie": the aerosol in-scatter towards the sun, without its phase function. The runtime multiplies it by the
     rest of the phase function (what the cap took off) per pixel, so the glow around the sun stays crisp at any
     resolution and its strength is a free choice.
   - "lref": the reference brightness itself, in cd/m2, so exposure can be decided at run time
   - "sun": the colour of direct sunlight after the atmosphere (for a sun disc or for lighting clouds later)

   Run:  node tools/bake.cjs                        (a second or two)
         node tools/bake.cjs --haze 10 --alpha 1.3  (more and finer aerosol: whiter horizon, redder sunsets)
         node tools/bake.cjs --haze 1 --alpha 0     (very clean air: deep blue days, lemon-yellow sunsets)
   Writes data/sky-table.bin, data/sky-table.json and src/sky-table.js. */

const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const argv = process.argv.slice(2);
const arg = (name, dflt) => { const i = argv.indexOf('--' + name); return i >= 0 && argv[i + 1] !== undefined ? parseFloat(argv[i + 1]) : dflt; };
const QUICK = argv.includes('--quick');

/* ---------- the atmosphere ---------- */
const DEG = Math.PI / 180;
const Rg = 6360e3, Rt = 6460e3;          // ground and top of the atmosphere, metres from the centre
const HR = 8000, HM = 1200;              // scale heights of air and aerosol
const OBS_ALT = 100;                     // the observer stands 100 m up
const HAZE = arg('haze', 5);             // aerosol amount: 5 = clear air (optical depth about 0.05 at 550 nm), 1 = very clean
const MIE_G = 0.8, MIE_ALBEDO = 0.9;
const MIE_ALPHA = arg('alpha', 1);       // how much more the haze scatters blue than red (Angstrom exponent): 0 = grey
const OZONE_DU = arg('ozone', 300);
const GROUND_ALBEDO = 0.15;
const PEAK_DEG = 30;                     // the glow around the sun is split off at the haze's brightness this far from the sun

const SOLAR = [1.11776, 1.14259, 1.01249, 1.14716, 1.72765, 1.73054, 1.6887, 1.61253, 1.91198, 2.03474, 2.02042, 2.02212,
  1.93377, 1.95809, 1.91686, 1.8298, 1.8685, 1.8931, 1.85149, 1.8504, 1.8341, 1.8345, 1.8147, 1.78158, 1.7533, 1.6965,
  1.68194, 1.64654, 1.6048, 1.52143, 1.55622, 1.5113, 1.474, 1.4482, 1.41018, 1.36775, 1.34188, 1.31429, 1.28303,
  1.26758, 1.2367, 1.2082, 1.18737, 1.14683, 1.12362, 1.1058, 1.07124, 1.04992];            // W/m2/nm, 360..830 nm
const O3XS = [1.18e-27, 2.182e-28, 2.818e-28, 6.636e-28, 1.527e-27, 2.763e-27, 5.52e-27, 8.451e-27, 1.582e-26, 2.316e-26,
  3.669e-26, 4.924e-26, 7.752e-26, 9.016e-26, 1.48e-25, 1.602e-25, 2.139e-25, 2.755e-25, 3.091e-25, 3.5e-25, 4.266e-25,
  4.672e-25, 4.398e-25, 4.701e-25, 5.019e-25, 4.305e-25, 3.74e-25, 3.215e-25, 2.662e-25, 2.238e-25, 1.852e-25, 1.473e-25,
  1.209e-25, 9.423e-26, 7.455e-26, 6.566e-26, 5.105e-26, 4.15e-26, 4.228e-26, 3.237e-26, 2.451e-26, 2.801e-26, 2.534e-26,
  1.624e-26, 1.465e-26, 2.078e-26, 1.383e-26, 7.105e-27];                                   // m2 per molecule, 360..830 nm

const LAM = []; for (let l = 400; l <= 700; l += 10) LAM.push(l);
const NL = LAM.length, DLAM = 10;
const E = new Float64Array(NL), bR = new Float64Array(NL), bMe = new Float64Array(NL), bMs = new Float64Array(NL), bO = new Float64Array(NL);
const cmfX = new Float64Array(NL), cmfY = new Float64Array(NL), cmfZ = new Float64Array(NL);
const lobe = (l, mu, s1, s2) => { const t = (l - mu) / (l < mu ? s1 : s2); return Math.exp(-0.5 * t * t); };
for (let i = 0; i < NL; i++) {
  const l = LAM[i], k = (l - 360) / 10, um = l / 1000;
  E[i] = SOLAR[k];
  bR[i] = 1.24062e-6 * Math.pow(um, -4);
  bMe[i] = HAZE * (5.328e-3 / HM) * Math.pow(um, -MIE_ALPHA);
  bMs[i] = MIE_ALBEDO * bMe[i];
  bO[i] = (OZONE_DU * 2.687e20 / 15000) * O3XS[k];
  /* CIE 1931 colour matching functions, analytic fit of Wyman, Sloan and Shirley 2013 */
  cmfX[i] = 1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2);
  cmfY[i] = 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1);
  cmfZ[i] = 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8);
}
function toRGB(spec, out, o) {            // spectral radiance -> linear sRGB whose luminance is in cd/m2
  let X = 0, Y = 0, Z = 0;
  for (let l = 0; l < NL; l++) { X += spec[l] * cmfX[l]; Y += spec[l] * cmfY[l]; Z += spec[l] * cmfZ[l]; }
  const k = 683 * DLAM; X *= k; Y *= k; Z *= k;
  out[o] = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
  out[o + 1] = -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z;
  out[o + 2] = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;
}
const lum = (a, o) => 0.2126 * a[o] + 0.7152 * a[o + 1] + 0.0722 * a[o + 2];
function intoGamut(a, o) {                // colours outside sRGB: pull towards grey of the same luminance
  const y = lum(a, o), m = Math.min(a[o], a[o + 1], a[o + 2]);
  if (y <= 0) { a[o] = a[o + 1] = a[o + 2] = 0; return; }
  if (m < 0) { const t = y / (y - m); for (let c = 0; c < 3; c++) a[o + c] = y + t * (a[o + c] - y); }
}

const ozone = a => { const t = 1 - Math.abs(a - 25000) / 15000; return t > 0 ? t : 0; };
const phaseR = c => 3 / (16 * Math.PI) * (1 + c * c);
const phaseM = c => 3 / (8 * Math.PI) * ((1 - MIE_G * MIE_G) * (1 + c * c)) / ((2 + MIE_G * MIE_G) * Math.pow(1 + MIE_G * MIE_G - 2 * MIE_G * c, 1.5));
/* The split: of the haze's phase function p, the share p / (p + cap) is "glow" (drawn per pixel at run time), the rest
   stays in the smooth table. It fades out at right angles to the sun, so the far half of the sky is baked whole. */
const MIE_CAP = phaseM(Math.cos(PEAK_DEG * DEG));
const glowShare = c => { const p = phaseM(c), t = Math.min(1, Math.max(0, c / Math.SQRT1_2)); return p / (p + MIE_CAP) * t * t * (3 - 2 * t); };

/* ---------- columns of air, aerosol and ozone from a point towards the sun ---------- */
const NS = QUICK ? 24 : 40;
const sc = new Float64Array(3);
function sunColumns(r, mu, out) {         // r: distance from the centre, mu: cosine of the sun's zenith angle there
  const r2 = r * r;
  if (mu < 0 && r2 * (mu * mu - 1) + Rg * Rg > 0) return false;      // the Earth is in the way
  const L = -r * mu + Math.sqrt(Math.max(0, r2 * (mu * mu - 1) + Rt * Rt));
  let cR = 0, cM = 0, cO = 0;
  const add = (t, dt) => {
    const a = Math.sqrt(r2 + t * t + 2 * r * mu * t) - Rg;
    cR += Math.exp(-a / HR) * dt; cM += Math.exp(-a / HM) * dt; cO += ozone(a) * dt;
  };
  if (mu >= 0) {
    for (let i = 0; i < NS; i++) { const u0 = i / NS, u1 = (i + 1) / NS, t0 = L * u0 * u0, t1 = L * u1 * u1; add(0.5 * (t0 + t1), t1 - t0); }
  } else {                                 // the path dips to its lowest point first: sample densely around it
    const tp = Math.min(L, -r * mu), h = NS >> 1;
    for (let i = 0; i < h; i++) { const v0 = 1 - i / h, v1 = 1 - (i + 1) / h, t0 = tp * (1 - v0 * v0), t1 = tp * (1 - v1 * v1); add(0.5 * (t0 + t1), t1 - t0); }
    for (let i = 0; i < h; i++) { const u0 = i / h, u1 = (i + 1) / h, t0 = tp + (L - tp) * u0 * u0, t1 = tp + (L - tp) * u1 * u1; add(0.5 * (t0 + t1), t1 - t0); }
  }
  out[0] = cR; out[1] = cM; out[2] = cO; return true;
}

/* ---------- multiple scattering table (Hillaire 2020): psi(altitude, sun zenith angle) per wavelength ---------- */
const MS_NA = QUICK ? 12 : 20, MS_DIRS = QUICK ? 32 : 64, MS_STEPS = QUICK ? 20 : 30;
const MS_THETA = [0, 15, 30, 45, 60, 75, 80, 84, 86];
for (let t = 88; t <= 110; t += 1) MS_THETA.push(t);
MS_THETA.push(112, 114, 117, 120, 130, 150, 180);
const MS_NT = MS_THETA.length;
const PSI = new Float64Array(MS_NA * MS_NT * NL);
const msAlt = j => (j === 0 ? 1 : 100e3 * Math.pow(j / (MS_NA - 1), 2));
function bakeMS() {
  const dirs = [];
  for (let m = 0; m < MS_DIRS; m++) { const z = 1 - (2 * m + 1) / MS_DIRS, s = Math.sqrt(1 - z * z), p = m * 2.399963229728653; dirs.push([s * Math.cos(p), s * Math.sin(p), z]); }
  const L2 = new Float64Array(NL), F = new Float64Array(NL), Tv = new Float64Array(NL);
  for (let j = 0; j < MS_NA; j++) for (let k = 0; k < MS_NT; k++) {
    const r = Math.min(Rg + msAlt(j), Rt - 1), th = MS_THETA[k] * DEG, sx = Math.sin(th), sz = Math.cos(th);
    L2.fill(0); F.fill(0);
    for (let m = 0; m < MS_DIRS; m++) {
      const d = dirs[m], mu = d[2], r2 = r * r;
      const dg = r2 * (mu * mu - 1) + Rg * Rg, hit = mu < 0 && dg >= 0;
      const tmax = hit ? -r * mu - Math.sqrt(dg) : -r * mu + Math.sqrt(Math.max(0, r2 * (mu * mu - 1) + Rt * Rt));
      if (!(tmax > 0)) continue;
      let cR = 0, cM = 0, cO = 0;
      for (let i = 0; i < MS_STEPS; i++) {
        let t0, t1;
        if (mu >= 0) { const u0 = i / MS_STEPS, u1 = (i + 1) / MS_STEPS; t0 = tmax * u0 * u0; t1 = tmax * u1 * u1; }
        else { t0 = tmax * i / MS_STEPS; t1 = tmax * (i + 1) / MS_STEPS; }
        const t = 0.5 * (t0 + t1), dt = t1 - t0;
        const px = d[0] * t, py = d[1] * t, pz = r + d[2] * t, rp = Math.sqrt(px * px + py * py + pz * pz), a = Math.max(0, rp - Rg);
        const dR = Math.exp(-a / HR), dM = Math.exp(-a / HM), dO = ozone(a);
        const hR = cR + dR * (t - t0), hM = cM + dM * (t - t0), hO = cO + dO * (t - t0);
        cR += dR * dt; cM += dM * dt; cO += dO * dt;
        const lit = sunColumns(rp, (px * sx + pz * sz) / rp, sc);
        for (let l = 0; l < NL; l++) {
          const tv = Math.exp(-(bR[l] * hR + bMe[l] * hM + bO[l] * hO)), ss = (bR[l] * dR + bMs[l] * dM) * tv * dt;
          F[l] += ss;
          if (lit) L2[l] += ss * Math.exp(-(bR[l] * sc[0] + bMe[l] * sc[1] + bO[l] * sc[2])) / (4 * Math.PI);
        }
      }
      if (hit) {                                                  // light bounced off the ground
        const gx = d[0] * tmax, gz = r + d[2] * tmax, rgd = Math.sqrt(gx * gx + (d[1] * tmax) * (d[1] * tmax) + gz * gz), mug = (gx * sx + gz * sz) / rgd;
        if (mug > 0 && sunColumns(rgd + 1, mug, sc)) for (let l = 0; l < NL; l++) {
          L2[l] += Math.exp(-(bR[l] * (cR + sc[0]) + bMe[l] * (cM + sc[1]) + bO[l] * (cO + sc[2]))) * mug * GROUND_ALBEDO / Math.PI;
        }
      }
    }
    const o = (j * MS_NT + k) * NL;
    for (let l = 0; l < NL; l++) PSI[o + l] = (L2[l] / MS_DIRS) / (1 - Math.min(0.95, F[l] / MS_DIRS));
  }
}
const psi = new Float64Array(NL);
function psiAt(alt, mu) {                  // bilinear in (sqrt altitude, sun zenith angle)
  const fa = Math.sqrt(Math.min(1, Math.max(0, alt / 100e3))) * (MS_NA - 1), ja = Math.min(MS_NA - 2, Math.floor(fa)), wa = fa - ja;
  const th = Math.acos(Math.min(1, Math.max(-1, mu))) / DEG;
  let kt = 0; while (kt < MS_NT - 2 && MS_THETA[kt + 1] < th) kt++;
  const wt = Math.min(1, Math.max(0, (th - MS_THETA[kt]) / (MS_THETA[kt + 1] - MS_THETA[kt])));
  const o00 = (ja * MS_NT + kt) * NL, o01 = o00 + NL, o10 = o00 + MS_NT * NL, o11 = o10 + NL;
  for (let l = 0; l < NL; l++) psi[l] = (1 - wa) * ((1 - wt) * PSI[o00 + l] + wt * PSI[o01 + l]) + wa * ((1 - wt) * PSI[o10 + l] + wt * PSI[o11 + l]);
}

/* ---------- one view ray from the observer ---------- */
const NV = QUICK ? 48 : 96;
const LR = new Float64Array(NL), LM = new Float64Array(NL), LMS = new Float64Array(NL);
function march(elev, phi, sunElev) {
  const r0 = Rg + OBS_ALT, ce = Math.cos(elev), dx = ce * Math.cos(phi), dy = ce * Math.sin(phi), dz = Math.sin(elev);
  const sx = Math.cos(sunElev), sz = Math.sin(sunElev);
  const D = -r0 * dz + Math.sqrt(r0 * r0 * (dz * dz - 1) + Rt * Rt);
  LR.fill(0); LM.fill(0); LMS.fill(0);
  let cR = 0, cM = 0, cO = 0;
  for (let i = 0; i < NV; i++) {
    const u0 = i / NV, u1 = (i + 1) / NV, t0 = D * u0 * u0, t1 = D * u1 * u1, t = 0.5 * (t0 + t1), dt = t1 - t0;
    const px = dx * t, py = dy * t, pz = r0 + dz * t, rp = Math.sqrt(px * px + py * py + pz * pz), a = Math.max(0, rp - Rg);
    const dR = Math.exp(-a / HR), dM = Math.exp(-a / HM), dO = ozone(a);
    const hR = cR + dR * (t - t0), hM = cM + dM * (t - t0), hO = cO + dO * (t - t0);
    cR += dR * dt; cM += dM * dt; cO += dO * dt;
    const mus = (px * sx + pz * sz) / rp, lit = sunColumns(rp, mus, sc);
    psiAt(a, mus);
    for (let l = 0; l < NL; l++) {
      const tv = Math.exp(-(bR[l] * hR + bMe[l] * hM + bO[l] * hO)) * dt;
      LMS[l] += (bR[l] * dR + bMs[l] * dM) * psi[l] * tv;
      if (lit) { const T = tv * Math.exp(-(bR[l] * sc[0] + bMe[l] * sc[1] + bO[l] * sc[2])); LR[l] += dR * T; LM[l] += dM * T; }
    }
  }
  for (let l = 0; l < NL; l++) { LR[l] *= E[l] * bR[l]; LM[l] *= E[l] * bMs[l]; LMS[l] *= E[l]; }
}

/* ---------- the grid ---------- */
const SUN_EL = [-90, -50, -30, -24, -20, -18, -17, -16, -15, -14, -13, -12, -11, -10, -9, -8.5, -8, -7.5, -7, -6.5, -6, -5.5, -5,
  -4.5, -4, -3.5, -3, -2.5, -2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 10, 12, 15, 18, 22, 27, 33, 40, 50, 60, 75, 90];
const NH = SUN_EL.length, NA = 9, NE = 16;
const elevOf = i => 90 * Math.pow(i / (NE - 1), 2);        // degrees: 0, 0.4, 1.6, 3.6, 6.4, 10 ... 90

const t0 = Date.now();
bakeMS();
console.log(`multiple scattering table: ${MS_NA} x ${MS_NT} x ${NL} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

const smooth = new Float32Array(NH * NA * NE * 3), mie = new Float32Array(NH * NE * 3), lref = new Float32Array(NH), sun = new Float32Array(NH * 3);
const spec = new Float64Array(NL), rgb = new Float64Array(3), white = new Float64Array(3);
toRGB(E, white, 0);
const report = [];
for (let hi = 0; hi < NH; hi++) {
  const hs = SUN_EL[hi] * DEG, abs = new Float64Array(NA * NE * 3), mabs = new Float64Array(NE * 3);
  for (let ai = 0; ai < NA; ai++) for (let ei = 0; ei < NE; ei++) {
    const phi = ai * 180 / (NA - 1) * DEG, e = elevOf(ei) * DEG;
    march(e, phi, hs);
    const cg = Math.sin(e) * Math.sin(hs) + Math.cos(e) * Math.cos(hs) * Math.cos(phi);
    const pr = phaseR(cg), pm = phaseM(cg) * (1 - glowShare(cg));
    for (let l = 0; l < NL; l++) spec[l] = pr * LR[l] + pm * LM[l] + LMS[l];
    toRGB(spec, abs, (ai * NE + ei) * 3);
    if (ai === 0) toRGB(LM, mabs, ei * 3);
  }
  /* reference brightness: geometric mean of luminance over the dome, weighted by solid angle */
  let sw = 0, sl = 0;
  for (let ai = 0; ai < NA; ai++) for (let ei = 0; ei < NE; ei++) {
    const e0 = elevOf(Math.max(0, ei - 1)), e1 = elevOf(Math.min(NE - 1, ei + 1));
    const w = Math.cos(elevOf(ei) * DEG) * (e1 - e0) * (ai === 0 || ai === NA - 1 ? 0.5 : 1) + 1e-6;
    sw += w; sl += w * Math.log(1e-6 + Math.max(0, lum(abs, (ai * NE + ei) * 3)));
  }
  const ref = Math.exp(sl / sw); lref[hi] = ref;
  const k = 1 / Math.max(ref, 1e-9);
  for (let i = 0; i < NA * NE; i++) { intoGamut(abs, i * 3); for (let c = 0; c < 3; c++) smooth[(hi * NA * NE + i) * 3 + c] = Math.max(0, abs[i * 3 + c] * k); }
  for (let i = 0; i < NE; i++) { intoGamut(mabs, i * 3); for (let c = 0; c < 3; c++) mie[(hi * NE + i) * 3 + c] = Math.max(0, mabs[i * 3 + c] * k); }
  /* colour of the direct sun through the atmosphere, relative to the sun in space */
  if (sunColumns(Rg + OBS_ALT, Math.sin(hs), sc)) {
    for (let l = 0; l < NL; l++) spec[l] = E[l] * Math.exp(-(bR[l] * sc[0] + bMe[l] * sc[1] + bO[l] * sc[2]));
    toRGB(spec, rgb, 0); intoGamut(rgb, 0);
    for (let c = 0; c < 3; c++) sun[hi * 3 + c] = rgb[c] / lum(white, 0);
  }
  const zen = (0 * NE + NE - 1) * 3, hor = (0 * NE + 2) * 3, anti = ((NA - 1) * NE + 2) * 3;
  report.push({ sunEl: SUN_EL[hi], ref: ref, zenith: lum(abs, zen), sunSide: lum(abs, hor), antiSun: lum(abs, anti) });
}
console.log(`sky table: ${NH} sun elevations x ${NA} azimuths x ${NE} heights in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

/* ---------- checks worth reading ---------- */
const row = r => `${String(r.sunEl).padStart(6)}  ref ${r.ref.toExponential(2)}  zenith ${r.zenith.toExponential(2)}  sun side 1.6deg ${r.sunSide.toExponential(2)}  anti-sun 1.6deg ${r.antiSun.toExponential(2)}`;
console.log('luminance in cd/m2 (literature: day zenith 2e3..8e3; sun at -6: about 1; at -12: about 1e-2..1e-3):');
report.filter(r => [-18, -12, -9, -6, -3, 0, 3, 10, 50, 90].includes(r.sunEl)).forEach(r => console.log(row(r)));
let bad = 0; for (const a of [smooth, mie, lref, sun]) for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i]) || a[i] < 0) bad++;
console.log(bad ? `PROBLEM: ${bad} values are negative or not finite` : 'all values finite and not negative');

/* ---------- write ---------- */
const sunElF = Float32Array.from(SUN_EL);
const parts = [sunElF, lref, smooth, mie, sun];
const bytes = Buffer.concat(parts.map(a => Buffer.from(a.buffer, a.byteOffset, a.byteLength)));
const meta = {
  version: 2, built: new Date().toISOString().slice(0, 10),
  nSun: NH, nAz: NA, nEl: NE, azStepDeg: 180 / (NA - 1), elevation: '90 * (i / 15)^2 degrees',
  mieG: MIE_G, mieCap: MIE_CAP, peakDeg: PEAK_DEG,
  layout: 'Float32 little-endian: sunEl[nSun], lref[nSun], smooth[nSun*nAz*nEl*3], mie[nSun*nEl*3], sun[nSun*3]',
  atmosphere: { haze: HAZE, mieAlpha: MIE_ALPHA, ozoneDU: OZONE_DU, groundAlbedo: GROUND_ALBEDO, observerAltM: OBS_ALT, topKm: (Rt - Rg) / 1000, quick: QUICK },
  bytes: bytes.length
};
fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'data', 'sky-table.bin'), bytes);
fs.writeFileSync(path.join(ROOT, 'data', 'sky-table.json'), JSON.stringify(meta, null, 2) + '\n');
fs.writeFileSync(path.join(ROOT, 'src', 'sky-table.js'),
  '/* Generated by tools/bake.cjs. Do not edit: run the bake again. */\n' +
  '(function (root) {\n  var T = { meta: ' + JSON.stringify(meta) + ',\n    b64: "' + bytes.toString('base64') + '" };\n' +
  "  if (typeof module === 'object' && module.exports) module.exports = T; else root.TBASkyTable = T;\n})(typeof self !== 'undefined' ? self : this);\n");
console.log(`wrote data/sky-table.bin (${bytes.length} bytes), data/sky-table.json, src/sky-table.js`);
