// Multiplayer client: connects to the WebSocket endpoint next to the page
// (/ws when served by server/server.js locally, /driftopolis/ws behind the
// nginx proxy in production), joins a public server from the lobby list,
// broadcasts the local car ~30 Hz and renders remote players (interpolated,
// dead-reckoned and eased, with username nameplates above their cars).
// Auto-reconnects and silently re-joins a joined server after a dropped
// socket; servers themselves expire 15 minutes after creation.
import * as THREE from 'three';
import { buildCarMesh } from './car.js';
import { MP_SEND_HZ, MP_INTERP_LAG, MP_EXTRAP_MAX, MP_FILTER_RATE } from './config.js';

function makeNameplate(text) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.font = 'bold 30px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 6;
  g.strokeStyle = 'rgba(0,0,0,0.85)';
  g.strokeText(text, 128, 32);
  g.fillStyle = '#ffffff';
  g.fillText(text, 128, 32);
  const tex = new THREE.CanvasTexture(c);
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({
    map: tex, depthTest: true, transparent: true,
  }));
  spr.scale.set(3.2, 0.8, 1);
  spr.position.y = 2.6;
  return spr;
}

export class Net {
  // hooks: onStatus(text|null), onError(msg), onRoster(players),
  //        onProp(msg)  — a break event from another player
  constructor(scene, car, hooks) {
    this.scene = scene;
    this.car = car;
    this.hooks = hooks;
    this.ws = null;
    this.id = null;
    this.room = null;
    this.maxPlayers = 0;      // room cap from the server's joined message
    this.cars = new Map();     // id -> { mesh, buf: [{t,x,z,h}], last, shown, vx, vz, omega }
    this.sendAcc = 0;
    this.connected = false;
    this.creds = null;         // remembered for auto re-join
    this._retryAt = 0;
    this._pending = null;      // create/join clicked while the socket is still connecting
  }

  // Try the socket. Works when served by server/server.js; fails gracefully
  // on a plain static host (singleplayer keeps working).
  connect() {
    if (this.ws) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    // WS path mirrors the page's directory: /driftopolis/ -> /driftopolis/ws
    // (nginx forwards that to the server), / -> /ws (standalone dev server).
    const dir = location.pathname.replace(/[^/]*$/, '');
    let ws;
    try {
      ws = new WebSocket(`${proto}://${location.host}${dir}ws`);
    } catch {
      this._scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      if (this._pending === 'create') {    // create clicked while connecting:
        this._pending = null;              // creds carry username/color only
        this._send('create', this.creds);
      } else if (this._pending) {          // join clicked while connecting
        const t = this._pending;
        this._pending = null;
        this._send(t, this.creds);
      } else if (this.creds) {
        this._send('join', this.creds);    // silent re-join after a dropped socket
      }
      this.hooks.onStatus('connected');
    };
    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      this._handle(m);
    };
    ws.onclose = () => {
      this.ws = null;
      this.connected = false;
      this.id = null;
      this.room = null;
      this._clearCars();
      this.hooks.onStatus(null);
      if (this._pending) {
        // The socket died before it ever opened (e.g. the page is served by a
        // plain static server that 404s /ws). Surface it — the buttons must
        // never do nothing silently.
        this._pending = null;
        this.hooks.onError('Could not reach the multiplayer server. On the live site it runs as the "driftopolis-server" Docker container; locally start it with "node server/server.js" in driftopolis/server (see README).');
      }
      this._scheduleRetry();
    };
    ws.onerror = () => { /* onclose follows */ };
  }

  _scheduleRetry() {
    this._retryAt = performance.now() / 1000 + 2.5;
  }

  // Called every frame: retries the socket and pumps the send buffer.
  update(dt, simTime) {
    if (!this.ws && performance.now() / 1000 >= this._retryAt) this.connect();
    if (!this.connected || !this.id) { this._updateRemote(dt, simTime); return; }

    this.sendAcc += dt;
    if (this.sendAcc >= 1 / MP_SEND_HZ) {
      this.sendAcc = 0;
      this._send('state', {
        x: this.car.pos.x, z: this.car.pos.z,
        h: this.car.heading, sp: this.car.speed(),
      });
    }
    this._updateRemote(dt, simTime);
  }

  // color: the hex picked in the modal. Untrusted — the server validates it
  // and falls back to the first free color when the pick is taken.
  // Create sends no server name: the server generates a random unique one and
  // reports it back in 'joined'.
  create(username, color) {
    this.creds = { username, color };
    this._request('create');
  }

  // Public rooms are joined WITHOUT a username — the server generates one.
  // Pass null for username to omit the field entirely.
  join(name, username, color) {
    this.creds = { name, username: username || undefined, color };
    this._request('join');
  }

  // Send create/join now if the socket is up; otherwise queue it — it flushes
  // on open, or reports a clear error if the socket never connects.
  _request(t) {
    if (this.connected) { this._send(t, this.creds); return; }
    this._pending = t;
    if (!this.ws) this.connect();
  }

  leave() {
    this.creds = null;
    this._pending = null;
    if (this.connected) this._send('leave');
    this._clearCars();
    this.hooks.onRoster(null);
    this.hooks.onStatus(null);
  }

  _send(t, extra) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ t, ...extra }));
    }
  }

  _handle(m) {
    switch (m.t) {
      case 'joined':
        this.id = m.id;
        this.room = m.room;
        this.maxPlayers = m.maxPlayers || this.maxPlayers;
        // Pin the (server-generated) name into the creds so a dropped socket
        // re-joins THIS server instead of spawning a fresh one.
        if (this.creds) this.creds.name = m.room;
        // Members who were already in the room when we joined never sent us a
        // playerJoined event — spawn their cars straight from the roster.
        for (const p of m.players || []) {
          if (p.id !== m.id) this._addCar(p.id, p.name, p.color);
        }
        this.hooks.onRoster(m.players);
        break;
      case 'error':
        this.hooks.onError(m.error);
        break;
      case 'expired': {
        // The server hit its 15-minute TTL. Forget the creds so the automatic
        // reconnect does not try to re-join a dead server; the lobby list
        // refresh will offer the survivors.
        this.creds = null;
        this._pending = null;
        this.hooks.onError(m.reason || 'This server expired — pick another from the list.');
        break;
      }
      case 'playerJoined':
        this._addCar(m.id, m.name, m.color);
        this.hooks.onRoster?.(m.players || null, `${m.name} joined`);
        break;
      case 'playerLeft':
        this._removeCar(m.id);
        this.hooks.onRoster?.(m.players || null);
        break;
      case 'state': {
        const c = this.cars.get(m.id);
        if (!c) return;
        const t = performance.now() / 1000;
        const prev = c.buf[c.buf.length - 1];
        if (prev) {
          // Dead-reckoning velocity + yaw, estimated from the last two
          // samples and EMA-smoothed: arrival bursts through the tunnel make
          // raw per-sample deltas noisy, and extrapolation needs stable ones.
          const sdt = t - prev.t;
          if (sdt > 1e-4 && sdt < 0.5) {
            const vx = (m.x - prev.x) / sdt;
            const vz = (m.z - prev.z) / sdt;
            let dh = m.h - prev.h;
            while (dh > Math.PI) dh -= Math.PI * 2;
            while (dh < -Math.PI) dh += Math.PI * 2;
            const w = dh / sdt;
            if (!c.hasVel) { c.vx = vx; c.vz = vz; c.omega = w; c.hasVel = true; }
            else {
              c.vx = c.vx * 0.6 + vx * 0.4;
              c.vz = c.vz * 0.6 + vz * 0.4;
              c.omega = c.omega * 0.6 + w * 0.4;
            }
          }
        }
        c.buf.push({ t, x: m.x, z: m.z, h: m.h });
        if (c.buf.length > 30) c.buf.splice(0, c.buf.length - 30);
        c.last = t; // freshness = newest packet arrival, not the render clock
        break;
      }
      case 'prop':
        this.hooks.onProp(m);
        break;
    }
  }

  _addCar(id, name, color) {
    if (this.cars.has(id)) return;
    const mesh = buildCarMesh(color, false);
    const plate = makeNameplate(name);
    mesh.add(plate);
    mesh.position.set(this.car.pos.x, 0, this.car.pos.z + 8);
    // Hidden until the first state sample pins it down: spawning at a
    // placeholder next to the local car would teleport on the first packet.
    mesh.visible = false;
    this.scene.add(mesh);
    // last = now: the staleness cull must not delete the car before its
    // first state packet (~33 ms) arrives.
    this.cars.set(id, {
      mesh, buf: [], last: performance.now() / 1000,
      shown: false, vx: 0, vz: 0, omega: 0, hasVel: false,
    });
  }

  _removeCar(id) {
    const c = this.cars.get(id);
    if (!c) return;
    this.scene.remove(c.mesh);
    this.cars.delete(id);
  }

  _clearCars() {
    for (const id of [...this.cars.keys()]) this._removeCar(id);
  }

  // Render remote cars MP_INTERP_LAG behind the live stream so motion is
  // smooth despite packet jitter. Three guards on top of plain interpolation:
  //  - dead reckoning: when packets stall, the car keeps moving along its
  //    last velocity/yaw (capped at MP_EXTRAP_MAX, then holds position);
  //  - exponential easing toward the computed target, so any residual jump —
  //    burst recovery, extrapolation snap-back — becomes a short glide;
  //  - the first sample pins the car exactly, so spawning never teleports.
  _updateRemote(dt, simTime) {
    const now = performance.now() / 1000;
    const k = 1 - Math.exp(-MP_FILTER_RATE * dt);
    for (const c of this.cars.values()) {
      if (c.buf.length === 0) continue;

      if (!c.shown) {
        const s = c.buf[0];
        c.mesh.position.set(s.x, 0, s.z);
        c.mesh.rotation.y = s.h;
        c.shown = true;
        c.mesh.visible = true;
      }

      const newest = c.buf[c.buf.length - 1];
      const target = now - MP_INTERP_LAG;
      let x, z, h;
      if (target >= newest.t) {
        // Stream stalled: extrapolate from the newest sample, bounded.
        const ex = Math.min(target - newest.t, MP_EXTRAP_MAX);
        x = newest.x + c.vx * ex;
        z = newest.z + c.vz * ex;
        h = newest.h + c.omega * ex;
      } else if (target <= c.buf[0].t) {
        const s = c.buf[0];
        x = s.x; z = s.z; h = s.h;
      } else {
        // Interpolate the two samples bracketing the target time.
        let a = c.buf[0], b = c.buf[0];
        for (let i = 0; i < c.buf.length - 1; i++) {
          if (c.buf[i].t <= target && c.buf[i + 1].t >= target) {
            a = c.buf[i]; b = c.buf[i + 1];
            break;
          }
        }
        const span = b.t - a.t;
        const f = span > 1e-6 ? Math.min(1, Math.max(0, (target - a.t) / span)) : 1;
        x = a.x + (b.x - a.x) * f;
        z = a.z + (b.z - a.z) * f;
        // shortest-arc heading blend
        let dh = b.h - a.h;
        while (dh > Math.PI) dh -= Math.PI * 2;
        while (dh < -Math.PI) dh += Math.PI * 2;
        h = a.h + dh * f;
      }

      // Ease the mesh toward the target: jitter turns into short glides.
      c.mesh.position.x += (x - c.mesh.position.x) * k;
      c.mesh.position.z += (z - c.mesh.position.z) * k;
      let dh = h - c.mesh.rotation.y;
      while (dh > Math.PI) dh -= Math.PI * 2;
      while (dh < -Math.PI) dh += Math.PI * 2;
      c.mesh.rotation.y += dh * k;
    }
    // Drop cars whose stream went stale (> 10 s) — they vanished silently.
    for (const [id, c] of this.cars) {
      if (now - c.last > 10) this._removeCar(id);
    }
  }
}

// Fetch the lobby directory: { servers: [{name, players, max, expiresAt}],
// count, cap, ttlMs }. Same path derivation as the socket — the API sits next
// to /ws, i.e. /driftopolis/api/servers behind nginx, /api/servers standalone.
export async function fetchServerList() {
  const dir = location.pathname.replace(/[^/]*$/, '');
  const res = await fetch(`${location.origin}${dir}api/servers`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}