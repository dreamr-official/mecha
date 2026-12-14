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
  /** Living sandstone: natural bridges. */
  Sandstone = 8,
  /** Dressed stone lining a hall: never sunlit, lit by its own inlaid strips. */
  Lining = 9,
}

export type StructFamily = 'spine' | 'comb' | 'anvil' | 'well' | 'monolith' | 'refinery' | 'gate' | 'gallery' | 'bridge' | 'hall' | 'remnant' | 'viaduct';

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
  // Two battered pylons of unequal height on a spreading plinth, tied by one lintel; the slot between
  // them is the way through. A capstone has slipped on the taller pylon and a block lies fallen beside it.
  const d = height * 0.26;
  const pw = height * 0.22;
  const gap = Math.max(110, height * 0.15);
  const foot = height * 0.07;
  const off = (gap + pw) / 2;
  part('monolith', StructMaterial.Basalt, x, z, yaw, 0, g - ROOT, 0, (gap + 2 * pw) * 1.25, foot + ROOT, d * 1.5, 0.86);
  part('monolith', StructMaterial.Basalt, x, z, yaw, -off, g + foot, 0, pw, height - foot, d, 0.6);
  part('monolith', StructMaterial.Basalt, x, z, yaw, off, g + foot, 0, pw, height * 0.74 - foot, d * 0.92, 0.66);
  part('monolith', StructMaterial.Basalt, x, z, yaw, 0, g + height * 0.5, 0, gap + pw * 1.5, height * 0.085, d * 0.5);
  part('monolith', StructMaterial.Basalt, x, z, yaw, -off - pw * 0.08, g + height, d * 0.06, pw * 0.5, height * 0.06, d * 0.5, 0.8, 0.12);
  part('monolith', StructMaterial.Basalt, x, z, yaw, off + pw * 1.1, g - height * 0.02, d * 0.9, pw * 0.5, height * 0.07, d * 0.8, 0.9, 0.5);
  // The shorter pylon broke off: ragged stumps of unequal height stand on the break.
  const top = g + height * 0.74;
  const tw = pw * 0.66;
  part('monolith', StructMaterial.Basalt, x, z, yaw, off - tw * 0.27, top, -d * 0.12, tw * 0.42, height * 0.11, d * 0.34, 0.7, 0.2);
  part('monolith', StructMaterial.Basalt, x, z, yaw, off + tw * 0.2, top, d * 0.14, tw * 0.5, height * 0.05, d * 0.3, 0.85, -0.3);
  part('monolith', StructMaterial.Basalt, x, z, yaw, off + tw * 0.05, top, -d * 0.2, tw * 0.3, height * 0.17, d * 0.16, 0.5, 0.45);
  // A splinter still stands on the tall pylon's shoulder, and the stub of a third pylon leans out of the sand.
  part('monolith', StructMaterial.Basalt, x, z, yaw, -off + pw * 0.16, g + height, -d * 0.1, pw * 0.16, height * 0.13, d * 0.2, 0.4, -0.25);
  part('monolith', StructMaterial.Basalt, x, z, yaw, -off - pw * 1.6, g - ROOT, -d * 0.7, pw * 0.8, height * 0.24 + ROOT, d * 0.7, 0.72, 0.35);
  sites.push({ family: 'monolith', name: 'MONOLITH', x, y: g + height, z, radius: height * 0.5 });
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

// --- BRIDGE: a span of rock left standing across a canyon --------------------------------------------

function bridge(x: number, z: number, yaw: number, clear: number): void {
  const y = ground(x, z) + clear;
  // Thick at the abutments, thin at the crown; the ends run into the canyon walls.
  part('bridge', StructMaterial.Sandstone, x, z, yaw, 0, y, 0, 900, 46, 84, 1, 0.07);
  for (const side of [-1, 1]) {
    part('bridge', StructMaterial.Sandstone, x, z, yaw, side * 290, y - 60, 0, 330, 84, 104, 1.15, 0.07);
    part('bridge', StructMaterial.Sandstone, x, z, yaw, side * 380, y - 150, 0, 160, 110, 120, 1.3, 0.07);
  }
  sites.push({ family: 'bridge', name: 'BRIDGE', x, y: y + 46, z, radius: 460 });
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

// --- HALL: an enclosed passage, a kilometre and a half of roofed stone ---------------------------------

export const HALL = { width: 110, height: 95 } as const;

function hall(x: number, z: number, yaw: number, length: number): void {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const W = HALL.width;
  const H = HALL.height;
  const T = 48;
  let floor = -Infinity;
  for (let l = -length / 2; l <= length / 2; l += 40) {
    for (const o of [-W / 2, 0, W / 2]) floor = Math.max(floor, ground(x + c * l + s * o, z - s * l + c * o));
  }
  floor += 6;
  const span = W + 2 * T + 6;
  // Shell: floor slab, two walls, roof.
  part('hall', StructMaterial.Ivory, x, z, yaw, 0, floor - ROOT, 0, length, ROOT - 3, span);
  for (const side of [-1, 1]) part('hall', StructMaterial.Ivory, x, z, yaw, 0, floor - ROOT, side * (W / 2 + 3 + T / 2), length, H + ROOT + 3, T);
  part('hall', StructMaterial.Ivory, x, z, yaw, 0, floor + H + 3, 0, length + 40, 50, span + 30);
  // Lining: the faces seen from inside.
  part('hall', StructMaterial.Lining, x, z, yaw, 0, floor - 3, 0, length, 3, W);
  part('hall', StructMaterial.Lining, x, z, yaw, 0, floor + H, 0, length, 3, W);
  for (const side of [-1, 1]) part('hall', StructMaterial.Lining, x, z, yaw, 0, floor, side * (W / 2 + 1.5), length, H, 3);
  // Battered buttresses down both flanks, and a pair of pylons at each mouth.
  for (let l = -length / 2 + 90; l <= length / 2 - 90; l += 165) {
    for (const side of [-1, 1]) part('hall', StructMaterial.Concrete, x, z, yaw, l, floor - ROOT, side * (span / 2 + 22), 60, H + ROOT + 30, 70, 0.6);
  }
  for (const end of [-1, 1]) {
    for (const side of [-1, 1]) {
      part('hall', StructMaterial.Ivory, x, z, yaw, end * (length / 2 + 10), floor - ROOT, side * (W / 2 + 3 + T / 2 + 20), 90, H + ROOT + (end * side > 0 ? 190 : 110), T + 60, 0.62);
    }
  }
  // The roof has settled unevenly: slabs of different heights ride on it.
  const r = rng(977);
  for (let l = -length / 2 + 120; l < length / 2 - 120; l += 210) {
    part('hall', StructMaterial.Concrete, x, z, yaw, l + 60 * r(), floor + H + 53, (r() - 0.5) * 80, 110 + 60 * r(), 18 + 50 * r(), span * (0.45 + 0.4 * r()), 0.85, (r() - 0.5) * 0.2);
  }
  // Works on the roof: a pipe pair running its length on saddles, vent stacks and plant sheds.
  for (const side of [-1, 1]) {
    part('hall', StructMaterial.Rust, x, z, yaw, 0, floor + H + 62, side * (span / 2 - 14), length - 80, 12, 12);
    for (let l = -length / 2 + 60; l <= length / 2 - 60; l += 120) part('hall', StructMaterial.Steel, x, z, yaw, l, floor + H + 53, side * (span / 2 - 14), 10, 9, 18);
  }
  for (let l = -length / 2 + 200; l < length / 2 - 150; l += 330) {
    const sl = l + 80 * r();
    const so = (r() - 0.5) * 60;
    const sh = 60 + 55 * r();
    cyl('hall', StructMaterial.Soot, x + c * sl + s * so, floor + H + 53 + sh, z - s * sl + c * so, 11 + 6 * r(), sh);
    part('hall', StructMaterial.Ivory, x, z, yaw, l + 150, floor + H + 53, (r() - 0.5) * 50, 90, 40, 70);
  }
  sites.push({ family: 'hall', name: 'HALL', x, y: floor + H / 2, z, radius: length / 2 + 120 });
}

// --- Remnants: abandoned pipe crossings and broken pylons on the canyon floors -------------------------

function remnant(x: number, z: number, yaw: number, lift: number, seed: number): void {
  const r = rng(seed);
  const g = ground(x, z);
  // A pipe still spanning the slot on two trestles, a second one fallen with one end on the floor.
  part('remnant', StructMaterial.Rust, x, z, yaw, 0, g + lift, 0, 420, 12, 12);
  for (const side of [-1, 1]) part('remnant', StructMaterial.Steel, x, z, yaw, side * (52 + 10 * r()), g - 40, 0, 12, lift + 40, 16, 0.7);
  part('remnant', StructMaterial.Rust, x, z, yaw, 30 * (r() - 0.5), g - 4, 150 + 60 * r(), 150, 11, 11, 1, 0.5 + 0.5 * r());
  // Broken pylon stubs.
  for (let i = 0; i < 2; i++) {
    part('remnant', StructMaterial.Steel, x, z, yaw, (r() - 0.5) * 90, g - 30, -(140 + 160 * r()) * (i ? 1 : -1.8), 16, 70 + 90 * r(), 16, 0.45, r());
  }
  sites.push({ family: 'remnant', name: 'WRECKAGE', x, y: g + lift, z, radius: 260 });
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

  // Outskirts: pipelines on trestles run out across the playa beside service roads and pylon lines,
  // each to a tank farm, so the works sit in the land instead of ending at a fence.
  const edge = (N + 1) * BLOCK + 300;
  [[0.35, 2900], [1.5, 2400], [3.55, 3100], [4.9, 2700], [5.75, 2200]].forEach(([a, reach], n) => {
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const yaw = -a;
    const len = reach - edge;
    const mx = cx + dx * (edge + reach) / 2;
    const mz = cz + dz * (edge + reach) / 2;
    // Twin 14 m pipes on trestles, a road beside them.
    for (const side of [-13, 13]) part('refinery', StructMaterial.Rust, mx, mz, yaw, 0, g + 18, side, len, 14, 14);
    part('refinery', StructMaterial.Soot, mx, mz, yaw, 0, g - 3, 70, len, 4, 40);
    for (let l = -len / 2; l <= len / 2; l += 90) part('refinery', StructMaterial.Steel, mx, mz, yaw, l, g - 3, 0, 8, 22, 44);
    // An expansion loop every 600 m lifts the line over the road.
    for (let l = -len / 2 + 300; l < len / 2 - 100; l += 600) {
      part('refinery', StructMaterial.Steel, mx, mz, yaw, l, g - 3, 0, 30, 75, 44);
      part('refinery', StructMaterial.Rust, mx, mz, yaw, l, g + 70, 45, 16, 14, 130);
    }
    // Pylons carry the power out.
    for (let l = -len / 2 + 150; l <= len / 2; l += 330) {
      part('refinery', StructMaterial.Steel, mx, mz, yaw, l, g - 3, -90, 14, 135, 14, 0.4);
      part('refinery', StructMaterial.Steel, mx, mz, yaw, l, g + 108, -90, 6, 5, 72);
      part('refinery', StructMaterial.Steel, mx, mz, yaw, l, g + 84, -90, 6, 5, 52);
    }
    // Tank farm at the end of the line.
    const fx = cx + dx * (reach + 260);
    const fz = cz + dz * (reach + 260);
    part('refinery', StructMaterial.Concrete, fx, fz, yaw, 0, g - 3, 0, 560, 6, 560);
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const roll = r();
        if (roll < 0.2) continue;
        const rad = 45 + 15 * Math.floor(r() * 3);
        const h = 45 + 15 * Math.floor(r() * 4);
        const c = Math.cos(yaw);
        const s = Math.sin(yaw);
        const lx = i * 180;
        const lz = j * 180;
        if (roll > 0.85) part('refinery', StructMaterial.Ivory, fx, fz, yaw, lx, g, lz, 120, 60 + h, 90);
        else cyl('refinery', roll < 0.55 ? StructMaterial.Rust : StructMaterial.Ivory, fx + c * lx + s * lz, g + h / 2, fz - s * lx + c * lz, rad, h / 2 + 1.5);
      }
    }
    if (n % 2 === 0) {
      part('refinery', StructMaterial.Concrete, fx, fz, yaw, 330, g - 3, 0, 60, 30, 60);
      cyl('refinery', StructMaterial.Soot, fx + Math.cos(yaw) * 330, g + 27 + 105, fz - Math.sin(yaw) * 330, 9, 105, 0.6);
    }
    sites.push({ family: 'refinery', name: 'TANK FARM', x: fx, y: g, z: fz, radius: 420 });
  });
}

// --- Layout --------------------------------------------------------------------------------------------

export const VIADUCT = { x: 575, z: -14740, y: 144 };

function viaduct() {
  const { x, y, z } = VIADUCT;
  box('viaduct', StructMaterial.Rust, x, y, z, 920, 6, 12);
  for (const offset of [-405, -178, 178, 405, 632]) {
    box('viaduct', StructMaterial.Concrete, x + offset, 60, z, 14, 71, 17, 0, .56);
    box('viaduct', StructMaterial.Steel, x + offset, 133, z, 31, 5, 13, 0, 1.55);
  }
  sites.push({ family: 'viaduct', name: 'RED SPAN', x, y, z, radius: 925 });
}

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
    monolith(crater.x + Math.cos(a) * (crater.radius + 900), crater.z + Math.sin(a) * (crater.radius + 900), -a + Math.PI / 2, 640 + 130 * ((i * 7) % 3) / 2);
  }
  monolith(-8200, 1500, 0.4, 900);
  monolith(-6500, -9500, 1.2, 760);
  monolith(7000, -6000, 2.2, 680);
  for (const z of [-7000, -12500, -19000]) gate(trenchX(z), z, trenchYaw(z), 170, 200);
  viaduct();
  // Natural bridges left across the canyons, high above the floor.
  for (const z of [-9800, -16200, -22500]) bridge(trenchX(z), z, trenchYaw(z), 330);
  for (const x of [-2500, 14500]) bridge(x, cutZ(x), cutYaw(x) + Math.PI / 2, 300);
  for (const x of [-7000, 9000]) gallery(x, cutZ(x), cutYaw(x), 960);
  for (const [z, lift, seed] of [[-5200, 70, 311], [-11000, 95, 312], [-17600, 70, 314]]) {
    remnant(trenchX(z), z, trenchYaw(z), lift, seed);
  }
  [2500, 11500].forEach((x, i) => remnant(x, cutZ(x), cutYaw(x) + Math.PI / 2, 60 + 30 * i, 331 + i));
  // The hall points at the refinery from the south-west edge of the playa.
  const hx = playa.x - 3270;
  const hz = playa.z + 1980;
  hall(hx, hz, 0.54, 1500);
  // The hall is the plant's old intake: a service road leaves its mouth for the works, a pipeline beside it.
  const ux = Math.cos(0.54);
  const uz = -Math.sin(0.54);
  const from = 750 + 60;
  const to = Math.hypot(hx - playa.x, hz - playa.z) - 1500;
  const mx = hx + ux * (from + to) / 2;
  const mz = hz + uz * (from + to) / 2;
  const g = ground(mx, mz);
  part('refinery', StructMaterial.Soot, mx, mz, 0.54, 0, g - 3, 0, to - from, 4, 40);
  // The pipes come off the hall's flank at mid-length, clear of the line a pilot flies out on.
  const pl = to + 300;
  const px = hx + ux * pl / 2;
  const pz = hz + uz * pl / 2;
  for (const side of [-13, 13]) part('refinery', StructMaterial.Rust, px, pz, 0.54, 0, g + 18, 150 + side, pl, 14, 14);
  // They lie on a continuous concrete bed here, not trestles: this line was laid first.
  part('refinery', StructMaterial.Concrete, px, pz, 0.54, 0, g - 3, 150, pl, 22, 48);
}
build();

/** Every collision primitive in the world. */
export const STRUCTURES: readonly StructPrim[] = prims;
/** Named sites, one per structure. */
export const STRUCTURE_SITES: readonly StructSite[] = sites;

// --- Collision ---------------------------------------------------------------------------------------------

const CELL = 512;
/** Largest `radius` that `structureAt` answers exactly (m). */
const QUERY_PAD = 128;
const cells = new Map<number, number[]>();
const cellKey = (cx: number, cz: number) => (cx + 512) * 1024 + (cz + 512);
prims.forEach((p, i) => {
  // A taper above 1 makes the top wider than the base.
  // Padded so a query with a radius up to QUERY_PAD finds members whose body lies in a neighbouring cell.
  const r = Math.hypot(p.hx, p.hz) * Math.max(1, p.taper) + QUERY_PAD;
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
