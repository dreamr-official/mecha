// DUST terrain. The authoritative surface is a regular height grid, generated on demand from the
// deterministic generator below and interpolated with a bicubic B-spline. Client rendering and
// server collision both go through heightAt(), so they agree exactly; the client uploads the same
// grid to the GPU and evaluates the same spline in its vertex shader.

export const WORLD_SIZE = 60000; // metres, playable square centred on the origin
export const CEILING = 9000;

/** Inner grid: 4096 x 4096 samples, 16 m apart, covering +-32.768 km. */
export const GRID_SIZE = 4096;
export const GRID_SPACING = 16;
/** Outer grid: 1024 x 1024 samples, 128 m apart, covering +-65.536 km (horizon only, beyond the playable area). */
export const OUTER_SIZE = 1024;
export const OUTER_SPACING = 128;
/** The surface blends from the inner to the outer grid between these Chebyshev distances from the origin. */
export const BLEND_START = 30400;
export const BLEND_END = 32400;

/** Sun direction (unit vector pointing from the ground towards the sun). Fixed: DUST is always late afternoon. */
export const SUN_DIR: readonly [number, number, number] = (() => {
  const elevation = (22 * Math.PI) / 180;
  const azimuth = (238 * Math.PI) / 180; // measured from +X towards +Z
  const c = Math.cos(elevation);
  return [c * Math.cos(azimuth), Math.sin(elevation), c * Math.sin(azimuth)] as const;
})();

// ---------------------------------------------------------------------------------------------
// Noise

function hash(ix: number, iz: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seed, 2147483647 - 1013904223)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = Math.imul(h ^ (h >>> 15), 2246822519 | 0);
  return (h ^ (h >>> 16)) >>> 0;
}
const hash01 = (ix: number, iz: number, seed: number) => hash(ix, iz, seed) / 4294967296;

// 16 unit gradients.
const GX = new Float64Array(16);
const GZ = new Float64Array(16);
for (let i = 0; i < 16; i++) {
  GX[i] = Math.cos((i / 16) * Math.PI * 2 + 0.19);
  GZ[i] = Math.sin((i / 16) * Math.PI * 2 + 0.19);
}

// Derivatives of the last gnoise() call, per unit of its input coordinates.
let ndx = 0;
let ndz = 0;

/** Gradient noise in roughly -1..1 with analytic derivatives in ndx/ndz. */
function gnoise(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const dux = 30 * fx * fx * (fx * (fx - 2) + 1);
  const duz = 30 * fz * fz * (fz * (fz - 2) + 1);
  const a = hash(ix, iz, seed) & 15;
  const b = hash(ix + 1, iz, seed) & 15;
  const c = hash(ix, iz + 1, seed) & 15;
  const d = hash(ix + 1, iz + 1, seed) & 15;
  const va = GX[a] * fx + GZ[a] * fz;
  const vb = GX[b] * (fx - 1) + GZ[b] * fz;
  const vc = GX[c] * fx + GZ[c] * (fz - 1);
  const vd = GX[d] * (fx - 1) + GZ[d] * (fz - 1);
  const k = va - vb - vc + vd;
  ndx = 1.5 * (GX[a] + ux * (GX[b] - GX[a]) + uz * (GX[c] - GX[a]) + ux * uz * (GX[a] - GX[b] - GX[c] + GX[d]) + dux * (uz * k + vb - va));
  ndz = 1.5 * (GZ[a] + ux * (GZ[b] - GZ[a]) + uz * (GZ[c] - GZ[a]) + ux * uz * (GZ[a] - GZ[b] - GZ[c] + GZ[d]) + duz * (ux * k + vc - va));
  return 1.5 * (va + ux * (vb - va) + uz * (vc - va) + ux * uz * k);
}

function fbm(x: number, z: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  for (let i = 0; i < octaves; i++) {
    sum += gnoise(x, z, seed + i) * amp;
    amp *= 0.5;
    const nx = x * 1.6 + z * 1.2; // rotate + scale by 2 each octave
    z = z * 1.6 - x * 1.2;
    x = nx;
  }
  return sum;
}

/** fbm whose octaves are damped where the accumulated slope is high: reads as eroded ridges and gullies. */
function erodedFbm(x: number, z: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let dx = 0;
  let dz = 0;
  for (let i = 0; i < octaves; i++) {
    const n = gnoise(x, z, seed + i);
    dx += ndx;
    dz += ndz;
    sum += (amp * (1 - Math.abs(n))) / (1 + 0.35 * (dx * dx + dz * dz));
    amp *= 0.5;
    const nx = x * 1.6 + z * 1.2;
    z = z * 1.6 - x * 1.2;
    x = nx;
  }
  return sum;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
function smoothstep(a: number, b: number, v: number): number {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
}
/** 0..1 ramp, linear in the middle with eased ends. */
function ramp(t: number): number {
  t = clamp01(t);
  return 0.6 * t + 0.4 * t * t * (3 - 2 * t);
}
/** Cliff profile, 0..1: a talus foot easing up into a wall that meets the rim at a hard corner. */
function scarp(t: number): number {
  t = clamp01(t);
  // A talus fan steepening to the angle of repose, a cliff, a ledge, and the upper cliff to the rim.
  if (t < 0.26) return 0.085 * (t / 0.26) * (0.35 + 0.65 * (t / 0.26));
  if (t < 0.52) return 0.085 + 0.415 * Math.pow((t - 0.26) / 0.26, 0.8);
  if (t < 0.64) return 0.5 + 0.035 * ((t - 0.52) / 0.12);
  return 0.535 + 0.465 * Math.pow((t - 0.64) / 0.36, 0.8);
}
function smin(a: number, b: number, k: number): number {
  const h = clamp01(0.5 + (0.5 * (b - a)) / k);
  return b + (a - b) * h - k * h * (1 - h);
}
const smax = (a: number, b: number, k: number) => -smin(-a, -b, k);

// ---------------------------------------------------------------------------------------------
// Sandstone strata. Every rock form in DUST is remapped through the same horizontal layer table,
// so cliff bands and benches line up across the plateau, the canyon walls and every mesa.

/** thickness (m), bench fraction of the layer, bench rise as a fraction of the thickness */
const STRATA: ReadonlyArray<readonly [number, number, number]> = [
  [64, 1.0, 1.0], // talus apron
  [96, 0.55, 0.2],
  [44, 0.8, 0.55],
  [150, 0.38, 0.1], // the great red cliff
  [72, 0.75, 0.5],
  [58, 0.5, 0.18],
  [168, 0.42, 0.12], // upper white cliff
  [84, 0.8, 0.6],
  [52, 0.45, 0.15],
  [112, 0.6, 0.3], // caprock
  [90, 0.7, 0.4],
  [140, 0.4, 0.12],
  [110, 0.7, 0.45],
  [160, 0.45, 0.15],
];
const STRATA_BASE: number[] = [0];
for (const s of STRATA) STRATA_BASE.push(STRATA_BASE[STRATA_BASE.length - 1] + s[0]);
/** Elevations (m) of the strata boundaries, for shading. */
export const STRATA_ELEVATIONS: readonly number[] = STRATA_BASE;

function terrace(v: number): number {
  if (v <= 0) return v * 0.5;
  const top = STRATA_BASE[STRATA.length];
  if (v >= top) return v;
  let i = 0;
  while (v >= STRATA_BASE[i + 1]) i++;
  const [thick, e, r] = STRATA[i];
  const f = (v - STRATA_BASE[i]) / thick;
  let s: number;
  if (f < e) s = (r * f) / e;
  else {
    const t = (f - e) / (1 - e);
    s = r + (1 - r) * (0.75 * t + 0.25 * t * t * (3 - 2 * t));
  }
  return STRATA_BASE[i] + thick * s;
}

// ---------------------------------------------------------------------------------------------
// Authored landmarks (metres). Structures in structures.ts are placed against these.

export const LANDMARKS = {
  /** Dry lake bed that holds the refinery complex. */
  playa: { x: 12500, z: 14500, radius: 5200 },
  /** Ancient impact basin with a central uplift. */
  crater: { x: -15500, z: 8500, radius: 1500 },
  /** Abandoned open-pit mine. */
  pit: { x: 17800, z: 8200, radius: 1300 },
  /** District of fins and slot canyons on the plateau. */
  labyrinth: { x: -15000, z: -22500, radius: 8500 },
} as const;

/** Centreline of the main canyon (the Trench), which runs north-south: x as a function of z. */
export function trenchX(z: number): number {
  return 1800 + 2600 * Math.sin(z / 5200 + 0.6) + 1100 * Math.sin(z / 1900 + 2.1) + 380 * Math.sin(z / 640 + 0.5);
}

/** Follow the same domain warp as the floor, not the unwarped line used to place bridges. */
function trenchFloorX(z: number): number {
  let x = trenchX(z);
  for (let i = 0; i < 5; i++) x = trenchX(z + 500 * fbm(x / 1800 - 5.3, z / 1800 + 2.9, 3, 23));
  return x;
}

/** Smooth out small rock face variations before banking a jet down the Trench. */
export function trenchLine(d: number) {
  return (trenchFloorX(-d - 90) + 2 * trenchFloorX(-d) + trenchFloorX(-d + 90)) / 4;
}

export const LAKE_LEVEL = 22;
export const CASCADES = [
  { x: 668, d: 11980, side: 1, drop: 174, width: 90 },
  { x: -94, d: 13720, side: -1, drop: 248, width: 126 },
] as const;

export function cliffEdge(fall: typeof CASCADES[number], d: number) {
  const t = d - fall.d;
  return fall.x - fall.side * (.52 * t + 3 * Math.sin(t / 17));
}

const islands = [
  [471, 12940, 110, 197, 59], [373, 13060, 60, 85, 27],
  [25, 14300, 155, 207, 74], [161, 14360, 74, 110, 38],
  [988, 15070, 128, 240, 87],
];

// Asymmetric granite horns rise on alternating sides of the last bend.
const horns = [
  [550, 20150, 590, 880, 1820], [2390, 20550, 510, 760, 1690],
  [1350, 21500, 640, 850, 2190], [3320, 21720, 440, 620, 1620],
];

function summits(x: number, d: number, h: number, offset: number, warp: number, detail: number) {
  if (d < 19100 || d > 22500 || offset < 260 || offset > 2200) return h;
  for (const [cx, cd, rx, rz, peak] of horns) {
    if (Math.abs(d - cd) > rz + 130 || Math.abs(x - cx) > rx + 130) continue;
    const dx = (x - cx + 85 * warp) / rx, dz = (d - cd + 65 * detail) / rz;
    const radius = Math.max(Math.abs(dx + .31*dz), Math.abs(dz - .32*dx), Math.abs(.73*dx + .78*dz));
    const spur = Math.abs(Math.sin(Math.atan2(dz,dx) * 5 + warp * 3));
    const rock = peak * (1 - radius * (.84 + .17*spur + .1*detail));
    h += Math.max(0,rock-h) * smoothstep(260,540,offset);
  }
  return h;
}

function reservoir(x: number, d: number, h: number, detail: number) {
  for (const [cx, cd, rx, rz, rise] of islands) {
    if (Math.abs(d - cd) > rz * 1.3) continue;
    const r = ((x - cx) / rx) ** 2 + ((d - cd) / rz) ** 2;
    h = Math.max(h, LAKE_LEVEL + rise * (1 - smoothstep(.04, 1 + .4 * detail, r)) * (1 + .32 * detail));
  }
  for (const fall of CASCADES) {
    const along = Math.abs(d - fall.d);
    if (along > 420) continue;
    const inland = (x - cliffEdge(fall, d)) * fall.side;
    if (inland < -60 || inland > 640) continue;
    const lip = smoothstep(-18, 24, inland + detail * smoothstep(70, 175, along) * 44);
    const ledge = (1 - smoothstep(91, 410, along)) * (1 - smoothstep(270, 640, inland));
    const bluff = fall.drop * (1 + .32 * detail * smoothstep(60, 145, along)) + Math.max(0, inland - 36) * .31;
    h = Math.max(h, LAKE_LEVEL + lip * ledge * bluff);
  }
  return h;
}

export function overWater(x: number, z: number) {
  return z < -9900 && z > -21600 && lakeSample(x, z, LAKE_LEVEL) && Math.abs(heightAt(x, z) - LAKE_LEVEL) < .35;
}

export function riverX(z: number) {
  return trenchX(z) + 61 * Math.sin(z / 230) + 31 * Math.sin(z / 97 + .7);
}

/** The valley widens south of the stone span, then climbs into a folded mountain range.
 * Water is part of the flight surface, so the server and the rendered shore agree. */
function highlands(x: number, z: number, h: number, warp: number, detail: number) {
  const d = -z;
  const offset = x - trenchX(z);
  const radius = Math.abs(offset);
  if (radius >= 4600) return h;
  const basin = smoothstep(11050, 12000, d) * (1 - smoothstep(15100, 16000, d));
  const pass = smoothstep(16350, 17400, d) * (1 - smoothstep(21400, 22300, d));
  const opening = basin + pass;
  const ridge = smoothstep(10500, 17300, d) * (1 - smoothstep(22400, 24900, d));
  const edge = 1 - smoothstep(3100, 4600, radius);
  const folds = erodedFbm((x + 200 * warp) / 1350, z / 1950, 5, 408);
  const alpine = ridge * edge * smoothstep(420, 1800, radius);
  h += alpine * (120 + 1700 * folds - 0.43 * h);
  if (!opening || radius > 2800) return h;

  // Unequal banks, coves and long spurs running down to the water.
  const side = Math.sign(offset);
  const bay = 0.5 + 0.5 * Math.sin(d / 480 + side * 1.7);
  const width = basin * (165 + 410 * bay) + pass * (65 + 135 * bay);
  const warped = radius + (145 * warp + 90 * detail) * smoothstep(90, 380, radius);
  const bank = Math.max(0, warped - width);
  const rises = smoothstep(0, 950, bank);
  const crags = 155 * Math.abs(gnoise(x / 310 + warp, z / 510, 453))
    + 67 * Math.abs(gnoise(x / 127, z / 195, 454));
  const slope = bank * (0.15 + 0.24 * folds) + rises * (335 + 1040 * folds - crags);
  const floor = 29 + 15 * detail + 9 * warp - 38 * basin;
  let valley = Math.max(basin > 0 ? LAKE_LEVEL : 12, floor + slope);
  if (basin && radius < 1300) valley = reservoir(x, d, valley, detail);
  if (d > 17100 && d < 21600) {
    const river = smoothstep(17100, 17800, d) * (1 - smoothstep(20900, 21600, d));
    const shore = Math.abs(x - riverX(z)) - (52 + 14 * Math.sin(z / 169) + 12 * detail);
    const bar = LAKE_LEVEL + Math.max(0, shore) * (.16 + .09 * warp);
    const floodplain = Math.max(LAKE_LEVEL + 6, valley + 8);
    const bed = bar + (floodplain - bar) * smoothstep(8, 108, shore);
    valley += (bed - valley) * river * (1 - smoothstep(240, 510, radius));
  }
  const blend = smoothstep(0, 0.65, opening) * (1 - smoothstep(1400, 2800, radius));
  return summits(x, d, blend === 1 ? valley : h + (valley - h) * blend, radius, warp, detail);
}

export function lakeSample(x: number, z: number, height: number) {
  return height === LAKE_LEVEL && ((z < -9900 && z > -16000 && Math.abs(x) < 1900)
    || (z < -17100 && z > -21600 && Math.abs(x - riverX(z)) < 120));
}
/** Centreline of the east-west canyon (the Cut): z as a function of x. */
export function cutZ(x: number): number {
  return -15500 + 2300 * Math.sin(x / 4300 + 1.0) + 900 * Math.sin(x / 1500 + 0.3);
}

/** Flattened building sites: terrain eases to `y` inside `radius`, back to natural by `radius + skirt`. */
export interface Pad { x: number; z: number; radius: number; skirt: number; y: number }
const PADS: Pad[] = [];
/** Registered once by structures.ts at module load, before any height is sampled. */
export function registerPads(pads: readonly Pad[]): void {
  PADS.push(...pads);
  resetHeightCache();
}

export interface TerrainSample {
  /** 0..1 wind-blown sand cover. */
  sand: number;
  /** 0..1 exposed bedrock. */
  rock: number;
  /** 0..1 salt pan. */
  playa: number;
  /** 0..1 ground worked by machines (pit benches, pads). */
  works: number;
}
const scratch: TerrainSample = { sand: 0, rock: 0, playa: 0, works: 0 };

const WIND_X = 0.9205;
const WIND_Z = 0.3907;

/**
 * Tributary canyons branching off a main canyon at intervals, alternating sides, each a meandering
 * slot that narrows and climbs until it tops out on the plateau. `s` is the signed lateral offset
 * from the main centreline, `t` the distance along it.
 */
function sideCanyons(hv: number, hp: number, s: number, t: number, floor: number, seed: number, gully: number): number {
  const a = Math.abs(s);
  if (a > 7200) return hv;
  const side = s < 0 ? 0 : 1;
  const SP = 2100;
  const k0 = Math.floor((t - 0.7 * a) / SP) - 1;
  const k1 = Math.floor((t + 0.7 * a) / SP) + 1;
  for (let k = k0; k <= k1; k++) {
    const h1 = hash01(k, side, seed);
    if (h1 > 0.72) continue;
    const len = 2200 + 4800 * hash01(k, side, seed + 1);
    if (a > len) continue;
    const slope = 1.3 * hash01(k, side, seed + 2) - 0.65;
    const ph = 6.2831853 * hash01(k, side, seed + 3);
    const path = (k + 0.2 + 0.6 * hash01(k, side, seed + 4)) * SP + slope * a + 330 * Math.sin(a / 760 + ph) + 120 * Math.sin(a / 230 + 2 * ph);
    const d = Math.abs(t - path) / Math.sqrt(1 + slope * slope);
    if (d > 700) continue;
    const u = a / len;
    const bed = floor + (hp - floor) * u * Math.sqrt(u);
    hv = smin(hv, bed + (hp - bed) * scarp(Math.min(d - 40 - 30 * (1 - u) + 0.6 * gully, d - 26) / (60 + 90 * (1 - u))), 12);
  }
  return hv;
}

/** One dune field: asymmetric ridges marching downwind, sharp crests, steep slip faces. Returns 0..1. */
function dunes(x: number, z: number, wavelength: number, seed: number): number {
  const u = (x * WIND_X + z * WIND_Z) / wavelength;
  const v = (-x * WIND_Z + z * WIND_X) / wavelength;
  const warp = 1.5 * gnoise(u * 0.23 + 7.1, v * 0.19 - 3.3, seed) + 0.3 * gnoise(u * 0.6 - 1.7, v * 0.5 + 5.9, seed + 1);
  const phase = u + warp;
  const cell = Math.floor(phase);
  const f = phase - cell;
  const crest = 0.8;
  let p: number;
  if (f < crest) {
    const s = f / crest;
    p = s * s * (1.6 - 0.6 * s); // long concave windward ramp
  } else {
    const s = (f - crest) / (1 - crest);
    // The slip face leaves the crest at full slope, so the crest is a line, and eases into the floor.
    p = Math.pow(1 - s, 1.35); // slip face
  }
  // Crests rise and die along their length so ridges branch and merge instead of running forever.
  const along = gnoise(u * 0.4 + 13.7, v * 0.55 - 9.1 + cell * 0.61, seed + 2);
  return p * smoothstep(-0.8, 0.1, along);
}

/**
 * The terrain generator: height in metres at (x, z), before gridding. Expensive; game code should
 * call heightAt(). Fills `out` with surface masks when given.
 */
export function sampleTerrain(x: number, z: number, out: TerrainSample = scratch): number {
  const w1 = fbm(x / 7000 + 3.7, z / 7000 - 8.1, 3, 11);
  const w2 = fbm(x / 1800 - 5.3, z / 1800 + 2.9, 3, 23);
  const w3 = gnoise(x / 420 + 1.3, z / 420 + 7.7, 29);

  // --- The Shelf: a sandstone plateau filling the north, ending in a long escarpment.
  // The |w2| term cuts sharp-headed embayments into the rim, as retreating gullies do.
  const dp = -3200 + 0.22 * x - z + 6400 * w1 + 1500 * w2 - 1500 * Math.abs(w2) + 130 * w3;
  // The plateau top steps across several strata, giving tiered tablelands instead of one flat roof.
  const hp = 800 + 330 * fbm(x / 6400 + 0.4, z / 6400 + 6.6, 2, 31) + 90 * w2 + 130 * clamp01(dp / 12000);
  // Gullies and buttresses: every wall is pushed in and out along its length.
  // Ridged noise: sharp-headed alcoves cut in between rounded buttresses, with narrow fins at the finest scale.
  const gx = x + 140 * w3;
  const gz = z - 140 * w3;
  const gully = 190 * Math.abs(gnoise(gx / 210 - 3.1, gz / 210 + 4.7, 131)) + 70 * Math.abs(gnoise(gx / 80 + 8.3, gz / 80 - 1.9, 133)) - 80;
  let hv = hp * scarp((dp + 3 * gully) / 380);
  let bedSand = 0;
  // Buttress field for free-standing rock: ridged at 260 m and 90 m, so alcoves are sharp-headed and deep.
  const buttress = 250 * Math.abs(gnoise(gx / 260 + 5.7, gz / 260 - 2.3, 141)) + 95 * Math.abs(gnoise(gx / 90 - 7.1, gz / 90 + 3.9, 143)) - 105;

  if (dp > -1500) {
    // --- The Trench.
    const tz = z + 500 * w2;
    const cx = 2600 / 5200 * Math.cos(tz / 5200 + 0.6) + 1100 / 1900 * Math.cos(tz / 1900 + 2.1) + 380 / 640 * Math.cos(tz / 640 + 0.5);
    const sTrench = x - trenchX(tz);
    const dTrench = Math.abs(sTrench) / Math.sqrt(1 + cx * cx);
    const floorT = 100 + 40 * gnoise(z / 2300, 7.7, 41);
    // Floor: sand drifted in humps, with a dry wash wandering down the middle. Buttresses never close the slot.
    const wash = Math.abs(sTrench - 46 * Math.sin(z / 290) - 20 * Math.sin(z / 97 + 1.3));
    const bedT = 26 + 7 * gnoise(x / 75 + 1.9, z / 110 - 6.2, 137) - 11 * (1 - smoothstep(9, 34, wash));
    hv = smin(hv, bedT + hp * scarp(Math.min(dTrench - floorT + gully, dTrench - 48) / (190 + 90 * w2)), 12);
    bedSand = (1 - smoothstep(5, 24, hv - bedT)) * (0.25 + 0.75 * smoothstep(8, 30, wash));
    hv = sideCanyons(hv, hp, sTrench, z + 300 * w2, 26, 201, gully);

    // --- The Cut.
    const tx = x + 400 * w2;
    const cz = 2300 / 4300 * Math.cos(tx / 4300 + 1.0) + 900 / 1500 * Math.cos(tx / 1500 + 0.3);
    const sCut = z - cutZ(tx);
    const dCut = Math.abs(sCut) / Math.sqrt(1 + cz * cz);
    const floorC = 64 + 22 * gnoise(x / 1900, 3.1, 43);
    const washC = Math.abs(sCut - 30 * Math.sin(x / 240) - 12 * Math.sin(x / 83 + 0.7));
    const bedC = 60 + 6 * gnoise(x / 100 - 4.4, z / 70 + 2.6, 139) - 9 * (1 - smoothstep(7, 26, washC));
    hv = smin(hv, bedC + hp * scarp(Math.min(dCut - floorC + gully, dCut - 42) / (150 + 60 * w2)), 12);
    bedSand = Math.max(bedSand, (1 - smoothstep(5, 24, hv - bedC)) * (0.25 + 0.75 * smoothstep(7, 24, washC)));
    hv = sideCanyons(hv, hp, sCut, x - 300 * w2, 60, 251, gully);

    // --- The Labyrinth: a district of parallel fins and slots along a jointed noise field.
    const lx = x - LANDMARKS.labyrinth.x;
    const lz = z - LANDMARKS.labyrinth.z;
    const lab = 1 - smoothstep(0.55, 1, Math.sqrt(lx * lx + lz * lz) / LANDMARKS.labyrinth.radius + 0.25 * w1);
    if (lab > 0) {
      // Joints run north-north-east; the noise is stretched 3.5:1 along them.
      const ju = (lx * 0.94 + lz * 0.34) / 760 + 0.5 * w2;
      const jv = (-lx * 0.34 + lz * 0.94) / 2700 + 0.3 * w3;
      const n = gnoise(ju, jv, 53);
      const g = Math.sqrt((ndx / 760) * (ndx / 760) + (ndz / 2700) * (ndz / 2700));
      const dSlot = Math.abs(n) / Math.max(g, 1e-5);
      const depth = lab * (330 + 200 * gnoise(x / 3100 - 2.2, z / 3100 + 8.4, 61));
      hv = smin(hv, hp - depth * (1 - scarp((dSlot - 44) / 70)), 12);
    }
  }

  // --- Outliers: mesas, buttes and spires left standing in front of the escarpment.
  if (dp < 400) {
    const CELL = 2700;
    const cx0 = Math.floor(x / CELL);
    const cz0 = Math.floor(z / CELL);
    const edge = 0.42 * w2 - 0.16 * Math.abs(w3) + 0.04;
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const ix = cx0 + i;
        const iz = cz0 + j;
        const h1 = hash01(ix, iz, 71);
        const px = (ix + 0.2 + 0.6 * hash01(ix, iz, 72)) * CELL;
        const pz = (iz + 0.2 + 0.6 * hash01(ix, iz, 73)) * CELL;
        // Density falls away from the escarpment; keep the spawn basin and the landmarks clear.
        const dpc = -3200 + 0.22 * px - pz;
        const band = smoothstep(-17000, -8000, dpc) * (1 - smoothstep(-2200, -900, dpc));
        if (h1 > 0.62 * band + 0.05) continue;
        if (px * px + pz * pz < 2200 * 2200) continue;
        if (nearLandmark(px, pz, 1400)) continue;
        const h2 = hash01(ix, iz, 74);
        const h3 = hash01(ix, iz, 75);
        const r = 170 + 1000 * h2 * h2 * h2;
        const ex = x - px;
        const ez = z - pz;
        // Stretch each outlier along its own axis.
        const ang = h3 * 6.2831853;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const stretch = 1 + 1.4 * hash01(ix, iz, 76);
        const ax = (ex * ca + ez * sa) / stretch;
        const az = -ex * sa + ez * ca;
        const d = r - Math.sqrt(ax * ax + az * az) + r * edge;
        if (d < -330) continue;
        const hm = hp * (r > 520 ? 0.84 + 0.16 * h3 : 0.45 + 0.5 * h3);
        // Outside faces: deep alcoves between buttresses, the wall standing well back from its talus.
        const face = Math.min(d + 110 + 1.6 * buttress, d + 330);
        // Buttress noses step down away from the body, so the skyline descends in shoulders.
        let ho = hm * (0.55 + 0.45 * smoothstep(-280, -30, d)) * scarp(face / (150 + 0.06 * r));
        if (r > 320) {
          // Stepped rim: a cap rock set back behind a bench, with its own ragged edge.
          const inset = 90 + 0.16 * r + 140 * h1;
          const cap = scarp((d - inset + 1.2 * buttress + 90) / 130);
          ho = 0.72 * ho + 0.28 * hm * cap;
        }
        // Off the body, a nose either stands as a rock stack or is not there: no low sand-covered humps.
        if (d < -60) ho *= smoothstep(0.1 * hm, 0.3 * hm, ho);
        hv = smax(hv, ho, 12);
      }
    }
  }

  const rock = terrace(hv + 16 * w3);

  // --- Lowlands: the dune sea, the playa, the crater and the pit.
  const { playa, crater, pit } = LANDMARKS;
  const pr = Math.hypot(x - playa.x, z - playa.z) + 1500 * w1 + 300 * w2;
  const playaMask = 1 - smoothstep(playa.radius - 900, playa.radius, pr);
  const erg = smoothstep(-0.25, 0.25, gnoise(x / 11000 - 4.4, z / 11000 + 1.9, 83) + 0.55 * clamp01(-dp / 9000) - 0.15);
  const shelter = 1 - smoothstep(10, 150, hv);
  const duneAmount = (0.7 + 0.3 * erg) * (1 - playaMask) * (0.12 + 0.88 * shelter) * (dp > 0 ? 0.25 : 1);
  let low = 26 * gnoise(x / 8000 + 2.2, z / 8000 - 6.1, 87);
  if (duneAmount > 0.002) {
    const mega = dunes(x, z, 1700, 91);
    const mid = dunes(x + 310 * w2, z, 430, 95);
    const star = dunes(z * 0.8 - x * 0.2, x * 0.9 + z * 0.3, 3700, 97);
    low += duneAmount * (74 * mega + 38 * star * star + (18 + 16 * mega) * mid + 9 * dunes(x - 190 * w2, z + 70, 140, 99));
  }
  low = low * (1 - playaMask) + -14 * playaMask;

  let works = 0;
  let craterRock = 0;
  // How far the crater and the pit cut down; the bedrock has to give way too.
  let dig = 0;
  {
    const t = (Math.hypot(x - crater.x, z - crater.z) + 110 * w2) / crater.radius;
    if (t < 2.2) {
      const bowl = t < 1 ? -300 * (1 - t * t) * (1 - t * t) : 0;
      const rimT = (t - 1) / (t < 1 ? 0.16 : 0.42);
      const rim = 150 / (1 + rimT * rimT * 3) * (1 - smoothstep(1.6, 2.2, t));
      const peak = 190 / (1 + (t / 0.2) * (t / 0.2) * (t / 0.2) * (t / 0.2));
      const f = 1 - smoothstep(1.7, 2.2, t);
      low = low * (1 - 0.85 * f) + bowl + rim * (1 + 0.5 * w3) + peak;
      craterRock = clamp01(rim / 90 + peak / 60) * f;
      dig = bowl;
    }
  }
  {
    const t = (Math.hypot(x - pit.x, z - pit.z) + 90 * w2) / pit.radius;
    if (t < 1.25) {
      const depth = 300 * ramp((1 - t) / 0.72);
      const bench = 30;
      const k = depth / bench;
      const fl = Math.floor(k);
      const fr = k - fl;
      // 30 m benches with near-vertical faces.
      const stepped = (fl + smoothstep(0.62, 1, fr)) * bench;
      const f = 1 - smoothstep(1.02, 1.25, t);
      low = (low * (1 - f) + 6 * f) - stepped;
      works = f;
      dig = -stepped;
    }
  }

  let h = smax(low, rock + dig, 14);
  if (z < -9900 && z > -24900 && Math.abs(x) < 11000) h = highlands(x, z, h, w2, w3);

  // --- Far ranges, beyond the playable square, so the horizon is never a flat line.
  const far = Math.max(Math.abs(x), Math.abs(z)) + 5000 * w1;
  if (far > 30000) {
    const m = smoothstep(30000, 46000, far) * (1 - smoothstep(-5000, 500, dp));
    if (m > 0) h = smax(h, m * (350 + 2300 * erodedFbm(x / 9500 + 1.1, z / 9500 - 2.3, 5, 101)), 60);
  }

  for (let i = 0; i < PADS.length; i++) {
    const p = PADS[i];
    const d = Math.hypot(x - p.x, z - p.z);
    if (d < p.radius + p.skirt) {
      const f = 1 - smoothstep(p.radius, p.radius + p.skirt, d);
      h = h * (1 - f) + p.y * f;
      works = Math.max(works, f);
    }
  }

  if (out) {
    const exposed = smoothstep(4, 40, rock + dig - low);
    out.rock = Math.max(exposed, craterRock) * (1 - bedSand);
    out.sand = Math.max(clamp01(duneAmount * 4) * (1 - exposed), bedSand);
    out.playa = playaMask * (1 - exposed);
    out.works = works;
    if (z < -11000 && z > -24400 && h > 40) {
      const alpine = smoothstep(40,185,h) * smoothstep(11000,12900,-z) * (1-smoothstep(22300,24400,-z))
        * (1-smoothstep(2100,4200,Math.abs(x-trenchX(z))));
      out.rock += alpine * (1 - out.rock);
      out.sand *= 1 - alpine;
    }
  }
  return h;
}

function nearLandmark(x: number, z: number, margin: number): boolean {
  const { playa, crater, pit } = LANDMARKS;
  return (
    Math.hypot(x - playa.x, z - playa.z) < playa.radius + margin ||
    Math.hypot(x - crater.x, z - crater.z) < crater.radius * 2 + margin ||
    Math.hypot(x - pit.x, z - pit.z) < pit.radius + margin
  );
}

// ---------------------------------------------------------------------------------------------
// Height grid

const TILE = 64;
const INNER_TILES = GRID_SIZE / TILE;
const OUTER_TILES = OUTER_SIZE / TILE;
const MAX_CACHED_TILES = 1536; // about 25 MB; the server only touches tiles near aircraft

let innerFull: Float32Array | null = null;
let outerFull: Float32Array | null = null;
let tiles = new Map<number, Float32Array>();

function resetHeightCache(): void {
  tiles = new Map();
  innerFull = null;
  outerFull = null;
}

/** Height of inner grid sample (ix, iz); the sample sits at ((ix - 2048) * 16, (iz - 2048) * 16). */
export function gridHeight(ix: number, iz: number): number {
  return Math.fround(sampleTerrain((ix - GRID_SIZE / 2) * GRID_SPACING, (iz - GRID_SIZE / 2) * GRID_SPACING));
}
/** Height of outer grid sample (ix, iz); the sample sits at ((ix - 512) * 128, (iz - 512) * 128). */
export function outerGridHeight(ix: number, iz: number): number {
  return Math.fround(sampleTerrain((ix - OUTER_SIZE / 2) * OUTER_SPACING, (iz - OUTER_SIZE / 2) * OUTER_SPACING));
}

/** A tile fills in sample by sample (NaN = not sampled yet): filling all 4096 at once stalls a server tick for several ms. */
function tile(key: number): Float32Array {
  let t = tiles.get(key);
  if (t) return t;
  t = new Float32Array(TILE * TILE).fill(NaN);
  if (tiles.size >= MAX_CACHED_TILES) tiles.delete(tiles.keys().next().value as number);
  tiles.set(key, t);
  return t;
}

function innerTexel(ix: number, iz: number): number {
  ix = ix < 0 ? 0 : ix > GRID_SIZE - 1 ? GRID_SIZE - 1 : ix;
  iz = iz < 0 ? 0 : iz > GRID_SIZE - 1 ? GRID_SIZE - 1 : iz;
  if (innerFull) return innerFull[iz * GRID_SIZE + ix];
  const t = tile((iz >> 6) * INNER_TILES + (ix >> 6));
  const i = (iz & 63) * TILE + (ix & 63);
  const h = t[i];
  return h === h ? h : (t[i] = gridHeight(ix, iz));
}
function outerTexel(ix: number, iz: number): number {
  ix = ix < 0 ? 0 : ix > OUTER_SIZE - 1 ? OUTER_SIZE - 1 : ix;
  iz = iz < 0 ? 0 : iz > OUTER_SIZE - 1 ? OUTER_SIZE - 1 : iz;
  if (outerFull) return outerFull[iz * OUTER_SIZE + ix];
  const t = tile(1e6 + (iz >> 6) * OUTER_TILES + (ix >> 6));
  const i = (iz & 63) * TILE + (ix & 63);
  const h = t[i];
  return h === h ? h : (t[i] = outerGridHeight(ix, iz));
}

function bspline(texel: (ix: number, iz: number) => number, gx: number, gz: number): number {
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const tx = gx - ix;
  const tz = gz - iz;
  const tx2 = tx * tx;
  const tx3 = tx2 * tx;
  const tz2 = tz * tz;
  const tz3 = tz2 * tz;
  const wx0 = (1 - 3 * tx + 3 * tx2 - tx3) / 6;
  const wx1 = (4 - 6 * tx2 + 3 * tx3) / 6;
  const wx2 = (1 + 3 * tx + 3 * tx2 - 3 * tx3) / 6;
  const wx3 = tx3 / 6;
  const wz0 = (1 - 3 * tz + 3 * tz2 - tz3) / 6;
  const wz1 = (4 - 6 * tz2 + 3 * tz3) / 6;
  const wz2 = (1 + 3 * tz + 3 * tz2 - 3 * tz3) / 6;
  const wz3 = tz3 / 6;
  const row = (j: number) =>
    wx0 * texel(ix - 1, j) + wx1 * texel(ix, j) + wx2 * texel(ix + 1, j) + wx3 * texel(ix + 2, j);
  return wz0 * row(iz - 1) + wz1 * row(iz) + wz2 * row(iz + 1) + wz3 * row(iz + 2);
}

/**
 * `bspline(innerTexel, gx, gz)` for the usual case of all 16 samples lying in one cache tile (or in the
 * full grid): the same sums in the same order, so the same value to the bit, without a tile lookup and
 * a clamp per sample. This is the hottest path on the server (every bullet, probe and aircraft, every tick).
 */
function innerSpline(gx: number, gz: number): number {
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const x0 = ix - 1, z0 = iz - 1;
  if (x0 < 0 || z0 < 0 || ix + 2 > GRID_SIZE - 1 || iz + 2 > GRID_SIZE - 1) return bspline(innerTexel, gx, gz);
  let t: Float32Array;
  let at: number, stride: number;
  if (innerFull) {
    t = innerFull;
    at = z0 * GRID_SIZE + x0;
    stride = GRID_SIZE;
  } else {
    if (x0 >> 6 !== (ix + 2) >> 6 || z0 >> 6 !== (iz + 2) >> 6) return bspline(innerTexel, gx, gz);
    t = tile((z0 >> 6) * INNER_TILES + (x0 >> 6));
    at = (z0 & 63) * TILE + (x0 & 63);
    stride = TILE;
    for (let j = 0; j < 4; j++) {
      for (let i = 0; i < 4; i++) {
        const k = at + j * stride + i;
        if (t[k] !== t[k]) t[k] = gridHeight(x0 + i, z0 + j);
      }
    }
  }
  const tx = gx - ix;
  const tz = gz - iz;
  const tx2 = tx * tx;
  const tx3 = tx2 * tx;
  const tz2 = tz * tz;
  const tz3 = tz2 * tz;
  const wx0 = (1 - 3 * tx + 3 * tx2 - tx3) / 6;
  const wx1 = (4 - 6 * tx2 + 3 * tx3) / 6;
  const wx2 = (1 + 3 * tx + 3 * tx2 - 3 * tx3) / 6;
  const wx3 = tx3 / 6;
  const wz0 = (1 - 3 * tz + 3 * tz2 - tz3) / 6;
  const wz1 = (4 - 6 * tz2 + 3 * tz3) / 6;
  const wz2 = (1 + 3 * tz + 3 * tz2 - 3 * tz3) / 6;
  const wz3 = tz3 / 6;
  const a = at + stride, b = a + stride, c = b + stride;
  return (
    wz0 * (wx0 * t[at]! + wx1 * t[at + 1]! + wx2 * t[at + 2]! + wx3 * t[at + 3]!) +
    wz1 * (wx0 * t[a]! + wx1 * t[a + 1]! + wx2 * t[a + 2]! + wx3 * t[a + 3]!) +
    wz2 * (wx0 * t[b]! + wx1 * t[b + 1]! + wx2 * t[b + 2]! + wx3 * t[b + 3]!) +
    wz3 * (wx0 * t[c]! + wx1 * t[c + 1]! + wx2 * t[c + 2]! + wx3 * t[c + 3]!)
  );
}

/** Terrain height in metres at world position (x, z). This is the surface the client renders. */
export function heightAt(x: number, z: number): number {
  const edge = Math.max(Math.abs(x), Math.abs(z));
  const w = edge <= BLEND_START ? 0 : smoothstep(BLEND_START, BLEND_END, edge);
  let h = 0;
  if (w < 1) h = (1 - w) * innerSpline(x / GRID_SPACING + GRID_SIZE / 2, z / GRID_SPACING + GRID_SIZE / 2);
  if (w > 0) h += w * bspline(outerTexel, x / OUTER_SPACING + OUTER_SIZE / 2, z / OUTER_SPACING + OUTER_SIZE / 2);
  return h;
}

/**
 * Give heightAt() fully generated grids (row-major Float32Array of gridHeight()/outerGridHeight()
 * values). The client does this after building them in workers; the server generates tiles lazily.
 */
export function installHeightGrids(inner: Float32Array, outer: Float32Array): void {
  if (inner.length !== GRID_SIZE * GRID_SIZE || outer.length !== OUTER_SIZE * OUTER_SIZE) throw new Error('bad terrain grid size');
  innerFull = inner;
  outerFull = outer;
  tiles = new Map();
}
