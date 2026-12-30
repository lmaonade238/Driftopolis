// Entry point: renderer, scene, sun, chase camera, input and the game loop.
import * as THREE from 'three';
import {
  SUN_DIR, SKY_COLOR, FOG_NEAR, FOG_FAR, CAM_FAR,
  SUN_SQUARE_DIST, SUN_SQUARE_SIZE, SUN_SQUARE_COLOR, SUN_SQUARE_ELEV_DEG,
  MP_MAX_PLAYERS, PLAYER_COLORS,
} from './config.js?v=5';
import { World } from './world.js?v=5';
import { PlayerCar } from './car.js?v=5';
import { Traffic } from './traffic.js?v=5';
import { DebrisField } from './debris.js?v=5';
import { Net, fetchServerList } from './net.js?v=5';
import { Speedometer, SpeedBar } from './hud.js?v=5';
import { toast } from './ui.js?v=5';
import * as sound from './sound.js?v=5';
import { initTouch, inputState } from './touch.js?v=5';

const isCoarse = window.matchMedia('(pointer: coarse)').matches;

// --- renderer -------------------------------------------------------------
const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;

// --- scene, sky, fog ------------------------------------------------------
const scene = new THREE.Scene();
scene.background = new THREE.Color(SKY_COLOR);
scene.fog = new THREE.Fog(SKY_COLOR, FOG_NEAR, FOG_FAR);

// --- sun: always daytime, from the east at a 9 am angle (~40 deg elevation)
const sun = new THREE.DirectionalLight(0xfff2dd, 2.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -110;
sun.shadow.camera.right = 110;
sun.shadow.camera.top = 110;
sun.shadow.camera.bottom = -110;
sun.shadow.camera.near = 20;
sun.shadow.camera.far = 420;
sun.shadow.bias = -0.0004;
scene.add(sun);
scene.add(sun.target);

// soft sky/ground bounce fill so shadows stay readable
const hemi = new THREE.HemisphereLight(0xcfe4f7, 0x6f7a68, 0.75);
scene.add(hemi);

// The sun itself: a plain white-yellowish square in the eastern sky. It rides
// along with the camera, ignores fog and is never culled, so the render-
// distance slider never affects it. Kept out of all shadow logic. Azimuth
// follows the light direction; elevation is lowered to stay in frame.
const sunAz = Math.atan2(SUN_DIR[2], SUN_DIR[0]);
const sunEl = SUN_SQUARE_ELEV_DEG * Math.PI / 180;
const sunDirV = new THREE.Vector3(
  Math.cos(sunEl) * Math.cos(sunAz),
  Math.sin(sunEl),
  Math.cos(sunEl) * Math.sin(sunAz),
);
const sunSquare = new THREE.Mesh(
  new THREE.PlaneGeometry(SUN_SQUARE_SIZE, SUN_SQUARE_SIZE),
  new THREE.MeshBasicMaterial({ color: SUN_SQUARE_COLOR, fog: false }),
);
sunSquare.frustumCulled = false;
scene.add(sunSquare);

// --- game objects ---------------------------------------------------------
const world = new World(scene);
const car = new PlayerCar(scene);
const traffic = new Traffic(scene);
const speedo = isCoarse
  ? new SpeedBar(document.getElementById('hud'))
  : new Speedometer(document.getElementById('speedoCanvas'));

// Breakable props (trees, traffic lights) + multiplayer. Both are optional:
// debris runs solo, net degrades to singleplayer when the socket is absent.
const debris = new DebrisField(scene, world,
  (v) => hitSound(v),
  (evt) => net._send('prop', evt));
const net = new Net(scene, car, {
  onStatus: (status) => mpSetStatus(status),
  onError: (msg) => {
    mpShowMsg(msg);
    toast(msg);
    if (!mpModal.hidden) mpRefreshList();  // entry went stale? refresh the lobby
  },
  onRoster: (players, msg) => {
    if (msg) toast(msg);
    if (players) {
      mpSetStatus(players);
      mpShowMsg('');          // success — clear any pending text
      mpStopPolling();        // lobby polling stops with the modal
      mpModal.hidden = true;  // and get the player back to driving
      const me = players.find((p) => p.id === net.id);
      // The server assigns the pick when it is free, otherwise the first free
      // color — adopt whatever it settled on (car + swatch selection).
      if (me) mpSelectColor(me.color);
    }
  },
  onProp: (m) => debris.remoteBreak(m),
});

// --- chase camera ---------------------------------------------------------
const cam = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, CAM_FAR);
cam.position.set(car.pos.x - 10, 4.2, car.pos.z);
const camTarget = new THREE.Vector3();
const lookTarget = new THREE.Vector3();
const _freePos = new THREE.Vector3();
const _fwd = new THREE.Vector3();

// --- free look: right-drag orbits the camera around the car; two seconds
// after the button is released the view eases back to the chase camera.
const CHASE_BACK = 9.5;   // chase camera sits this far behind the car...
const CHASE_Y = 4.2;      // ... at this world height
const ORBIT_R = Math.hypot(CHASE_BACK, CHASE_Y - car.pos.y);
const BASE_EL = Math.atan2(CHASE_Y - car.pos.y, CHASE_BACK);
const SNAP_BACK_T = 0.4;  // seconds for the snap-back ease
const fl = { active: false, yaw: 0, pitch: 0, blend: 0, releaseAt: -1, px: 0, py: 0 };
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 2) return;
  fl.active = true;
  fl.releaseAt = -1;
  fl.px = e.clientX; fl.py = e.clientY;
  try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
});
canvas.addEventListener('pointermove', (e) => {
  if (!fl.active) return;
  const dx = e.clientX - fl.px, dy = e.clientY - fl.py;
  fl.px = e.clientX; fl.py = e.clientY;
  fl.yaw += dx * 0.0045;
  // clamp keeps the orbit above street level (min el ~0.06 rad) and under ~1.2 rad up
  fl.pitch = Math.max(0.06 - BASE_EL, Math.min(0.9, fl.pitch + dy * 0.004));
});
function endFreeLook(e) {
  if (!fl.active) return;
  if (e.type === 'pointerup' && e.button !== 2) return;
  fl.active = false;
  fl.releaseAt = performance.now() / 1000 + 2;   // hold chase view for 2 s, then ease back
}
canvas.addEventListener('pointerup', endFreeLook);
canvas.addEventListener('pointercancel', endFreeLook);

// --- input ----------------------------------------------------------------
const keys = Object.create(null);
const BLOCKED = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
window.addEventListener('keydown', (e) => {
  keys[e.code] = true;
  if (BLOCKED.has(e.code)) e.preventDefault();
  // browsers only allow audio after a user gesture: start it on first input
  sound.initAudio();
  sound.resume();
  if (e.code === 'KeyH') sound.horn(0.3, 0.35);
  if (e.code === 'KeyM') {
    sound.setMuted(!sound.isMuted());
    toast(sound.isMuted() ? 'Sound: off' : 'Sound: on');
  }
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });
window.addEventListener('pointerdown', () => { sound.initAudio(); sound.resume(); });

// Virtual joystick + GLIDE feed the same input shape the keyboard produces.
function readInput() {
  const t = inputState();
  return {
    up: !!(keys.KeyW || keys.ArrowUp) || t.steerY < -0.3,
    down: !!(keys.KeyS || keys.ArrowDown) || t.steerY > 0.35,
    left: !!(keys.KeyA || keys.ArrowLeft) || t.steerX < -0.3,
    right: !!(keys.KeyD || keys.ArrowRight) || t.steerX > 0.3,
    hb: !!keys.Space || t.glide,
  };
}

// Car-on-car collision physics: equal-mass impulse exchange between the
// player and AI cars. The faster the two are closing, the more both lose.
const PUSH_R = 4.2;         // contact radius (~two car widths)
const RESTITUTION = 0.25;   // slight bounce so hits feel physical
const MAX_DV = 26;          // cap on per-car speed change from one hit (m/s)
const AI_SPEED_CAP = 35;    // an AI car can't be launched past this (m/s)
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));

function collideWithTraffic() {
  for (const c of traffic.cars) {
    if (!c.active || c.mode === 'turn') continue;
    const dx = car.pos.x - c.mesh.position.x;
    const dz = car.pos.z - c.mesh.position.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > PUSH_R * PUSH_R || d2 < 1e-6) continue;
    const d = Math.sqrt(d2);
    const nx = dx / d, nz = dz / d;   // contact normal: AI -> player
    const overlap = PUSH_R - d;

    // AI car velocity in world space (it always moves along its heading)
    const ah = c.headingOf();
    const fx = Math.sin(ah), fz = Math.cos(ah);
    const avx = fx * c.speed, avz = fz * c.speed;

    // push apart: player takes 60% of the separation, AI 40% along its lane
    car.pos.x += nx * overlap * 0.6;
    car.pos.z += nz * overlap * 0.6;
    if (c.axis === 'x') c.along -= nx * overlap * 0.4;
    else c.along -= nz * overlap * 0.4;

    // closing speed along the normal; skip if already separating
    const vrel = (car.vel.x - avx) * nx + (car.vel.z - avz) * nz;
    if (vrel >= 0) continue;

    // equal-mass impulse: dv = -(1 + e) * vrel / 2 along the normal
    const dv = clampN(-(1 + RESTITUTION) * vrel * 0.5, 0, MAX_DV);
    car.vel.x += nx * dv;
    car.vel.z += nz * dv;

    // the AI feels the equal-and-opposite impulse along its travel direction
    const dvAlong = -(nx * fx + nz * fz) * dv;
    c.speed = clampN(c.speed + dvAlong, 0, AI_SPEED_CAP);

    hitSound(dv);
  }
}

// Collision thumps, rate-limited so one hit can't machine-gun.
let lastHitSnd = -10;
function hitSound(dv) {
  if (dv <= 3 || simTime - lastHitSnd < 0.25) return;
  lastHitSnd = simTime;
  sound.impact(Math.min(1, dv / 32));
}

// AI drivers honk when the player closes on them fast (near miss).
function nearMissHorns(dt) {
  for (const c of traffic.cars) {
    if (!c.active) continue;
    if (c.hornCd === undefined) c.hornCd = 0;
    c.hornCd -= dt;
    if (c.hornCd > 0) continue;
    const dx = car.pos.x - c.mesh.position.x;
    const dz = car.pos.z - c.mesh.position.z;
    const d = Math.hypot(dx, dz);
    if (d > 9 || d < 1e-4) continue;
    // gap-closing rate along the AI -> player line (positive = closing)
    const ah = c.headingOf();
    const closing = (c.speed * (Math.sin(ah) * dx + Math.cos(ah) * dz)
                   - (car.vel.x * dx + car.vel.z * dz)) / d;
    if (closing > 7) {
      c.hornCd = 2.5;
      sound.horn(0.06 + 0.2 * (1 - d / 9), 0.45);
    }
  }
}

window.addEventListener('resize', () => {
  cam.aspect = window.innerWidth / window.innerHeight;
  cam.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// --- render distance slider: scales chunks, fog, camera range and traffic ---
const rdSlider = document.getElementById('rdSlider');
const rdValue = document.getElementById('rdValue');
function applyRenderScale(mult) {
  world.setScale(mult);
  traffic.setScale(mult);
  scene.fog.near = FOG_NEAR * mult;
  scene.fog.far = FOG_FAR * mult;
  cam.far = CAM_FAR * mult;
  cam.updateProjectionMatrix();
  rdValue.textContent = mult + 'x';
}
rdSlider.addEventListener('input', () => applyRenderScale(Number(rdSlider.value)));
if (isCoarse) rdSlider.value = '2';   // phones/tablets: lighter draw distance
applyRenderScale(Number(rdSlider.value));

// --- Touch controls (coarse-pointer devices): the joystick and GLIDE button feed
// the same input shape as the keyboard, the camera strip reuses free-look, and
// the settings sheet covers horn / mute / render distance. Desktop never builds
// the UI — initTouch no-ops until a real touch arrives on hybrid devices.
// NOTE: must run after rdSlider exists — on coarse pointers build() is immediate
// and its render-control row reads rdSlider; a TDZ throw here kills the module
// (black canvas on phones).
initTouch({
  look: {
    begin(px, py) { fl.active = true; fl.releaseAt = -1; fl.px = px; fl.py = py; },
    move(dx, dy) {
      fl.yaw += dx * 0.006;
      fl.pitch = Math.max(0.06 - BASE_EL, Math.min(0.9, fl.pitch + dy * 0.005));
    },
    end() { fl.active = false; fl.releaseAt = performance.now() / 1000 + 2; },
  },
  horn() { sound.horn(0.3, 0.35); },
  isMuted: () => sound.isMuted(),
  toggleMute() {
    sound.setMuted(!sound.isMuted());
    toast(sound.isMuted() ? 'Sound: off' : 'Sound: on');
  },
  getRenderScale: () => Number(rdSlider.value),
  setRenderScale(v) { rdSlider.value = String(v); applyRenderScale(Number(v)); },
  openMultiplayer() { document.getElementById('mpBtn').click(); },
});

// --- multiplayer UI: lobby modal, status chip -----------------------------
const mpModal = document.getElementById('mpModal');
const mpMsg = document.getElementById('mpMsg');
const mpStatusEl = document.getElementById('mpStatus');
const mpLeaveBtn = document.getElementById('mpLeave');
const mpUserInput = document.getElementById('mpUser');
const mpServersEl = document.getElementById('mpServers');
const mpListCount = document.getElementById('mpListCount');

function mpShowMsg(msg) {
  mpMsg.textContent = msg || '';
  mpMsg.classList.toggle('err', !!msg);
}
function mpSetStatus(arg) {
  if (arg === null) {                     // disconnected
    mpStatusEl.textContent = '';
    mpStatusEl.hidden = true;
    mpLeaveBtn.hidden = true;
    return;
  }
  if (typeof arg === 'string') {          // 'connected' — socket up, no server yet
    mpStatusEl.textContent = 'Server online — open Multiplayer to pick one';
    mpStatusEl.hidden = false;
    return;
  }
  const players = arg;                    // roster array after joining
  mpStatusEl.textContent =
    `${net.room} · ${players.map((p) => p.name).join(', ')} (${players.length}/${net.maxPlayers || MP_MAX_PLAYERS})`;
  mpStatusEl.hidden = false;
  mpLeaveBtn.hidden = false;
}

// --- lobby list: live servers, click-to-join ------------------------------
let mpListCap = 0;          // server cap from the API, for the "x/5 live" label
let mpListTimer = 0;        // poll interval while the modal is open
let mpListTick = 0;

function mpTimeLeft(expiresAt) {
  // Public rooms carry no expiry (null): never render a countdown for them.
  if (!Number.isFinite(expiresAt)) return 'always';
  const s = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s left` : `${s}s left`;
}

async function mpRefreshList() {
  let servers;
  try {
    const data = await fetchServerList();
    servers = Array.isArray(data.servers) ? data.servers : [];
    mpListCap = Number(data.cap) || mpListCap;
  } catch {
    mpListCount.textContent = 'list unavailable';
    mpServersEl.innerHTML = '';
    const empty = document.createElement('div');
    empty.className = 'mpServerEmpty';
    empty.textContent = 'Could not reach the server list. Start the multiplayer server (see README).';
    mpServersEl.appendChild(empty);
    return;
  }
  // The cap counts player-created servers; the standing Public one is extra.
  const live = servers.filter((s) => !s.public).length;
  mpListCount.textContent = `${live}/${mpListCap || '?'} live`;
  mpServersEl.innerHTML = '';
  if (servers.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'mpServerEmpty';
    empty.textContent = 'No live servers — start one below!';
    mpServersEl.appendChild(empty);
    return;
  }
  for (const s of servers) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'mpServerRow';
    const name = document.createElement('b');
    name.textContent = s.name;
    row.append(name);
    if (s.public) {
      const badge = document.createElement('span');
      badge.className = 'mpPublicBadge';
      badge.textContent = 'Public';
      row.append(badge);
    }
    const meta = document.createElement('span');
    meta.className = 'mpServerMeta';
    meta.textContent = `${s.players}/${s.max}`;
    const time = document.createElement('span');
    time.className = 'mpServerTime';
    if (s.public) {
      time.textContent = 'always on';
    } else {
      time.dataset.expires = s.expiresAt;
      time.textContent = mpTimeLeft(s.expiresAt);
    }
    row.append(meta, time);
    row.addEventListener('click', () => {
      // Public rooms auto-name drivers — no username needed to join them.
      const user = s.public ? null : mpUsername();
      if (!s.public && !user) return;
      mpShowMsg(net.connected ? '' : 'Connecting to server…');
      net.join(s.name, user, mpColor);
    });
    mpServersEl.appendChild(row);
  }
}

// Countdown labels tick every second; the list itself re-fetches every 5 s
// while the modal is open (cheap: a few rows of JSON).
function mpStartPolling() {
  mpStopPolling();
  mpListTick = 0;
  mpRefreshList();
  mpListTimer = setInterval(() => {
    for (const el of mpServersEl.querySelectorAll('.mpServerTime')) {
      if (el.dataset.expires === undefined) continue; // public row: static label
      el.textContent = mpTimeLeft(Number(el.dataset.expires));
    }
    if (++mpListTick % 5 === 0) mpRefreshList();
  }, 1000);
}
function mpStopPolling() {
  if (mpListTimer) { clearInterval(mpListTimer); mpListTimer = 0; }
}

// The username rides along with every create/join: validated client-side for
// instant feedback, again server-side for the wire.
function mpUsername() {
  const user = mpUserInput.value.trim();
  if (!user) {
    mpShowMsg('Pick a username first (any name, 1–24 characters).');
    mpUserInput.focus();
    return null;
  }
  return user;
}

// Car color picker: the pick rides along with create/join; the server
// validates it and falls back to the first free color when it is taken.
const mpColorsEl = document.getElementById('mpColors');
const COLOR_NAMES = ['red', 'blue', 'green', 'yellow', 'purple', 'orange'];
let mpColor = PLAYER_COLORS[0];
function mpSelectColor(hex) {
  mpColor = hex;
  for (const b of mpColorsEl.children) {
    b.classList.toggle('sel', Number(b.dataset.color) === hex);
  }
  car.mesh.userData.bodyMat.color.setHex(hex); // live preview on the car
}
PLAYER_COLORS.forEach((hex, i) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'mpSwatch';
  b.dataset.color = hex;
  b.style.background = '#' + hex.toString(16).padStart(6, '0');
  b.title = COLOR_NAMES[i] || 'color';
  b.setAttribute('aria-label', 'Car color: ' + (COLOR_NAMES[i] || 'color'));
  b.addEventListener('click', () => mpSelectColor(hex));
  mpColorsEl.appendChild(b);
});
mpSelectColor(mpColor);

document.getElementById('mpBtn').addEventListener('click', () => {
  mpModal.hidden = false;
  if (!net.ws) { net.connect(); mpShowMsg(''); }
  mpStartPolling();
});
document.getElementById('mpClose').addEventListener('click', () => {
  mpStopPolling();
  mpModal.hidden = true;
});
document.getElementById('mpRefresh').addEventListener('click', () => mpRefreshList());
document.getElementById('mpCreate').addEventListener('click', () => {
  const user = mpUsername();
  if (!user) return;
  mpShowMsg(net.connected ? '' : 'Connecting to server…');
  net.create(user, mpColor);
});
mpLeaveBtn.addEventListener('click', () => { net.leave(); mpRefreshList(); });

// Warm the chunks the player starts in before the first frame.
world.update(car.pos.x, car.pos.z);

let simTime = 0; // simulation clock for traffic lights and AI
let last = performance.now();

function frame(now) {
  requestAnimationFrame(frame); // schedule first so one bad frame can't kill the loop
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  simTime += dt;

  world.update(car.pos.x, car.pos.z);       // stream chunks around the car
  const input = readInput();
  car.update(dt, input);
  if (car.shiftEvent) sound.gearShift(car.shiftEvent === 'up');
  const preSpeed = car.speed();
  car.collideBuildings(world.aabbs);
  hitSound(preSpeed - car.speed());         // thump on building impacts
  collideWithTraffic();
  debris.update(dt, car);
  net.update(dt, simTime);
  world.updateLights(simTime);
  traffic.update(dt, simTime, car.pos.x, car.pos.z, car.pos);
  nearMissHorns(dt);

  // Sun tracks the car so the shadow map stays crisp wherever we drive.
  sun.position.set(
    car.pos.x + SUN_DIR[0] * 170,
    SUN_DIR[1] * 170,
    car.pos.z + SUN_DIR[2] * 170,
  );
  sun.target.position.set(car.pos.x, 0, car.pos.z);

  // Chase camera behind the car; right-drag free look orbits around it.
  const fwd = car.forward(_fwd);
  camTarget.set(car.pos.x - fwd.x * CHASE_BACK, CHASE_Y, car.pos.z - fwd.z * CHASE_BACK);

  // Snap back: 2 s after the right button is released, ease blend 0 -> 1 so the
  // orbit position morphs into the chase position, then hand back cleanly.
  if (fl.releaseAt >= 0 && !fl.active) {
    const now = performance.now() / 1000;
    if (now >= fl.releaseAt) {
      fl.blend = Math.min(1, fl.blend + dt / SNAP_BACK_T);
      if (fl.blend >= 1) { fl.releaseAt = -1; fl.yaw = 0; fl.pitch = 0; fl.blend = 0; }
    }
  }
  const el = BASE_EL + fl.pitch;
  const az = car.heading + Math.PI + fl.yaw;
  _freePos.set(
    car.pos.x + Math.sin(az) * Math.cos(el) * ORBIT_R,
    car.pos.y + Math.sin(el) * ORBIT_R,
    car.pos.z + Math.cos(az) * Math.cos(el) * ORBIT_R,
  );
  _freePos.lerp(camTarget, fl.blend);
  cam.position.lerp(_freePos, 1 - Math.exp(-10 * dt));
  lookTarget.set(car.pos.x + fwd.x * 5, 1.4, car.pos.z + fwd.z * 5);
  cam.lookAt(lookTarget);

  // Keep the sun square parked in the eastern sky, facing the camera.
  sunSquare.position.copy(cam.position).addScaledVector(sunDirV, SUN_SQUARE_DIST);
  sunSquare.lookAt(cam.position);

  // Sound: engine follows speed + throttle, squeal follows the lateral slide.
  const lat = Math.abs(car.vel.x * -Math.cos(car.heading) + car.vel.z * Math.sin(car.heading));
  sound.updateEngine(dt, {
    speed: car.speed(),
    rpm: car.rpm(),
    throttle: input.up,
    handbrake: input.hb,
    drift: car.speed() > 2.5 ? Math.min(1, lat / 6) : 0,
  });

  speedo.draw(car.speed(), car.gearLabel());
  renderer.render(scene, cam);
}
requestAnimationFrame(frame);
// Debug/testing handle (harmless in normal play).
window.__city = { car, world, traffic, speedo, cam, sound, renderer, sunSquare, applyRenderScale, debris, net };