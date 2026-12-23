// Infinite city: chunk-streamed road grid, intersections with crosswalks,
// traffic lights, buildings (with collision AABBs) and trees. Deterministic
// per-chunk seeding so chunks look identical when revisited.
import * as THREE from 'three';
import {
  BLOCK, ROAD_HALF, CHUNK_RADIUS, DETAIL_R, MID_R, CHUNK_BUILD_BUDGET,
  LIGHT_CYCLE, LIGHT_PERIOD,
} from './config.js';
import {
  makeRoadTexture, makeIntersectionTexture, makeFacadeTexture, makeSidewalkTexture,
} from './textures.js';

const ROAD_LEN = BLOCK - 2 * ROAD_HALF;      // road strip between intersections
const SIDEWALK = 52;                          // block interior slab (64 - 2*6)
const BUILD_ZONE = 44;                        // buildings kept inside a 44x44 core

// ------------------------------------------------------------------ rng
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------- shared resources
const tex = {
  road: makeRoadTexture(),
  inter: makeIntersectionTexture(),
  sidewalk: makeSidewalkTexture(),
  facades: [makeFacadeTexture(6, 8), makeFacadeTexture(5, 6), makeFacadeTexture(8, 10)],
};

const geo = {
  road: new THREE.PlaneGeometry(ROAD_LEN, ROAD_HALF * 2).rotateX(-Math.PI / 2),
  inter: new THREE.PlaneGeometry(ROAD_HALF * 2, ROAD_HALF * 2).rotateX(-Math.PI / 2),
  sidewalk: new THREE.BoxGeometry(SIDEWALK, 0.12, SIDEWALK),
  pole: new THREE.CylinderGeometry(0.09, 0.11, 5.6, 8),
  head: new THREE.BoxGeometry(0.42, 1.5, 0.42),
  bulb: new THREE.SphereGeometry(0.15, 10, 8),
  trunk: new THREE.CylinderGeometry(0.16, 0.22, 1.7, 6),
  canopy: new THREE.IcosahedronGeometry(1.45, 0),
};

const mat = {
  road: new THREE.MeshStandardMaterial({ map: tex.road, roughness: 0.94 }),
  inter: new THREE.MeshStandardMaterial({ map: tex.inter, roughness: 0.94 }),
  sidewalk: new THREE.MeshStandardMaterial({ map: tex.sidewalk, roughness: 0.95 }),
  roof: new THREE.MeshStandardMaterial({ color: 0x6d7076, roughness: 0.95 }),
  pole: new THREE.MeshStandardMaterial({ color: 0x2c2f34, roughness: 0.6, metalness: 0.5 }),
  trunk: new THREE.MeshStandardMaterial({ color: 0x5d4327, roughness: 0.95 }),
  canopy: new THREE.MeshStandardMaterial({ color: 0x2e6b34, roughness: 0.9 }),
};

const BUILDING_TINTS = [0xe8e2d4, 0xd9c8a8, 0xc7ccd4, 0xb99a86, 0xa8b6c2, 0xcfd8c9, 0xe0c9b0];

// Far LOD: plain vertex-colored chunks (2 meshes each) so 10x render distance
// stays cheap. Colors approximate the textured look up close.
const FAR_ROAD_COLOR = new THREE.Color(0x3a3d42);   // matches road asphalt
const FAR_WALK_COLOR = new THREE.Color(0xb7b5ae);   // matches sidewalk concrete

const farMat = {
  ground: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94 }),
  build: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }),
};

// Concatenate transformed geometries into one vertex-colored BufferGeometry.
function mergeColored(parts) {
  let vCount = 0, iCount = 0;
  for (const p of parts) {
    vCount += p.geo.attributes.position.count;
    iCount += p.geo.index ? p.geo.index.count : p.geo.attributes.position.count;
  }
  const pos = new Float32Array(vCount * 3);
  const nor = new Float32Array(vCount * 3);
  const col = new Float32Array(vCount * 3);
  const idx = new Uint32Array(iCount);
  let vo = 0, io = 0;
  for (const p of parts) {
    const g = p.geo;
    const n = g.attributes.position.count;
    pos.set(g.attributes.position.array, vo * 3);
    nor.set(g.attributes.normal.array, vo * 3);
    for (let i = 0; i < n; i++) {
      col[(vo + i) * 3] = p.color.r;
      col[(vo + i) * 3 + 1] = p.color.g;
      col[(vo + i) * 3 + 2] = p.color.b;
    }
    if (g.index) {
      for (let i = 0; i < g.index.count; i++) idx[io + i] = g.index.array[i] + vo;
      io += g.index.count;
    } else {
      for (let i = 0; i < n; i++) idx[io + i] = i + vo;
      io += n;
    }
    vo += n;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

// ---------------------------------------------------- traffic light phase
// Returns { x: 'g'|'y'|'r', z: 'g'|'y'|'r' } for grid intersection (ix, iz).
export function lightStateAt(ix, iz, time) {
  const hash = Math.abs((ix * 73856093) ^ (iz * 19349663)) % 997;
  let p = (time + (hash / 997) * LIGHT_PERIOD) % LIGHT_PERIOD;
  for (const seg of LIGHT_CYCLE) {
    if (p < seg.dur) {
      switch (seg.phase) {
        case 'ns-green': return { x: 'r', z: 'g' };
        case 'ns-yellow': return { x: 'r', z: 'y' };
        case 'ew-green': return { x: 'g', z: 'r' };
        case 'ew-yellow': return { x: 'y', z: 'r' };
        default: return { x: 'r', z: 'r' };
      }
    }
    p -= seg.dur;
  }
  return { x: 'r', z: 'r' };
}

const LIT = { g: 0x2ecc40, y: 0xffb70d, r: 0xe74c3c };
const DARK = { g: 0x0f3316, y: 0x3a2e07, r: 0x3a1010 };

// ------------------------------------------------------------------ world
export class World {
  constructor(scene) {
    this.scene = scene;
    this.chunks = new Map();       // key -> { group|meshes, tier, aabbs, lights }
    this.aabbs = [];               // building collision boxes (world space)
    this.litIntersections = [];    // visual light registry
    this.props = [];               // breakable props: { x, z, r, kind, broken, meshes, key }
    this.scale = 1;                // render-distance multiplier (slider, 1..10)
    this.budget = CHUNK_BUILD_BUDGET;
  }

  // Render-distance multiplier: rescales the chunk ring; update() then grows
  // or sheds chunks (and rebuilds any whose LOD tier changed) automatically.
  setScale(mult) {
    this.scale = mult;
  }

  update(px, pz) {
    const pcx = Math.floor(px / BLOCK);
    const pcz = Math.floor(pz / BLOCK);
    const R = Math.max(CHUNK_RADIUS, Math.round(CHUNK_RADIUS * this.scale));
    const keep = new Set();
    const missing = [];

    for (let dx = -R; dx <= R; dx++) {
      for (let dz = -R; dz <= R; dz++) {
        const cx = pcx + dx, cz = pcz + dz;
        const key = cx + ',' + cz;
        keep.add(key);
        const d = Math.max(Math.abs(dx), Math.abs(dz));
        const tier = d <= DETAIL_R ? 'full' : (d <= MID_R ? 'mid' : 'far');
        const cur = this.chunks.get(key);
        if (!cur) missing.push({ cx, cz, key, tier, d });
        else if (cur.tier !== tier) {
          this._remove(key, cur);
          missing.push({ cx, cz, key, tier, d });
        }
      }
    }
    for (const [key, chunk] of this.chunks) {
      if (!keep.has(key)) this._remove(key, chunk);
    }

    // Build the nearest missing chunks first, a few per frame so switching
    // the slider (or driving fast) streams smoothly instead of hitching.
    if (missing.length) {
      missing.sort((a, b) => a.d - b.d);
      const n = Math.min(this.budget, missing.length);
      for (let i = 0; i < n; i++) {
        this._build(missing[i].cx, missing[i].cz, missing[i].key, missing[i].tier);
      }
    }
  }

  _remove(key, chunk) {
    const roots = chunk.group ? [chunk.group] : chunk.meshes;
    for (const o of roots) this.scene.remove(o);
    for (const b of chunk.aabbs) {
      const i = this.aabbs.indexOf(b);
      if (i >= 0) this.aabbs.splice(i, 1);
    }
    for (const l of chunk.lights) {
      const i = this.litIntersections.indexOf(l);
      if (i >= 0) this.litIntersections.splice(i, 1);
    }
    // Breakable props live with their chunk: unlisted on unload.
    for (let i = this.props.length - 1; i >= 0; i--) {
      if (this.props[i].key === key) this.props.splice(i, 1);
    }
    for (const o of roots) {
      o.traverse((mesh) => {
        if (!mesh.isMesh) return;
        if (mesh.userData.ownedGeo) mesh.geometry.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (m && m.userData && m.userData.ownedMat) {
            if (m.map) m.map.dispose();
            m.dispose();
          }
        }
      });
    }
    this.chunks.delete(key);
  }

  _build(cx, cz, key, tier) {
    if (tier === 'far') { this._buildFar(cx, cz, key); return; }
    const rnd = mulberry32((cx * 341291 + cz * 8191) | 0);
    const group = new THREE.Group();
    const aabbs = [];
    const lights = [];
    const ox = cx * BLOCK, oz = cz * BLOCK;

    // --- roads (strips between intersections) + corner intersection patch ---
    const roadH = new THREE.Mesh(geo.road, mat.road);
    roadH.position.set(ox + BLOCK / 2, 0.02, oz);
    roadH.receiveShadow = true;
    group.add(roadH);

    const roadV = new THREE.Mesh(geo.road, mat.road);
    roadV.rotation.y = Math.PI / 2;
    roadV.position.set(ox, 0.02, oz + BLOCK / 2);
    roadV.receiveShadow = true;
    group.add(roadV);

    const inter = new THREE.Mesh(geo.inter, mat.inter);
    inter.position.set(ox, 0.03, oz);
    inter.receiveShadow = true;
    group.add(inter);

    // --- sidewalk slab for the block interior ---
    const walk = new THREE.Mesh(geo.sidewalk, mat.sidewalk);
    walk.position.set(ox + BLOCK / 2, 0.06, oz + BLOCK / 2);
    walk.receiveShadow = true;
    group.add(walk);

    // --- buildings: random footprints scattered inside the 44x44 core ---
    const coreMin = ox + (BLOCK - BUILD_ZONE) / 2; // = ox + 10
    const coreMinZ = oz + (BLOCK - BUILD_ZONE) / 2;
    const placed = []; // footprints already taken in this block {x0, z0, x1, z1}
    const nLots = rnd() < 0.12 ? 0 : 2 + Math.floor(rnd() * 3); // plaza, or 2-4 buildings
    for (let i = 0; i < nLots; i++) {
      // random footprint size: mostly small blocks, occasional wide slab
      const w = rnd() < 0.3 ? 16 + rnd() * 12 : 7 + rnd() * 9;   // 7-28 m
      const d = rnd() < 0.5 ? 10 + rnd() * 14 : 7 + rnd() * 9;   // 7-24 m
      if (w > BUILD_ZONE - 3 || d > BUILD_ZONE - 3) continue;
      // random spot, rejection-sampled so footprints never overlap
      let mx = 0, mz = 0, ok = false;
      for (let tries = 0; tries < 16 && !ok; tries++) {
        mx = coreMin + 1 + rnd() * (BUILD_ZONE - 2 - w);
        mz = coreMinZ + 1 + rnd() * (BUILD_ZONE - 2 - d);
        ok = true;
        for (const r of placed) {
          if (mx < r.x1 + 1.5 && mx + w > r.x0 - 1.5 &&
              mz < r.z1 + 1.5 && mz + d > r.z0 - 1.5) { ok = false; break; }
        }
      }
      if (!ok) continue; // no room left without overlap
      placed.push({ x0: mx, z0: mz, x1: mx + w, z1: mz + d });
      const bx = mx + w / 2, bz = mz + d / 2;
      // height: mostly low-rise with the odd tower -> ragged skyline
      const h = rnd() < 0.22 ? 26 + rnd() * rnd() * 48 : 6 + rnd() * 15;

      const facade = tex.facades[Math.floor(rnd() * tex.facades.length)].clone();
      facade.needsUpdate = true;
      facade.repeat.set(Math.max(1, Math.round(w / 7)), Math.max(1, Math.round(h / 9)));
      const side = new THREE.MeshStandardMaterial({
        map: facade, roughness: 0.85,
        color: BUILDING_TINTS[Math.floor(rnd() * BUILDING_TINTS.length)],
      });
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(w, h, d),
        [side, side, mat.roof, mat.roof, side, side],
      );
      box.position.set(bx, 0.12 + h / 2, bz);
      box.castShadow = true;
      box.receiveShadow = true;
      side.userData.ownedMat = true; // per-building clone; safe to dispose on unload
      box.userData.ownedGeo = true;
      group.add(box);
      aabbs.push({ minX: bx - w / 2, maxX: bx + w / 2, minZ: bz - d / 2, maxZ: bz + d / 2 });
    }

    // --- trees along the sidewalk ring (away from intersection corners) ---
    // Mid-LOD chunks skip trees: they sit far enough that fog hides the loss.
    if (tier === 'full') {
      for (let i = 0; i < 3; i++) {
      const edge = Math.floor(rnd() * 4);
      const treeInset = 8; // 2 m inside the slab edge (slab starts 6 m from road centerline)
      const t = 12 + rnd() * (BLOCK - 24);
      let tx, tz;
      if (edge === 0) { tx = ox + t; tz = oz + treeInset; }
      else if (edge === 1) { tx = ox + BLOCK - treeInset; tz = oz + t; }
      else if (edge === 2) { tx = ox + t; tz = oz + BLOCK - treeInset; }
      else { tx = ox + treeInset; tz = oz + t; }
      const tree = new THREE.Group();
      const trunk = new THREE.Mesh(geo.trunk, mat.trunk);
      trunk.position.y = 0.85;
      trunk.castShadow = true;
      const canopy = new THREE.Mesh(geo.canopy, mat.canopy);
      canopy.position.y = 2.5;
      canopy.scale.setScalar(0.8 + rnd() * 0.6);
      canopy.castShadow = true;
      tree.add(trunk, canopy);
      tree.position.set(tx, 0.12, tz);
      group.add(tree);
      this.props.push({ x: tx, z: tz, r: 0.55, kind: 'tree', broken: false, meshes: [tree], key });
      }
    }

    // --- traffic lights: two poles on diagonal corners of the intersection ---
    lights.push(this._makeSignal(ox, oz, 1, 1, group, key));
    lights.push(this._makeSignal(ox, oz, -1, -1, group, key));

    this.scene.add(group);
    this.chunks.set(key, { group, tier, aabbs, lights });
    this.aabbs.push(...aabbs);
    this.litIntersections.push(...lights);
  }

  // Far LOD: one merged vertex-colored ground mesh (roads + intersection +
  // sidewalk slab) plus one merged mesh for the buildings. No trees, signals
  // or collision AABBs — far chunks always sit >300 m from the player, so the
  // car can never touch them, and fog hides the missing detail. The building
  // layout consumes the exact same RNG sequence as _build, so a chunk looks
  // identical when it streams back into full/mid detail.
  _buildFar(cx, cz, key) {
    const rnd = mulberry32((cx * 341291 + cz * 8191) | 0);
    const ox = cx * BLOCK, oz = cz * BLOCK;
    const groundParts = [];
    const buildParts = [];

    const M = (x, y, z, ry) => new THREE.Matrix4().makeRotationY(ry || 0).setPosition(x, y, z);
    const put = (g, m, color) => groundParts.push({ geo: g.clone().applyMatrix4(m), color });

    put(geo.road, M(ox + BLOCK / 2, 0.02, oz), FAR_ROAD_COLOR);
    put(geo.road, M(ox, 0.02, oz + BLOCK / 2, Math.PI / 2), FAR_ROAD_COLOR);
    put(geo.inter, M(ox, 0.03, oz), FAR_ROAD_COLOR);
    put(geo.sidewalk, M(ox + BLOCK / 2, 0.06, oz + BLOCK / 2), FAR_WALK_COLOR);

    // --- buildings: same deterministic layout as full-detail chunks ---
    const coreMin = ox + (BLOCK - BUILD_ZONE) / 2;
    const coreMinZ = oz + (BLOCK - BUILD_ZONE) / 2;
    const placed = [];
    const nLots = rnd() < 0.12 ? 0 : 2 + Math.floor(rnd() * 3);
    for (let i = 0; i < nLots; i++) {
      const w = rnd() < 0.3 ? 16 + rnd() * 12 : 7 + rnd() * 9;
      const d = rnd() < 0.5 ? 10 + rnd() * 14 : 7 + rnd() * 9;
      if (w > BUILD_ZONE - 3 || d > BUILD_ZONE - 3) continue;
      let mx = 0, mz = 0, ok = false;
      for (let tries = 0; tries < 16 && !ok; tries++) {
        mx = coreMin + 1 + rnd() * (BUILD_ZONE - 2 - w);
        mz = coreMinZ + 1 + rnd() * (BUILD_ZONE - 2 - d);
        ok = true;
        for (const r of placed) {
          if (mx < r.x1 + 1.5 && mx + w > r.x0 - 1.5 &&
              mz < r.z1 + 1.5 && mz + d > r.z0 - 1.5) { ok = false; break; }
        }
      }
      if (!ok) continue;
      placed.push({ x0: mx, z0: mz, x1: mx + w, z1: mz + d });
      const bx = mx + w / 2, bz = mz + d / 2;
      const h = rnd() < 0.22 ? 26 + rnd() * rnd() * 48 : 6 + rnd() * 15;

      rnd(); // facade pick — kept for RNG parity with the full-detail chunk
      const tint = new THREE.Color(BUILDING_TINTS[Math.floor(rnd() * BUILDING_TINTS.length)]);
      tint.lerp(new THREE.Color(0xffffff), 0.28); // lighter, facade-like at distance
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(bx, 0.12 + h / 2, bz);
      buildParts.push({ geo: g, color: tint });
    }

    const meshes = [];
    const ground = new THREE.Mesh(mergeColored(groundParts), farMat.ground);
    ground.userData.ownedGeo = true;
    meshes.push(ground);
    if (buildParts.length) {
      const builds = new THREE.Mesh(mergeColored(buildParts), farMat.build);
      builds.userData.ownedGeo = true;
      meshes.push(builds);
    }
    for (const m of meshes) this.scene.add(m);
    this.chunks.set(key, { meshes, tier: 'far', aabbs: [], lights: [] });
  }

  _makeSignal(ix, iz, sx, sz, group, key) {
    // Pole on a diagonal corner; heads face the two roads (-sx for +corner).
    const px = ix + sx * (ROAD_HALF + 1.4);
    const pz = iz + sz * (ROAD_HALF + 1.4);

    const pole = new THREE.Mesh(geo.pole, mat.pole);
    pole.position.set(px, 2.8, pz);
    pole.castShadow = true;
    group.add(pole);
    const meshes = [pole];

    // shared signal materials for this intersection: x-road and z-road
    const sig = { x: {}, z: {} };
    for (const axis of ['x', 'z']) {
      for (const color of ['r', 'y', 'g']) {
        sig[axis][color] = new THREE.MeshStandardMaterial({
          color: DARK[color], emissive: 0x000000, roughness: 0.4,
        });
        sig[axis][color].userData.owned = true;
      }
    }

    for (const [axis, face] of [['x', sx], ['z', sz]]) {
      // head shifted toward the intersection; bulbs sit on its road-facing side
      const hx = axis === 'x' ? px - face * 0.35 : px;
      const hz = axis === 'z' ? pz - face * 0.35 : pz;
      const head = new THREE.Mesh(geo.head, mat.pole);
      head.position.set(hx, 5.35, hz);
      group.add(head);
      meshes.push(head);
      const ys = [5.85, 5.35, 4.85]; // red, yellow, green top-down
      for (let i = 0; i < 3; i++) {
        const color = ['r', 'y', 'g'][i];
        const bulb = new THREE.Mesh(geo.bulb, sig[axis][color]);
        if (axis === 'x') bulb.position.set(px - face * 0.62, ys[i], pz);
        else bulb.position.set(px, ys[i], pz - face * 0.62);
        group.add(bulb);
        meshes.push(bulb);
      }
    }

    const prop = { x: px, z: pz, r: 0.35, kind: 'light', broken: false, meshes, key };
    this.props.push(prop);

    return { ix, iz, sig, prop };
  }

  // Refresh traffic-light visuals for all streamed intersections.
  updateLights(time) {
    for (const l of this.litIntersections) {
      if (l.prop && l.prop.broken) continue; // pole smashed — no live signal
      const s = lightStateAt(l.ix, l.iz, time);
      for (const axis of ['x', 'z']) {
        for (const color of ['r', 'y', 'g']) {
          const m = l.sig[axis][color];
          const on = s[axis] === color;
          const target = on ? LIT[color] : DARK[color];
          if (m.userData.cur !== target) {
            m.userData.cur = target;
            m.color.setHex(target);
            m.emissive.setHex(on ? target : 0x000000);
            m.emissiveIntensity = on ? 0.85 : 0;
          }
        }
      }
    }
  }

  // Smash a breakable prop: hide its static visuals. The debris module spawns
  // the free-body version. Returns false if already broken.
  breakProp(prop) {
    if (prop.broken) return false;
    prop.broken = true;
    for (const m of prop.meshes) m.visible = false;
    return true;
  }

  // Locate a live prop at (x, z) — used to apply break events from other
  // players (the city is deterministic, so positions match exactly).
  findProp(x, z) {
    for (const p of this.props) {
      if (!p.broken && Math.abs(p.x - x) < 0.5 && Math.abs(p.z - z) < 0.5) return p;
    }
    return null;
  }
}

// Fresh mesh for a prop's free-body version (debris). Shares the world's
// geometries/materials, so nothing here needs disposal when chunks unload.
export function makePropMesh(kind) {
  if (kind === 'light') {
    const g = new THREE.Group();
    const pole = new THREE.Mesh(geo.pole, mat.pole);
    pole.position.y = 0;
    const head = new THREE.Mesh(geo.head, mat.pole);
    head.position.set(0.2, 2.4, 0);
    g.add(pole, head);
    return g;
  }
  const g = new THREE.Group();
  const trunk = new THREE.Mesh(geo.trunk, mat.trunk);
  trunk.position.y = 0;
  const canopy = new THREE.Mesh(geo.canopy, mat.canopy);
  canopy.position.y = 1.65;
  canopy.scale.setScalar(1.0);
  trunk.castShadow = true;
  canopy.castShadow = true;
  g.add(trunk, canopy);
  return g;
}