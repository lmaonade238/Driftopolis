# Driftopolis — Endless-City Drift Racer

A browser-based 3D racing simulator set in an infinite, procedurally
generated city. Drive, drift, and weave through AI traffic that actually
follows traffic laws — solo, or with friends on live multiplayer servers — all running
with no build step, no game engine, and no asset files. Everything you see and
hear is generated in code.

## Features

### Endless procedural city
- Infinite city streamed in on a 64 m block grid — drive forever, the world builds itself around you.
- Deterministic per-chunk generation: revisiting an area rebuilds it exactly as it was.
- Marked roads, lanes, crosswalks, sidewalks, trees, and buildings with collision.
- Intersections with working traffic lights (23 s cycle, phase-offset per intersection).
- Three-level LOD: detailed chunks near you, mid-detail at range, and merged
  vertex-colored chunks far out — so 10x render distance stays smooth.

### Arcade drift physics
- Easy-to-drift, forgiving handling — hold **Space** + steer to slide.
- Indestructible car: buildings and traffic push you around, nothing ends the run.
- 6-speed automatic gearbox with shift sounds, shift cooldown, and an
  acceleration jolt on every upshift.
- Top speed 180 mph.

### AI traffic
- Dozens of AI cars spawn on the road grid and drive in the right-hand lane.
- They stop at red/yellow lights, yield to the car ahead (and to you), turn at
  intersections, and can be rear-ended — car-on-car collisions use impulse exchange.
- Traffic density and spawn range scale with the render-distance slider, while
  the ring of traffic right next to you stays dense at every setting.

### Destructible props
- Trees and traffic-light poles have physics: bump one at **10 kph or faster**
  and it snaps — the prop is replaced by a lightweight free rigid body.
- Debris tumbles, bounces off the ground and buildings, and can be slammed
  around again by cars (cars feel a small scrub; debris takes the impulse).
- Slow bumps (< 10 kph) just bounce your car off — nothing breaks.
- Debris is culled when you drive away or too many bodies exist, and in
  multiplayer every smash is relayed so all players see the same wreckage.

### Multiplayer — server lobby
- The Multiplayer button opens a **lobby listing every live server** — its
  name, player count, and time left — refreshed every few seconds. Click one
  to jump straight in; no passwords, no room-name hunting.
- Servers get **random two-word names** (e.g. `InformalCoconut`) from curated
  profanity-free word lists, unique among live servers.
- Up to **5 players per server**, hard-capped at **5 live servers at once**
  (creating when all slots are full tells you when the soonest one expires),
  every server **expires 15 minutes after creation**, and a server left with
  **no players for 30 seconds is deleted** so abandoned servers don't squat
  on the lobby (rejoining inside the window cancels the deletion).
- A standing **Public server** is always in the lobby: it never expires,
  seats **10 drivers**, and joining it when full shows an error. Public
  drivers get **auto-generated names** (no username input) but can still pick
  their car color.
- Each player types **any username** (unique per server, shown on a nameplate
  floating above their car) and picks a car color.
- Client-authoritative networking: each client streams its car state at 30 Hz;
  the server validates/clamps everything and relays it to server members
  (remote cars are interpolated ~150 ms behind for smoothness).
- The city is deterministic, so only car states and prop-break events are
  synced — no world data ever travels. The lobby directory is a tiny JSON
  endpoint (`GET /api/servers`; `/driftopolis/api/servers` behind nginx).
- Connections survive tunnel idle timeouts (server pings every 25 s) and the
  client auto-reconnects and silently re-joins the server it was on.

### Sound (fully synthesized)
- No audio files: engine note tracks speed/RPM/throttle, tire squeal tracks
  lateral slide, plus gear-shift clunks, impact thumps, and a horn.
- **H** — horn · **M** — mute/unmute.

### HUD & camera
- Speedometer (canvas-drawn) bottom-right with gear indicator; switch between
  km/h and mph (press **U** or click the gauge). On touch devices, a horizontal
  `SpeedBar` replaces the dial — tap it to switch units.
- Chase camera that pulls back slightly with speed.
- **Free look**: hold right mouse button and drag to orbit the camera around
  the car; two seconds after you let go, the view eases back to the chase camera.
- Render-distance slider (1x–10x): scales fog, camera far plane, chunk radius,
  and simulated traffic/environment together.
- A persistent sun square hangs in the eastern sky, visible at any render distance.

### Mobile touch controls
- Automatically enabled on coarse-pointer devices (or on first touch on hybrid
  touchscreen laptops); desktop input is unchanged.
- Dynamic virtual joystick (bottom-left capture zone; base appears where you
  press) paired with **DRIFT** and horn buttons in the top-right corner.
- Drag the top camera strip for free look (same 2 s snap-back as desktop).
- Top-left mute button and settings sheet for **Drift mode** (hold or toggle),
  **Mirror controls** (left-handed layout), **UI opacity**, **Render** distance,
  and **Multiplayer**.

### Lighting
- Always daytime, with dynamic lighting and soft shadows.
- The sun sits in the east at a 9 a.m. angle and follows the car so shadows stay crisp.

## Controls

| Key / mouse              | Action                                      |
| ------------------------ | ------------------------------------------- |
| **W / ArrowUp**          | Accelerate                                  |
| **S / ArrowDown**        | Brake / reverse                             |
| **A / D**                | Steer                                       |
| **Space**                | Handbrake — hold + steer to drift           |
| **U**                    | Toggle km/h &harr; mph                      |
| **H**                    | Horn                                        |
| **M**                    | Mute / unmute                               |
| **Right-click-drag**     | Free look — snaps back 2 s after release    |

On **touch / mobile** devices: drag the bottom-left zone to steer/throttle, hold
**DRIFT** + steer to drift, drag the top strip for free look, tap the speed bar
to switch units, and use the top-left buttons for mute and settings.

## Running it

**Singleplayer** — no build step; serve the folder with any static file server
and open it in a browser:

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

**With multiplayer** — run the bundled Node server, which serves the same
static game *and* the WebSocket endpoint on one port (default **8787**):

```sh
cd server
npm install          # installs 'ws'
node server.js      # or: PORT=9000 node server.js
# DRIFT_ROOM_TTL_MS=30000 shortens the 15-minute server expiry (tests only)
# DRIFT_EMPTY_GRACE_MS=2000 shortens the 30s empty-server cleanup (tests only)
# then open http://localhost:8787 and click "Multiplayer"
```

Multiplayer only works when the game is served by this server (or a proxy that
forwards the WebSocket upgrade and `/api/servers` to it). A plain static
server such as `python3 -m http.server` has neither — the game detects this
and tells you when you try to use the lobby.

**Deployment behind a Cloudflare tunnel** — point the existing tunnel at the
server's port; one route covers both the game and `/ws` (Cloudflare proxies
WebSockets on all plans):

```sh
cloudflared tunnel --url http://localhost:8787
```

No extra infrastructure is needed: static files and multiplayer share the
single public route.

**Deployment on the portfolio VM** — the game lives at
`https://www.rishiportfolio.dev/driftopolis/` as part of the
`portfolio-suite` Docker stack in the repo root. There, nginx serves the
static game files from the repo mount and forwards `/driftopolis/ws` and
`/driftopolis/api/servers` to the `driftopolis-server` container (this
folder's Dockerfile, port 8787):

```sh
docker compose up -d --build driftopolis-server
```

The client derives the WebSocket path from the page URL, so the same
`net.js` works both at the root locally (`/ws`) and under the proxy
(`/driftopolis/ws`) — no configuration needed on either side.

Three.js (r160) is loaded from a CDN via an import map, so the first load needs
an internet connection. Everything else — world generation, physics, traffic,
audio, multiplayer — is hand-written in this repo.

## Project structure

```
index.html        Page shell, HUD layout, Three.js import map
css/style.css     HUD, slider, and help-panel styling
js/config.js      All tunable constants (grid, physics, gears, AI, sun, LOD)
js/main.js        Renderer, scene, sun, chase/free-look camera, input, game loop
js/world.js       Procedural city: chunks, roads, buildings, lights, LOD tiers
js/car.js         Player car: arcade physics, gearbox, building collision
js/traffic.js     AI cars: spawning, lane driving, light rules, collisions
js/debris.js      Breakable props as free rigid bodies (tumble, bounce, impulses)
js/net.js         Multiplayer client: lobby fetch, connect/reconnect, 30 Hz state stream, nameplates
js/hud.js         Canvas speedometer (desktop) and horizontal SpeedBar (mobile)
js/touch.js       Touch controls: virtual joystick, drift/horn, free-look strip, settings sheet
js/sound.js       Web Audio synthesis (engine, squeal, horn, shifts, impacts)
js/textures.js    Procedural road/building textures
js/ui.js          Toast notifications
server/server.js  Node + ws server: static hosting, lobby API, server lifecycle (cap/TTL), state relay
server/Dockerfile Container image for the portfolio-suite stack (ws server only)
```

## Roles

**The AI (local Qwen4 model):** wrote the code for nearly everything in this
repo — the Three.js rendering setup, the chunked city generator with its LOD
tiers, the arcade drift physics and gearbox, the rule-driven traffic AI, the
fully synthesized audio, the HUD, the camera systems, the breakable-prop rigid
bodies, and the server-lobby multiplayer (Node/ws server plus client). It also
handled iterative debugging from reported symptoms (like the traffic-disappearing-at-
range bug), ran browser-based verification passes after each change, and kept
each feature committed in small, reviewable steps.

**My Role:**
This project was generated using a local Qwen4 model as an experiment in local AI-assisted game development. My role focused on environment setup, game design direction, iterative debugging/refinement, and manual testing.