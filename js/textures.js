// Procedural canvas textures for roads, crosswalks and building facades.
import * as THREE from 'three';
import { BLOCK, ROAD_HALF } from './config.js';

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}

function speckle(ctx, w, h, n, base, spread) {
  for (let i = 0; i < n; i++) {
    const g = base + Math.floor((Math.random() - 0.5) * spread);
    ctx.fillStyle = `rgb(${g},${g},${g + 4})`;
    ctx.fillRect(Math.random() * w, Math.random() * h, 2, 2);
  }
}

// One tile = 8 m of road length (canvas x) across the full 12 m width (canvas y).
// Double yellow center line + solid white edge lines. Repeated along the road.
export function makeRoadTexture() {
  const [c, ctx] = makeCanvas(256, 128);
  ctx.fillStyle = '#3a3d42';
  ctx.fillRect(0, 0, 256, 128);
  speckle(ctx, 256, 128, 900, 58, 22);

  // edge lines
  ctx.fillStyle = '#d8d8d2';
  ctx.fillRect(0, 4, 256, 4);
  ctx.fillRect(0, 120, 256, 4);

  // dashed white lane divider is not used (2-lane road); center double yellow:
  ctx.fillStyle = '#d9a520';
  ctx.fillRect(0, 59, 256, 4);
  ctx.fillRect(0, 66, 256, 4);

  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.repeat.x = (BLOCK - 2 * ROAD_HALF) / 8; // 8 m tiles along the 52 m strip
  t.anisotropy = 4;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Intersection patch: 12 x 12 m of plain asphalt with zebra crosswalks and
// stop lines on all four approaches.
export function makeIntersectionTexture() {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = '#3a3d42';
  ctx.fillRect(0, 0, 256, 256);
  speckle(ctx, 256, 256, 700, 58, 22);

  ctx.fillStyle = '#e6e6e0';
  const stripeW = 10, gap = 14, zone = 34; // crosswalk band width in px (~1.6 m)

  // north & south approaches: vertical stripes across the road (along x)
  for (let x = 10; x < 256 - 10; x += stripeW + gap) {
    ctx.fillRect(x, 2, stripeW, zone);
    ctx.fillRect(x, 256 - zone - 2, stripeW, zone);
  }
  // east & west approaches: horizontal stripes (along y)
  for (let y = 10; y < 256 - 10; y += stripeW + gap) {
    ctx.fillRect(2, y, zone, stripeW);
    ctx.fillRect(256 - zone - 2, y, zone, stripeW);
  }

  // stop lines: right half of each approach (right-hand traffic)
  ctx.fillStyle = '#e6e6e0';
  ctx.fillRect(132, zone + 6, 122, 5);            // north approach (cars go south)
  ctx.fillRect(2, 256 - zone - 11, 122, 5);       // south approach
  ctx.fillRect(zone + 6, 132, 5, 122);            // west approach (cars go east)
  ctx.fillRect(256 - zone - 11, 2, 5, 122);       // east approach

  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 4;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Building facade: window grid on a light base. Tinted per building via material color.
export function makeFacadeTexture(windowCols, windowRows) {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = '#f2f0ea';
  ctx.fillRect(0, 0, 256, 256);

  const cw = 256 / windowCols, ch = 256 / windowRows;
  for (let i = 0; i < windowCols; i++) {
    for (let j = 0; j < windowRows; j++) {
      const lit = Math.random();
      const base = lit < 0.12 ? '#cfd8e6' : '#5d708a'; // occasional bright pane
      ctx.fillStyle = base;
      ctx.fillRect(i * cw + cw * 0.18, j * ch + ch * 0.22, cw * 0.64, ch * 0.5);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Sidewalk: concrete with expansion joints.
export function makeSidewalkTexture() {
  const [c, ctx] = makeCanvas(128, 128);
  ctx.fillStyle = '#b7b5ae';
  ctx.fillRect(0, 0, 128, 128);
  speckle(ctx, 128, 128, 300, 180, 24);
  ctx.strokeStyle = '#a3a19a';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 128; i += 64) {
    ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 128); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(128, i); ctx.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(4, 4);
  t.anisotropy = 4;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}