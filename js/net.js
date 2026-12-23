// Multiplayer client: connects to the /ws endpoint, joins a private room by
// name search + password, broadcasts the local car ~20 Hz and renders remote
// players (interpolated, with username nameplates above their cars).
// Auto-reconnects and silently re-joins after a dropped socket.
import * as THREE from 'three';
import { buildCarMesh } from './car.js';
import { MP_SEND_HZ, MP_INTERP_LAG } from './config.js';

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
    this.cars = new Map();     // id -> { mesh, plate, buf: [{t,x,z,h}] }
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
    let ws;
    try {
      ws = new WebSocket(`${proto}://${location.host}/ws`);
    } catch {
      this._scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      if (this._pending) {                 // user clicked create/join while connecting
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
        this.hooks.onError('Could not reach the multiplayer server. Start it with "node server/server.js" and open the URL it prints (default http://localhost:8787) — a plain static file server cannot do WebSockets.');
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

  create(room, password, username) {
    this.creds = { name: room, password, username };
    this._request('create');
  }

  join(room, password, username) {
    this.creds = { name: room, password, username };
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
        c.buf.push({ t: performance.now() / 1000, x: m.x, z: m.z, h: m.h });
        if (c.buf.length > 30) c.buf.splice(0, c.buf.length - 30);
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
    this.scene.add(mesh);
    // last = now: the staleness cull must not delete the car before its
    // first state packet (~50 ms) arrives.
    this.cars.set(id, { mesh, buf: [], last: performance.now() / 1000 });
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
  // smooth despite packet jitter.
  _updateRemote(dt, simTime) {
    const now = performance.now() / 1000;
    for (const c of this.cars.values()) {
      if (c.buf.length === 0) continue;
      // target time: newest sample minus interpolation lag
      const newest = c.buf[c.buf.length - 1];
      const target = newest.t - MP_INTERP_LAG;
      // find the two samples bracketing the target
      let a = c.buf[0], b = c.buf[0];
      for (let i = 0; i < c.buf.length - 1; i++) {
        if (c.buf[i].t <= target && c.buf[i + 1].t >= target) {
          a = c.buf[i]; b = c.buf[i + 1];
          break;
        }
      }
      const span = b.t - a.t;
      const f = span > 1e-6 ? Math.min(1, Math.max(0, (target - a.t) / span)) : 1;
      const x = a.x + (b.x - a.x) * f;
      const z = a.z + (b.z - a.z) * f;
      // shortest-arc heading blend
      let dh = b.h - a.h;
      while (dh > Math.PI) dh -= Math.PI * 2;
      while (dh < -Math.PI) dh += Math.PI * 2;
      c.mesh.position.set(x, 0, z);
      c.mesh.rotation.y = a.h + dh * f;
      c.last = now;
    }
    // drop cars whose stream went stale (> 10 s) — they vanished silently
    for (const [id, c] of this.cars) {
      if (now - c.last > 10) this._removeCar(id);
    }
  }
}