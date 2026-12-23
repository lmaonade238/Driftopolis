// Synthesized sound via Web Audio — no audio files needed.
// Engine rev (follows speed + throttle), tire squeal (follows drift),
// two-tone horn (near misses / player), impact thumps (collisions).
// The AudioContext can only start after a user gesture (autoplay policy);
// main.js calls initAudio()/resume() on the first keypress or click.
import { MAX_SPEED } from './config.js';

let ctx = null;
let master = null;
let engine = null; // { o1, o2, o3, lp, gain }
let skid = null;   // { bp, gain }
let noiseBuf = null;
let muted = false;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function ready() { return !!ctx; }

export function initAudio() {
  if (ctx) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  ctx = new AC();

  master = ctx.createGain();
  master.gain.value = muted ? 0 : 0.55;
  master.connect(ctx.destination);

  // --- engine: two detuned saws + a half-rate sub, through a lowpass ---
  const gain = ctx.createGain();
  gain.gain.value = 0;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 400;
  const o1 = ctx.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = 55;
  const o2 = ctx.createOscillator(); o2.type = 'sawtooth'; o2.frequency.value = 55; o2.detune.value = 14;
  const o3 = ctx.createOscillator(); o3.type = 'square'; o3.frequency.value = 27.5;
  const subG = ctx.createGain(); subG.gain.value = 0.6;
  o1.connect(lp); o2.connect(lp); o3.connect(subG); subG.connect(lp);
  lp.connect(gain); gain.connect(master);
  o1.start(); o2.start(); o3.start();
  engine = { o1, o2, o3, lp, gain };

  // --- tire squeal: looping noise through a bandpass, gain driven per frame ---
  noiseBuf = makeNoise(1.5);
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf; src.loop = true;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = 700; bp.Q.value = 1.4;
  const sg = ctx.createGain(); sg.gain.value = 0;
  src.connect(bp); bp.connect(sg); sg.connect(master);
  src.start();
  skid = { bp, gain: sg };
}

function makeNoise(seconds) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

export function resume() {
  if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
}

export function setMuted(m) {
  muted = m;
  if (master) master.gain.setTargetAtTime(m ? 0 : 0.55, ctx.currentTime, 0.04);
}
export function isMuted() { return muted; }

// Per-frame engine + skid mix.
// s = { speed (m/s), rpm (0..1), throttle (bool), handbrake (bool), drift (0..1) }
export function updateEngine(dt, s) {
  if (!ctx) return;
  const t = ctx.currentTime;
  // Pitch follows gear RPM: sweeps up within a gear, drops on upshifts,
  // flares on downshifts.
  const rpmN = clamp(typeof s.rpm === 'number' ? s.rpm : Math.min(1, s.speed / MAX_SPEED), 0, 1);
  const blip = s.throttle ? 1 : 0;
  const f = 52 + rpmN * 165 + blip * 30 + (s.handbrake ? 25 : 0);
  engine.o1.frequency.setTargetAtTime(f, t, 0.06);
  engine.o2.frequency.setTargetAtTime(f * 1.008, t, 0.06);
  engine.o3.frequency.setTargetAtTime(f * 0.5, t, 0.06);
  engine.lp.frequency.setTargetAtTime(250 + rpmN * 1700 + blip * 500, t, 0.08);
  engine.gain.gain.setTargetAtTime(0.05 + rpmN * 0.13 + blip * 0.07, t, 0.08);

  const squeal = clamp(s.drift, 0, 1) * 0.2 + (s.handbrake && s.speed > 4 ? 0.08 : 0);
  skid.gain.gain.setTargetAtTime(Math.min(0.28, squeal), t, 0.05);
  skid.bp.frequency.setTargetAtTime(550 + s.speed * 7, t, 0.1);
}

// Gear shift: mechanical clunk (bandpassed noise + low thump). The engine
// note itself drops/rises via the per-frame RPM follow in updateEngine().
export function gearShift(up) {
  if (!ctx || muted) return;
  const t = ctx.currentTime;

  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = up ? 1500 : 950;
  bp.Q.value = 2;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.14, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
  src.connect(bp); bp.connect(g); g.connect(master);
  src.start(t, Math.random() * 0.8); src.stop(t + 0.1);

  const o = ctx.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(up ? 130 : 95, t);
  o.frequency.exponentialRampToValueAtTime(55, t + 0.08);
  const og = ctx.createGain();
  og.gain.setValueAtTime(0.12, t);
  og.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
  o.connect(og); og.connect(master);
  o.start(t); o.stop(t + 0.12);
}

// Two-tone horn (player or AI). vol is typically distance-attenuated.
export function horn(vol = 0.25, dur = 0.4) {
  if (!ctx || muted || vol <= 0.004) return;
  const t = ctx.currentTime;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.03);
  g.gain.setValueAtTime(vol, t + Math.max(0.06, dur - 0.09));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  g.connect(master);
  for (const f of [392, 494]) { // G4 + B4: classic horn two-tone
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.value = f;
    o.connect(g);
    o.start(t); o.stop(t + dur + 0.02);
  }
}

// Collision thump: falling low sine + filtered noise burst. strength 0..1.
export function impact(strength = 0.6) {
  if (!ctx || muted) return;
  const t = ctx.currentTime;
  const s = clamp(strength, 0.08, 1);

  const o = ctx.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(80 + 40 * s, t);
  o.frequency.exponentialRampToValueAtTime(34, t + 0.28);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.5 * s, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
  o.connect(g); g.connect(master);
  o.start(t); o.stop(t + 0.32);

  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(2600, t);
  lp.frequency.exponentialRampToValueAtTime(280, t + 0.26);
  const ng = ctx.createGain();
  ng.gain.setValueAtTime(0.4 * s, t);
  ng.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
  src.connect(lp); lp.connect(ng); ng.connect(master);
  src.start(t, Math.random() * 0.8); src.stop(t + 0.3);
}