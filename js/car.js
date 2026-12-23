// Player car: procedural mesh + arcade physics (easy to drift) + automatic
// 6-speed gearbox (shift jerk + per-gear power) + building collisions.
import * as THREE from 'three';
import {
  MAX_SPEED, REVERSE_MAX, WHEEL_BASE, STEER_MAX, YAW_RATE_MAX,
  GEAR_TOPS, GEAR_BOTS, GEAR_POWER, GEAR_SHIFT_CD, SHIFT_JOLT,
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
    this.gear = 0;                // forward gear index 0..5 (6-speed automatic)
    this.gearR = false;           // true while reversing
    this.shiftLock = 0;           // remaining shift cooldown (seconds)
    this.jerkT = 0;               // remaining upshift boost timer
    this.shiftEvent = null;       // 'up' | 'down' this frame (main.js turns it into sound)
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

  // Engine speed 0..1 within the current gear band (drives engine sound pitch).
  rpm() {
    const vf = this.vel.dot(this.forward());
    if (this.gearR) return clamp(Math.abs(vf) / REVERSE_MAX, 0, 1);
    const b = GEAR_BOTS[this.gear], t = GEAR_TOPS[this.gear];
    return clamp((vf - b) / (t - b), 0, 1);
  }

  gearLabel() { return this.gearR ? 'R' : String(this.gear + 1); }

  update(dt, input) {
    const fwd = this.forward(new THREE.Vector3());
    const right = new THREE.Vector3(-Math.cos(this.heading), 0, Math.sin(this.heading));

    // decompose velocity into forward / lateral components
    let vf = this.vel.dot(fwd);
    let vl = this.vel.dot(right);

    // --- automatic 6-speed gearbox ---
    // Speed-band shifts with a 350 ms cooldown between shifts (hysteresis on
    // both sides prevents oscillation). Upshifts kick speed instantly and boost
    // power briefly; the shift itself gets a short torque cut.
    this.shiftLock = Math.max(0, this.shiftLock - dt);
    this.jerkT = Math.max(0, this.jerkT - dt);
    this.shiftEvent = null;
    if (!this.gearR && input.down && vf <= 0.25) this.gearR = true;
    if (this.gearR && vf > 0.5) this.gearR = false;
    if (!this.gearR && this.shiftLock <= 0) {
      if (vf > GEAR_TOPS[this.gear] + 1 && this.gear < 5) {
        this.gear++;
        this.shiftLock = GEAR_SHIFT_CD;
        this.jerkT = 0.5;
        this.shiftEvent = 'up';
        vf += SHIFT_JOLT[this.gear];   // jerk right after each upshift
      } else if (this.gear > 0 && vf < GEAR_BOTS[this.gear] - 3) {
        this.gear--;
        this.shiftLock = GEAR_SHIFT_CD;
        this.shiftEvent = 'down';
      }
    }

    // --- engine / brakes ---
    if (input.up) {
      let pm = GEAR_POWER[this.gear];
      // brief torque cut during the shift itself (first 100 ms of the cooldown)
      if (this.shiftLock > 0 && GEAR_SHIFT_CD - this.shiftLock < 0.1) pm *= 0.15;
      if (this.jerkT > 0) pm *= 1 + 0.9 * (this.jerkT / 0.5); // post-shift boost
      vf += 20 * pm * Math.max(0, 1 - 0.85 * Math.max(vf, 0) / GEAR_TOPS[this.gear]) * dt;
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
    // --- steering ---
    const steerInput = (input.left ? 1 : 0) - (input.right ? 1 : 0);
    const steerMax = STEER_MAX / (1 + Math.abs(vf) / 22); // less lock at speed
    const target = steerInput * steerMax;
    this.steerAngle += (target - this.steerAngle) * Math.min(1, 12 * dt);

    // --- yaw: kinematic bicycle, but grip-limited so normal cornering can't
    // demand impossible lateral acceleration. The handbrake breaks traction:
    // the grip cap lifts and the tail steps out.
    let yawRate = (vf / WHEEL_BASE) * Math.tan(this.steerAngle);
    const hbDrift = input.hb && steerInput !== 0 && Math.abs(vf) > 4;
    if (hbDrift) yawRate *= 1.45;
    const yawCap = hbDrift
      ? YAW_RATE_MAX
      : Math.min(YAW_RATE_MAX, Math.abs(vf) > 1 ? 14 / Math.abs(vf) : YAW_RATE_MAX);
    yawRate = clamp(yawRate, -yawCap, yawCap);

    // --- lateral grip: strong normally, weak while handbraking so the slide
    // persists. The handbrake kick adds instant sideslip to start the drift.
    vl *= Math.exp((input.hb ? -1.3 : -9.0) * dt);
    if (hbDrift) vl += steerInput * 6 * dt;
    if (input.hb) vf *= Math.exp(-0.18 * dt); // handbrake scrubs a little speed

    // Recompose world velocity in the PRE-yaw frame and integrate position,
    // THEN rotate the heading: the velocity direction lags the heading, which
    // is a real slip angle -> the car actually slides (and the tires squeal).
    this.vel.copy(fwd).multiplyScalar(vf).addScaledVector(right, vl);
    this.pos.addScaledVector(this.vel, dt);
    this.heading += yawRate * dt;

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