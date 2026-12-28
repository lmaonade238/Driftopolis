// Driftropolis multiplayer server.
// Serves the static game AND hosts the WebSocket endpoint on the same port,
// so a single process behind one tunnel route covers everything. In the
// portfolio deployment nginx serves the static files itself and forwards only
// /driftopolis/ws here — the static handler below is a fallback for running
// this file standalone (local dev).
//
// Rooms are private: there is no way to list or enumerate them. A client can
// only join a room by knowing its exact name and its 8-character password.
// Car states are validated/clamped server-side and relayed to room members.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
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
const MAX_PLAYERS = 6;
const MAX_ROOMS = 50;          // hard cap on live rooms (backstop; empty ones are swept)
const ROOM_RE = /^[A-Za-z0-9_-]{3,20}$/;
const USER_RE = /^[A-Za-z0-9_-]{3,16}$/;
// Exactly 8 chars: at least one lowercase, one uppercase, one digit, one symbol.
const PASS_RE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8}$/;
const PLAYER_COLORS = [0xd23b2f, 0x2f6fb3, 0x3f9e4d, 0xd9b23c, 0x8a5fc9, 0xd97b2f];
const ROOM_GRACE_MS = 60_000;  // keep an empty room this long for quick reconnects
const JOIN_FAIL_LIMIT = 5;     // failed create/join attempts before the socket dies

const rooms = new Map(); // lowerName -> { name, passwordHash, players: Map<id, {ws, name, color}>, lastEmpty }
let nextId = 1;

// Passwords are never stored or compared in plaintext: sha256 the incoming
// password and compare digests in constant time.
const hashPassword = (pw) => crypto.createHash('sha256').update(String(pw), 'utf8').digest();
function passwordMatches(hash, pw) {
  const digest = hashPassword(pw);
  return digest.length === hash.length && crypto.timingSafeEqual(digest, hash);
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

// Returns true on success. Failures are ambiguous on purpose: no room
// enumeration is possible.
function joinRoom(ws, name, password, username, color) {
  const key = name.toLowerCase();
  const room = rooms.get(key);
  if (!room || !passwordMatches(room.passwordHash, password)) {
    fail(ws, 'Room not found, wrong password, or full.');
    return false;
  }
  if (room.players.size >= MAX_PLAYERS) {
    fail(ws, 'Room not found, wrong password, or full.');
    return false;
  }
  for (const p of room.players.values()) {
    if (p.name.toLowerCase() === username.toLowerCase()) {
      fail(ws, 'That username is taken in this room.');
      return false;
    }
  }

  const id = nextId++;
  color = pickColor(room, color);
  ws.roomKey = key;
  ws.playerId = id;
  room.players.set(id, { ws, id, name: username, color });
  room.lastEmpty = 0;

  send(ws, { t: 'joined', id, room: room.name, players: rosterOf(room), maxPlayers: MAX_PLAYERS });
  broadcast(key, { t: 'playerJoined', id, name: username, color, players: rosterOf(room) }, id);
  return true;
}

function createRoom(ws, name, password, username, color) {
  const key = name.toLowerCase();
  if (rooms.size >= MAX_ROOMS) {
    fail(ws, 'The server is full — try again later.');
    return false;
  }
  if (rooms.has(key)) {
    fail(ws, 'That room name is already taken.');
    return false;
  }
  const room = { name, passwordHash: hashPassword(password), players: new Map(), lastEmpty: 0 };
  rooms.set(key, room);
  return joinRoom(ws, name, password, username, color);
}

function leaveRoom(ws) {
  const key = ws.roomKey;
  if (!key) return;
  const room = rooms.get(key);
  const id = ws.playerId;
  ws.roomKey = null;
  ws.playerId = null;
  if (!room) return;
  room.players.delete(id);
  if (room.players.size === 0) room.lastEmpty = Date.now();
  else broadcast(key, { t: 'playerLeft', id, players: rosterOf(room) });
}

function broadcast(roomKey, obj, exceptId) {
  const room = rooms.get(roomKey);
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
      if (typeof msg.name !== 'string' || !ROOM_RE.test(msg.name)) return fail(ws, 'Room name must be 3-20 letters, numbers, _ or -.');
      if (typeof msg.password !== 'string' || !PASS_RE.test(msg.password))
        return fail(ws, 'Password must be exactly 8 chars with an uppercase, a lowercase, a number and a symbol.');
      if (typeof msg.username !== 'string' || !USER_RE.test(msg.username)) return fail(ws, 'Username must be 3-16 letters, numbers, _ or -.');
      if (createRoom(ws, msg.name, msg.password, msg.username, msg.color)) ws.joinFails = 0;
      else noteJoinFail(ws);
      return;
    }
    case 'join': {
      if (ws.roomKey) return;
      if (typeof msg.name !== 'string' || !ROOM_RE.test(msg.name)) return fail(ws, 'Room name must be 3-20 letters, numbers, _ or -.');
      if (typeof msg.password !== 'string' || !PASS_RE.test(msg.password))
        return fail(ws, 'Password must be exactly 8 chars with an uppercase, a lowercase, a number and a symbol.');
      if (typeof msg.username !== 'string' || !USER_RE.test(msg.username)) return fail(ws, 'Username must be 3-16 letters, numbers, _ or -.');
      if (joinRoom(ws, msg.name, msg.password, msg.username, msg.color)) ws.joinFails = 0;
      else noteJoinFail(ws);
      return;
    }
    case 'state': {
      if (!ws.roomKey) return;
      // Clamp everything: clients are untrusted. Sender is excluded — it
      // already knows its own position.
      broadcast(ws.roomKey, {
        t: 'state', id: ws.playerId,
        x: num(msg.x, -1e6, 1e6), z: num(msg.z, -1e6, 1e6),
        h: num(msg.h, -1e4, 1e4), sp: num(msg.sp, 0, 120),
      }, ws.playerId);
      return;
    }
    case 'prop': {
      // A member smashed a tree/traffic light — relay so others see it break.
      if (!ws.roomKey) return;
      if (msg.kind !== 'tree' && msg.kind !== 'light') return;
      broadcast(ws.roomKey, {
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

// Sweep rooms that have been empty for longer than the grace window.
setInterval(() => {
  const now = Date.now();
  for (const [key, room] of rooms) {
    if (room.players.size === 0 && room.lastEmpty && now - room.lastEmpty > ROOM_GRACE_MS) {
      rooms.delete(key);
    }
  }
}, 30_000);

server.listen(PORT, () => {
  console.log(`Driftropolis server: http://localhost:${PORT} (websocket at /ws)`);
});