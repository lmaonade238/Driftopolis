// Player car: procedural mesh + arcade physics (easy to drift) + building collisions.
import * as THREE from 'three';
import {
  MAX_SPEED, REVERSE_MAX, WHEEL_BASE, STEER_MAX, YAW_RATE_MAX,
} from './config.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------------------------------------------------------------- car mesh
export function buildCarMesh(color, isPlayer = false) {
  const g = new THREE.Group();
  const len = isPlayer ? 4.6 : 4.2;
  const wid = isPlayer ? 2.0 : 1.9;

  const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.5 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x16222e, roughness: 0.15, metalness: 0.6 });
  const lightMat = new THREE.MeshStandardMaterial({ color: 0xf5e9c0, roughness: 0.4 });
  const tailMat = new THREE.MeshStandardMaterial({ color: 0x8f1616, roughness: 0.4 });

  const body = new THREE.Mesh(new THREE.BoxGeometry(wid, 0.55, len), bodyMat);
  body.position.y = 0.62;
  body.castShadow = true;
  g.add(body);

  const cabin = new THREE.Mesh(new THREE.BoxGeometry(wid * 0.8, 0.48, len * 0.46), glassMat);
  cabin.position.set(0, 1.12, -0.25);
  cabin.castShadow = true;
  g.add(cabin);

  if (isPlayer) {
    const spoiler = new THREE.Mesh(new THREE.BoxGeometry(wid, 0.09, 0.4), bodyMat);
    spoiler.position.set(0, 1.08, -len / 2 + 0.25);
    spoiler.castShadow = true;
    g.add(spoiler);
  }

  const hl = new THREE.Mesh(new THREE.BoxGeometry(wid * 0.85, 0.14, 0.08), lightMat);
  hl.position.set(0, 0.66, len / 2);
  g.add(hl);
  const tl = new THREE.Mesh(new THREE.BoxGeometry(wid * 0.85, 0.14, 0.08), tailMat);
  tl.position.set(0, 0.66, -len / 2);
  g.add(tl);

  // wheels: geometry pre-rotated so the axle lies along local x; spin = rotation.x
  const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.28, 14);
  wheelGeo.rotateZ(Math.PI / 2);
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 0.9 });
  const wheels = [];
  const fronts = [];
  const ax = wid / 2 - 0.08;
  for (const [x, z] of [[-ax, len * 0.32], [ax, len * 0.32], [-ax, -len * 0.33], [ax, -len * 0.33]]) {
    const hub = new THREE.Group();          // steering pivot (fronts only)
    const m = new THREE.Mesh(wheelGeo, wheelMat);
    m.castShadow = true;
    hub.add(m);
    hub.position.set(x, 0.36, z);
    g.add(hub);
    wheels.push(m);
    if (z > 0) fronts.push(hub);
  }
  g.userData = { wheels, fronts, bodyMat };
  return g;
}

// ---------------------------------------------------------------- car state
export class PlayerCar {
  constructor(scene) {
    this.pos = new THREE.Vector3(-24, 0, LANE_OFF_START()); // eastbound lane of the z=0 road
    this.vel = new THREE.Vector3();
    this.heading = Math.PI / 2;   // facing +x (east)
    this.steerAngle = 0;
    this.spin = 0;                // wheel roll accumulator
    this.radius = 1.9;            // collision radius
    this.mesh = buildCarMesh(0xd23b2f, true);
    scene.add(this.mesh);
    this._fwd = new THREE.Vector3();
    this._right = new THREE.Vector3();
  }

  forward(out = this._fwd) {
    return out.set(Math.sin(this.heading), 0, Math.cos(this.heading));
  }

  speed() { return Math.hypot(this.vel.x, this.vel.z); }

  update(dt, input) {
    const fwd = this.forward(new THREE.Vector3());
    const right = new THREE.Vector3(-Math.cos(this.heading), 0, Math.sin(this.heading));

    // decompose velocity into forward / lateral components
    let vf = this.vel.dot(fwd);
    let vl = this.vel.dot(right);

    // --- engine / brakes ---
    if (input.up) {
      vf += 20 * Math.max(0, 1 - Math.max(vf, 0) / MAX_SPEED) * dt;
      if (vf > MAX_SPEED) vf = MAX_SPEED;
    }
    if (input.down) {
      if (vf > 0.5) vf -= 26 * dt;                 // braking
      else vf = Math.max(vf - 7 * dt, -REVERSE_MAX); // reversing
    }
    if (!input.up && !input.down) {
      vf *= Math.exp(-0.25 * dt);                  // coasting drag
      if (Math.abs(vf) < 0.15) vf = 0;
    }
    if (input.hb) vf *= Math.exp(-0.55 * dt);      // handbrake scrub

    // --- steering ---
    const steerInput = (input.left ? 1 : 0) - (input.right ? 1 : 0);
    const steerMax = STEER_MAX / (1 + Math.abs(vf) / 22); // less lock at speed
    const target = steerInput * steerMax;
    this.steerAngle += (target - this.steerAngle) * Math.min(1, 12 * dt);

    // --- yaw (kinematic bicycle, capped; extra oversteer on handbrake) ---
    let yawRate = (vf / WHEEL_BASE) * Math.tan(this.steerAngle);
    if (input.hb && steerInput !== 0 && Math.abs(vf) > 4) yawRate *= 1.45;
    yawRate = clamp(yawRate, -YAW_RATE_MAX, YAW_RATE_MAX);
    this.heading += yawRate * dt;

    // --- lateral grip: high normally, low while handbraking -> drifts ---
    vl *= Math.exp((input.hb ? -1.6 : -9.0) * dt);

    // recompose world velocity and integrate
    const nf = this.forward(new THREE.Vector3());
    const nr = new THREE.Vector3(-Math.cos(this.heading), 0, Math.sin(this.heading));
    this.vel.copy(nf).multiplyScalar(vf).addScaledVector(nr, vl);
    this.pos.addScaledVector(this.vel, dt);

    // --- sync mesh ---
    this.mesh.position.copy(this.pos);
    this.mesh.rotation.y = this.heading;
    this.spin += (vf / 0.36) * dt;
    for (const w of this.mesh.userData.wheels) w.rotation.x = this.spin;
    for (const f of this.mesh.userData.fronts) f.rotation.y = this.steerAngle;
  }

  // Circle-vs-AABB collision against buildings. The car is indestructible:
  // impacts only scrub speed; a hard head-on into a building stops it fully.
  collideBuildings(aabbs) {
    const R = this.radius;
    for (const b of aabbs) {
      if (this.pos.x < b.minX - R || this.pos.x > b.maxX + R ||
          this.pos.z < b.minZ - R || this.pos.z > b.maxZ + R) continue;

      const cx = clamp(this.pos.x, b.minX, b.maxX);
      const cz = clamp(this.pos.z, b.minZ, b.maxZ);
      let dx = this.pos.x - cx, dz = this.pos.z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 > R * R) continue;

      let nx, nz, pen;
      if (d2 > 1e-8) {
        const d = Math.sqrt(d2);
        nx = dx / d; nz = dz / d; pen = R - d;
      } else {
        // center is inside the box: push out along the shallowest axis
        const exits = [
          [this.pos.x - b.minX + R, -1, 0], [b.maxX - this.pos.x + R, 1, 0],
          [this.pos.z - b.minZ + R, 0, -1], [b.maxZ - this.pos.z + R, 0, 1],
        ].sort((p, q) => p[0] - q[0]);
        [, nx, nz] = exits[0];
        pen = exits[0][0];
      }

      this.pos.x += nx * pen;
      this.pos.z += nz * pen;

      const vn = this.vel.x * nx + this.vel.z * nz; // negative = moving into wall
      if (vn < 0) {
        const impact = -vn;
        if (impact > 28) {
          this.vel.set(0, 0, 0);                    // hard head-on: full stop
        } else {
          this.vel.x -= nx * vn;                    // cancel inward component
          this.vel.z -= nz * vn;
          this.vel.multiplyScalar(0.55);            // scrub the rest
        }
      }
    }
  }
}

function LANE_OFF_START() { return 3; }