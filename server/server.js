// Driftopolis multiplayer server.
// Serves the static game AND hosts the WebSocket endpoint on the same port,
// so a single process behind one tunnel route covers everything. In the
// portfolio deployment nginx serves the static files itself and forwards
// /driftopolis/ws and /driftopolis/api/ here — the static handler below is a
// fallback for running this file standalone (local dev).
//
// Servers are public and listed: GET /api/servers returns every live server
// (name, player count, time left) and clients click one to join. New servers
// get a randomly generated two-word name; each server expires ROOM_TTL_MS
// after creation, and one left empty for EMPTY_GRACE_MS is deleted sooner,
// so the roster keeps turning over. A standing "Public" server is always
// listed: it never expires, takes PUBLIC_MAX_PLAYERS drivers, and every
// driver gets an auto-generated name (they may only pick a car color).
// Car states are validated/clamped server-side and relayed to room members.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8787);

// ---------------------------------------------------------------- static
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

// Only the game's public files may ever be served — never server source,
// configs, lockfiles, dotfiles, or anything else sitting next to server.js.
const STATIC_ALLOW = new Set(['index.html', 'js', 'css']);

const server = http.createServer((req, res) => {
  let urlPath;
  try { urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname); }
  catch { res.writeHead(400); res.end(); return; }
  // Lobby directory: every live server with its player count and expiry.
  if (urlPath === '/api/servers') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }); res.end(); return;
    }
    const now = Date.now();
    const list = [...rooms.values()]
      .filter((r) => now < r.expiresAt)
      .sort((a, b) => a.expiresAt - b.expiresAt)
      .map((r) => ({ name: r.name, players: r.players.size, max: r.max, expiresAt: r.expiresAt, public: false }));
    // The standing Public server is always listed (no expiry, own player cap).
    list.unshift({
      name: PUBLIC_ROOM.name, public: true,
      players: PUBLIC_ROOM.players.size, max: PUBLIC_ROOM.max, expiresAt: null,
    });
    const body = JSON.stringify({ servers: list, count: list.length, cap: MAX_ROOMS, ttlMs: ROOM_TTL_MS, now });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  if (urlPath === '/') urlPath = '/index.html';
  // Resolve strictly inside ROOT, then verify the result really is inside it.
  const file = path.resolve(ROOT, '.' + urlPath);
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  const segments = path.relative(ROOT, file).split(path.sep);
  if (!STATIC_ALLOW.has(segments[0]) || segments.some((s) => s.startsWith('.'))) {
    res.writeHead(404); res.end('Not found'); return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(file).pipe(res);
  });
});

// ---------------------------------------------------------------- rooms
const MAX_PLAYERS = 5;            // player cap on player-created servers
const MAX_ROOMS = 5;              // hard cap on live player-created servers (lobby lists them)
const PUBLIC_MAX_PLAYERS = 10;    // the standing Public server seats more drivers
// Every server expires this long after creation so the 5 slots keep turning
// over. Overridable via env for tests; production default is 15 minutes.
const ROOM_TTL_MS = Number(process.env.DRIFT_ROOM_TTL_MS) > 0
  ? Number(process.env.DRIFT_ROOM_TTL_MS)
  : 15 * 60_000;
// A server left with no players for this long is deleted and its slot freed,
// so abandoned servers do not squat on the lobby. Overridable via env for tests.
const EMPTY_GRACE_MS = Number(process.env.DRIFT_EMPTY_GRACE_MS) > 0
  ? Number(process.env.DRIFT_EMPTY_GRACE_MS)
  : 30_000;
const ROOM_RE = /^[A-Za-z0-9_-]{3,20}$/; // join-by-name still validates the key shape
const USER_MAX = 24;             // usernames are free-form up to this many chars
const PLAYER_COLORS = [0xd23b2f, 0x2f6fb3, 0x3f9e4d, 0xd9b23c, 0x8a5fc9, 0xd97b2f];
const JOIN_FAIL_LIMIT = 5;     // failed create/join attempts before the socket dies

// Curated, profanity-free word lists for generated server names ("InformalCoconut").
const NAME_ADJ = [
  'Informal', 'Velvet', 'Turbo', 'Midnight', 'Copper', 'Silent', 'Brave',
  'Golden', 'Neon', 'Quiet', 'Rapid', 'Solar', 'Wild', 'Amber', 'Cosmic',
  'Crimson', 'Dusty', 'Electric', 'Frozen', 'Gentle', 'Hidden', 'Iron',
  'Jolly', 'Lunar', 'Mellow', 'Noble', 'Phantom', 'Rusty', 'Sandy', 'Shiny',
  'Silver', 'Sleepy', 'Sunny', 'Thunder', 'Vivid', 'Wander', 'Zesty', 'Marble',
  'Misty', 'Opal', 'Prism', 'Quartz', 'Ruby', 'Scarlet', 'Tidal', 'Urban',
];
const NAME_NOUN = [
  'Coconut', 'Comet', 'Canyon', 'Falcon', 'Harbor', 'Lantern', 'Meadow',
  'Nectar', 'Orbit', 'Pebble', 'Quarry', 'Rift', 'Summit', 'Thicket',
  'Voyage', 'Willow', 'Zephyr', 'Badger', 'Beacon', 'Cactus', 'Cinder',
  'Compass', 'Dapple', 'Ember', 'Fern', 'Gale', 'Grotto', 'Hollow',
  'Ivory', 'Juniper', 'Kestrel', 'Lagoon', 'Maple', 'Mirage', 'Nomad',
  'Oasis', 'Pinnacle', 'Quiver', 'Ravine', 'Saddle', 'Timber', 'Vortex',
  'Walnut', 'Yarrow', 'Breeze', 'Cobble', 'Delta', 'Frost', 'Garnet',
];

const rooms = new Map(); // lowerName -> { name, key, createdAt, expiresAt, max, players: Map<id, {ws, name, color}> } (player-created servers only)
let nextId = 1;

// The standing Public server: always listed, never expires, no empty cleanup.
// Drivers join it with auto-generated names; the client may only pick a color.
const PUBLIC_ROOM = {
  name: 'Public', key: 'public', public: true,
  createdAt: Date.now(), expiresAt: Infinity,
  max: PUBLIC_MAX_PLAYERS, players: new Map(),
};

// Resolve a join target: the Public server or a live player-created one.
function findRoom(name) {
  if (typeof name !== 'string') return null;
  const key = name.toLowerCase();
  if (key === PUBLIC_ROOM.key) return PUBLIC_ROOM;
  const room = rooms.get(key);
  return room && Date.now() < room.expiresAt ? room : null;
}

// Remove a server from the registry, cancelling any pending empty-cleanup timer.
function removeRoom(key) {
  const room = rooms.get(key);
  if (!room) return null;
  if (room.emptyTimer) clearTimeout(room.emptyTimer);
  rooms.delete(key);
  return room;
}

// When the last player leaves, the server survives a short grace window so the
// player can rejoin (auto-reconnect or a lobby click), then it is deleted and
// its slot freed. Rejoining cancels the timer (see joinRoom).
function scheduleEmptyCleanup(key, room) {
  if (room.emptyTimer) return;
  room.emptyTimer = setTimeout(() => {
    room.emptyTimer = null;
    // Only delete if it is still this room and still empty (names can be
    // recycled after a server is gone, so the identity check matters).
    if (rooms.get(key) === room && room.players.size === 0) rooms.delete(key);
  }, EMPTY_GRACE_MS);
}

// Random unique server name: two capitalized words, retrying while a server
// with that name already exists (bounded; null => everything is busy).
function makeServerName() {
  for (let attempt = 0; attempt < 50; attempt++) {
    const name = NAME_ADJ[(Math.random() * NAME_ADJ.length) | 0]
      + NAME_NOUN[(Math.random() * NAME_NOUN.length) | 0];
    if (!rooms.has(name.toLowerCase())) return name;
  }
  return null;
}

// Auto driver name for the Public server: adjective + noun from the same
// word lists, with a numeric suffix when taken so names stay unique in-room.
function makePublicName(room) {
  const taken = new Set([...room.players.values()].map((p) => p.name));
  for (let attempt = 0; attempt < 50; attempt++) {
    const base = NAME_ADJ[(Math.random() * NAME_ADJ.length) | 0]
      + NAME_NOUN[(Math.random() * NAME_NOUN.length) | 0];
    if (!taken.has(base)) return base;
    for (let n = 2; n < 100; n++) {
      const candidate = base + n;
      if (!taken.has(candidate)) return candidate;
    }
  }
  return null; // room is effectively packed
}

// Usernames are free-form (any name the player types): trimmed, 1-24 chars,
// no control characters. Returns null when invalid.
function cleanUsername(u) {
  if (typeof u !== 'string') return null;
  const name = u.trim().slice(0, USER_MAX);
  if (!name || /[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}

const send = (ws, obj) => {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
};
const fail = (ws, error) => send(ws, { t: 'error', error });

function rosterOf(room) {
  return [...room.players.values()].map((p) => ({ id: p.id, name: p.name, color: p.color }));
}

// Color is client-chosen but untrusted: accept it only when it is one of the
// server's colors AND free in the room; otherwise fall back to the first free
// color (or, in the pathological case of none free, round-robin). Two players
// in the same room therefore never share a color.
function pickColor(room, wanted) {
  const taken = new Set([...room.players.values()].map((p) => p.color));
  if (Number.isInteger(wanted) && PLAYER_COLORS.includes(wanted) && !taken.has(wanted)) return wanted;
  const free = PLAYER_COLORS.find((c) => !taken.has(c));
  return free !== undefined ? free : PLAYER_COLORS[room.players.size % PLAYER_COLORS.length];
}

// Join a listed server by its (generated) name — no password, the lobby list
// is the directory. Returns true on success.
function joinRoom(ws, room, username, color) {
  if (!room || room.players.size >= room.max) {
    fail(ws, 'That server is gone or full — refresh the list.');
    return false;
  }
  for (const p of room.players.values()) {
    if (p.name.toLowerCase() === username.toLowerCase()) {
      fail(ws, 'That username is taken on this server.');
      return false;
    }
  }

  const id = nextId++;
  color = pickColor(room, color);
  ws.room = room;
  ws.roomKey = room.key;
  ws.playerId = id;
  room.players.set(id, { ws, id, name: username, color });
  // Somebody is here — cancel any pending empty-cleanup deletion.
  if (room.emptyTimer) { clearTimeout(room.emptyTimer); room.emptyTimer = null; }

  send(ws, { t: 'joined', id, room: room.name, players: rosterOf(room), maxPlayers: room.max, expiresAt: room.expiresAt });
  broadcast(room, { t: 'playerJoined', id, name: username, color, players: rosterOf(room) }, id);
  return true;
}

// Create a new server with a random unique name; it self-destructs
// ROOM_TTL_MS after creation. Hard-capped at MAX_ROOMS live servers.
function createRoom(ws, username, color) {
  const name = makeServerName();
  if (!name) return false;
  const key = name.toLowerCase();
  const now = Date.now();
  const room = { name, key, createdAt: now, expiresAt: now + ROOM_TTL_MS, max: MAX_PLAYERS, players: new Map() };
  rooms.set(key, room);
  const ok = joinRoom(ws, room, username, color);
  if (!ok) removeRoom(key); // keep the map clean on any join failure
  return ok;
}

function leaveRoom(ws) {
  const room = ws.room;
  if (!room) return;
  const id = ws.playerId;
  ws.room = null;
  ws.room = null;
  ws.roomKey = null;
  ws.playerId = null;
  room.players.delete(id);
  if (room.players.size === 0) {
    // Player-created servers get a short grace window (the player may rejoin),
    // then are deleted so abandoned servers free up lobby slots. The standing
    // Public server never cleans up — it lives for the process lifetime.
    if (!room.public) scheduleEmptyCleanup(room.key, room);
  } else {
    broadcast(room, { t: 'playerLeft', id, players: rosterOf(room) });
  }
}

function broadcast(room, obj, exceptId) {
  if (!room) return;
  const data = JSON.stringify(obj);
  for (const [id, p] of room.players) {
    if (id !== exceptId && p.ws.readyState === WebSocket.OPEN) p.ws.send(data);
  }
}

// Brute-force guard: a handful of failed create/join attempts and the socket
// is closed. The client reconnects on its own, so an honest typo just costs
// one retry.
function noteJoinFail(ws) {
  ws.joinFails = (ws.joinFails || 0) + 1;
  if (ws.joinFails >= JOIN_FAIL_LIMIT) ws.close(1008, 'Too many failed join attempts');
}

const num = (v, min, max, fallback = 0) =>
  (typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback);

function handle(ws, msg) {
  switch (msg.t) {
    case 'create': {
      if (ws.roomKey) return;
      const username = cleanUsername(msg.username);
      if (!username) return fail(ws, 'Pick a username first (1-24 characters).');
      if (rooms.size >= MAX_ROOMS) {
        // Hard cap: tell the player when the next slot frees up.
        const soonest = Math.min(...[...rooms.values()].map((r) => r.expiresAt));
        const mins = Math.max(1, Math.ceil((soonest - Date.now()) / 60_000));
        return fail(ws, `All ${MAX_ROOMS} servers are live — the soonest expires in ~${mins} min. Try again then.`);
      }
      if (createRoom(ws, username, msg.color)) ws.joinFails = 0;
      else fail(ws, 'All server names are taken — try again in a moment.');
      return;
    }
    case 'join': {
      if (ws.roomKey) return;
      if (typeof msg.name !== 'string' || !ROOM_RE.test(msg.name)) {
        return fail(ws, 'That server is gone — refresh the list.');
      }
      const room = findRoom(msg.name);
      if (!room) return fail(ws, 'That server is gone or full - refresh the list.');
      if (room.public) {
        if (room.players.size >= room.max) return fail(ws, 'Public server is full - try again in a moment.');
        const name = makePublicName(room);
        if (!name) return fail(ws, 'Public server is full - try again in a moment.');
        if (joinRoom(ws, room, name, msg.color)) ws.joinFails = 0;
        else noteJoinFail(ws);
        return;
      }
      const username = cleanUsername(msg.username);
      if (!username) return fail(ws, 'Pick a username first (1-24 characters).');
      if (joinRoom(ws, room, username, msg.color)) ws.joinFails = 0;
      else noteJoinFail(ws);
      return;
    }
    case 'state': {
      if (!ws.room) return;
      // Clamp everything: clients are untrusted. Sender is excluded — it
      // already knows its own position.
      broadcast(ws.room, {
        t: 'state', id: ws.playerId,
        x: num(msg.x, -1e6, 1e6), z: num(msg.z, -1e6, 1e6),
        h: num(msg.h, -1e4, 1e4), sp: num(msg.sp, 0, 120),
      }, ws.playerId);
      return;
    }
    case 'prop': {
      // A member smashed a tree/traffic light — relay so others see it break.
      if (!ws.room) return;
      if (msg.kind !== 'tree' && msg.kind !== 'light') return;
      broadcast(ws.room, {
        t: 'prop',
        x: num(msg.x, -1e6, 1e6), z: num(msg.z, -1e6, 1e6),
        kind: msg.kind,
        vx: num(msg.vx, -60, 60), vz: num(msg.vz, -60, 60),
      });
      return;
    }
    case 'leave':
      leaveRoom(ws);
      return;
  }
}

// ---------------------------------------------------------------- sockets
const MAX_CLIENTS = 100;   // global socket cap
const MAX_PER_IP = 12;     // per-IP socket cap (headroom for NAT/shared IPs)
const MSG_RATE = 60;       // max messages/sec per socket (game sends ~20 Hz)
const FLOOD_STRIKES = 3;   // seconds over the rate before the socket is closed

// Allowed page origins. Everything else — including a missing Origin header —
// is rejected, so the endpoint cannot be driven from a random webpage.
const ALLOWED_ORIGINS = new Set([
  'https://www.rishiportfolio.dev',
  'https://rishiportfolio.dev',
]);
function originAllowed(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  try {
    const u = new URL(origin);
    return (u.protocol === 'http:' || u.protocol === 'https:') &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

// Real client IP. Behind the Cloudflare tunnel/nginx the socket IP is the
// proxy, so prefer Cloudflare's CF-Connecting-IP (set at the edge), then the
// last X-Forwarded-For entry (appended by the trusted proxy), then the socket.
function clientIp(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return String(cf).trim();
  const xff = req.headers['x-forwarded-for'];
  if (xff) {
    const parts = String(xff).split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return req.socket.remoteAddress || 'unknown';
}

const ipCounts = new Map(); // ip -> open sockets

const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: 4096, // JSON control messages are tiny; 4 KiB is plenty
  verifyClient(info, done) {
    if (!originAllowed(info.origin)) return done(false, 401, 'Origin not allowed');
    if (wss.clients.size >= MAX_CLIENTS) return done(false, 503, 'Server busy');
    const ip = clientIp(info.req);
    if ((ipCounts.get(ip) || 0) >= MAX_PER_IP) return done(false, 429, 'Too many connections');
    ipCounts.set(ip, (ipCounts.get(ip) || 0) + 1);
    // Hand the slot over to the connection handler; if the TCP socket dies
    // before the upgrade completes, give it back so the counter can't leak.
    let taken = false;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const n = (ipCounts.get(ip) || 0) - 1;
      if (n > 0) ipCounts.set(ip, n); else ipCounts.delete(ip);
    };
    info.req._mpRelease = release;
    info.req._mpClaim = () => { taken = true; };
    info.req.socket.once('close', () => { if (!taken) release(); });
    done(true);
  },
});

wss.on('connection', (ws, req) => {
  req._mpClaim?.(); // upgrade completed: ws owns the per-IP slot now
  ws.room = null;
  ws.roomKey = null;
  ws.playerId = null;
  ws.alive = true;
  ws.msgCount = 0;
  ws.floodStrikes = 0;
  ws.joinFails = 0;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', (buf) => {
    // Flood control: drop the excess, and close sockets that keep flooding
    // instead of silently ignoring them forever.
    if (++ws.msgCount > MSG_RATE) {
      if (++ws.floodStrikes >= FLOOD_STRIKES) return ws.close(1008, 'Message flood');
      return;
    }
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch { return; }
    if (msg && typeof msg === 'object') handle(ws, msg);
  });
  ws.on('close', () => {
    leaveRoom(ws);
    req._mpRelease?.();
  });
  ws.on('error', () => leaveRoom(ws));
});

// Reset the per-second counters each second.
setInterval(() => {
  for (const ws of wss.clients) { ws.msgCount = 0; ws.floodStrikes = 0; }
}, 1000);

// Cloudflare kills idle WebSockets after ~100 s, and browsers cannot send
// protocol pings — so the server pings every 25 s and drops dead sockets.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 25_000);

// Expire servers ROOM_TTL_MS after creation so the 10 slots keep turning
// over. Players on an expired server get one last message, then are dropped.
// The sweep runs every 15 s in production; with a short (test) TTL it runs
// proportionally more often so expiry is prompt.
const SWEEP_MS = Math.min(15_000, Math.max(250, Math.round(ROOM_TTL_MS / 10)));
setInterval(() => {
  const now = Date.now();
  for (const [key, room] of rooms) {
    if (now < room.expiresAt) continue;
    removeRoom(key);
    const ttlText = ROOM_TTL_MS >= 60_000
      ? `${ROOM_TTL_MS / 60_000} minutes`
      : `${Math.round(ROOM_TTL_MS / 1000)} seconds`;
    for (const p of room.players.values()) {
      send(p.ws, { t: 'expired', reason: `Server expired after ${ttlText} — thanks for driving!` });
      p.ws.close(1000, 'expired');
    }
  }
}, SWEEP_MS);

server.listen(PORT, () => {
  console.log(`Driftopolis server: http://localhost:${PORT} (websocket at /ws)`);
});