# Driftropolis — Endless-City Drift Racer

A singleplayer, browser-based 3D racing simulator set in an infinite,
procedurally generated city. Drive, drift, and weave through AI traffic that
actually follows traffic laws — all running in the browser with no build step,
no game engine, and no asset files. Everything you see and hear is generated
in code.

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

### Sound (fully synthesized)
- No audio files: engine note tracks speed/RPM/throttle, tire squeal tracks
  lateral slide, plus gear-shift clunks, impact thumps, and a horn.
- **H** — horn · **M** — mute/unmute.

### HUD & camera
- Speedometer (canvas-drawn) bottom-right with gear indicator; switch between
  km/h and mph.
- Chase camera that pulls back slightly with speed.
- **Free look**: hold right mouse button and drag to orbit the camera around
  the car; two seconds after you let go, the view eases back to the chase camera.
- Render-distance slider (1x–10x): scales fog, camera far plane, chunk radius,
  and simulated traffic/environment together.
- A persistent sun square hangs in the eastern sky, visible at any render distance.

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
| **H**                    | Horn                                        |
| **M**                    | Mute / unmute                               |
| **Right-click-drag**     | Free look — snaps back 2 s after release    |

## Running it

No build step — serve the folder with any static file server and open it in a browser:

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

Three.js (r160) is loaded from a CDN via an import map, so the first load needs
an internet connection. Everything else — world generation, physics, traffic,
audio — is hand-written in this repo.

## Project structure

```
index.html        Page shell, HUD layout, Three.js import map
css/style.css     HUD, slider, and help-panel styling
js/config.js      All tunable constants (grid, physics, gears, AI, sun, LOD)
js/main.js        Renderer, scene, sun, chase/free-look camera, input, game loop
js/world.js       Procedural city: chunks, roads, buildings, lights, LOD tiers
js/car.js         Player car: arcade physics, gearbox, building collision
js/traffic.js     AI cars: spawning, lane driving, light rules, collisions
js/hud.js         Canvas speedometer
js/sound.js       Web Audio synthesis (engine, squeal, horn, shifts, impacts)
js/textures.js    Procedural road/building textures
js/ui.js          Toast notifications
```

## Roles

**The AI (local Qwen4 model):** wrote the code for nearly everything in this
repo — the Three.js rendering setup, the chunked city generator with its LOD
tiers, the arcade drift physics and gearbox, the rule-driven traffic AI, the
fully synthesized audio, the HUD, and the camera systems. It also handled
iterative debugging from reported symptoms (like the traffic-disappearing-at-
range bug), ran browser-based verification passes after each change, and kept
each feature committed in small, reviewable steps.

**My Role:**
This project was generated using a local Qwen4 model as an experiment in local AI-assisted game development. My role focused on environment setup, game design direction, iterative debugging/refinement, and manual testing.