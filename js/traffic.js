// AI traffic: cars that spawn on the road grid around the player, drive in the
// right-hand lane, stop at red/yellow lights, yield to the car ahead (and to
// the player), and turn at intersections. Rule-driven, no baked paths.
import * as THREE from 'three';
import {
  BLOCK, ROAD_HALF, LANE_OFF, AI_COUNT, AI_COUNT_MAX, AI_COLORS,
  AI_DESPAWN_DIST, AI_SPAWN_MIN, AI_SPAWN_MAX,
} from './config.js';
import { lightStateAt } from './world.js';
import { buildCarMesh } from './car.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => t * t * (3 - 2 * t);

// right-hand vector of a direction (dx, dz)
const rightOf = (dx, dz) => [-dz, dx];

function lerpAngle(a, b, t) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

const _tmp = new THREE.Vector3();

export class AICar {
  constructor(scene) {
    this.mesh = buildCarMesh(AI_COLORS[0]);
    this.bodyMat = this.mesh.userData.bodyMat;
    this.wheels = this.mesh.userData.wheels;
    scene.add(this.mesh);
    this.active = false;
    this.spin = 0;
    this.turn = null;
    this.axis = 'x';
    this.dir = 1;
    this.line = 0;
    this.along = 0;
    this.speed = 0;
    this.cruise = 10;
    this.mode = 'drive';
    // spawn ring / despawn radius, rescaled by Traffic.setScale (render distance)
    this.spawnMin = AI_SPAWN_MIN;
    this.spawnMax = AI_SPAWN_MAX;
    this.despawn = AI_DESPAWN_DIST;
  }

  // world position implied by (axis, dir, line, along)
  _pos(out = _tmp) {
    if (this.axis === 'x') {
      out.set(this.along, 0, this.line * BLOCK + (this.dir === 1 ? LANE_OFF : -LANE_OFF));
    } else {
      out.set(this.line * BLOCK + (this.dir === -1 ? LANE_OFF : -LANE_OFF), 0, this.along);
    }
    return out;
  }

  headingOf() {
    if (this.axis === 'x') return this.dir === 1 ? Math.PI / 2 : -Math.PI / 2;
    return this.dir === 1 ? 0 : Math.PI;
  }

  spawn(px, pz, others) {
    for (let attempt = 0; attempt < 12; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      // Quadratic bias packs spawns toward the inner ring so traffic stays
      // dense next to the player even when the outer ring is scaled far out.
      const r = Math.random();
      const dist = this.spawnMin + r * r * (this.spawnMax - this.spawnMin);
      const tx = px + Math.cos(ang) * dist;
      const tz = pz + Math.sin(ang) * dist;

      const axis = Math.random() < 0.5 ? 'x' : 'z';
      const dir = Math.random() < 0.5 ? 1 : -1;
      let along;
      let line;
      if (axis === 'x') { line = Math.round(tz / BLOCK); along = tx; }
      else { line = Math.round(tx / BLOCK); along = tz; }

      // keep clear of the intersection box
      const node = Math.round(along / BLOCK);
      if (Math.abs(along - node * BLOCK) < ROAD_HALF + 5) {
        along = node * BLOCK + (ROAD_HALF + 6) * dir;
      }

      const sx = axis === 'x' ? along
        : line * BLOCK + (dir === -1 ? LANE_OFF : -LANE_OFF);
      const sz = axis === 'x' ? line * BLOCK + (dir === 1 ? LANE_OFF : -LANE_OFF) : along;

      let ok = true;
      for (const o of others) {
        if (!o.active) continue;
        const ddx = o.mesh.position.x - sx;
        const ddz = o.mesh.position.z - sz;
        if (ddx * ddx + ddz * ddz < 144) { ok = false; break; }
      }
      if (!ok) continue;

      this.axis = axis;
      this.dir = dir;
      this.line = line;
      this.along = along;
      this.speed = 6 + Math.random() * 5;
      this.cruise = 8 + Math.random() * 5; // ~29-47 km/h city pace
      this.mode = 'drive';
      this.spin = 0;
      this.active = true;
      this.mesh.visible = true;
      this.bodyMat.color.setHex(AI_COLORS[Math.floor(Math.random() * AI_COLORS.length)]);
      this.syncMesh(0);
      return true;
    }
    return false;
  }

  update(dt, time, px, pz, others, playerPos) {
    if (!this.active) return;
    if (this.mode === 'turn') { this._updateTurn(dt); return; }

    // --- upcoming intersection ---
    const nodeIdx = this.dir === 1
      ? Math.floor(this.along / BLOCK) + 1
      : Math.floor(this.along / BLOCK);
    const nodeCoord = nodeIdx * BLOCK;
    const gap = (nodeCoord - this.along) * this.dir; // distance to the center
    const ix = this.axis === 'x' ? nodeIdx : this.line;
    const iz = this.axis === 'x' ? this.line : nodeIdx;
    const st = lightStateAt(ix, iz, time);
    const need = this.axis === 'x' ? st.x : st.z;
    const stopGap = gap - (ROAD_HALF + 2.5);

    let target = this.cruise;
    if (need === 'r' || (need === 'y' && stopGap > 5)) {
      target = stopGap > 1 ? Math.min(target, Math.max(0, stopGap * 0.7)) : 0;
    }

    // --- yield to AI cars ahead in the same lane ---
    for (const o of others) {
      if (!o.active || o === this || o.mode === 'turn') continue;
      if (o.axis !== this.axis || o.dir !== this.dir || o.line !== this.line) continue;
      const g = (o.along - this.along) * this.dir;
      if (g > 0 && g < 15) target = Math.min(target, g < 6 ? 0 : o.speed);
    }

    // --- yield to the player car when it sits in our lane ahead ---
    const laneZ = this.line * BLOCK + (this.dir === 1 ? LANE_OFF : -LANE_OFF);
    const laneX = this.line * BLOCK + (this.dir === -1 ? LANE_OFF : -LANE_OFF);
    const lateral = this.axis === 'x' ? playerPos.z - laneZ : playerPos.x - laneX;
    const fwdRaw = this.axis === 'x' ? playerPos.x - this.along : playerPos.z - this.along;
    const fwdGap = fwdRaw * this.dir;
    if (fwdGap > 0 && fwdGap < 15 && Math.abs(lateral) < 2.8) {
      target = Math.min(target, fwdGap < 6 ? 0 : Math.max(0, (fwdGap - 4) * 0.6));
    }

    // --- speed integration ---
    const rate = target > this.speed ? 5 : 12;
    this.speed += clamp(target - this.speed, -rate * dt, rate * dt);
    if (this.speed < 0.05) this.speed = 0;

    const prev = this.along;
    this.along += this.speed * dt * this.dir;

    // --- crossing the intersection center: go straight or turn ---
    const crossed = this.dir === 1
      ? prev < nodeCoord && this.along >= nodeCoord
      : prev > nodeCoord && this.along <= nodeCoord;
    if (crossed && Math.random() < 0.38) this._beginTurn(nodeIdx);

    // --- recycle when far from the player ---
    const p = this._pos(_tmp);
    const ddx = p.x - px;
    const ddz = p.z - pz;
    if (ddx * ddx + ddz * ddz > this.despawn * this.despawn) {
      this.active = false;
      this.mesh.visible = false;
      return;
    }

    this.syncMesh(dt);
  }

  _beginTurn(nodeIdx) {
    const oldD = this.axis === 'x' ? [this.dir, 0] : [0, this.dir];
    const left = Math.random() < 0.5;
    const nd = left ? [oldD[1], -oldD[0]] : rightOf(oldD[0], oldD[1]);

    // node world position: travel-axis coord = nodeIdx*BLOCK, cross = line*BLOCK
    const nodePos = new THREE.Vector3(
      this.axis === 'x' ? nodeIdx * BLOCK : this.line * BLOCK,
      0,
      this.axis === 'x' ? this.line * BLOCK : nodeIdx * BLOCK,
    );

    const oldRight = rightOf(oldD[0], oldD[1]);
    const newRight = rightOf(nd[0], nd[1]);
    const s = left ? 1 : -1;

    this.turn = {
      t: 0,
      dur: 1.15,
      p0: this._pos(new THREE.Vector3()),
      c: nodePos.clone()
        .addScaledVector(new THREE.Vector3(oldRight[0], 0, oldRight[1]), LANE_OFF)
        .addScaledVector(new THREE.Vector3(oldD[0], 0, oldD[1]), s * LANE_OFF),
      p1: nodePos.clone()
        .addScaledVector(new THREE.Vector3(newRight[0], 0, newRight[1]), LANE_OFF)
        .addScaledVector(new THREE.Vector3(nd[0], 0, nd[1]), ROAD_HALF),
      h0: this.headingOf(),
      h1: nd[0] !== 0
        ? (nd[0] === 1 ? Math.PI / 2 : -Math.PI / 2)
        : (nd[1] === 1 ? 0 : Math.PI),
      newAxis: nd[0] !== 0 ? 'x' : 'z',
      newDir: nd[0] !== 0 ? nd[0] : nd[1],
      newNode: nodeIdx,
    };
    this.mode = 'turn';
  }

  _updateTurn(dt) {
    const T = this.turn;
    T.t += dt / T.dur;
    const k = ease(Math.min(1, T.t));

    // quadratic bezier through the intersection
    const ax = T.p0.x + (T.c.x - T.p0.x) * k;
    const az = T.p0.z + (T.c.z - T.p0.z) * k;
    const bx = T.c.x + (T.p1.x - T.c.x) * k;
    const bz = T.c.z + (T.p1.z - T.c.z) * k;
    this.mesh.position.set(ax + (bx - ax) * k, 0, az + (bz - az) * k);
    this.mesh.rotation.y = lerpAngle(T.h0, T.h1, k);

    this.speed = Math.max(this.speed, 4.5);
    this.spin += (this.speed / 0.36) * dt;
    for (const w of this.wheels) w.rotation.x = this.spin;

    if (T.t >= 1) {
      const oldLine = this.line;
      this.axis = T.newAxis;
      this.dir = T.newDir;
      this.line = T.newNode;
      // new travel-axis coordinate at the node, plus the exit margin
      this.along = oldLine * BLOCK + this.dir * ROAD_HALF;
      this.mode = 'drive';
      this.turn = null;
      this.syncMesh(0);
    }
  }

  syncMesh(dt) {
    this._pos(this.mesh.position);
    this.mesh.rotation.y = this.headingOf();
    this.spin += (this.speed / 0.36) * dt;
    for (const w of this.wheels) w.rotation.x = this.spin;
  }
}

export class Traffic {
  constructor(scene) {
    this.scene = scene;
    this.cars = [];
    this.scale = 1;
    this.count = AI_COUNT;
    this.grow(this.count);
  }

  // Render-distance multiplier: scale the spawn ring, the despawn radius and
  // the number of AI cars. The pool grows on demand (capped at AI_COUNT_MAX);
  // shrinking the scale retires surplus cars on the next update.
  setScale(mult) {
    this.scale = mult;
    this.count = Math.min(AI_COUNT_MAX, Math.round(AI_COUNT * mult));
    this._applyRadii();
    this.grow(this.count);
    for (let i = this.count; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.active) {
        c.active = false;
        c.mesh.visible = false;
      }
    }
  }

  _applyRadii() {
    for (const c of this.cars) {
      // spawnMin deliberately stays fixed: scaling it pushes every car into a
      // distant ring and leaves the area around the player empty.
      c.spawnMax = AI_SPAWN_MAX * this.scale;
      c.despawn = AI_DESPAWN_DIST * this.scale;
    }
  }

  grow(n) {
    while (this.cars.length < n) {
      const c = new AICar(this.scene);
      c.spawnMin = AI_SPAWN_MIN;   // inner ring never scales — keeps traffic near the player
      c.spawnMax = AI_SPAWN_MAX * this.scale;
      c.despawn = AI_DESPAWN_DIST * this.scale;
      this.cars.push(c);
    }
  }

  populate(px, pz) {
    // only fill up to the scaled target count; surplus pool cars stay retired
    for (let i = 0; i < this.count; i++) {
      const c = this.cars[i];
      if (!c.active) c.spawn(px, pz, this.cars);
    }
  }

  update(dt, time, px, pz, playerPos) {
    for (const c of this.cars) {
      if (c.active) c.update(dt, time, px, pz, this.cars, playerPos);
    }
    this.populate(px, pz);
  }
}