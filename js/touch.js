// Touch controls for coarse-pointer devices: virtual joystick (left),
// GLIDE + HORN buttons (right), camera-drag strip (top), mute + settings
// sheet. Injected by main.js; desktop path is a no-op.
//
// Design notes:
// - Writes into `state`, which main.js merges into readInput() — car.js is
//   untouched.
// - Joystick and glide own independent pointerIds, so steering + glide held
//   together is exactly the drift combo.
// - Camera drag reports deltas through hooks; main.js owns free-look state.

const state = { steerX: 0, steerY: 0, glide: false };

export function inputState() { return state; }

const isCoarse = () =>
  window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

const store = {
  get(k, d) { try { const v = localStorage.getItem('drift.touch.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('drift.touch.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

const settings = {
  glideMode: store.get('glideMode', 'hold'), // 'hold' | 'toggle'
  mirror: store.get('mirror', false),
  opacity: store.get('opacity', 1),
};

let hooks = {};

export function initTouch(h = {}) {
  hooks = h;
  if (isCoarse()) { build(); return; }
  // Hybrid devices (touchscreen laptops): build on first real touch.
  window.addEventListener('touchstart', () => { if (!built) build(); }, { once: true, passive: true });
}

let built = false;

// --- build -----------------------------------------------------------------
function build() {
  if (built) return;
  built = true;
  document.body.classList.add('touch-ui');
  applyMirror();
  applyOpacity();

  const root = document.createElement('div');
  root.id = 'touch';

  // Camera strip: drag anywhere up top to orbit; release snaps back after the
  // same 2 s hold the desktop right-drag uses.
  if (hooks.look) {
    const cam = el('div', 'tz-cam', root);
    let id = null, px = 0, py = 0;
    cam.addEventListener('pointerdown', (e) => {
      if (id !== null) return;
      id = e.pointerId; px = e.clientX; py = e.clientY;
      cam.setPointerCapture(id);
      hooks.look.begin(px, py);
    });
    cam.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id) return;
      hooks.look.move(e.clientX - px, e.clientY - py);
      px = e.clientX; py = e.clientY;
    });
    const endCam = (e) => {
      if (e.pointerId !== id) return;
      id = null;
      hooks.look.end();
    };
    cam.addEventListener('pointerup', endCam);
    cam.addEventListener('pointercancel', endCam);
  }

  // Joystick zone (bottom-left): dynamic — base appears where the thumb lands.
  const stickZone = el('div', 'tz-stick', root);
  const stick = el('div', 'tz-stick-base', stickZone);
  const knob = el('div', 'tz-stick-knob', stick);
  stickZone.addEventListener('pointerdown', (e) => startStick(e, stickZone, stick, knob));
  stickZone.addEventListener('pointermove', moveStick);
  stickZone.addEventListener('pointerup', endStick);
  stickZone.addEventListener('pointercancel', endStick);

  // Buttons (bottom-right).
  const btns = el('div', 'tz-buttons', root);
  const glide = el('button', 'tz-btn tz-glide', btns);
  glide.textContent = 'DRIFT';
  bindGlide(glide);
  const hornBtn = el('button', 'tz-btn tz-horn', btns);
  hornBtn.textContent = '📢';
  hornBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); if (hooks.horn) hooks.horn(); });

  // Mute + settings row (top-left, clear of the play area).
  const topRow = el('div', 'tz-top', root);
  const muteBtn = el('button', 'tz-btn tz-mute', topRow);
  muteBtn.textContent = hooks.isMuted && hooks.isMuted() ? '🔇' : '🔊';
  muteBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    hooks.toggleMute();
    muteBtn.textContent = hooks.isMuted && hooks.isMuted() ? '🔇' : '🔊';
  });

  // Settings sheet (gear sits beside mute in the top row).
  const gear = el('button', 'tz-btn tz-gear', topRow);
  gear.textContent = '⚙️';
  const sheet = el('div', 'tz-sheet', root);
  sheet.hidden = true;
  gear.addEventListener('pointerdown', (e) => { e.preventDefault(); sheet.hidden = !sheet.hidden; });
  sheet.appendChild(settingRow('Drift mode', glideModeControl()));
  sheet.appendChild(settingRow('Mirror controls', mirrorControl()));
  sheet.appendChild(settingRow('UI opacity', opacityControl()));
  if (hooks.setRenderScale) sheet.appendChild(settingRow('Render', renderControl()));
  if (hooks.openMultiplayer) {
    const row = el('div', 'tz-row');
    const b = el('button', 'tz-toggle', row);
    b.textContent = 'Multiplayer';
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); hooks.openMultiplayer(); });
    sheet.appendChild(row);
  }

  document.body.appendChild(root);
}

// --- helpers -----------------------------------------------------------------
function el(tag, cls, parent) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (parent) parent.appendChild(n);
  return n;
}

function settingRow(label, control) {
  const row = el('div', 'tz-row');
  const l = el('span', 'tz-row-label', row);
  l.textContent = label;
  row.appendChild(control);
  return row;
}

// --- joystick ----------------------------------------------------------------
let stickPid = null;
let stickOrigin = { x: 0, y: 0 };

function startStick(e, zone, base, knob) {
  if (stickPid !== null) return;           // one finger owns the stick
  stickPid = e.pointerId;
  stickOrigin = { x: e.clientX, y: e.clientY };
  zone.setPointerCapture(stickPid);
  base.style.left = e.clientX + 'px';
  base.style.top = e.clientY + 'px';
  base.classList.add('on');
  knob.style.transform = 'translate(0px, 0px)';
}

function moveStick(e) {
  if (e.pointerId !== stickPid) return;
  const base = e.currentTarget.querySelector('.tz-stick-base');
  const knob = base.querySelector('.tz-stick-knob');
  const dx = e.clientX - stickOrigin.x;
  const dy = e.clientY - stickOrigin.y;
  const R = 60;                            // full-deflection radius (px)
  const len = Math.hypot(dx, dy) || 1;
  const k = len > R ? R / len : 1;
  knob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
  state.steerX = clamp(dx / R, -1, 1);
  state.steerY = clamp(dy / R, -1, 1);
}

function endStick(e) {
  if (e.pointerId !== stickPid) return;
  stickPid = null;
  state.steerX = 0;
  state.steerY = 0;
  const base = e.currentTarget.querySelector('.tz-stick-base');
  if (base) base.classList.remove('on');
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

// --- glide button ----------------------------------------------------------
function bindGlide(btn) {
  const set = (on) => { state.glide = on; btn.classList.toggle('held', on); };
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (settings.glideMode === 'toggle') {
      set(!state.glide);
      return;
    }
    set(true);
    try { btn.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    const up = () => set(false);
    btn.addEventListener('pointerup', up, { once: true });
    btn.addEventListener('pointercancel', up, { once: true });
  });
}

// --- settings sheet ---------------------------------------------------------
function glideModeControl() {
  const wrap = el('div', 'tz-seg');
  for (const mode of ['hold', 'toggle']) {
    const b = el('button', 'tz-seg-btn', wrap);
    b.textContent = mode === 'hold' ? 'Hold' : 'Toggle';
    b.classList.toggle('on', settings.glideMode === mode);
    b.addEventListener('click', () => {
      settings.glideMode = mode;
      store.set('glideMode', mode);
      wrap.querySelectorAll('button').forEach((x, i) =>
        x.classList.toggle('on', (i === 0) === (mode === 'hold')));
    });
  }
  return wrap;
}

function mirrorControl() {
  const b = el('button', 'tz-toggle');
  const paint = () => {
    b.textContent = settings.mirror ? 'On' : 'Off';
    b.classList.toggle('on', settings.mirror);
  };
  paint();
  b.addEventListener('click', () => {
    settings.mirror = !settings.mirror;
    store.set('mirror', settings.mirror);
    paint();
    applyMirror();
  });
  return b;
}

function opacityControl() {
  const wrap = el('div', 'tz-range-wrap');
  const r = el('input', 'tz-range', wrap);
  r.type = 'range';
  r.min = '40';
  r.max = '100';
  r.value = String(Math.round(settings.opacity * 100));
  r.addEventListener('input', () => {
    settings.opacity = Number(r.value) / 100;
    store.set('opacity', settings.opacity);
    document.body.style.setProperty('--tz-opacity', String(settings.opacity));
  });
  return wrap;
}

function renderControl() {
  const wrap = el('div', 'tz-range-wrap');
  const r = el('input', 'tz-range', wrap);
  r.type = 'range';
  r.min = '1';
  r.max = '10';
  r.step = '1';
  r.value = String(hooks.getRenderScale());
  const lab = el('b', 'tz-range-val', wrap);
  lab.textContent = r.value + 'x';
  r.addEventListener('input', () => {
    lab.textContent = r.value + 'x';
    hooks.setRenderScale(Number(r.value));
  });
  return wrap;
}

function applyMirror() { document.body.classList.toggle('mirror', settings.mirror); }
function applyOpacity() { document.body.style.setProperty('--tz-opacity', String(settings.opacity)); }