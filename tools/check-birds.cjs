#!/usr/bin/env node
'use strict';
/* The flock of birds, checked. No browser is needed for the first four.

   node tools/check-birds.cjs               all of:
     same      the same moment gives the same flock, however it is reached: asked for straight away, walked to at 24, 30
               and 60 pictures a second, walked backwards, asked for in any order, a round or many rounds later
     loop      a loop closes: its last moment is its first, nothing jumps across the seam; and how far the closing moves a bird
     holds     many flocks, each over its whole round: they stay together, in the frame and above the horizon
     cost      what a moment costs when nothing is known yet, and what a step costs
   node tools/check-birds.cjs --engine      also: the flock in another JavaScript engine, when one is at hand (macOS has one)
   node tools/check-birds.cjs --pictures    also: stills against the frames of a run, drawn in headless Chrome (slower)
   node tools/check-birds.cjs --thorough    more flocks in `holds` (a minute or so)

   Exit code 1 when something is not as it should be. */
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..'), CORE = path.join(ROOT, 'src', 'sky-core.js');
const argv = process.argv.slice(2), has = k => argv.includes('--' + k);
const SIZES = { post: [1080, 1350], story: [1080, 1920], wide: [1920, 1080], square: [1080, 1080], phone: [1170, 2532] };
let failed = 0;
function say(ok, text) { console.log('  ' + (ok ? 'ok   ' : 'NOT  ') + text); if (!ok) failed++; }
/* the model as if it had just been loaded: no flock flown yet */
function fresh() { delete require.cache[require.resolve(CORE)]; return require(CORE); }
function sceneOf(o) {
  return { hour: o.hour === undefined ? 10 : o.hour, view: Object.assign({ compass: 90 }, o.view), timeLoop: o.loop || 0,
    look: { saturation: 1.2, teal: 0.6, glow: 0.25, birds: o.birds === undefined ? 40 : o.birds, birdSize: o.size || 1, birdActivity: o.activity === undefined ? 0.4 : o.activity, birdSeed: o.seed || 1 } };
}
function birdsAt(Sky, o, t) { const sz = SIZES[o.frame || 'post'], U = Sky.frame(Object.assign(sceneOf(o), { time: t }), sz[0], sz[1], 0); return U.birds ? U.birds.data : new Float32Array(0); }
function same(a, b) { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }
function flockOf(Sky, o) { const sz = SIZES[o.frame || 'post'], U = Sky.frame(sceneOf(o), sz[0], sz[1], 0), G = Sky.flockFrame(U); return Sky.flockOf(U, G); }
const fix = (v, n) => v.toFixed(n === undefined ? 2 : n);

/* ---------- same ---------- */
function checkSame() {
  console.log('The same moment, the same flock');
  const cases = [{}, { view: { mode: 'dome' }, frame: 'square' }, { loop: 8, frame: 'story', birds: 25 }, { loop: 45, frame: 'wide', activity: 1, seed: 3 }];
  const moments = [0, 0.4, 7.25, 31.9, 52, 119.99, 239.9, 240, 250.5, 3607.25, -5.5];
  cases.forEach(o => {
    const want = moments.map(t => birdsAt(fresh(), o, t));                      // each asked for with nothing known
    let bad = [];
    [24, 30, 60].forEach(fps => {                                               // walked to, picture by picture
      const Sky = fresh(), stop = 53, got = {};
      for (let i = 0; i <= stop * fps; i++) { const t = i / fps, m = moments.indexOf(t); if (m >= 0) got[m] = birdsAt(Sky, o, t); else if (i % 7 === 0 || fps === 30) birdsAt(Sky, o, t); }
      Object.keys(got).forEach(m => { if (!same(got[m], want[m])) bad.push('at ' + fps + ' pictures a second, time ' + moments[m]); });
    });
    let Sky = fresh();                                                          // backwards, then in a jumble, then again
    for (let m = moments.length - 1; m >= 0; m--) if (!same(birdsAt(Sky, o, moments[m]), want[m])) bad.push('backwards, time ' + moments[m]);
    [5, 2, 9, 0, 7, 3, 10, 1, 8, 4, 6, 5, 5].forEach(m => { if (!same(birdsAt(Sky, o, moments[m]), want[m])) bad.push('in a jumble, time ' + moments[m]); });
    /* a moment and the same moment whole rounds later */
    const S = flockOf(Sky, o), later = [1, 3, 15].every(k => same(birdsAt(Sky, o, 7.25 + k * S.L * (o.loop ? 1 : 1)), birdsAt(Sky, o, 7.25)));
    if (!later) bad.push('whole rounds later');
    say(!bad.length, JSON.stringify(o) + ': ' + moments.length + ' moments, reached six ways' + (bad.length ? ' DIFFER: ' + bad.slice(0, 4).join('; ') : ' and whole rounds later, are the same to the last bit'));
  });
  /* another seed, another number, another size of bird: another flock (the settings are not ignored) */
  const base = birdsAt(fresh(), {}, 12), others = [{ seed: 2 }, { birds: 41 }, { size: 1.5 }, { activity: 0.7 }].every(o => !same(birdsAt(fresh(), o, 12), base));
  say(others, 'another seed, number, size or liveliness gives another flock');
  say(birdsAt(fresh(), { birds: 0 }, 12).length === 0 && fresh().frame(sceneOf({ birds: 0 }), 1080, 1350, 0).birds === null, 'no birds asked for: none made');
}

/* ---------- loop ---------- */
function checkLoop() {
  console.log('A loop closes');
  [{ loop: 6 }, { loop: 8 }, { loop: 12 }, { loop: 20 }, { loop: 45 }, { loop: 600 }, {}].forEach(o => {
    const Sky = fresh(), S = flockOf(Sky, o), L = S.L, n = S.n, dt = 1 / 30;
    const a = new Float64Array(n * 7), b = new Float64Array(n * 7), c = new Float64Array(n * 7), d = new Float64Array(n * 7);
    const closes = same(birdsAt(Sky, o, L), birdsAt(Sky, o, 0)) && same(birdsAt(Sky, o, L + 1.7), birdsAt(Sky, o, 1.7)) && same(birdsAt(Sky, o, 5 * L - 0.3), birdsAt(Sky, o, L - 0.3));
    /* across the seam: the step from the last picture to the first, against the steps on either side of it */
    Sky.flockAt(S, L - 2 * dt, a); Sky.flockAt(S, L - dt, b); Sky.flockAt(S, 0, c); Sky.flockAt(S, dt, d);
    let jolt = 0;
    for (let i = 0; i < n; i++) {
      const o7 = i * 7, s0 = [b[o7] - a[o7], b[o7 + 1] - a[o7 + 1], b[o7 + 2] - a[o7 + 2]], s1 = [c[o7] - b[o7], c[o7 + 1] - b[o7 + 1], c[o7 + 2] - b[o7 + 2]], s2 = [d[o7] - c[o7], d[o7 + 1] - c[o7 + 1], d[o7 + 2] - c[o7 + 2]];
      const mid = [(s0[0] + s2[0]) / 2, (s0[1] + s2[1]) / 2, (s0[2] + s2[2]) / 2], len = Math.hypot(mid[0], mid[1], mid[2]);
      jolt = Math.max(jolt, Math.hypot(s1[0] - mid[0], s1[1] - mid[1], s1[2] - mid[2]) / len);
    }
    /* what the closing does: over the last stretch each bird is eased from where this round took it (main) to where it
       was at the same moment of the lead-in (lead). How far apart those two are, and how fast that moves a bird. */
    const F = S.KF * S.dt; let far = 0, mean = 0, count = 0, close = 1e9, closeFree = 1e9;
    for (let t = L - F + F / 120; t < L; t += Math.max(F / 60, S.dt)) {
      Sky.flockAt(S, t, a);
      const kf = (t / L - Math.floor(t / L)) * S.K, f = kf - Math.min(S.K - 1, Math.floor(kf)), M = S.main, P = S.lead;
      if (kf <= S.K - S.KF) continue;                                           // not in the closing stretch: the lead-in is not read
      for (let i = 0; i < n; i++) {
        const o7 = i * 7; let q = 0;
        for (let j = 0; j < 3; j++) { const pm = M.a[o7 + j] + (M.b[o7 + j] - M.a[o7 + j]) * f, pl = P.a[o7 + j] + (P.b[o7 + j] - P.a[o7 + j]) * f; q += (pl - pm) * (pl - pm); }
        q = Math.sqrt(q) / S.span; far = Math.max(far, q); mean += q; count++;
      }
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) close = Math.min(close, Math.hypot(a[i * 7] - a[j * 7], a[i * 7 + 1] - a[j * 7 + 1], a[i * 7 + 2] - a[j * 7 + 2]) / S.span);
    }
    if (F < L) for (let t = 0; t < L - F; t += Math.max((L - F) / 240, S.dt)) { Sky.flockAt(S, t, a); for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) closeFree = Math.min(closeFree, Math.hypot(a[i * 7] - a[j * 7], a[i * 7 + 1] - a[j * 7 + 1], a[i * 7 + 2] - a[j * 7 + 2]) / S.span); }
    mean /= count;
    const drift = 1.875 * far / F, speed = S.speed / S.span;                    // the easing is fastest halfway: 1.875 times its mean
    say(closes && jolt < 0.05, (o.loop ? 'a loop of ' + o.loop + ' s' : 'no loop') + ' (the flock\'s round: ' + fix(L, 0) + ' s, ' + S.wheels + (S.wheels === 1 ? ' wheel' : ' wheels') + ', ' + fix(speed, 1) + ' wingspans a second): ' +
      (closes ? 'the last moment is the first' : 'DOES NOT CLOSE') + ', the step across the seam is off its neighbours by ' + fix(100 * jolt, 1) + ' %. The closing eases over ' + fix(F, 0) + ' s and moves a bird by ' +
      fix(mean, 1) + ' wingspans on average, ' + fix(far, 1) + ' at most: at its fastest ' + fix(100 * drift / speed, 0) + ' % of the flying speed. Nearest two birds while it does: ' + fix(close) + ' wingspans' + (F < L ? ' (' + fix(closeFree) + ' in the rest of the round)' : ''));
  });
}

/* ---------- holds ---------- */
function checkHolds() {
  console.log('The flock holds together and stays in the sky part of the frame');
  const thorough = has('thorough'), cases = [];
  for (const frame of Object.keys(SIZES)) for (const birds of thorough ? [8, 40, 150, 400] : [12, 40, 150]) for (const activity of [0, 0.4, 1]) for (const loop of thorough ? [0, 6, 8, 12, 20, 45] : [0, 8, 20])
    for (const seed of thorough ? [1, 2, 3, 4] : [1, 2]) for (const mode of ['window', 'dome']) for (const size of thorough ? [1, 2.5] : [1]) {
      if (mode === 'dome' && frame !== 'square') continue;
      if (birds >= 150 && (seed > 1 || (loop === 0 && activity !== 0.4))) continue;                // the large ones take the time
      cases.push({ frame, birds, activity, loop, seed, size, view: mode === 'dome' ? { mode } : { horizon: seed % 2 ? 1 : 0.8 } });
    }
  const worst = { apart: 1, out: 0, below: 0, alone: 0, close: 1e9, bank: 0 }, t0 = Date.now(); let flagged = 0;
  for (const o of cases) {
    const Sky = fresh(), S = flockOf(Sky, o), n = S.n, P = new Float64Array(n * 7), span = S.span;
    let apart = 1, out = 0, below = 0, alone = 0, close = 1e9, bank = 0;
    for (let t = 0; t < S.L; t += Math.max(0.25, S.L / 300)) {
      Sky.flockAt(S, t, P);
      const pol = [0, 0, 0]; let outside = 0;
      for (let i = 0; i < n; i++) {
        const q = i * 7, v = Math.hypot(P[q + 3], P[q + 4], P[q + 5]); pol[0] += P[q + 3] / v / n; pol[1] += P[q + 4] / v / n; pol[2] += P[q + 5] / v / n; bank = Math.max(bank, Math.abs(P[q + 6]) * 180 / Math.PI);
        const depth = S.dome ? P[q + 2] : P[q + 1], k = S.far / depth, sx = P[q] * k, sy = (S.dome ? P[q + 1] : P[q + 2]) * k;
        if ((S.dome ? S.A / 2 - Math.hypot(sx, sy) : Math.min(S.A / 2 - Math.abs(sx), S.B - sy)) < 0) outside++;
        if (!S.dome && sy < 0) below++;
        let near = 1e9; for (let j = 0; j < n; j++) if (j !== i) near = Math.min(near, Math.hypot(P[j * 7] - P[q], P[j * 7 + 1] - P[q + 1], P[j * 7 + 2] - P[q + 2]));
        if (n > 1) { alone = Math.max(alone, near / span); close = Math.min(close, near / span); }
      }
      apart = Math.min(apart, Math.hypot(pol[0], pol[1], pol[2])); out = Math.max(out, outside);
    }
    const flag = apart < 0.8 || out > 0 || below > 0 || alone > 16;
    if (flag) { flagged++; console.log('    ' + JSON.stringify(o) + ': flying the same way ' + fix(apart) + ' (1 = all of them), most outside the frame at once ' + out + ', below the horizon ' + below + ', farthest from its nearest ' + fix(alone, 1) + ' wingspans'); }
    worst.apart = Math.min(worst.apart, apart); worst.out = Math.max(worst.out, out); worst.below = Math.max(worst.below, below); worst.alone = Math.max(worst.alone, alone); worst.close = Math.min(worst.close, close); worst.bank = Math.max(worst.bank, bank);
  }
  say(!flagged, cases.length + ' flocks over their whole rounds (' + fix((Date.now() - t0) / 1000, 1) + ' s): ' + (flagged ? flagged + ' NOT AS THEY SHOULD BE, listed above. ' : '') + 'at the worst moment of the worst flock they fly the same way to ' + fix(worst.apart) +
    ' (1 = all of them), ' + worst.out + ' birds are outside the frame and ' + worst.below + ' below the horizon, a bird is ' + fix(worst.alone, 1) + ' wingspans from its nearest, two come within ' + fix(worst.close) + ', and the steepest bank is ' + fix(worst.bank, 0) + ' degrees');
}

/* ---------- cost ---------- */
function checkCost() {
  console.log('What it costs (this machine, this Node)');
  [12, 40, 150, 400].forEach(birds => {
    let Sky = fresh(), t0 = process.hrtime.bigint();
    const S = flockOf(Sky, { birds }); birdsAt(Sky, { birds }, 0);
    const first = Number(process.hrtime.bigint() - t0) / 1e6, lead = S.steps;
    t0 = process.hrtime.bigint(); birdsAt(Sky, { birds }, S.L - 0.01);
    const whole = Number(process.hrtime.bigint() - t0) / 1e6, steps = S.steps - lead;
    t0 = process.hrtime.bigint(); for (let i = 0; i < 600; i++) birdsAt(Sky, { birds }, 3 + i / 30);
    const run = Number(process.hrtime.bigint() - t0) / 600 / 1e6;
    console.log('  ' + String(birds).padStart(3) + ' birds: the first moment ' + fix(first, 0) + ' ms (' + lead + ' steps of lead-in); the last moment of a round, asked for with nothing known, ' + fix(whole, 0) + ' ms (' + steps +
      ' steps, ' + fix(1000 * whole / steps, 1) + ' microseconds each); a picture that follows the last one, a thirtieth of a second on, ' + fix(run, 3) + ' ms');
  });
}

/* ---------- engine ---------- */
function digest(Sky) {
  const out = [];
  [[{}, 'post'], [{ view: { mode: 'dome' } }, 'square'], [{ loop: 8 }, 'story']].forEach(c => {
    const sz = SIZES[c[1]], sc = sceneOf(c[0]), U = Sky.frame(sc, sz[0], sz[1], 0), S = Sky.flockOf(U, Sky.flockFrame(U)), P = new Float64Array(S.n * 7);
    [0, 13.37, 61.5, S.L - 0.5].forEach(t => { Sky.flockAt(S, t, P); let h = 0x811c9dc5; const bytes = new Uint8Array(P.buffer); for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 16777619); } out.push((h >>> 0).toString(16)); });
  });
  return out.join(' ');
}
function checkEngine() {
  console.log('The same flock in another engine');
  const jsc = ['/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc', '/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc'].find(f => fs.existsSync(f));
  const here = digest(fresh());
  if (!jsc) { console.log('  no other engine found on this machine (looked for JavaScriptCore\'s jsc): not checked. Here: ' + here); return; }
  const tmp = path.join(require('os').tmpdir(), 'tba-sky-birds-' + process.pid + '.js');
  fs.writeFileSync(tmp, 'var self = this;\nload(' + JSON.stringify(path.join(ROOT, 'dist', 'tba-sky.js')) + ');\nvar SIZES = ' + JSON.stringify(SIZES) + ';\n' + sceneOf.toString() + '\n' + digest.toString() + '\nprint(digest(TBASky));\n');
  let there = '';
  try { there = execFileSync(jsc, [tmp], { encoding: 'utf8' }).trim(); } catch (e) { there = 'failed: ' + String(e.message).split('\n')[0]; }
  fs.unlinkSync(tmp);
  /* the bundle as this Node runs it, to tell a stale build from a real difference */
  const vm = require('vm'), box = { atob: atob }; box.self = box; vm.createContext(box); vm.runInContext(fs.readFileSync(path.join(ROOT, 'dist', 'tba-sky.js'), 'utf8'), box);
  const built = digest(box.TBASky);
  say(there === here, 'V8 (this Node) and JavaScriptCore give ' + (there === here ? 'the same flock, bit for bit, at 12 moments of three flocks' : 'DIFFERENT flocks:\n      here  ' + here + '\n      there ' + there));
  if (built !== here) say(false, 'dist/tba-sky.js is not built from this source: run node tools/build.cjs');
}

/* ---------- pictures ---------- */
function checkPictures() {
  console.log('A still against the frames of a run (headless Chrome)');
  const out = path.join(ROOT, 'out', 'check-birds'), render = path.join(__dirname, 'render.cjs'), crypto = require('crypto');
  fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
  const sum = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const look = { saturation: 1.2, teal: 0.6, glow: 0.25, birds: 60, birdSize: 2, dither: 0, grain: 0 }, base = ['--hour', '17.5', '--size', '540x675', '--grain', '0'];
  const run = args => execFileSync(process.execPath, [render].concat(args), { encoding: 'utf8' });
  const scene = extra => JSON.stringify(Object.assign({ look: look, view: { compass: 270 } }, extra));
  run(['frames', '--hold', '--seconds', '2', '--fps', '30', '--scene', scene({}), '--out', path.join(out, 'f30')].concat(base));
  run(['frames', '--hold', '--seconds', '2', '--fps', '60', '--scene', scene({}), '--out', path.join(out, 'f60')].concat(base));
  const f30 = fs.readdirSync(path.join(out, 'f30')).filter(f => /\.png$/.test(f)).sort(), f60 = fs.readdirSync(path.join(out, 'f60')).filter(f => /\.png$/.test(f)).sort();
  let stills = 0, rates = 0; const picks = [0, 7, 31, 59];
  picks.forEach(i => {
    const file = path.join(out, 'still-' + i + '.png');
    run(['still', '--scene', scene({ time: i / 30, timeLoop: 2 }), '--out', file].concat(base));
    if (sum(file) === sum(path.join(out, 'f30', f30[i]))) stills++;
    if (sum(path.join(out, 'f60', f60[2 * i])) === sum(path.join(out, 'f30', f30[i]))) rates++;
  });
  const moves = sum(path.join(out, 'f30', f30[0])) !== sum(path.join(out, 'f30', f30[1]));
  say(f30.length === 60 && f60.length === 120 && stills === picks.length, stills + ' of ' + picks.length + ' stills are, byte for byte, the frame of the 30-a-second run at their moment');
  say(rates === picks.length, rates + ' of ' + picks.length + ' frames of the 60-a-second run are, byte for byte, the frame of the 30-a-second run at the same moment');
  say(moves, 'and the frames of a run differ from one another (the flock moves)');
}

checkSame(); checkLoop(); checkHolds(); checkCost();
if (has('engine')) checkEngine();
if (has('pictures')) checkPictures();
console.log(failed ? failed + ' NOT as it should be.' : 'All as it should be.');
process.exitCode = failed ? 1 : 0;
