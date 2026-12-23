// Breakable props as free rigid bodies. Hitting a tree or traffic-light pole
// at >= 10 kph smashes it: the static prop is hidden and a lightweight free
// body spawns that tumbles, bounces off the ground and buildings, and can be
// bounced around again by cars. Bodies are culled when too many exist or when
// the player drives away.
import * as THREE from 'three';
import { BREAK_SPEED, DEBRIS_MAX, DEBRIS_KEEP_DIST } from './config.js';
import { makePropMesh } from './world.js';

const G = -22;        // arcade gravity (heavier than real: snappy tumbles)
const CAR_R = 1.9;    // matches PlayerCar.radius
const SLEEP_AGE = 45; // bodies freeze in place after this long (still hittable)

const _axis = new THREE.Vector3();
const _dq = new THREE.Quaternion();

export class DebrisField {
  constructor(scene, world, onImpact, onBreak) {
    this.scene = scene;
    this.world = world;
    this.onImpact = onImpact || (() => {});
    this.onBreak = onBreak || (() => {}); // local break: relay to other players
    this.bodies = [];
  }

  // Spawn a free body for a smashed prop. (vx, vz) launch velocity in m/s.
  spawn(kind, x, z, vx, vz) {
    while (this.bodies.length >= DEBRIS_MAX) this._remove(this.bodies[0]);
    const mesh = makePropMesh(kind);
    const pos = new THREE.Vector3(x, kind === 'light' ? 2.8 : 1.0, z);
    mesh.position.copy(pos);
    mesh.rotation.y = Math.random() * Math.PI * 2;
    this.scene.add(mesh);
    const body = {
      mesh, pos,
      vel: new THREE.Vector3(vx, 2.5 + Math.random() * 2, vz),
      ang: new THREE.Vector3(
        (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9),
      r: kind === 'light' ? 0.5 : 0.8,
      sleep: false, age: 0,
    };
    this.bodies.push(body);
    return body;
  }

  // Apply a break event relayed from another player (same deterministic city,
  // so the prop exists at the same position on every client).
  remoteBreak(msg) {
    const prop = this.world.findProp(msg.x, msg.z);
    if (!prop) return;
    if (this.world.breakProp(prop)) {
      this.spawn(prop.kind, prop.x, prop.z, msg.vx, msg.vz);
      this.onImpact(Math.hypot(msg.vx, msg.vz), 'prop');
    }
  }

  // Per-frame: car vs props (break or bounce), car vs debris (throw around),
  // then rigid-body integration and culling.
  update(dt, car) {
    this._carVsProps(car);
    this._carVsDebris(car);
    this._step(dt, car);
  }

  _carVsProps(car) {
    const speed = car.speed();
    for (const p of this.world.props) {
      if (p.broken) continue;
      const dx = car.pos.x - p.x, dz = car.pos.z - p.z;
      const rr = CAR_R + p.r;
      const d2 = dx * dx + dz * dz;
      if (d2 > rr * rr || d2 < 1e-6) continue;
      const d = Math.sqrt(d2);
      const nx = dx / d, nz = dz / d; // normal: prop -> car

      if (speed >= BREAK_SPEED) {
        if (this.world.breakProp(p)) {
          // launch away from the car, biased by the car's own motion
          const vx = car.vel.x * 0.55 - nx * speed * 0.3;
          const vz = car.vel.z * 0.55 - nz * speed * 0.3;
          this.spawn(p.kind, p.x, p.z, vx, vz);
          car.vel.multiplyScalar(0.85); // the car shrugs off the prop
          this.onImpact(speed, 'prop');
          this.onBreak({ kind: p.kind, x: p.x, z: p.z, vx, vz });
        }
      } else {
        // slow bump: the prop stays put, the car bounces off it
        car.pos.x += nx * (rr - d);
        car.pos.z += nz * (rr - d);
        const vn = car.vel.x * nx + car.vel.z * nz;
        if (vn < 0) {
          car.vel.x -= nx * vn;
          car.vel.z -= nz * vn;
          car.vel.multiplyScalar(0.6);
          this.onImpact(-vn, 'bump');
        }
      }
    }
  }

  _carVsDebris(car) {
    for (const b of this.bodies) {
      // Height gate: only bodies near the ground can be hit — otherwise a
      // body airborne over the car would be pumped upward every frame.
      if (b.pos.y > 2.5) continue;
      const dx = car.pos.x - b.pos.x, dz = car.pos.z - b.pos.z;
      const rr = CAR_R + b.r;
      const d2 = dx * dx + dz * dz;
      if (d2 > rr * rr || d2 < 1e-6) continue;
      const d = Math.sqrt(d2);
      const nx = dx / d, nz = dz / d; // normal: debris -> car
      const pen = rr - d;

      // separate: the light body yields most of the overlap
      b.pos.x -= nx * pen * 0.7;
      b.pos.z -= nz * pen * 0.7;
      car.pos.x += nx * pen * 0.3;
      car.pos.z += nz * pen * 0.3;

      const rvx = car.vel.x - b.vel.x, rvz = car.vel.z - b.vel.z;
      const vn = rvx * nx + rvz * nz;
      if (vn >= 0) continue; // already separating

      // the debris is light: it takes the impulse and pops into the air
      const kick = -vn * 1.5;
      b.vel.x -= nx * kick;
      b.vel.z -= nz * kick;
      b.vel.y += Math.min(7, -vn * 0.35 + 1.5);
      b.ang.set((Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9);
      b.sleep = false;

      // the car feels a small scrub
      car.vel.x -= nx * vn * 0.15;
      car.vel.z -= nz * vn * 0.15;
      this.onImpact(-vn, 'debris');
    }
  }

  _step(dt, car) {
    const keep2 = DEBRIS_KEEP_DIST * DEBRIS_KEEP_DIST;
    for (let i = this.bodies.length - 1; i >= 0; i--) {
      const b = this.bodies[i];
      const dx = b.pos.x - car.pos.x, dz = b.pos.z - car.pos.z;
      if (dx * dx + dz * dz > keep2) { this._remove(b); continue; }

      b.age += dt;
      // Age-out: freeze bodies that have come to rest on the ground. Bodies
      // still airborne keep falling (they must never float forever).
      if (b.age > SLEEP_AGE && b.pos.y <= 0.51) {
        b.vel.set(0, 0, 0); b.ang.set(0, 0, 0); b.sleep = true;
      }
      if (b.sleep) continue;

      b.vel.y += G * dt;
      // Speed caps: a stray impulse must never launch a body into orbit.
      b.vel.clampLength(0, 40);
      b.pos.addScaledVector(b.vel, dt);

      // tumble
      const w = b.ang.length();
      if (w > 1e-4) {
        _axis.copy(b.ang).divideScalar(w);
        _dq.setFromAxisAngle(_axis, w * dt);
        b.mesh.quaternion.premultiply(_dq);
      }

      // ground bounce + friction
      const rest = 0.5;
      if (b.pos.y < rest) {
        b.pos.y = rest;
        if (b.vel.y < 0) {
          b.vel.y = -b.vel.y * 0.35;
          if (b.vel.y < 1.2) b.vel.y = 0;
          b.vel.x *= 0.75; b.vel.z *= 0.75;
          b.ang.multiplyScalar(0.6);
        }
      }
      const f = Math.exp(-1.5 * dt);
      b.vel.x *= f; b.vel.z *= f;
      b.ang.multiplyScalar(Math.exp(-0.8 * dt));

      // buildings: sphere-vs-AABB push-out with a soft bounce
      for (const bb of this.world.aabbs) {
        if (b.pos.x < bb.minX - b.r || b.pos.x > bb.maxX + b.r ||
            b.pos.z < bb.minZ - b.r || b.pos.z > bb.maxZ + b.r) continue;
        const cx = Math.max(bb.minX, Math.min(bb.maxX, b.pos.x));
        const cz = Math.max(bb.minZ, Math.min(bb.maxZ, b.pos.z));
        const ddx = b.pos.x - cx, ddz = b.pos.z - cz;
        const d2 = ddx * ddx + ddz * ddz;
        if (d2 > b.r * b.r) continue;
        let nx, nz;
        if (d2 > 1e-8) {
          const d = Math.sqrt(d2);
          nx = ddx / d; nz = ddz / d;
          b.pos.x += nx * (b.r - d);
          b.pos.z += nz * (b.r - d);
        } else {
          nx = 1; nz = 0;
          b.pos.x += b.r;
        }
        const vn = b.vel.x * nx + b.vel.z * nz;
        if (vn < 0) {
          b.vel.x -= nx * vn * 1.4; // 0.4 restitution
          b.vel.z -= nz * vn * 1.4;
          b.ang.multiplyScalar(0.5);
        }
      }

      // settle to sleep once nearly still on the ground
      if (b.pos.y <= rest + 0.01 &&
          b.vel.lengthSq() < 0.09 && b.ang.lengthSq() < 0.09) {
        b.vel.set(0, 0, 0); b.ang.set(0, 0, 0); b.sleep = true;
      }

      b.mesh.position.copy(b.pos);
    }
  }

  _remove(b) {
    const i = this.bodies.indexOf(b);
    if (i >= 0) this.bodies.splice(i, 1);
    this.scene.remove(b.mesh);
  }
}