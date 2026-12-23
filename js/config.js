// Central game configuration. All distances in meters, speeds in m/s.

export const BLOCK = 64;          // city block pitch: road centerlines every 64 m
export const ROAD_HALF = 6;       // half road width -> 12 m wide streets (2 lanes)
export const LANE_OFF = 3;        // lane center offset from road centerline

// --- player car ---
export const MAX_SPEED = 80.47;   // 180 mph in m/s
export const MAX_SPEED_KMH = 289.7;
export const REVERSE_MAX = 14;    // reverse speed cap (m/s)
export const WHEEL_BASE = 3.0;
export const STEER_MAX = 0.55;    // rad at low speed
export const YAW_RATE_MAX = 2.4;  // rad/s cap so high speed stays drivable

// --- automatic 6-speed gearbox ---
// Speed-band tops per gear (m/s); even spacing, slightly wider at the top.
export const GEAR_TOPS = [14, 27, 40, 53, 66, MAX_SPEED];
export const GEAR_BOTS = [0, 14, 27, 40, 53, 66];
export const GEAR_POWER = [1.75, 1.45, 1.2, 1.0, 0.85, 0.72]; // engine force multiplier per gear
export const GEAR_SHIFT_CD = 0.35;   // minimum seconds between shifts (up or down)
export const SHIFT_JOLT = [3.2, 2.6, 2.1, 1.6, 1.2, 0.9];     // instant speed kick on upshift (m/s)

// --- streaming / rendering ---
export const CHUNK_RADIUS = 2;    // keep (2R+1)^2 chunks alive around player
export const FOG_NEAR = 90;
export const FOG_FAR = 230;
export const AI_COUNT = 34;
export const AI_DESPAWN_DIST = 210;
export const AI_SPAWN_MIN = 55;
export const AI_SPAWN_MAX = 150;

// --- sun: daytime, east, 9 AM angle (~40 deg elevation, slightly south of due east) ---
export const SUN_DIR = [0.88, 0.66, 0.22]; // normalized-ish direction FROM origin TO sun
export const SKY_COLOR = 0x9dc7ee;

// --- traffic light cycle (seconds) ---
// green NS -> yellow NS -> all red -> green EW -> yellow EW -> all red
export const LIGHT_CYCLE = [
  { phase: 'ns-green',  dur: 8 },
  { phase: 'ns-yellow', dur: 2 },
  { phase: 'all-red',   dur: 1.5 },
  { phase: 'ew-green',  dur: 8 },
  { phase: 'ew-yellow', dur: 2 },
  { phase: 'all-red2',  dur: 1.5 },
];
export const LIGHT_PERIOD = LIGHT_CYCLE.reduce((s, e) => s + e.dur, 0); // 23 s

export const AI_COLORS = [
  0x2f6fb3, 0x3f9e4d, 0xd9b23c, 0xb8433f, 0x8a5fc9,
  0x444a52, 0xc7cdd6, 0x2b8a8a, 0xd97b2f, 0x6b7f94,
];