#!/usr/bin/env node
'use strict';
/* The flock of birds, checked. No browser is needed for the first five.

   node tools/check-birds.cjs               all of:
     same      the same moment gives the same flock, however it is reached: asked for straight away, walked to at 24, 30
               and 60 pictures a second, walked backwards, asked for in any order, a round or many rounds later
     loop      a loop closes: its last moment is its first, nothing jumps across the seam; and how far the closing moves a bird
     holds     many flocks, each over its whole round: they stay together, in the frame and above the horizon
     cost      what a moment costs when nothing is known yet, and what a step costs
     odd       frames and scenes nobody would ask for on purpose (no height, a size or a loop without end): the model
               comes back from each of them
   node tools/check-birds.cjs --engine      also: the flock in another JavaScript engine, when one is at hand (macOS has one)
   node tools/check-birds.cjs --pictures    also: stills against the frames of a run, drawn in headless Chrome (slower)
   node tools/check-birds.cjs --only=loop   one of them: same, loop, holds, cost or odd
   node tools/check-birds.cjs --thorough    nine times as many flocks in `holds` (ten minutes or so)
   node tools/check-birds.cjs --chaos=0     every flock at that looseness (the look's birdChaos, 0 to 1). Without it the
                                            flocks are flown at 0.5, the default, and some at 0 and at 1

   A flock that is not loose (birdChaos 0) is held to staying one body. A loose one is meant to break in two and close
   up: it is held to two bodies (a third group of five birds or more for no longer than it takes to fly its own
   length), to being one again when a break is over, and to few stragglers.

   Exit code 1 when something is not as it should be. */
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..'), CORE = path.join(ROOT, 'src', 'sky-core.js');
const argv = process.argv.slice(2), has = k => argv.includes('--' + k);
const asked = (argv.find(a => a.indexOf('--chaos=') === 0) || '').slice(8), CHAOS = asked === '' ? null : Math.max(0, Math.min(1, +asked));
/* the looseness a flock of the checks is flown at: the one asked for, else its own, else the default */
function loose(o) { return CHAOS !== null ? Object.assign({}, o, { chaos: CHAOS }) : o; }
const SIZES = { post: [1080, 1350], story: [1080, 1920], wide: [1920, 1080], square: [1080, 1080], phone: [1170, 2532] };
let failed = 0;
function say(ok, text) { console.log('  ' + (ok ? 'ok   ' : 'NOT  ') + text); if (!ok) failed++; }
/* the model as if it had just been loaded: no flock flown yet. (The one loaded before is let go of here too: Node
   keeps every module a file has asked for, and thousands of models are more memory than a machine has.) */
function fresh() {
  const id = require.resolve(CORE), old = require.cache[id], at = old ? module.children.indexOf(old) : -1;
  if (at >= 0) module.children.splice(at, 1);
  delete require.cache[id];
  return require(CORE);
}
function sceneOf(o) {
  return { hour: o.hour === undefined ? 10 : o.hour, view: Object.assign({ compass: 90 }, o.view), timeLoop: o.loop || 0,
    look: { saturation: 1.2, teal: 0.6, glow: 0.25, birds: o.birds === undefined ? 40 : o.birds, birdSize: o.size || 1, birdActivity: o.activity === undefined ? 0.4 : o.activity, birdChaos: o.chaos === undefined ? 0.5 : o.chaos, birdSeed: o.seed || 1,
      birdAt: o.at && o.at[0] !== null ? [o.at[0], o.at[1]] : null, birdRange: o.at ? o.at[2] : 1 } };
}
function birdsAt(Sky, o, t) { const sz = SIZES[o.frame || 'post'], U = Sky.frame(Object.assign(sceneOf(o), { time: t }), sz[0], sz[1], 0); return U.birds ? U.birds.data : new Float32Array(0); }
function same(a, b) { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }
function flockOf(Sky, o) { const sz = SIZES[o.frame || 'post'], U = Sky.frame(sceneOf(o), sz[0], sz[1], 0), G = Sky.flockFrame(U); return Sky.flockOf(U, G); }
const fix = (v, n) => v.toFixed(n === undefined ? 2 : n);

/* ---------- same ---------- */
function checkSame() {
  console.log('The same moment, the same flock');
  const cases = [{}, { view: { mode: 'dome' }, frame: 'square' }, { loop: 8, frame: 'story', birds: 25, chaos: 1 }, { loop: 45, frame: 'wide', activity: 1, seed: 3, chaos: 0 }, { birds: 300, activity: 0.7, frame: 'square', chaos: 1 }].map(loose);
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
  const base = birdsAt(fresh(), {}, 12), others = [{ seed: 2 }, { birds: 41 }, { size: 1.5 }, { activity: 0.7 }, { chaos: 0.4 }, { chaos: 0 }].every(o => !same(birdsAt(fresh(), o, 12), base));
  say(others, 'another seed, number, size, liveliness or looseness gives another flock');
  say(birdsAt(fresh(), { birds: 0 }, 12).length === 0 && fresh().frame(sceneOf({ birds: 0 }), 1080, 1350, 0).birds === null, 'no birds asked for: none made');
  /* a small preview is a pixel or so off its frame's proportions, and must still get the frame's own flock: every
     preview from 100 pixels on its shorter side up to the frame, its longer side rounded either way */
  const Sky = fresh(), FORMATS = Object.assign({ 'store65': [1242, 2688], 'store69': [1260, 2736], '4:3': [1600, 1200], '3:2': [1500, 1000], '16:10': [1600, 1000], '2:1': [2000, 1000], '1.91:1': [1200, 628], '20:9': [1080, 2400] }, SIZES);
  let off = [], nearest = Infinity;
  Object.keys(FORMATS).forEach(name => {
    const W = FORMATS[name][0], H = FORMATS[name][1], short = Math.min(W, H), long = Math.max(W, H), want = Sky.flockShape(W, H);
    for (let s = 100; s <= short; s++) for (const l of [Math.floor(s * long / short), Math.ceil(s * long / short)]) {
      if (Sky.flockShape(W > H ? l : s, W > H ? s : l) !== want) { off.push(name + ' at ' + (W > H ? l + 'x' + s : s + 'x' + l)); break; }
    }
    let step = Sky.BIRD.shapes[0];                                              // how far the format is from a step of the ladder
    for (; step < long / short * 2; step *= Sky.BIRD.shapes[1]) nearest = Math.min(nearest, Math.abs(long / short / step - 1));
  });
  const post = (w, h) => { const U = Sky.frame(sceneOf({}), w, h, 0); return Sky.flockOf(U, Sky.flockFrame(U)); };
  say(!off.length && post(1080, 1350) === post(521, 651) && post(1080, 1350) === post(239, 300), Object.keys(FORMATS).length + ' formats: a preview of 100 pixels or more gets the flock of its frame' + (off.length ? ' NOT SO: ' + off.slice(0, 6).join('; ') : ' (the nearest format is ' + fix(nearest * 100, 1) + ' in a hundred from a step of the shapes)'));
}

/* ---------- loop ---------- */
function checkLoop() {
  console.log('A loop closes');
  [{ loop: 4 }, { loop: 6, chaos: 1 }, { loop: 8 }, { loop: 12, chaos: 0 }, { loop: 20 }, { loop: 45, chaos: 1 }, { loop: 600 }, {}, { chaos: 0 }, { loop: 20, birds: 800, activity: 0.7 }, { loop: 30, birds: 800, activity: 0.6, chaos: 1 }].map(loose).forEach(o => {
    const Sky = fresh(), S = flockOf(Sky, o), L = S.L, n = S.n, dt = 1 / 30, pair = Sky.flockPairs(S);
    const a = new Float64Array(n * 7), b = new Float64Array(n * 7), c = new Float64Array(n * 7), d = new Float64Array(n * 7);
    const closes = same(birdsAt(Sky, o, L), birdsAt(Sky, o, 0)) && same(birdsAt(Sky, o, L + 1.7), birdsAt(Sky, o, 1.7)) && same(birdsAt(Sky, o, 5 * L - 0.3), birdsAt(Sky, o, L - 0.3));
    /* across the seam: the step from the last picture to the first, against the steps on either side of it. At the
       end of a round a bird has taken the place of its partner (flockPairs), so its step across the seam ends where
       its partner begins the round, and the step after that is its partner's. The flock moves in straight lines
       between its steps, so every step of the simulation shows as a small bend in a bird's path: the seam is held
       against that, the same measure at twenty-four other steps of the round. In the flock's space it is a share of the
       step; in the picture, pixels of every point a bird is drawn through (wing tips, wrists, shoulders, tail,
       head) and its widths, and the step of its colour. */
    const N = Sky.BIRD.numbers;
    function bend(tb, pr) {
      Sky.flockAt(S, tb - 2 * dt, a); Sky.flockAt(S, tb - dt, b); Sky.flockAt(S, tb, c); Sky.flockAt(S, tb + dt, d);
      const r = { jolt: 0, px: 0, shade: 0, step: 0, whole: true };
      for (let i = 0; i < n; i++) {
        const o7 = i * 7, p7 = (pr ? pr[i] : i) * 7, s0 = [b[o7] - a[o7], b[o7 + 1] - a[o7 + 1], b[o7 + 2] - a[o7 + 2]], s1 = [c[p7] - b[o7], c[p7 + 1] - b[o7 + 1], c[p7 + 2] - b[o7 + 2]], s2 = [d[p7] - c[p7], d[p7 + 1] - c[p7 + 1], d[p7 + 2] - c[p7 + 2]];
        const mid = [(s0[0] + s2[0]) / 2, (s0[1] + s2[1]) / 2, (s0[2] + s2[2]) / 2], len = Math.hypot(mid[0], mid[1], mid[2]);
        r.jolt = Math.max(r.jolt, Math.hypot(s1[0] - mid[0], s1[1] - mid[1], s1[2] - mid[2]) / len);
      }
      const da = birdsAt(Sky, o, tb - 2 * dt), db = birdsAt(Sky, o, tb - dt), dc = birdsAt(Sky, o, tb), dd = birdsAt(Sky, o, tb + dt);
      r.whole = da.length === n * N && db.length === n * N && dc.length === n * N && dd.length === n * N;
      if (r.whole) for (let i = 0; i < n; i++) for (let j = 0; j < N; j++) {
        const q = i * N + j, w = (pr ? pr[i] : i) * N + j, s0 = db[q] - da[q], s1 = dc[w] - db[q], s2 = dd[w] - dc[w], off = Math.abs(s1 - (s0 + s2) / 2);
        if (j < 20) { r.px = Math.max(r.px, off); r.step = Math.max(r.step, Math.abs(s1)); } else r.shade = Math.max(r.shade, off);
      }
      return r;
    }
    const seam = bend(L, pair), other = { jolt: 0, px: 0 };
    for (let m = 1; m <= 24; m++) { const r = bend(Math.round(S.K * m / 25) * S.dt, null); other.jolt = Math.max(other.jolt, r.jolt); other.px = Math.max(other.px, r.px); }
    const even = seam.whole && seam.jolt <= Math.max(2 * other.jolt, 0.02) && seam.px <= Math.max(1.5 * other.px, 0.1) && seam.shade < 0.01;
    /* what the closing does: over the last stretch each bird is eased from where this round took it (main) to where
       its partner was at the same moment of the lead-in (lead). How far apart those two are, how fast that moves a
       bird, and how near two birds come while it lasts, against the rest of the round. */
    const F = S.KF * S.dt; let far = 0, mean = 0, count = 0, close = 1e9, closeFree = 1e9, nearest = 0, nearestFree = 0, moments = 0, momentsFree = 0;
    function spacing() {                                                        // the nearest two birds, and the mean distance of a bird to its nearest, in wingspans
      let least = 1e9, sum = 0;
      for (let i = 0; i < n; i++) { let q = 1e9; for (let j = 0; j < n; j++) if (j !== i) q = Math.min(q, Math.hypot(a[i * 7] - a[j * 7], a[i * 7 + 1] - a[j * 7 + 1], a[i * 7 + 2] - a[j * 7 + 2])); least = Math.min(least, q); sum += q / n; }
      return [least / S.span, sum / S.span];
    }
    const every = n > 400 ? 4 : 1;
    for (let t = L - F + F / 120; t < L; t += every * Math.max(F / 60, S.dt)) {
      Sky.flockAt(S, t, a);
      const kf = (t / L - Math.floor(t / L)) * S.K, f = kf - Math.min(S.K - 1, Math.floor(kf)), M = S.main, P = S.lead;
      if (kf <= S.K - S.KF) continue;                                           // not in the closing stretch: the lead-in is not read
      for (let i = 0; i < n; i++) {
        const o7 = i * 7, p7 = pair[i] * 7; let q = 0;
        for (let j = 0; j < 3; j++) { const pm = M.a[o7 + j] + (M.b[o7 + j] - M.a[o7 + j]) * f, pl = P.a[p7 + j] + (P.b[p7 + j] - P.a[p7 + j]) * f; q += (pl - pm) * (pl - pm); }
        q = Math.sqrt(q) / S.span; far = Math.max(far, q); mean += q; count++;
      }
      const sp = spacing(); close = Math.min(close, sp[0]); nearest += sp[1]; moments++;
    }
    if (F < L) for (let t = 0; t < L - F; t += every * Math.max((L - F) / 240, S.dt)) { Sky.flockAt(S, t, a); const sp = spacing(); closeFree = Math.min(closeFree, sp[0]); nearestFree += sp[1]; momentsFree++; }
    mean /= count; nearest /= moments; nearestFree /= Math.max(1, momentsFree);
    const drift = 1.875 * far / F, speed = S.speed / S.span;                    // the easing is fastest halfway: 1.875 times its mean
    say(closes && even, (o.loop ? 'a loop of ' + o.loop + ' s' : 'no loop') + (o.birds ? ', ' + o.birds + ' birds' : '') + ', looseness ' + (o.chaos === undefined ? 0.5 : o.chaos) + ' (the flock\'s round: ' + fix(L, 0) + ' s, ' + S.wheels + (S.eights ? ' eight' : ' wheel') + (S.wheels === 1 ? '' : 's') + ', ' + fix(speed, 1) + ' wingspans a second): ' +
      (closes ? 'the last moment is the first' : 'DOES NOT CLOSE') + ', the step across the seam is off its neighbours by ' + fix(100 * seam.jolt, 1) + ' % (at other steps of the round: up to ' + fix(100 * other.jolt, 1) + ' %)' +
      (seam.whole ? ', in the picture by ' + fix(seam.px, 2) + ' px at most (elsewhere up to ' + fix(other.px, 2) + '; a step is up to ' + fix(seam.step, 1) + ' px) and ' + fix(seam.shade, 4) + ' in colour' : ', NOT ALL BIRDS IN THE PICTURE') +
      '. The closing eases over ' + fix(F, 0) + ' s and moves a bird by ' + fix(mean, 1) + ' wingspans on average, ' + fix(far, 1) + ' at most: at its fastest ' + fix(100 * drift / speed, 0) + ' % of the flying speed. While it does a bird is ' + fix(nearest) + ' wingspans from its nearest on average and the nearest two are ' + fix(close) + ' apart' +
      (F < L ? ' (' + fix(nearestFree) + ' and ' + fix(closeFree) + ' in the rest of the round)' : ''));
  });
  /* a loop too short for a flock to close is flown as if there were none: the same flight, at the flock's own pace */
  const Sky = fresh(), short = Sky.BIRD.short;
  say([0.5, 1, 2, short - 0.01].every(loop => flockOf(Sky, { loop }) === flockOf(Sky, {}) && same(birdsAt(Sky, { loop }, 7.25), birdsAt(Sky, {}, 7.25))) && flockOf(Sky, { loop: short }).L === short,
    'a loop under ' + short + ' s is too short to close: it is flown as no loop, and one of ' + short + ' s is the shortest that closes');
}

/* ---------- holds ---------- */
/* placed: the same flocks, fewer of them, each given a place in its frame (the look's birdAt and birdRange): held to
   all of the above, and to staying about the place it is given */
const PLACE_MOST = 2;       // the middle of a placed flock no farther than this from the middle of its room, in the room's own reach to a side
const PLACES = [[0.25, 0.3, 1], [0.75, 0.3, 0.5], [0.5, 0.2, 0], [0.2, 0.6, 0], [0.8, 0.75, 0.3], [0.5, 0.5, 0.4], [0, 0, 1], [1, 1, 0], [0.5, 0.9, 0.6], [null, null, 0.3]];
function checkHolds(placed) {
  console.log(placed ? 'A flock that is given a place keeps to it, holds together and stays in the sky part of the frame' : 'The flock holds together and stays in the sky part of the frame');
  const thorough = has('thorough'), cases = [];
  for (const frame of Object.keys(SIZES)) for (const birds of thorough ? [8, 40, 150, 400] : [12, 40, 150]) for (const activity of [0, 0.4, 1]) for (const loop of thorough ? [0, 4, 6, 8, 12, 20, 45] : [0, 4, 8, 20])
    for (const seed of thorough ? [1, 2, 3, 4] : [1, 2]) for (const mode of ['window', 'dome']) for (const size of thorough ? [1, 1.6, 2.5, 4] : seed === 1 ? [1, 2.5] : [1]) {
      if (mode === 'dome' && frame !== 'square') continue;
      if (birds >= 150 && (seed > 1 || (loop === 0 && activity !== 0.4))) continue;                // the large ones take the time
      cases.push({ frame, birds, activity, loop, seed, size, view: mode === 'dome' ? { mode } : { horizon: seed === 3 ? 0.5 : seed % 2 ? 1 : 0.8 } });   // the horizon at the bottom edge, a little above it, halfway up
    }
  /* and the large ones, which are what the flight is for: a few, because each takes seconds */
  for (const big of thorough ? [[800, 0, 0, 'post'], [800, 0.4, 0, 'post'], [800, 1, 0, 'post'], [800, 1, 20, 'square'], [800, 0.4, 12, 'story'], [800, 1, 45, 'wide'], [2000, 0.4, 0, 'post'], [2000, 1, 0, 'post'], [2000, 1, 20, 'post'], [2000, 1, 0, 'square'], [2000, 0.7, 30, 'wide'], [2000, 1, 0, 'story']]
    : [[800, 0.4, 0, 'post'], [800, 1, 20, 'square'], [2000, 1, 0, 'post'], [2000, 1, 20, 'post']]) {
    cases.push({ frame: big[3], birds: big[0], activity: big[1], loop: big[2], seed: 1, size: 1, view: big[3] === 'square' ? { mode: 'dome' } : { horizon: 1 } });
    if (thorough && big[0] === 800) cases.push({ frame: big[3], birds: big[0], activity: big[1], loop: big[2], seed: 2, size: 2.5, view: { horizon: 0.8 } });
  }
  /* how loose each is flown: as it is by default, as loose as it gets and not at all, in turn; or all of them as --chaos= says */
  cases.forEach((o, i) => { o.chaos = CHAOS !== null ? CHAOS : [0.5, 1, 0, 0.5, 1][i % 5]; });
  if (placed) { const every = thorough ? 2 : 4, kept = cases.filter((o, i) => i % every === 1); cases.length = 0; kept.forEach((o, i) => { o.at = PLACES[i % PLACES.length]; cases.push(o); }); }
  const kept = { far: 0, farUp: 0, mean: 0, who: null, shrunk: 0, least: 1e9 };
  const tally = () => ({ n: 0, flagged: 0, whole: 0, nearly: 0, apart: 1, away: 0, awayMean: 0, out: 0, below: 0, alone: 0, lone: 0, close: 1e9, bank: 0, who: null });
  const one = tally(), free = Object.assign(tally(), { cut: 0, cuts: 0, two: 0, bodies: 0, threes: 0, strays: 0, strayOf: 0, way: 1, back: [], all: 0, some: 0, none: 0 }), t0 = Date.now();
  /* one model flies them all: a flock is the same flock however it is come by (that is the first check), and the
     model keeps only the last few */
  const Sky = fresh();
  for (const o of cases) {
    const S = flockOf(Sky, o), n = S.n, P = new Float64Array(n * 7), span = S.span, of = new Int32Array(n), size = new Int32Array(n), near = new Float64Array(n), unit = new Float64Array(n * 3), head = new Float64Array(n * 3), with1 = new Int32Array(n);
    const root = i => { while (of[i] !== i) { of[i] = of[of[i]]; i = of[i]; } return i; };
    /* a loose flock: its breaks, and after each the time it takes to fly its own length (two half-lengths, the measure
       of time here: S.lagT) for the two parts to be one body again; a body is three birds that go by each other, or
       one bird in twenty-five of a large flock; and a third body beside the two parts is five birds or more (up to
       four birds by themselves are stragglers, here as anywhere) */
    const loose = S.loose > 0, cuts = S.cuts, big = Math.max(3, 0.04 * n), part = Math.max(5, 0.04 * n), settle = 2 * S.lagT, back = cuts.map(() => -1), w = loose ? free : one, every = n > 400 ? 1 : 0.25;
    let apart = 1, away = 0, awayMean = 0, moments = 0, out = 0, below = 0, alone = 0, close = 1e9, bank = 0, bodies = 0, strays = 0, two = false, way = 1, ease = 0, steps = 0, three = 0, threes = 0;
    let farX = 0, farY = 0, sumX = 0, sumY = 0, seen = 0;
    for (let t = 0; t < S.L; t += every) {
      Sky.flockAt(S, t, P);
      const open = cuts.some(c => t > c.from && t < c.to + settle), pol = [0, 0, 0], link = S.reach * S.reach; let outside = 0, midX = 0, midY = 0;
      for (let i = 0; i < n; i++) {
        const q = i * 7, v = Math.hypot(P[q + 3], P[q + 4], P[q + 5]);
        of[i] = i; size[i] = 0; near[i] = 1e30; with1[i] = 1;
        for (let c = 0; c < 3; c++) { unit[i * 3 + c] = head[i * 3 + c] = P[q + 3 + c] / v; pol[c] += P[q + 3 + c] / v / n; }
      }
      for (let i = 0; i < n; i++) {
        const q = i * 7; bank = Math.max(bank, Math.abs(P[q + 6]) * 180 / Math.PI);
        const depth = S.dome ? P[q + 2] : P[q + 1], k = S.far / depth, sx = P[q] * k, sy = (S.dome ? P[q + 1] : P[q + 2]) * k;
        if ((S.dome ? S.A / 2 - Math.hypot(sx, sy) : Math.min(S.A / 2 - Math.abs(sx), S.B - sy)) < 0) outside++;
        if (!S.dome && sy < 0) below++;
        midX += sx / n; midY += sy / n;
        /* the birds a bird goes by are the ones within reach of it (S.near, and up to a quarter more while a loose
           flock is given more room: S.reach): two that near belong to one body */
        for (let j = i + 1; j < n; j++) {
          const r = j * 7, dx = P[r] - P[q], dy = P[r + 1] - P[q + 1], dz = P[r + 2] - P[q + 2], d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < near[i]) near[i] = d2; if (d2 < near[j]) near[j] = d2;
          if (d2 < link) {
            const a = root(i), b = root(j); if (a !== b) of[a] = b;
            with1[i]++; with1[j]++;
            for (let c = 0; c < 3; c++) { head[i * 3 + c] += unit[j * 3 + c]; head[j * 3 + c] += unit[i * 3 + c]; }
          }
        }
      }
      /* the birds near a bird fly its way: how long the sum of their headings and its own is, against their number
         (1 = all the same way), on average over the flock. A long stream bends through a turn, so its head and its
         tail fly different ways and are meant to; a flock that mills has birds side by side that do. */
      let body = 0, second = 0, count = 0, parts = 0, alike = 0;
      for (let i = 0; i < n; i++) {
        size[root(i)]++; alike += Math.hypot(head[i * 3], head[i * 3 + 1], head[i * 3 + 2]) / with1[i] / n;
        if (n > 1) { const d = Math.sqrt(near[i]) / span; alone = Math.max(alone, d); close = Math.min(close, d); }
      }
      way = Math.min(way, alike);
      /* a flock with a place: how far its middle is from the middle of the room it is led in, in that room's own reach */
      if (S.placed) { farX = Math.max(farX, Math.abs(midX - S.placed.x) / S.placed.wide); farY = Math.max(farY, Math.abs(midY - S.placed.y) / Math.max(S.placed.tall, 1e-9)); sumX += midX; sumY += midY; seen++; }
      for (let i = 0; i < n; i++) if (size[i]) {
        if (size[i] > body) { second = body; body = size[i]; } else if (size[i] > second) second = size[i];
        if (size[i] >= big) count++;
        if (size[i] >= part) parts++;
      }
      if (second < big) second = 0;
      count = Math.min(count, 2) + Math.max(0, parts - 2);                                               // the two largest, and what else is a body by itself
      bodies = Math.max(bodies, count); out = Math.max(out, outside);
      three = count > 2 ? three + every : 0; threes = Math.max(threes, three / S.lagT);                   // more than two bodies: for how long on end
      if (open) { strays = Math.max(strays, n - body - second); if (second) two = true; }                // in a break: the birds that are in neither part
      else { away = Math.max(away, 1 - body / n); awayMean += 1 - body / n; moments++; apart = Math.min(apart, Math.hypot(pol[0], pol[1], pol[2])); }
      cuts.forEach((c, i) => { if (back[i] < 0 && t >= c.to && (i + 1 >= cuts.length || t < cuts[i + 1].from) && n - body <= Math.max(1.5, 0.02 * n)) back[i] = (t - c.to) / S.lagT; });
      if (loose) { ease += S.eased; steps++; }
    }
    awayMean /= Math.max(1, moments);
    w.n++; if (away === 0) w.whole++; else if (away <= 0.05) w.nearly++;
    /* not as it should be: the flock in two, which is more than a quarter of the birds and more than four of them
       away from the body at some moment (up to four are stragglers, and a flock of eight has no smaller part), or
       one bird in thirty away over the whole round; a bird alone, three half-widths of the flock from any other; a
       flock that mills, its birds flying every way; a bird outside the frame or under the horizon. A loose flock is
       held to that outside its breaks (and from the time it flies its own length after each); and to two bodies (a
       third, of five birds or more, for no longer on end than it flies its own length, and never a fourth), to no
       more than a tenth of its birds, if that is over four, in neither part of a break, to being one body again before its next break or the
       end of its round, and to birds that are near each other flying the same way (a long stream bends through a
       turn, so its head and its tail do not, and are not meant to). */
    const lone = alone * span / S.wide, never = back.filter(v => v < 0).length;
    if (S.placed) {
      const off = Math.hypot((sumX / seen - S.placed.x) / S.placed.wide, (sumY / seen - S.placed.y) / Math.max(S.placed.tall, 1e-9));
      if (farX > kept.far) { kept.far = farX; kept.who = o; } kept.farUp = Math.max(kept.farUp, farY); kept.mean = Math.max(kept.mean, off); if (S.drawn > 1.001) kept.shrunk++; kept.least = Math.min(kept.least, 2 * S.placed.wide);
    }
    const flag = (away > 0.25 && away * n > 4.5) || awayMean > 0.033 || lone > 3 || out > 0 || below > 0 || (S.placed && farX > PLACE_MOST) ||
      (loose ? bodies > 3 || threes > 2 || (strays > 4.5 && strays > 0.1 * n) || never > 0 || way < 0.6 : apart < 0.5);
    if (flag) {
      w.flagged++; console.log('    ' + JSON.stringify(o) + ': away from the body ' + fix(100 * away, 0) + ' % of the birds at the worst moment' + (loose ? ' outside its breaks' : '') + ', ' + fix(100 * awayMean, 1) + ' % over the round; flying the same way ' + fix(loose ? way : apart) + ' (1 = all of them' + (loose ? ', a bird and the birds near it' : '') + '); most outside the frame at once ' + out + ', below the horizon ' + below + ', farthest from its nearest ' + fix(alone, 1) + ' wingspans (' + fix(lone, 1) + ' half-widths of the flock)' +
        (loose ? '; ' + bodies + ' bodies at the most (more than two for ' + fix(threes, 1) + ' half-lengths of flight on end), ' + strays + ' birds in neither part of a break, ' + never + ' of ' + cuts.length + ' breaks not closed' : ''));
    }
    if (away > w.away) w.who = o;
    w.apart = Math.min(w.apart, apart); w.away = Math.max(w.away, away); w.awayMean = Math.max(w.awayMean, awayMean); w.out = Math.max(w.out, out); w.below = Math.max(w.below, below); w.alone = Math.max(w.alone, alone); w.lone = Math.max(w.lone, lone); w.close = Math.min(w.close, close); w.bank = Math.max(w.bank, bank);
    if (loose) {
      free.bodies = Math.max(free.bodies, bodies); free.threes = Math.max(free.threes, threes); free.way = Math.min(free.way, way); if (strays > free.strays) { free.strays = strays; free.strayOf = n; }
      if (cuts.length) { free.cut++; free.cuts += cuts.length; if (two) free.two++; back.forEach(v => free.back.push(v < 0 ? 1e9 : v)); }
      ease /= Math.max(1, steps); if (ease >= 0.9) free.all++; else if (ease >= 0.1) free.some++; else free.none++;
    }
  }
  const took = fix((Date.now() - t0) / 1000, 1), size = thorough ? 8 : 12;
  const told = (w, where) => 'in ' + w.whole + ' of them no bird is away from the body at any moment' + where + ', in ' + w.nearly + ' more never over a twentieth of the birds; in the worst flock ' + (w.who ? '(' + JSON.stringify(w.who) + ') ' : '') + fix(100 * w.away, 0) + ' % of the birds are away from the body at its worst moment and ' + fix(100 * w.awayMean, 1) + ' % over its round';
  const rest = w => w.out + ' birds are outside the frame and ' + w.below + ' below the horizon, a bird is ' + fix(w.alone, 1) + ' wingspans from its nearest (and ' + fix(w.lone, 1) + ' half-widths of its flock, in the worst flock by that measure), two come within ' + fix(w.close) + ', and the steepest bank is ' + fix(w.bank, 0) + ' degrees';
  if (one.n) say(!one.flagged, one.n + ' flocks that are not loose, of ' + size + ' to 2,000 birds, over their whole rounds: ' + (one.flagged ? one.flagged + ' NOT AS THEY SHOULD BE, listed above. ' : '') + told(one, '') +
    '; at the worst moment of the worst flock they fly the same way to ' + fix(one.apart) + ' (1 = all of them: a body in a turn bends, so its head and tail do not), ' + rest(one));
  if (free.n) {
    free.back.sort((a, b) => a - b);
    const at = f => free.back.length ? fix(free.back[Math.min(free.back.length - 1, Math.floor(f * free.back.length))], 1) : '-';
    say(!free.flagged, free.n + ' loose flocks, of ' + size + ' to 2,000 birds, over their whole rounds: ' + (free.flagged ? free.flagged + ' NOT AS THEY SHOULD BE, listed above. ' : '') + free.cut + ' of them break, ' + free.cuts + ' times in all, and ' + free.two + ' of those are seen in two bodies (a small flock parts by less: a waist, not a gap); never more than ' + free.bodies +
      ' bodies' + (free.bodies > 2 ? ' (more than two for ' + fix(free.threes, 1) + ' half-lengths of flight on end at the longest)' : '') + ', and at the most ' + free.strays + ' birds of ' + free.strayOf + ' in neither part; one body again ' + at(0.5) + ' half-lengths of flight after the break is over for half the breaks (a half-length: the time a flock takes to fly half its own length, about a second), ' + at(0.9) + ' for nine in ten, ' + at(0.999) + ' at the latest. Outside the breaks: ' + told(free, '') +
      '; a bird and the birds near it fly the same way to ' + fix(free.way) + ' at the least, on average over a flock at its worst moment (1 = all of them), ' + rest(free) + '. Let be as loose as asked over the round: ' + free.all + ' flocks (nine tenths of it or more), ' + free.some + ' in part, ' + free.none + ' hardly at all (under a tenth: the track presses them too hard)');
  }
  if (placed) say(true, 'the places: the middle of a flock is at the most ' + fix(kept.far) + ' of its room\'s reach to a side from the middle of that room (and ' + fix(kept.farUp) + ' of its reach up or down), ' + (kept.who ? 'in ' + JSON.stringify(kept.who) + '; ' : '') +
    'over its round the middle is ' + fix(kept.mean) + ' of that reach from it at the most; ' + kept.shrunk + ' of the ' + (one.n + free.n) + ' are laid out smaller than asked, for their room or for their frame (their birds are drawn larger, to keep their size); the smallest room is ' + fix(kept.least) + ' of the frame\'s shorter side across (the disc: of its width)');
  console.log('  (' + took + ' s)');
}

/* ---------- cost ---------- */
function checkCost() {
  console.log('What it costs (this machine, this Node; looseness ' + (CHAOS !== null ? CHAOS : 0.5) + ')');
  const ms = f => { const t0 = process.hrtime.bigint(); f(); return Number(process.hrtime.bigint() - t0) / 1e6; };
  [40, 150, 800, 2000].forEach(birds => {
    let Sky = fresh();
    const o = loose({ birds }), first = ms(() => birdsAt(Sky, o, 0)), S = flockOf(Sky, o), lead = S.steps;
    const run = ms(() => { for (let i = 1; i <= 600; i++) birdsAt(Sky, o, i / 30); }) / 600;
    Sky = fresh();                                                              // and with nothing known: the end of the round, which is the worst there is
    const worst = ms(() => birdsAt(Sky, o, S.L - 0.01)), steps = flockOf(Sky, o).steps;
    console.log('  ' + String(birds).padStart(4) + ' birds: the first moment ' + fix(first, 0) + ' ms (the flock is made and flies ' + lead + ' steps of lead-in); the last moment of a round with nothing known, the worst there is, ' + fix(worst, 0) +
      ' ms (' + steps + ' steps, ' + fix(1000 * worst / steps, 1) + ' microseconds each); a picture that follows the last one, a thirtieth of a second on, ' + fix(run, 3) + ' ms');
  });
  /* A page that keeps its own clock (the demo, TBASkyGL.background) asks TBASky.flockClock for the time to draw: a
     flock that is new to the page starts at the start of its round, however long the page has been open, and a page
     that drew nothing for a while goes on from where it was. So neither costs more than the first moment above. */
  const Sky = fresh(), clock = Sky.flockClock(), at = (o, seconds) => clock(sceneOf(o), SIZES.post[0], SIZES.post[1], seconds), near = (a, b) => Math.abs(a - b) < 1e-9;
  const none = at({ birds: 0 }, 180) === 180;                                             // no birds: the page's clock as it is
  const begins = at({ birds: 600 }, 200) === 0 && near(at({ birds: 600 }, 200.5), 0.5);  // a flock first asked for after 200 seconds starts at its start
  const next = at({ birds: 2000 }, 230) === 0 && near(at({ birds: 2000 }, 230.25), 0.25); // and so does the one after it
  const back = near(at({ birds: 2000 }, 900), 1.25) && near(at({ birds: 2000 }, 900.5), 1.75);   // eleven minutes with nothing drawn: on from where it was
  const again = at({ birds: 0 }, 901) === 901 && at({ birds: 2000 }, 902) === 0;         // switched off and on again
  const named = [{}, { view: { mode: 'dome' }, frame: 'square' }, { loop: 8, frame: 'story', birds: 25 }, { loop: 45, frame: 'wide', activity: 1, seed: 3 }]
    .every(o => { const z = SIZES[o.frame || 'post']; return Sky.flockName(sceneOf(o), z[0], z[1]) === flockOf(Sky, o).key; }) && Sky.flockName(sceneOf({ birds: 0 }), 1080, 1350) === null;
  say(none && begins && next && back && again && named, 'a page that keeps its own clock: a flock new to the page starts at the start of its round, a page that drew nothing for a while goes on from where it was, and without birds the clock is the page\'s own' +
    (none && begins && next && back && again && named ? '' : ' (' + JSON.stringify({ none, begins, next, back, again, named }) + ')'));
}

/* ---------- engine ---------- */
function digest(Sky) {
  const out = [];
  [[{}, 'post'], [{ view: { mode: 'dome' }, chaos: 1 }, 'square'], [{ loop: 8 }, 'story'], [{ birds: 800, activity: 1, loop: 30 }, 'post'], [{ birds: 150, chaos: 0 }, 'post'], [{ birds: 800, activity: 0.6, loop: 30, chaos: 1 }, 'post']].forEach(c => {
    const sz = SIZES[c[1]], sc = sceneOf(c[0]), U = Sky.frame(sc, sz[0], sz[1], 0), S = Sky.flockOf(U, Sky.flockFrame(U)), P = new Float64Array(S.n * 7);
    [0, 13.37, 61.5, S.L - 0.5].forEach(t => { Sky.flockAt(S, t, P); let h = 0x811c9dc5; const bytes = new Uint8Array(P.buffer); for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 16777619); } out.push((h >>> 0).toString(16)); });
  });
  return out.join(' ');
}
/* ---------- odd frames ---------- */
/* Nobody asks for these on purpose, but a page gives them: a canvas that is folded away has no height. The model has
   to come back from each (as first published it did not: the ladder of shapes never ended for a frame with no
   height), so each is asked for in a process of its own, with a time limit. */
function checkOdd() {
  console.log('Frames and scenes nobody would ask for');
  const cases = [                      // what it is, width and height, changes to the look, changes to the scene, what is expected
    ['no height', '300, 0', '{}', '{}', 'none'], ['no width', '0, 300', '{}', '{}', 'none'], ['no size at all', '0, 0', '{}', '{}', 'none'],
    ['a height too small to divide by', '300, 1e-320', '{}', '{}', 'back'], ['a width without end', 'Infinity, 300', '{}', '{}', 'none'],
    ['a width that is not a number', 'NaN, 300', '{}', '{}', 'none'], ['a width below nothing', '-5, 300', '{}', '{}', 'none'],
    ['no height, the flock given a place', '300, 0', '{ birdAt: [0.3, 0.3], birdRange: 0.4 }', '{}', 'none'],
    ['no height, the disc', '300, 0', '{}', "{ view: { mode: 'dome' } }", 'none'], ['no size, the disc, a place', '0, 0', '{ birdAt: [0.3, 0.3] }', "{ view: { mode: 'dome' } }", 'none'],
    ['a loop without end', '300, 400', '{}', '{ timeLoop: Infinity }', 'plain'], ['a loop that is not a number', '300, 400', '{}', '{ timeLoop: NaN }', 'plain'],
    ['a moment without end', '300, 400', '{}', '{ time: Infinity }', 'plain'], ['a moment that is not a number', '300, 400', '{}', '{ time: NaN }', 'plain'],
    ['a place that is not a number', '300, 400', '{ birdAt: [NaN, 0.5] }', '{}', 'plain'], ['a seed without end', '300, 400', '{ birdSeed: Infinity }', '{}', 'back'],
  ];
  const Sky = fresh(), plain = '40|' + Sky.flockName({ hour: 17, look: Sky.merge(Sky.LOOKS.tba, { birds: 40 }) }, 300, 400), bad = [];
  cases.forEach(c => {
    const code = 'const Sky = require(' + JSON.stringify(CORE) + '); const sc = Object.assign({ hour: 17, look: Sky.merge(Sky.LOOKS.tba, Object.assign({ birds: 40 }, ' + c[2] + ')) }, ' + c[3] + ');' +
      'const U = Sky.frame(sc, ' + c[1] + ', 0); console.log((U.birds ? U.birds.count : "none") + "|" + Sky.flockName(sc, ' + c[1] + '));';
    let got;
    try { got = execFileSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
    catch (e) { got = e.code === 'ETIMEDOUT' ? 'did not come back in 20 seconds' : 'failed: ' + String(e.stderr || e.message).split('\n').filter(l => /Error/.test(l))[0]; }
    if (c[4] === 'none' ? got !== 'none|null' : c[4] === 'plain' ? got !== plain : !/^(none|\d+)\|/.test(got)) bad.push(c[0] + ': ' + got);
  });
  say(!bad.length, cases.length + ' of them (no height, no width, a size, a loop or a moment without end or not a number): the model comes back from each, with no birds and no flock made where the frame has no room, and with the plain flock where a loop or a moment is no number' +
    (bad.length ? '\n      not so: ' + bad.join('\n              ') : ''));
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
  say(there === here, 'V8 (this Node) and JavaScriptCore give ' + (there === here ? 'the same flock, bit for bit, at 24 moments of six flocks (40 to 800 birds, loose and not)' : 'DIFFERENT flocks:\n      here  ' + here + '\n      there ' + there));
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

const only = (argv.find(a => a.indexOf('--only=') === 0) || '').slice(7);
if (!only || only === 'same') checkSame();
if (!only || only === 'loop') checkLoop();
if (!only || only === 'holds') checkHolds();
if (!only || only === 'holds' || only === 'place') checkHolds(true);
if (!only || only === 'cost') checkCost();
if (!only || only === 'odd') checkOdd();
if (has('engine')) checkEngine();
if (has('pictures')) checkPictures();
console.log(failed ? failed + ' NOT as it should be.' : 'All as it should be.');
process.exitCode = failed ? 1 : 0;
