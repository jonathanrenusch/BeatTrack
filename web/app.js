// TrackBeat: live conducting feedback.
// Ideal movement: speed of a ball oscillating in a parabolic bowl, small-swing limit:
//   target speed / peak speed = |cos(pi * (t - t_click) / T_beat)|  (fastest exactly on the click)
import { FilesetResolver, PoseLandmarker } from './vendor/vision_bundle.mjs';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

// ---------- config ----------
const CFG = {
  // lite model by default: fastest; ?model=full for the larger, more accurate one
  model: params.get('model') === 'full' ? 'vendor/pose_landmarker_full.task' : 'vendor/pose_landmarker_lite.task',
  posTau: 20,          // ms, EMA smoothing of hand position
  minVis: 0.5,         // below this hand visibility the circle is drawn dashed (tracking continues)
  speedTau: 35,        // ms, EMA smoothing of speed
  minPeakSpeed: 0.35,  // shoulder widths / s; below this a beat counts as "no movement"
  rollN: 8,            // beats in the rolling score
  warmupBeats: 2,      // analysis: beats ignored after the hand starts moving
  tailBeats: 3,        // analysis: beats ignored before the hand stops
  beatsPerBar: 4,
};

// ---------- state ----------
const S = {
  mode: null,            // 'live' | 'file'
  landmarker: null,
  bpm: 60,
  clickOn: true,
  shape: params.get('shape') in { swing: 1, bounce: 1, downup: 1 } ? params.get('shape') : 'swing', // ideal shape shown live
  handPref: 'R',         // scored hand(s): 'R' | 'L' | 'both' (Georg conducts with his right hand)
  beats: [],             // click times (ms, in the mode's clock)
  samples: [],           // {t, v, hand, hx, hy, L:{x,y}, R:{x,y}}
  results: [],           // per-beat {k, t, T, match, offsetMs, hand, still}
  evalIdx: 0,
  lastT: -1,
  track: { L: null, R: null, shoulder: null, lastTs: null },
  perf: { inf: 0, fps: 0, lastFrame: 0 },
  rec: { on: false, start: 0, recorder: null, chunks: [], blobUrl: null, stream: null },
  session: null,         // finished session for analysis
};

// ---------- model ----------
async function loadModel() {
  const fileset = await FilesetResolver.forVisionTasks('vendor/wasm');
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: CFG.model, delegate },
    runningMode: 'VIDEO', numPoses: 1,
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  if (params.get('delegate') === 'cpu') { S.landmarker = await PoseLandmarker.createFromOptions(fileset, opts('CPU')); S.delegate = 'CPU'; return; }
  try { S.landmarker = await PoseLandmarker.createFromOptions(fileset, opts('GPU')); S.delegate = 'GPU'; }
  catch (e) { console.warn('GPU delegate failed, using CPU', e); S.landmarker = await PoseLandmarker.createFromOptions(fileset, opts('CPU')); S.delegate = 'CPU'; }
}

// ---------- metronome (Web Audio, look-ahead scheduler) ----------
const Metro = {
  ctx: null, next: 0, idx: 0, timer: null, offset: 0,
  // Must run synchronously inside a click/tap handler: browsers only allow audio to start from a user gesture.
  unlock() {
    this.ctx = this.ctx || new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    if (this.ctx.state !== 'running') this.ctx.resume();
    const b = this.ctx.createBuffer(1, 1, 22050), s = this.ctx.createBufferSource();
    s.buffer = b; s.connect(this.ctx.destination); s.start(0);
  },
  async start() {
    this.unlock();
    try { await Promise.race([this.ctx.resume(), new Promise((r) => setTimeout(r, 500))]); } catch (e) {}
    if (this.ctx.state !== 'running') toast('Tap anywhere to turn on the metronome sound');
    const nowP = performance.now(); S.beats = S.beats.filter((b) => b < nowP); // drop beats queued by a previous start
    this.resync();
    this.next = this.ctx.currentTime + 0.4; this.idx = 0;
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 25);
  },
  stop() { clearInterval(this.timer); this.timer = null; },
  resync() { // map audio-clock time -> performance.now(), including output latency
    const ts = this.ctx.getOutputTimestamp ? this.ctx.getOutputTimestamp() : null;
    if (ts && ts.performanceTime) this.offset = ts.performanceTime - ts.contextTime * 1000;
    else this.offset = performance.now() - (this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0)) * 1000;
  },
  tick() {
    if (this.ctx.state !== 'running') return;
    while (this.next < this.ctx.currentTime + 0.12) {
      const accent = this.idx % CFG.beatsPerBar === 0;
      if (S.clickOn) this.click(this.next, accent);
      S.beats.push(this.offset + this.next * 1000);
      this.idx++;
      this.next += 60 / S.bpm;
    }
  },
  click(t, accent) {
    // wood-block style tick: a short pitched body with a falling pitch, plus a band-passed noise transient
    const ctx = this.ctx, out = ctx.createGain(); out.gain.value = accent ? 0.9 : 0.65; out.connect(ctx.destination);
    const f = accent ? 1250 : 950;
    const o = ctx.createOscillator(), og = ctx.createGain(); o.type = 'sine';
    o.frequency.setValueAtTime(f * 1.6, t); o.frequency.exponentialRampToValueAtTime(f, t + 0.012);
    og.gain.setValueAtTime(0.0001, t); og.gain.exponentialRampToValueAtTime(0.8, t + 0.002); og.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
    o.connect(og).connect(out); o.start(t); o.stop(t + 0.1);
    if (!this.noise) { const n = ctx.createBuffer(1, Math.round(ctx.sampleRate * 0.03), ctx.sampleRate); const d = n.getChannelData(0); for (let k = 0; k < d.length; k++) d[k] = Math.random() * 2 - 1; this.noise = n; }
    const ns = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), ng = ctx.createGain();
    ns.buffer = this.noise; bp.type = 'bandpass'; bp.frequency.value = accent ? 3200 : 2600; bp.Q.value = 2.5;
    ng.gain.setValueAtTime(0.5, t); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.018);
    ns.connect(bp).connect(ng).connect(out); ns.start(t); ns.stop(t + 0.03);
  },

};

// ---------- click detection in a recording's audio ----------
function detectClicks(buf) {
  const sr = buf.sampleRate, x = buf.getChannelData(0), hop = Math.round(sr * 0.01);
  const n = Math.floor((x.length - 1) / hop), le = new Float32Array(n);
  for (let i = 0; i < n; i++) { let e = 1e-10; for (let j = i * hop; j < (i + 1) * hop; j++) { const d = x[j + 1] - x[j]; e += d * d; } le[i] = Math.log(e); }
  const flux = new Float32Array(n); for (let i = 1; i < n; i++) flux[i] = Math.max(0, le[i] - le[i - 1]);
  const sorted = Array.from(flux).sort((a, b) => a - b), thr = sorted[Math.floor(n * 0.993)];
  const on = []; const w = 20; // +-200 ms
  for (let i = 1; i < n - 1; i++) {
    if (flux[i] < thr) continue; let isMax = true;
    for (let j = Math.max(0, i - w); j < Math.min(n, i + w); j++) if (flux[j] > flux[i]) { isMax = false; break; }
    if (isMax) on.push(i * hop / sr);
  }
  if (on.length < 4) return null;
  const iv = []; for (let i = 1; i < on.length; i++) iv.push(on[i] - on[i - 1]);
  const ivs = [...iv].sort((a, b) => a - b); let P = ivs[Math.floor(ivs.length * 0.2)];
  const ests = iv.map((d) => d / Math.max(1, Math.round(d / P))).filter((e) => Math.abs(e - P) / P < 0.1).sort((a, b) => a - b);
  P = ests[Math.floor(ests.length / 2)];
  // least-squares grid fit t_i = a + b n_i on inliers
  let t0 = on[0], pts = [];
  for (const t of on) { const k = Math.round((t - t0) / P); if (Math.abs(t - t0 - k * P) < 0.08 * P) pts.push([k, t]); }
  const m = pts.length, sk = pts.reduce((s, p) => s + p[0], 0), st = pts.reduce((s, p) => s + p[1], 0);
  const skk = pts.reduce((s, p) => s + p[0] * p[0], 0), skt = pts.reduce((s, p) => s + p[0] * p[1], 0);
  const b = (m * skt - sk * st) / (m * skk - sk * sk), a = (st - b * sk) / m;
  const first = on[0], last = on[on.length - 1], beats = [];
  for (let k = Math.ceil((first - a) / b - 0.5); a + k * b <= last + 0.5 * b; k++) beats.push((a + k * b) * 1000);
  return { beats, period: b, nOnsets: on.length, nInliers: m };
}

// ---------- tracking ----------
const avgPt = (lm, ids, aspect) => {
  let x = 0, y = 0, v = 0; for (const i of ids) { x += lm[i].x; y += lm[i].y; v += lm[i].visibility ?? 1; }
  const n = ids.length; return { x: x / n, y: y / n, ax: (x / n) * aspect, vis: v / n };
};
function ema(prev, val, dt, tau) { if (prev == null) return val; const a = 1 - Math.exp(-dt / tau); return prev + a * (val - prev); }

function processFrame(t, res, vw, vh) {
  const lm = res.landmarks && res.landmarks[0];
  if (!lm) { S.track.lastTs = null; return; }
  const aspect = vw / vh, T = S.track;
  const sh = Math.hypot((lm[11].x - lm[12].x) * aspect, lm[11].y - lm[12].y);
  T.shoulder = T.shoulder == null ? sh : T.shoulder + 0.05 * (sh - T.shoulder);
  const raw = { L: avgPt(lm, [15, 17, 19, 21], aspect), R: avgPt(lm, [16, 18, 20, 22], aspect) };
  const dt = T.lastTs == null ? null : t - T.lastTs; T.lastTs = t;
  for (const h of ['L', 'R']) {
    const p = raw[h], prev = T[h];
    if (!prev || dt == null || dt > 250) { T[h] = { ax: p.ax, y: p.y, x: p.x, v: 0, vis: p.vis, rx: p.x, ry: p.y }; continue; }
    // low visibility (hand in front of the body, blur) is common while conducting: keep tracking, only the circle turns dashed
    const ax = ema(prev.ax, p.ax, dt, CFG.posTau), y = ema(prev.y, p.y, dt, CFG.posTau);
    const inst = Math.hypot(ax - prev.ax, y - prev.y) / T.shoulder / (dt / 1000);
    T[h] = { ax, y, x: ax / aspect, v: ema(prev.v, inst, dt, CFG.speedTau), vis: p.vis, rx: p.x, ry: p.y };
  }
  const hand = chooseHand(t);
  const a = T[hand];
  S.samples.push({ t, v: a.v, hand, hx: a.x, hy: a.y, L: { x: T.L.x, y: T.L.y, v: T.L.v }, R: { x: T.R.x, y: T.R.y, v: T.R.v } });
  S.lm = lm;
}

function chooseHand(t) {
  if (S.handPref === 'R' || S.handPref === 'L') return S.handPref;
  if (S.handPref === 'both') return 'R'; // primary hand for the playback overlay
  // auto: the hand with more speed variation over the last 2.5 s
  const from = t - 2500; let sL = 0, sR = 0, sL2 = 0, sR2 = 0, n = 0;
  for (let i = S.samples.length - 1; i >= 0 && S.samples[i].t > from; i--) {
    const s = S.samples[i]; sL += s.L.v; sR += s.R.v; sL2 += s.L.v ** 2; sR2 += s.R.v ** 2; n++;
  }
  if (n < 10) return S.curHand || 'R';
  const vL = sL2 / n - (sL / n) ** 2, vR = sR2 / n - (sR / n) ** 2;
  const cur = S.curHand || 'R', other = cur === 'R' ? 'L' : 'R';
  const vc = cur === 'R' ? vR : vL, vo = cur === 'R' ? vL : vR;
  if (vo > 1.6 * vc) S.curHand = other; else S.curHand = cur; // hysteresis
  return S.curHand;
}

// ---------- scoring ----------
// ---------- ideal speed shapes ----------
// Each is speed / peak speed as a function of beat phase phi = (t - t_click) / T, periodic with period 1, click at phi = 0.
const wrap = (phi) => phi - Math.round(phi);
const SHAPES = {
  // ball swinging through a parabolic bowl (small swing): fastest on the click, at rest half-way between clicks
  swing: { name: 'Swing', desc: 'ball in a bowl: fastest on the click', f: (phi) => Math.abs(Math.cos(Math.PI * phi)) },
  // ball bouncing elastically on the beat point under gravity: speed falls linearly to 0 at the apex, max at impact
  bounce: { name: 'Bounce', desc: 'ball bouncing on the beat: sharp peak at the click', f: (phi) => 1 - 2 * Math.abs(wrap(phi)) },
  // harmonic down-up stroke, one per beat, lowest point on the click: hand at rest on the click and at the top
  downup: { name: 'Down-up', desc: 'down-up stroke per beat: at rest on the click', f: (phi) => Math.abs(Math.sin(2 * Math.PI * phi)) },
};
const SHAPE_KEYS = Object.keys(SHAPES);
// RMS error of a constant speed against each shape: the "no structure at all" baseline that maps to 0 %
for (const k of SHAPE_KEYS) { let e = 0; const n = 2000; for (let i = 0; i < n; i++) e += (1 - SHAPES[k].f(i / n - 0.5)) ** 2; SHAPES[k].errConst = Math.sqrt(e / n); }
const target = (t, tb, T, shape = S.shape) => SHAPES[shape].f((t - tb) / T);

// The EMA filters on position and speed and the backward finite difference delay the speed signal by about
// posTau + speedTau + dt/2. Sample times are shifted back by that delay before comparing with the clicks.
function filterDelay(w) {
  const dt = w.length > 1 ? (w[w.length - 1].t - w[0].t) / (w.length - 1) : 33;
  return CFG.posTau + CFG.speedTau + dt / 2;
}
function evalBeats(now) {
  while (S.evalIdx < S.beats.length) {
    const k = S.evalIdx, tb = S.beats[k];
    const T = k + 1 < S.beats.length ? S.beats[k + 1] - tb : (k > 0 ? tb - S.beats[k - 1] : 60000 / S.bpm);
    if (now < tb + T / 2 + CFG.posTau + CFG.speedTau + 60) break;
    S.evalIdx++;
    const L = scoreWindow(S.samples, tb, T, 'L'), R = scoreWindow(S.samples, tb, T, 'R');
    if (!L || !R) continue;
    const r = { k, t: tb, T, L, R, liveShape: S.shape, liveHand: S.handPref };
    applyMode(r, S.handPref, S.shape);
    S.results.push(r); onBeatResult(r);
  }
}
// sets r.match / r.offsetMs for one hand mode and one ideal shape (all shapes are always computed)
function applyMode(r, mode, shape) {
  const parts = mode === 'both' ? [r.L, r.R] : [r[mode]];
  const ok = parts.filter((p) => !p.still);
  r.hand = mode; r.shape = shape; r.still = ok.length === 0;
  r.match = r.still ? null : ok.reduce((a, p) => a + p.by[shape].match, 0) / ok.length;
  r.offsetMs = r.still ? null : ok.reduce((a, p) => a + p.by[shape].offsetMs, 0) / ok.length;
}

function scoreWindow(samples, tb, T, h) {
  const d0 = CFG.posTau + CFG.speedTau + 17, lo = tb - T / 2 + d0, hi = tb + T / 2 + d0;
  const w = []; for (let i = samples.length - 1; i >= 0; i--) { const s = samples[i]; if (s.t < lo - 40) break; if (s.t <= hi + 40) w.push(s); }
  w.reverse();
  const d = filterDelay(w);
  const win = w.filter((s) => s.t - d >= tb - T / 2 && s.t - d <= tb + T / 2);
  if (win.length < 6) return null;
  let vmax = 0; for (const s of win) vmax = Math.max(vmax, s[h].v);
  if (vmax < CFG.minPeakSpeed) return { still: true, vmax, delay: d, by: null };
  const ts = win.map((s) => s.t - d), vs = win.map((s) => s[h].v / vmax);
  const by = {};
  for (const k of SHAPE_KEYS) {
    const f = SHAPES[k].f;
    // match: RMS distance to the ideal, locked to the click; 0 % = no better than constant speed
    let se = 0; for (let i = 0; i < vs.length; i++) se += (vs[i] - f((ts[i] - tb) / T)) ** 2;
    const err = Math.sqrt(se / vs.length);
    // timing: lag (within +-T/4) that best aligns the ideal with the measured speed; + = hand late
    let best = -1e9, lag = 0;
    for (let tau = -T / 4; tau <= T / 4; tau += 10) {
      let c = 0; for (let i = 0; i < vs.length; i++) c += vs[i] * (f((ts[i] - tb - tau) / T) - 0.5);
      if (c > best) { best = c; lag = tau; }
    }
    by[k] = { match: Math.max(0, Math.min(1, 1 - err / SHAPES[k].errConst)) * 100, offsetMs: lag, err };
  }
  return { still: false, vmax, delay: d, by };
}

// ---------- live HUD ----------
const ring = $('ringFg'), RING_C = 2 * Math.PI * 52;
const HAND_COL = { R: '#ffb84d', L: '#ff7ab6' }, HAND_RGB = { R: '255,184,77', L: '255,122,182' };
const scoredHands = () => (S.handPref === 'both' ? ['R', 'L'] : [S.handPref]);
function updateLegend() {
  const name = { R: 'right hand', L: 'left hand' };
  document.querySelector('.chartPanel .legend').innerHTML = '<span class="lg target"></span>ideal speed ' +
    scoredHands().map((h) => `<span class="lg" style="background:${HAND_COL[h]}"></span>${name[h]}`).join(' ');
}
const colorFor = (m) => (m == null ? 'rgba(255,255,255,0.3)' : m >= 75 ? '#5ee6c8' : m >= 50 ? '#ffb84d' : '#ff5c7a');

function onBeatResult(r) {
  // rolling score always uses the currently selected hand mode and shape (also for beats scored before a switch)
  const ms = S.results.slice(-CFG.rollN).map((x) => { const c = { ...x }; applyMode(c, S.handPref, S.shape); return c.match; }).filter((m) => m != null);
  const roll = ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : null;
  $('scoreVal').textContent = roll == null ? '–' : Math.round(roll);
  ring.style.strokeDashoffset = roll == null ? RING_C : RING_C * (1 - roll / 100);
  ring.style.stroke = colorFor(roll);
  $('lastBeat').textContent = r.still ? 'still' : Math.round(r.match) + '%';
  $('lastBeat').style.color = colorFor(r.match);
  $('timing').innerHTML = r.still ? '–' : (Math.abs(r.offsetMs) < 15 ? 'on beat' : `${Math.round(Math.abs(r.offsetMs))}<small>ms ${r.offsetMs > 0 ? 'late' : 'early'}</small>`);
  $('beatCount').textContent = S.results.filter((x) => !x.still).length;
}

function buildBeatDots() {
  const el = $('beatDots'); el.innerHTML = '';
  for (let i = 0; i < CFG.beatsPerBar; i++) el.appendChild(document.createElement('i'));
}
let lastFlash = -1;
function flashBeat(now) {
  // index of the most recent beat
  let k = -1; for (let i = S.beats.length - 1; i >= 0; i--) if (S.beats[i] <= now) { k = i; break; }
  if (k === lastFlash || k < 0) return;
  lastFlash = k; const dots = $('beatDots').children; const d = dots[k % CFG.beatsPerBar];
  for (const x of dots) x.classList.remove('hit');
  if (d) { d.classList.add('hit'); setTimeout(() => d.classList.remove('hit'), 140); }
}

// ---------- drawing ----------
function coverMap(W, H, vw, vh, contain = false) {
  const s = contain ? Math.min(W / vw, H / vh) : Math.max(W / vw, H / vh);
  const dx = (W - vw * s) / 2, dy = (H - vh * s) / 2;
  return (x, y) => [x * vw * s + dx, y * vh * s + dy];
}
function sizeCanvas(c) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2), r = c.getBoundingClientRect();
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  return dpr;
}

function drawOverlay(now) {
  const c = $('overlay'), v = $('video'); const dpr = sizeCanvas(c); const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  if (!v.videoWidth || !S.samples.length) return;
  const map = coverMap(c.width, c.height, v.videoWidth, v.videoHeight);
  const last = S.samples[S.samples.length - 1]; if (now - last.t > 300) return;
  // arms skeleton, faint
  if (S.lm) {
    g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 2 * dpr; g.lineCap = 'round';
    for (const [a, b] of [[11, 13], [13, 15], [12, 14], [14, 16], [11, 12]]) {
      const [x1, y1] = map(S.lm[a].x, S.lm[a].y), [x2, y2] = map(S.lm[b].x, S.lm[b].y);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
    }
  }
  // speed trails: thick for scored hand(s), thin for the other; colour = hand colour
  const from = now - 1300, sh = scoredHands();
  for (const h of ['L', 'R']) {
    const tr = []; for (let i = S.samples.length - 1; i >= 0 && S.samples[i].t > from; i--) tr.push(S.samples[i]);
    tr.reverse(); if (tr.length < 2) continue;
    const scored = sh.includes(h), vref = Math.max(...tr.map((x) => x[h].v), CFG.minPeakSpeed);
    for (let i = 1; i < tr.length; i++) {
      const [x1, y1] = map(tr[i - 1][h].x, tr[i - 1][h].y), [x2, y2] = map(tr[i][h].x, tr[i][h].y);
      const a = (1 - (now - tr[i].t) / 1300) * (scored ? 0.9 : 0.45);
      g.strokeStyle = `rgba(${HAND_RGB[h]},${a})`; g.lineWidth = (scored ? 2 + 9 * tr[i][h].v / vref : 2) * dpr;
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
    }
  }
  // hand circles
  const T = S.track; const rad = Math.max(14 * dpr, (T.shoulder || 0.2) * c.height * 0.15);
  let tb = null; for (let i = S.beats.length - 1; i >= 0; i--) if (S.beats[i] <= now) { tb = S.beats[i]; break; }
  for (const h of ['L', 'R']) {
    const p = T[h]; if (!p) continue; const [x, y] = map(p.rx ?? p.x, p.ry ?? p.y); const scored = sh.includes(h);
    g.setLineDash(p.vis >= CFG.minVis ? [] : [5 * dpr, 5 * dpr]);
    g.beginPath(); g.arc(x, y, scored ? rad : rad * 0.8, 0, Math.PI * 2);
    g.lineWidth = (scored ? 4 : 2.5) * dpr; g.strokeStyle = HAND_COL[h]; g.globalAlpha = scored ? 1 : 0.7; g.stroke();
    g.setLineDash([]); g.globalAlpha = 1;
    if (scored && tb != null && now - tb < 220) { // pulse on each click
      const a = 1 - (now - tb) / 220; g.beginPath(); g.arc(x, y, rad * (1 + 0.6 * (1 - a)), 0, Math.PI * 2);
      g.strokeStyle = `rgba(94,230,200,${a})`; g.lineWidth = 3 * dpr; g.stroke();
    }
  }
}

function drawMini(now) {
  const c = $('miniChart'); const dpr = sizeCanvas(c); const g = c.getContext('2d'); const W = c.width, H = c.height;
  g.clearRect(0, 0, W, H);
  const T = 60000 / S.bpm, span = 3 * T, t0 = now - span;
  const X = (t) => ((t - t0) / span) * W, Y = (v) => H - 4 * dpr - v * (H - 10 * dpr);
  g.strokeStyle = 'rgba(255,255,255,0.18)'; g.lineWidth = 1 * dpr;
  for (const b of S.beats) if (b > t0 && b < now) { g.beginPath(); g.moveTo(X(b), 0); g.lineTo(X(b), H); g.stroke(); }
  // ideal
  g.strokeStyle = '#5ee6c8'; g.lineWidth = 2 * dpr; g.beginPath(); let started = false;
  for (let px = 0; px <= W; px += 2 * dpr) {
    const t = t0 + (px / W) * span; let k = -1, best = 1e12;
    for (let i = S.beats.length - 1; i >= 0; i--) { const d = Math.abs(S.beats[i] - t); if (d < best) { best = d; k = i; } if (S.beats[i] < t - T) break; }
    if (k < 0) continue; const y = Y(target(t, S.beats[k], T));
    started ? g.lineTo(px, y) : g.moveTo(px, y); started = true;
  }
  g.stroke();
  // measured speed of each scored hand, normalized by its own max over the shown span, shifted back by the filter delay
  const sm = []; for (let i = S.samples.length - 1; i >= 0 && S.samples[i].t > t0; i--) sm.push(S.samples[i]);
  sm.reverse(); if (sm.length < 2) return;
  const d = filterDelay(sm);
  for (const h of scoredHands()) {
    const vmax = Math.max(...sm.map((s) => s[h].v), CFG.minPeakSpeed);
    g.strokeStyle = HAND_COL[h]; g.lineWidth = 2.5 * dpr; g.beginPath();
    sm.forEach((s, i) => { const x = X(s.t - d), y = Y(s[h].v / vmax); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
  }
}

// ---------- main loops ----------
function frameLoop(getT, onDone) {
  const v = $('video');
  const step = (nowPerf, meta) => {
    if (S.mode == null) return;
    const t = getT(meta);
    if (t != null && t > S.lastT && v.readyState >= 2) {
      const t0 = performance.now();
      const ts = Math.max(Math.round(t), Math.floor(S.lastT) + 1);
      const res = S.landmarker.detectForVideo(v, ts);
      const inf = performance.now() - t0;
      S.perf.inf = S.perf.inf ? S.perf.inf * 0.9 + inf * 0.1 : inf;
      const dtf = t0 - S.perf.lastFrame; S.perf.lastFrame = t0; if (dtf > 0 && dtf < 1000) S.perf.fps = S.perf.fps ? S.perf.fps * 0.9 + 100 / dtf : 1000 / dtf;
      S.lastT = t;
      processFrame(t, res, v.videoWidth, v.videoHeight);
      evalBeats(t);
    }
    const tn = t ?? S.lastT;
    flashBeat(tn); drawOverlay(tn); drawMini(tn);
    $('perf').textContent = `${Math.round(S.perf.fps)} fps · ${S.perf.inf.toFixed(0)} ms/frame · ${S.delegate}`;
    if (S.rec.on) { const s = (performance.now() - S.rec.start) / 1000; $('recTime').textContent = `● ${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; }
    if (S.mode === 'file') $('recTime').textContent = `${(v.currentTime).toFixed(1)} / ${(v.duration || 0).toFixed(1)} s`;
    if (onDone && onDone()) return;
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(step); else requestAnimationFrame((p) => step(p, null));
  };
  if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(step); else requestAnimationFrame((p) => step(p, null));
}

function resetTracking() {
  Object.assign(S, { beats: [], samples: [], results: [], evalIdx: 0, lastT: -1, curHand: null, lm: null });
  S.track = { L: null, R: null, shoulder: null, lastTs: null }; lastFlash = -1;
  $('scoreVal').textContent = '–'; ring.style.strokeDashoffset = RING_C; $('lastBeat').textContent = '–'; $('timing').textContent = '–'; $('beatCount').textContent = '0';
}

async function startLive() {
  const v = $('video');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 60 } } });
  } catch (e) { toast('Camera not available: ' + e.message); return; }
  S.mode = 'live'; S.rec.stream = stream; v.srcObject = stream; v.muted = true; await v.play();
  v.classList.add('mirror'); $('overlay').classList.add('mirror');
  showHUD(true); resetTracking();
  Metro.start();
  // use the camera's capture time when the browser reports it (removes camera/processing latency from timing)
  frameLoop((meta) => (meta && meta.captureTime ? meta.captureTime : performance.now()));
}

async function startFile(file) {
  S.mode = 'file';
  toast('Finding metronome clicks in the audio…');
  let det = null;
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const buf = await ac.decodeAudioData(await file.arrayBuffer());
    det = detectClicks(buf); ac.close();
  } catch (e) { console.warn(e); }
  if (!det) { toast('No metronome clicks found in this video.'); S.mode = null; return; }
  hideToast();
  const v = $('video'); v.srcObject = null; v.src = URL.createObjectURL(file); v.muted = true;
  v.classList.remove('mirror'); $('overlay').classList.remove('mirror');
  showHUD(false); resetTracking();
  S.beats = det.beats; S.bpm = Math.round(60 / det.period); $('bpmVal').textContent = (60 / det.period).toFixed(1);
  S.fileInfo = det;
  await new Promise((r) => (v.readyState >= 1 ? r() : v.addEventListener('loadedmetadata', r, { once: true })));
  v.playbackRate = Number(params.get('rate') || 1);
  await v.play();
  let finished = false;
  const finish = () => {
    if (finished) return; finished = true;
    evalBeats(Infinity);
    openAnalysis({ src: v.src, samples: S.samples, results: S.results, beats: S.beats, t0: 0, mirror: false, bpm: 60 / det.period, info: det });
  };
  // the frame callback stops firing once the video ends, so finish from the event
  v.addEventListener('ended', () => setTimeout(finish, 300), { once: true });
  frameLoop((meta) => (meta ? meta.mediaTime * 1000 : v.currentTime * 1000), () => finished);
}

function showHUD(live) {
  $('startScreen').classList.add('hidden'); $('hud').classList.remove('hidden');
  for (const id of ['bpmDown', 'bpmUp', 'btnMetro']) $(id).style.display = live ? '' : 'none';
  $('btnRec').style.visibility = live ? 'visible' : 'hidden';
  $('bpmVal').textContent = S.bpm; buildBeatDots(); updateLegend();
}

function stopAll() {
  S.mode = null; Metro.stop();
  const v = $('video'); v.pause();
  if (S.rec.stream) { S.rec.stream.getTracks().forEach((t) => t.stop()); S.rec.stream = null; }
  v.srcObject = null; v.removeAttribute('src'); v.load();
  $('hud').classList.add('hidden'); $('startScreen').classList.remove('hidden');
}

// ---------- recording ----------
function toggleRec() {
  if (!S.rec.on) {
    S.rec.on = true; S.rec.start = performance.now(); S.rec.chunks = [];
    S.rec.sampleIdx = S.samples.length; S.rec.resultIdx = S.results.length; S.rec.beatIdx = S.beats.length;
    try {
      const mime = ['video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
      S.rec.recorder = new MediaRecorder(S.rec.stream, mime ? { mimeType: mime } : undefined);
      S.rec.recorder.ondataavailable = (e) => e.data.size && S.rec.chunks.push(e.data);
      S.rec.recorder.start(1000);
    } catch (e) { console.warn('MediaRecorder unavailable', e); S.rec.recorder = null; }
    $('btnRec').classList.add('rec');
  } else {
    S.rec.on = false; $('btnRec').classList.remove('rec'); $('recTime').textContent = '';
    const t0 = S.rec.start;
    const finish = () => {
      evalBeats(S.lastT);
      const blob = S.rec.chunks.length ? new Blob(S.rec.chunks, { type: S.rec.chunks[0].type }) : null;
      openAnalysis({
        src: blob ? URL.createObjectURL(blob) : null,
        samples: S.samples.slice(S.rec.sampleIdx), results: S.results.slice(S.rec.resultIdx).filter((r) => r.t >= t0),
        beats: S.beats.filter((b) => b >= t0 && b <= S.lastT), t0, mirror: true, bpm: S.bpm,
      });
    };
    if (S.rec.recorder && S.rec.recorder.state !== 'inactive') { S.rec.recorder.onstop = finish; S.rec.recorder.stop(); } else finish();
  }
}

// ---------- analysis ----------
// Only beats inside a stretch of continuous movement count towards the summary: in every run of moving beats
// (scored hand(s) not still) the first warmupBeats and the last tailBeats are left out (starting up, stopping).
function markCounted(results) {
  let i = 0;
  while (i < results.length) {
    if (results[i].still) { results[i].counted = false; i++; continue; }
    let j = i; while (j < results.length && !results[j].still) j++;
    for (let k = i; k < j; k++) results[k].counted = k >= i + CFG.warmupBeats && k < j - CFG.tailBeats;
    i = j;
  }
}
function openAnalysis(sess) {
  S.session = sess;
  if (S.mode === 'live') { Metro.stop(); }
  $('analysis').classList.remove('hidden');
  const pb = $('playback');
  if (sess.src) { pb.src = sess.src; pb.style.display = ''; pb.classList.toggle('mirror', sess.mirror); $('pbOverlay').classList.toggle('mirror', sess.mirror); }
  else pb.style.display = 'none';
  pb.muted = false;
  // the shape used most during the session is shown first; every shape can be selected
  if (!sess.shape) {
    const cnt = {}; for (const r of sess.results) cnt[r.liveShape] = (cnt[r.liveShape] || 0) + 1;
    sess.shape = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0] || S.shape;
    sess.hand = sess.results.length ? sess.results[sess.results.length - 1].liveHand : S.handPref;
  }
  for (const r of sess.results) applyMode(r, sess.hand, sess.shape);
  markCounted(sess.results);
  const avgFor = (k) => { let n = 0, m = 0; for (const r of sess.results) { if (!r.counted) continue; const parts = (sess.hand === 'both' ? [r.L, r.R] : [r[sess.hand]]).filter((p) => !p.still); if (!parts.length) continue; m += parts.reduce((a, p) => a + p.by[k].match, 0) / parts.length; n++; } return n ? m / n : null; };
  const nmH = { R: 'right hand', L: 'left hand', both: 'both hands' };
  $('anaShapes').innerHTML = `<small class="muted">Ideal shape (${nmH[sess.hand]}) · tap to compare</small>` + SHAPE_KEYS.map((k) => { const a = avgFor(k);
    return `<button class="shapeTab${k === sess.shape ? ' on' : ''}" data-k="${k}"><b style="color:${colorFor(a)}">${a == null ? '–' : Math.round(a) + '%'}</b>${SHAPES[k].name}<small>${SHAPES[k].desc}</small></button>`; }).join('');
  for (const b of document.querySelectorAll('.shapeTab')) b.onclick = () => { sess.shape = b.dataset.k; openAnalysis(sess); };
  const sc = sess.results.filter((r) => r.counted && r.match != null);
  const mean = sc.length ? sc.reduce((s, r) => s + r.match, 0) / sc.length : 0;
  const offs = sc.map((r) => r.offsetMs).sort((a, b) => a - b);
  const medOff = offs.length ? offs[Math.floor(offs.length / 2)] : 0;
  const within = sc.length ? (100 * sc.filter((r) => Math.abs(r.offsetMs) <= 60).length) / sc.length : 0;
  const dur = sess.samples.length ? (sess.samples[sess.samples.length - 1].t - sess.samples[0].t) / 1000 : 0;
  $('anaSummary').innerHTML = `
    <div><small>Average match · ${SHAPES[sess.shape].name}</small><b style="color:${colorFor(mean)}">${Math.round(mean)}%</b></div>
    <div><small>Typical timing</small><b>${Math.abs(medOff) < 15 ? 'on' : Math.round(Math.abs(medOff)) + ' ms ' + (medOff > 0 ? 'late' : 'early')}</b></div>
    <div><small>Beats within ±60 ms</small><b>${Math.round(within)}%</b></div>
    <div><small>Beats scored · tempo</small><b>${sc.length} · ${sess.bpm.toFixed ? sess.bpm.toFixed(0) : sess.bpm} BPM</b></div>`;
  drawAnalysis();
  if (!sess._wired) {
    sess._wired = true;
    $('timeline').onclick = (e) => {
      const r = e.target.getBoundingClientRect(); const fx = (e.clientX - r.left) / r.width;
      const { tmin, tmax } = anaRange(); const t = tmin + fx * (tmax - tmin);
      let best = null, bd = 1e12; for (const x of S.session.results) { const d = Math.abs(x.t - t); if (d < bd) { bd = d; best = x; } }
      if (best) { S.session.sel = best; pb.currentTime = Math.max(0, (best.t - S.session.t0) / 1000 - 1); drawAnalysis(); }
    };
    const loop = () => { if (!$('analysis').classList.contains('hidden')) { drawPlaybackOverlay(); requestAnimationFrame(loop); } };
    requestAnimationFrame(loop);
    pb.ontimeupdate = () => drawAnalysis(true);
  }
  // open with the worst beat pre-selected (kept when switching shapes)
  if (!sess.sel) { const worst = [...sc].sort((a, b) => a.match - b.match)[0]; if (worst) sess.sel = worst; }
  drawAnalysis();
}
function anaRange() { const s = S.session; const ts = s.samples.map((x) => x.t); return { tmin: Math.min(...ts), tmax: Math.max(...ts) }; }

function drawAnalysis(onlyCursor = false) {
  const s = S.session; if (!s) return; const { tmin, tmax } = anaRange(); const pbT = s.t0 + $('playback').currentTime * 1000;
  // timeline bars
  { const c = $('timeline'); const dpr = sizeCanvas(c); const g = c.getContext('2d'); const W = c.width, H = c.height; g.clearRect(0, 0, W, H);
    const X = (t) => ((t - tmin) / (tmax - tmin)) * W; const bw = Math.max(2 * dpr, (W / Math.max(1, s.results.length)) * 0.7);
    g.strokeStyle = 'rgba(255,255,255,0.12)'; g.lineWidth = dpr; for (const lv of [50, 75]) { const y = H - (lv / 100) * (H - 14 * dpr); g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
    for (const r of s.results) {
      const x = X(r.t); if (r.match == null) { g.fillStyle = 'rgba(255,255,255,0.15)'; g.fillRect(x - bw / 2, H - 4 * dpr, bw, 4 * dpr); continue; }
      if (!r.counted) { const h = (r.match / 100) * (H - 14 * dpr); g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = dpr; g.setLineDash([3 * dpr, 3 * dpr]); g.strokeRect(x - bw / 2, H - h, bw, h); g.setLineDash([]); continue; }
      const h = (r.match / 100) * (H - 14 * dpr); g.fillStyle = colorFor(r.match); g.globalAlpha = s.sel === r ? 1 : 0.75; g.fillRect(x - bw / 2, H - h, bw, h); g.globalAlpha = 1;
      if (s.sel === r) { g.strokeStyle = '#fff'; g.lineWidth = 2 * dpr; g.strokeRect(x - bw / 2 - 2 * dpr, H - h - 2 * dpr, bw + 4 * dpr, h + 2 * dpr); }
    }
    g.fillStyle = '#fff'; g.fillRect(X(pbT) - dpr, 0, 2 * dpr, H);
    g.fillStyle = 'rgba(255,255,255,0.5)'; g.font = `${10 * dpr}px -apple-system, sans-serif`; g.fillText('75%', 4 * dpr, H - 0.75 * (H - 14 * dpr) - 3 * dpr); g.fillText('50%', 4 * dpr, H - 0.5 * (H - 14 * dpr) - 3 * dpr);
  }
  if (onlyCursor) return;
  // offsets
  { const c = $('offsetChart'); const dpr = sizeCanvas(c); const g = c.getContext('2d'); const W = c.width, H = c.height; g.clearRect(0, 0, W, H);
    const lim = 300, X = (t) => ((t - tmin) / (tmax - tmin)) * W, Y = (o) => H / 2 - (Math.max(-lim, Math.min(lim, o)) / lim) * (H / 2 - 6 * dpr);
    g.fillStyle = 'rgba(94,230,200,0.12)'; g.fillRect(0, Y(60), W, Y(-60) - Y(60));
    g.strokeStyle = 'rgba(255,255,255,0.3)'; g.lineWidth = dpr; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
    for (const r of s.results) { if (r.offsetMs == null) continue; g.beginPath(); g.arc(X(r.t), Y(r.offsetMs), (s.sel === r ? 5 : 3) * dpr, 0, 7); g.fillStyle = Math.abs(r.offsetMs) <= 60 ? '#5ee6c8' : '#ff5c7a'; g.fill(); }
    g.fillStyle = 'rgba(255,255,255,0.5)'; g.font = `${10 * dpr}px -apple-system, sans-serif`; g.fillText('late +300', 4 * dpr, 12 * dpr); g.fillText('early −300', 4 * dpr, H - 4 * dpr);
  }
  // detail of the selected beat
  { const c = $('detailChart'); const dpr = sizeCanvas(c); const g = c.getContext('2d'); const W = c.width, H = c.height; g.clearRect(0, 0, W, H);
    const r = s.sel; if (!r) return; const T = r.T, lo = r.t - T, hi = r.t + T;
    const hands = r.hand === 'both' ? ['R', 'L'] : [r.hand], nm = { R: 'right', L: 'left' };
    const desc = hands.map((h) => `<span style="color:${HAND_COL[h]}">${nm[h]}</span> ${r[h].still ? 'no movement' : Math.round(r[h].by[s.shape].match) + '% · ' + Math.round(r[h].by[s.shape].offsetMs) + ' ms'}`).join(' · ');
    $('detailTitle').innerHTML = `Beat at ${((r.t - s.t0) / 1000).toFixed(1)} s <small class="muted">${desc} · ideal speed in teal, ±1 beat</small>`;
    const X = (t) => ((t - lo) / (hi - lo)) * W, Y = (v) => H - 6 * dpr - v * (H - 14 * dpr);
    g.strokeStyle = 'rgba(255,255,255,0.25)'; g.lineWidth = dpr; for (const b of [r.t - T, r.t, r.t + T]) { g.beginPath(); g.moveTo(X(b), 0); g.lineTo(X(b), H); g.stroke(); }
    g.strokeStyle = '#5ee6c8'; g.lineWidth = 2 * dpr; g.beginPath();
    for (let px = 0; px <= W; px += 2 * dpr) { const t = lo + (px / W) * (hi - lo); const k = Math.round((t - r.t) / T); const y = Y(target(t, r.t + k * T, T, s.shape)); px ? g.lineTo(px, y) : g.moveTo(px, y); } g.stroke();
    for (const h of hands) {
      const d = r[h].delay || 0, sm = s.samples.filter((x) => x.t - d >= lo && x.t - d <= hi);
      const vmax = r[h].vmax || Math.max(...sm.map((x) => x[h].v), 1e-6);
      g.strokeStyle = HAND_COL[h]; g.lineWidth = 2.5 * dpr; g.beginPath();
      sm.forEach((x, i) => { const px = X(x.t - d), py = Y(Math.min(1.3, x[h].v / vmax)); i ? g.lineTo(px, py) : g.moveTo(px, py); }); g.stroke();
    }
  }
}

function drawPlaybackOverlay() {
  const s = S.session, pb = $('playback'), c = $('pbOverlay'); if (!s || !pb.videoWidth) return;
  const dpr = sizeCanvas(c); const g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height);
  const map = coverMap(c.width, c.height, pb.videoWidth, pb.videoHeight, true);
  const now = s.t0 + pb.currentTime * 1000;
  const tr = s.samples.filter((x) => x.t > now - 1300 && x.t <= now); if (tr.length < 2) return;
  const vref = Math.max(...tr.map((x) => x.v), CFG.minPeakSpeed);
  for (let i = 1; i < tr.length; i++) {
    const [x1, y1] = map(tr[i - 1].hx, tr[i - 1].hy), [x2, y2] = map(tr[i].hx, tr[i].hy); const age = (now - tr[i].t) / 1300;
    g.strokeStyle = `rgba(255,184,77,${(1 - age) * 0.9})`; g.lineWidth = (1.5 + 6 * tr[i].v / vref) * dpr; g.lineCap = 'round';
    g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
  }
  const l = tr[tr.length - 1]; const [x, y] = map(l.hx, l.hy); g.beginPath(); g.arc(x, y, 16 * dpr, 0, 7); g.strokeStyle = '#5ee6c8'; g.lineWidth = 3 * dpr; g.stroke();
}

function exportCSV() {
  const s = S.session; if (!s) return;
  const f = (x, n) => (x == null ? '' : x.toFixed(n));
  const head = ['beat', 'time_s', 'counted', 'live_shape', 'live_hand'];
  for (const h of ['right', 'left']) for (const k of SHAPE_KEYS) head.push(`${h}_${k}_match_pct`, `${h}_${k}_timing_ms`);
  const rows = [head.join(',')];
  s.results.forEach((r, i) => { const row = [i + 1, ((r.t - s.t0) / 1000).toFixed(3), r.counted ? 1 : 0, r.liveShape, r.liveHand];
    for (const h of ['R', 'L']) for (const k of SHAPE_KEYS) row.push(r[h].still ? '' : f(r[h].by[k].match, 1), r[h].still ? '' : f(r[h].by[k].offsetMs, 0));
    rows.push(row.join(',')); });
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv' })); a.download = 'trackbeat_beats.csv'; a.click();
}

// ---------- UI wiring ----------
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.remove('hidden'); }
function hideToast() { $('toast').classList.add('hidden'); }
const setBpm = (b) => { S.bpm = Math.max(30, Math.min(200, b)); $('bpmVal').textContent = S.bpm; };
$('bpmDown').onclick = () => setBpm(S.bpm - (S.bpm > 100 ? 4 : 2));
$('bpmUp').onclick = () => setBpm(S.bpm + (S.bpm >= 100 ? 4 : 2));
$('btnMetro').onclick = (e) => { S.clickOn = !S.clickOn; e.target.textContent = S.clickOn ? 'Click on' : 'Click off'; e.target.classList.toggle('on', S.clickOn); };
function setShape(k) {
  S.shape = k; $('btnShape').textContent = 'Ideal: ' + SHAPES[k].name.toLowerCase();
}
$('btnShape').onclick = () => setShape(SHAPE_KEYS[(SHAPE_KEYS.indexOf(S.shape) + 1) % SHAPE_KEYS.length]);
setShape(S.shape);
$('btnHand').onclick = (e) => { S.handPref = { R: 'L', L: 'both', both: 'R' }[S.handPref]; e.target.textContent = 'Hand: ' + { both: 'both', R: 'right', L: 'left' }[S.handPref]; updateLegend(); };
$('btnClose').onclick = stopAll;
$('btnRec').onclick = toggleRec;
$('btnLive').onclick = () => { Metro.unlock(); startLive(); };
document.addEventListener('pointerdown', () => { if (Metro.ctx && Metro.ctx.state !== 'running') Metro.ctx.resume().then(() => { Metro.resync(); hideToast(); }); });
$('fileInput').onchange = (e) => e.target.files[0] && startFile(e.target.files[0]);
$('btnExport').onclick = exportCSV;
$('btnAnaClose').onclick = () => { $('analysis').classList.add('hidden'); $('playback').pause(); if (S.mode === 'live') Metro.start(); else stopAll(); };
const bpm0 = Number(params.get('bpm')); if (bpm0) setBpm(bpm0);

$('btnLive').disabled = true;
loadModel().then(() => { $('loadStatus').textContent = `Tracking model ready (${S.delegate}).`; $('btnLive').disabled = false; window.__ready = true; })
  .catch((e) => { $('loadStatus').textContent = 'Could not load the tracking model: ' + e.message; console.error(e); });
window.__S = S;
