// Megastructures and ruins of DUST, as collision primitives. The client builds its meshes from
// this same list, so what is drawn is what is hit. Everything is laid out on a 30 m module and
// every opening meant to be flown through is at least 60 m wide and high.
import { LANDMARKS, cutZ, heightAt, sampleTerrain, trenchX } from './terrain';

export const MODULE = 30;

export const enum StructMaterial {
  /** Ivory-painted megastructure skin. */
  Ivory = 0,
  /** Aged concrete: piers, decks, foundations. */
  Concrete = 1,
  /** Bare dark steel: trusses, pipe racks, gantries. */
  Steel = 2,
  /** Rust and oxide-red tanks. */
  Rust = 3,
  /** Polished basalt of the ancient structures. */
  Basalt = 4,
  /** Soot-black stacks. */
  Soot = 5,
}

export type StructFamily = 'spine' | 'comb' | 'anvil' | 'well' | 'monolith' | 'refinery' | 'gate' | 'gallery';

/**
 * A box or an upright cylinder. Boxes may taper: the top face is the base scaled by `taper`
 * in x and z, which gives fins, buttressed piers and leaning monoliths their profile.
 */
export interface StructPrim {
  kind: 'box' | 'cyl';
  /** Centre. */
  x: number;
  y: number;
  z: number;
  /** Half extents; a cylinder has radius hx (= hz) and half height hy. */
  hx: number;
  hy: number;
  hz: number;
  /** Rotation about +Y, radians (three.js convention). */
  yaw: number;
  /** Top scale relative to the base, 1 for a straight prism. */
  taper: number;
  material: StructMaterial;
  family: StructFamily;
}

export interface StructSite {
  family: StructFamily;
  name: string;
  x: number;
  y: number;
  z: number;
  /** Radius that encloses the site, for maps, AI avoidance and culling. */
  radius: number;
}

const prims: StructPrim[] = [];
const sites: StructSite[] = [];

function box(family: StructFamily, material: StructMaterial, x: number, y: number, z: number, hx: number, hy: number, hz: number, yaw = 0, taper = 1): void {
  prims.push({ kind: 'box', x, y, z, hx, hy, hz, yaw, taper, material, family });
}
function cyl(family: StructFamily, material: StructMaterial, x: number, y: number, z: number, radius: number, hy: number, taper = 1): void {
  prims.push({ kind: 'cyl', x, y, z, hx: radius, hy, hz: radius, yaw: 0, taper, material, family });
}
/** Box given by its base centre and full size, in a frame at (ox, oz) rotated by yaw. */
function part(
  family: StructFamily, material: StructMaterial, ox: number, oz: number, yaw: number,
  lx: number, baseY: number, lz: number, sx: number, sy: number, sz: number, taper = 1, localYaw = 0,
): void {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  box(family, material, ox + c * lx + s * lz, baseY + sy / 2, oz - s * lx + c * lz, sx / 2, sy / 2, sz / 2, yaw + localYaw, taper);
}

/** Ground height before any structure exists; used only to seat structures. */
const ground = (x: number, z: number) => sampleTerrain(x, z);
/** How far foundations run below the surface so nothing floats on a slope. */
const ROOT = 90;

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- SPINE: a viaduct that crosses the open desert and bores straight through the mesas ---------

function spine(x0: number, z0: number, x1: number, z1: number, deckY: number): void {
  const BAY = 240; // 8 modules; 180 m clear between piers
  const len = Math.hypot(x1 - x0, z1 - z0);
  const n = Math.round(len / BAY);
  const ux = (x1 - x0) / len;
  const uz = (z1 - z0) / len;
  const yaw = Math.atan2(-uz, ux); // local +x runs along the viaduct
  for (let i = 0; i <= n; i++) {
    const x = x0 + ux * i * BAY;
    const z = z0 + uz * i * BAY;
    const g = ground(x, z);
    // Where the land rises to the deck the viaduct disappears into the rock.
    if (g > deckY - 70) continue;
    const h = deckY - g + ROOT;
    part('spine', StructMaterial.Concrete, x, z, yaw, 0, g - ROOT, 0, 60, h, 90, 0.5);
    part('spine', StructMaterial.Concrete, x, z, yaw, 0, deckY - 30, 0, 90, 30, 150);
  }
  // Deck: a box girder with a service rail on top, in spans so collision stays local.
  const SPAN = BAY * 4;
  for (let d = 0; d < len; d += SPAN) {
    const l = Math.min(SPAN, len - d);
    const m = d + l / 2;
    part('spine', StructMaterial.Ivory, x0 + ux * m, z0 + uz * m, yaw, 0, deckY, 0, l, 30, 120);
    part('spine', StructMaterial.Steel, x0 + ux * m, z0 + uz * m, yaw, 0, deckY + 30, 0, l, 12, 30);
  }
  sites.push({ family: 'spine', name: 'SPINE', x: (x0 + x1) / 2, y: deckY, z: (z0 + z1) / 2, radius: len / 2 });
}

// --- COMB: a rank of radiator fins ---------------------------------------------------------------

function comb(x: number, z: number, yaw: number, fins: number): void {
  const PITCH = 120; // 30 m fin, 90 m gap
  const g = ground(x, z);
  const width = (fins - 1) * PITCH;
  part('comb', StructMaterial.Concrete, x, z, yaw, 0, g - ROOT, 0, width + 180, ROOT + 30, 420);
  for (let i = 0; i < fins; i++) {
    const lx = -width / 2 + i * PITCH;
    const h = 600 - 60 * Math.abs(i - (fins - 1) / 2) / ((fins - 1) / 2);
    part('comb', StructMaterial.Ivory, x, z, yaw, lx, g + 30, 0, 30, h, 330, 0.62);
  }
  // Header pipe along the back, high enough to fly beneath.
  part('comb', StructMaterial.Steel, x, z, yaw, 0, g + 210, 190, width + 60, 30, 30);
  sites.push({ family: 'comb', name: 'COMB', x, y: g, z, radius: width / 2 + 300 });
}

// --- ANVIL: a slab held far above the desert on one stem ------------------------------------------

function anvil(x: number, z: number, yaw: number, height: number): void {
  const g = ground(x, z);
  const top = g + height;
  const stem = height - 60;
  part('anvil', StructMaterial.Concrete, x, z, yaw, 0, g - ROOT, 0, 120, stem + ROOT, 90, 0.75);
  part('anvil', StructMaterial.Concrete, x, z, yaw, 0, top - 150, 0, 300, 90, 180, 1.6);
  part('anvil', StructMaterial.Ivory, x, z, yaw, 120, top - 60, 0, 1500, 60, 480);
  part('anvil', StructMaterial.Steel, x, z, yaw, 120, top, 0, 1380, 15, 120);
  part('anvil', StructMaterial.Concrete, x, z, yaw, 0, g, 0, 360, 30, 300);
  sites.push({ family: 'anvil', name: 'ANVIL', x, y: top, z, radius: 900 });
}

// --- WELL: a ring wall around a shaft head ---------------------------------------------------------

function well(x: number, z: number): void {
  const g = ground(x, z);
  const SEG = 20;
  const R = 600;
  for (let i = 0; i < SEG; i++) {
    // Leave four gates in the ring, 90 degrees apart.
    if (i % 5 === 0) continue;
    const a = ((i + 0.5) / SEG) * Math.PI * 2;
    const len = 2 * R * Math.tan(Math.PI / SEG) + 4;
    box('well', StructMaterial.Ivory, x + Math.cos(a) * R, g + 30, z + Math.sin(a) * R, 30, 60 + ROOT / 2, len / 2, -a, 0.8);
  }
  // Shaft collar: an open tube, 270 m across inside, standing on eight legs.
  const INNER = 16;
  const r = 165;
  for (let i = 0; i < INNER; i++) {
    const a = ((i + 0.5) / INNER) * Math.PI * 2;
    const len = 2 * r * Math.tan(Math.PI / INNER) + 2;
    box('well', StructMaterial.Concrete, x + Math.cos(a) * r, g + 225, z + Math.sin(a) * r, 30, 75, len / 2, -a);
    if (i % 2 === 0) box('well', StructMaterial.Concrete, x + Math.cos(a) * r, g + 45, z + Math.sin(a) * r, 21, 105 + ROOT / 2, 21, -a, 0.7);
  }
  // Four gantries from the collar out to the ring, 150 m above the floor.
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const m = (R + r) / 2;
    box('well', StructMaterial.Steel, x + Math.cos(a) * m, g + 195, z + Math.sin(a) * m, (R - r) / 2, 15, 15, -a);
  }
  sites.push({ family: 'well', name: 'WELL', x, y: g, z, radius: 700 });
}

// --- MONOLITH: basalt slabs older than everything else ---------------------------------------------

function monolith(x: number, z: number, yaw: number, height: number): void {
  const g = ground(x, z);
  // A split stele: two pylons on a stepped plinth, tied by a lintel, with a slot to fly through.
  const w = height * 0.42;
  const d = height * 0.2;
  const gap = Math.max(75, height * 0.12);
  const pw = (w - gap) / 2;
  const foot = height * 0.16;
  const lintel = height * 0.8;
  part('monolith', StructMaterial.Basalt, x, z, yaw, 0, g - ROOT, 0, w * 1.12, foot * 0.5 + ROOT, d * 1.4);
  part('monolith', StructMaterial.Basalt, x, z, yaw, 0, g + foot * 0.5, 0, w, foot * 0.5, d * 1.15);
  for (const side of [-1, 1]) {
    part('monolith', StructMaterial.Basalt, x, z, yaw, side * (gap + pw) / 2, g + foot, 0, pw, lintel - foot, d);
    // Horns of unequal height break the top.
    part('monolith', StructMaterial.Basalt, x, z, yaw, side * (w - pw * 0.6) / 2, g + height * 0.9, 0, pw * 0.6, height * (side < 0 ? 0.1 : 0.06), d * 0.8, 0.7);
  }
  part('monolith', StructMaterial.Basalt, x, z, yaw, 0, g + lintel, 0, w, height * 0.1, d);
  sites.push({ family: 'monolith', name: 'MONOLITH', x, y: g + height, z, radius: height * 0.4 });
}

// --- GATE: ancient trilithon spanning a canyon -------------------------------------------------------

function gate(x: number, z: number, yaw: number, clearWidth: number, clearHeight: number): void {
  const g = Math.min(ground(x, z), ground(x + Math.cos(yaw) * clearWidth / 2, z - Math.sin(yaw) * clearWidth / 2));
  const leg = 90;
  for (const side of [-1, 1]) {
    part('gate', StructMaterial.Basalt, x, z, yaw, side * (clearWidth + leg) / 2, g - ROOT, 0, leg, clearHeight + ROOT, 120, 0.82);
  }
  part('gate', StructMaterial.Basalt, x, z, yaw, 0, g + clearHeight, 0, clearWidth + leg * 2 + 120, 75, 150);
  sites.push({ family: 'gate', name: 'GATE', x, y: g + clearHeight, z, radius: clearWidth / 2 + leg + 60 });
}

// --- GALLERY: a roofed colonnade laid along a canyon floor, flown through end to end -----------------

function gallery(x: number, z: number, yaw: number, length: number): void {
  const BAY = 120;
  const n = Math.round(length / BAY);
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  let floor = -Infinity;
  for (let i = 0; i <= n; i++) {
    const l = -length / 2 + i * BAY;
    floor = Math.max(floor, ground(x + c * l, z - s * l));
  }
  const clear = 120; // inside height
  const half = 105; // centreline to pier centre: 150 m clear inside
  for (let i = 0; i <= n; i++) {
    const l = -length / 2 + i * BAY;
    for (const side of [-1, 1]) part('gallery', StructMaterial.Concrete, x, z, yaw, l, floor - ROOT, side * half, 45, clear + ROOT, 60, 0.85);
  }
  part('gallery', StructMaterial.Ivory, x, z, yaw, 0, floor + clear, 0, length + 90, 45, 300);
  part('gallery', StructMaterial.Steel, x, z, yaw, 0, floor + clear + 45, 0, length, 18, 60);
  sites.push({ family: 'gallery', name: 'GALLERY', x, y: floor, z, radius: length / 2 + 100 });
}

// --- Refinery: the abandoned works on the dry lake ---------------------------------------------------

function refinery(cx: number, cz: number): void {
  const g = ground(cx, cz);
  const r = rng(0xd057);
  const BLOCK = 240; // 8 modules: a 150 m lot and a 90 m street
  const N = 5;
  for (let j = -N; j <= N; j++) {
    for (let i = -N; i <= N; i++) {
      const d = Math.hypot(i, j);
      if (d > N + 0.3) continue;
      const roll = r();
      const x = cx + i * BLOCK;
      const z = cz + j * BLOCK;
      // The middle avenue stays open as a low-level run.
      if (i === 0 || roll < 0.16) continue;
      const kind = r();
      if (d < 3.7 && r() < 0.6) {
        // Main works: the heart of the plant is a cluster of tall process halls with set-back upper storeys.
        const h = 240 + 30 * Math.floor(r() * 9);
        const upper = 60 + 30 * Math.floor(r() * 4);
        part('refinery', r() < 0.6 ? StructMaterial.Ivory : StructMaterial.Concrete, x, z, 0, 0, g - 3, 0, 150, h, 150);
        part('refinery', StructMaterial.Concrete, x, z, 0, -30, g + h - 3, 15, 90, upper, 90);
        part('refinery', StructMaterial.Steel, x, z, 0, 45, g + h - 3, -45, 45, 30, 45);
        cyl('refinery', StructMaterial.Soot, x + 48, g + h - 3 + 75, z + 48, 7.5, 75, 0.7);
        cyl('refinery', StructMaterial.Soot, x + 24, g + h - 3 + 45, z + 54, 6, 45, 0.7);
      } else if (kind < 0.26) {
        // Tank farm: 2 x 2 tanks.
        const big = r() < 0.5;
        for (const [ox, oz] of [[-40, -40], [40, -40], [-40, 40], [40, 40]]) {
          const h = big ? 60 : 36 + 24 * r();
          cyl('refinery', r() < 0.6 ? StructMaterial.Rust : StructMaterial.Ivory, x + ox, g + h / 2 - 3, z + oz, 33, h / 2 + 3);
        }
        // A manifold tower between the four, with walkways out to the tank roofs.
        const top = big ? 60 : 36;
        part('refinery', StructMaterial.Steel, x, z, 0, 0, g - 3, 0, 12, top + 18, 12);
        part('refinery', StructMaterial.Steel, x, z, Math.PI / 4, 0, g + top - 3, 0, 96, 3, 6);
        part('refinery', StructMaterial.Steel, x, z, -Math.PI / 4, 0, g + top - 3, 0, 96, 3, 6);
      } else if (kind < 0.44) {
        // Cracking unit: process block with columns.
        const h = 90 + 30 * Math.floor(r() * 4);
        part('refinery', StructMaterial.Ivory, x, z, 0, -30, g - 3, 0, 60, h, 120);
        cyl('refinery', StructMaterial.Steel, x + 45, g + (h + 60) / 2, z - 40, 13, (h + 60) / 2);
        cyl('refinery', StructMaterial.Steel, x + 45, g + h * 0.4, z + 10, 10, h * 0.4);
        cyl('refinery', StructMaterial.Rust, x + 45, g + h * 0.3, z + 48, 16, h * 0.3);
        // A set-back upper works, and decks from the block out to its columns.
        part('refinery', StructMaterial.Concrete, x, z, 0, -36, g + h - 3, -15, 36, 45, 60);
        cyl('refinery', StructMaterial.Soot, x - 36, g + h - 3 + 30, z + 36, 5, 30, 0.7);
        for (let f = 1; f * 60 < h; f++) part('refinery', StructMaterial.Steel, x, z, 0, 21, g + f * 60 - 3, -15, 48, 3, 78);
      } else if (kind < 0.56) {
        // Stack on a plinth.
        const h = 240 + 30 * Math.floor(r() * 6);
        part('refinery', StructMaterial.Concrete, x, z, 0, 0, g - 3, 0, 90, 33, 90);
        cyl('refinery', StructMaterial.Soot, x, g + 30 + h / 2, z, 15, h / 2, 0.6);
        // Buttresses bracing the foot of the stack.
        for (const yaw of [0, Math.PI / 2]) part('refinery', StructMaterial.Concrete, x, z, yaw, 0, g + 30, 0, 66, 60, 9, 0.5);
      } else if (kind < 0.72) {
        // Sphere farm stand-in: squat pressure vessels on a slab.
        part('refinery', StructMaterial.Concrete, x, z, 0, 0, g - 3, 0, 150, 12, 150);
        for (const [ox, oz] of [[-42, -42], [42, 42], [42, -42]]) cyl('refinery', StructMaterial.Ivory, x + ox, g + 30, z + oz, 24, 24, 0.7);
        part('refinery', StructMaterial.Steel, x, z, 0, -42, g + 9, 42, 45, 45, 45);
      } else if (kind < 0.86) {
        // Shed.
        const h = 30 + 30 * Math.floor(r() * 2);
        part('refinery', r() < 0.5 ? StructMaterial.Ivory : StructMaterial.Concrete, x, z, 0, 0, g - 3, 0, 150, h, 120);
        part('refinery', StructMaterial.Steel, x, z, 0, 0, g + h - 3, 0, 150, 9, 30);
        // Vent stacks along the ridge.
        for (const ox of [-54, -18, 18, 54]) cyl('refinery', StructMaterial.Rust, x + ox, g + h + 6 + 18, z + 39, 4.5, 18);
      } else {
        // Derelict frame: a tower of open floors.
        const floors = 4 + Math.floor(r() * 5);
        for (const [ox, oz] of [[-45, -45], [45, -45], [-45, 45], [45, 45]]) part('refinery', StructMaterial.Steel, x, z, 0, ox, g - 3, oz, 9, floors * 30, 9);
        for (let f = 1; f <= floors; f++) part('refinery', StructMaterial.Concrete, x, z, 0, 0, g + f * 30 - 6, 0, 99, 5, 99);
      }
    }
  }
  // Pipe bridges over the streets: 75 m of clear air beneath, 240 m between supports.
  for (const j of [-3, 0, 3]) {
    const z = cz + j * BLOCK + 105;
    part('refinery', StructMaterial.Steel, cx, z, 0, 0, g + 75, 0, N * 2 * BLOCK, 12, 18);
    for (let i = -N; i <= N; i++) part('refinery', StructMaterial.Steel, cx, z, 0, i * BLOCK + 105, g - 3, 0, 9, 81, 9);
  }
  // The flare tower: tallest thing on the playa.
  part('refinery', StructMaterial.Concrete, cx, cz, 0, 0, g - 3, -N * BLOCK - 240, 120, 45, 120);
  cyl('refinery', StructMaterial.Steel, cx, g + 42 + 255, cz - N * BLOCK - 240, 12, 255, 0.5);
  // Three more flares around the rim, so the plant has a skyline from every side.
  for (const [ox, oz, h] of [[N * BLOCK + 240, 0, 420], [-N * BLOCK - 240, 240, 600], [240, N * BLOCK + 240, 480]] as const) {
    part('refinery', StructMaterial.Concrete, cx, cz, 0, ox, g - 3, oz, 120, 45, 120);
    cyl('refinery', StructMaterial.Steel, cx + ox, g + 42 + h / 2, cz + oz, 12, h / 2, 0.5);
  }
  sites.push({ family: 'refinery', name: 'REFINERY', x: cx, y: g, z: cz, radius: (N + 1) * BLOCK + 240 });
}

// --- Layout --------------------------------------------------------------------------------------------

function trenchYaw(z: number): number {
  // Direction of the canyon in (x, z) is (dx/dz, 1); a gate spans the perpendicular.
  const d = (trenchX(z + 30) - trenchX(z - 30)) / 60;
  const l = Math.hypot(1, d);
  return Math.atan2(d / l, 1 / l);
}
function cutYaw(x: number): number {
  // Local +x along the canyon.
  const d = (cutZ(x + 30) - cutZ(x - 30)) / 60;
  return Math.atan2(-d, 1);
}

function build(): void {
  const { playa, crater, pit } = LANDMARKS;
  refinery(playa.x, playa.z);
  comb(playa.x - 2700, playa.z - 2100, 0.35, 7);
  spine(playa.x - 1800, playa.z + 900, -9000, 6500, 270);
  anvil(-3400, 3200, 0.5, 840);
  anvil(21500, -3500, -0.8, 660);
  well(pit.x, pit.z);
  // A broken ring of monoliths around the crater, and outliers leading in from the dunes.
  for (let i = 0; i < 7; i++) {
    if (i === 2) continue;
    const a = (i / 7) * Math.PI * 2 + 0.3;
    monolith(crater.x + Math.cos(a) * (crater.radius + 900), crater.z + Math.sin(a) * (crater.radius + 900), -a + Math.PI / 2, 560 + 140 * ((i * 7) % 3) / 2);
  }
  monolith(-8200, 1500, 0.4, 700);
  monolith(-6500, -9500, 1.2, 620);
  monolith(7000, -6000, 2.2, 520);
  for (const z of [-7000, 1500, 9500]) gate(trenchX(z), z, trenchYaw(z), 210, 180);
  for (const x of [-7000, 9000]) gallery(x, cutZ(x), cutYaw(x), 960);
}
build();

/** Every collision primitive in the world. */
export const STRUCTURES: readonly StructPrim[] = prims;
/** Named sites, one per structure. */
export const STRUCTURE_SITES: readonly StructSite[] = sites;

// --- Collision ---------------------------------------------------------------------------------------------

const CELL = 512;
const cells = new Map<number, number[]>();
const cellKey = (cx: number, cz: number) => (cx + 512) * 1024 + (cz + 512);
prims.forEach((p, i) => {
  // A taper above 1 makes the top wider than the base.
  const r = Math.hypot(p.hx, p.hz) * Math.max(1, p.taper);
  for (let cz = Math.floor((p.z - r) / CELL); cz <= Math.floor((p.z + r) / CELL); cz++) {
    for (let cx = Math.floor((p.x - r) / CELL); cx <= Math.floor((p.x + r) / CELL); cx++) {
      const k = cellKey(cx, cz);
      let list = cells.get(k);
      if (!list) cells.set(k, (list = []));
      list.push(i);
    }
  }
});

function primHit(p: StructPrim, x: number, y: number, z: number, radius: number): boolean {
  const dy = y - p.y;
  if (dy > p.hy + radius || dy < -p.hy - radius) return false;
  const dx = x - p.x;
  const dz = z - p.z;
  // Cross-section at this height.
  const f = Math.min(Math.max((dy + p.hy) / (2 * p.hy), 0), 1);
  const scale = 1 + (p.taper - 1) * f;
  if (p.kind === 'cyl') {
    const r = p.hx * scale + radius;
    return dx * dx + dz * dz <= r * r;
  }
  const c = Math.cos(p.yaw);
  const s = Math.sin(p.yaw);
  const lx = c * dx - s * dz;
  const lz = s * dx + c * dz;
  return Math.abs(lx) <= p.hx * scale + radius && Math.abs(lz) <= p.hz * scale + radius;
}

/** Index into STRUCTURES of a primitive within `radius` of the point, or -1. */
export function structureAt(x: number, y: number, z: number, radius = 0): number {
  const list = cells.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL)));
  if (!list) return -1;
  for (const i of list) if (primHit(prims[i], x, y, z, radius)) return i;
  return -1;
}

/** True when a body of the given radius at this point touches the ground or a structure. */
export function hitsWorld(x: number, y: number, z: number, radius = 3): boolean {
  return y < heightAt(x, z) + radius || structureAt(x, y, z, radius) >= 0;
}
