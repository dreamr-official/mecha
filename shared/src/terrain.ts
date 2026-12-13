// Deterministic height field for DUST. Shared so the server can test terrain collisions
// against exactly the surface the client renders.

export const WORLD_SIZE = 60000; // metres, playable square centred on the origin
export const CEILING = 9000;

function hash(ix: number, iz: number): number {
  let h = (ix * 374761393 + iz * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function valueNoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const a = hash(ix, iz);
  const b = hash(ix + 1, iz);
  const c = hash(ix, iz + 1);
  const d = hash(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm(x: number, z: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise(x, z) * amp;
    norm += amp;
    amp *= 0.5;
    // Rotate each octave to hide grid alignment.
    const nx = x * 1.6 + z * 1.2;
    z = z * 1.6 - x * 1.2;
    x = nx;
  }
  return sum / norm;
}

/** Terrain height in metres at world position (x, z). */
export function heightAt(x: number, z: number): number {
  // Broad dune sea.
  const dunes = Math.abs(fbm(x / 1400, z / 1400, 3) - 0.5) * 2;
  let h = (1 - dunes) * 140;
  // Mesa plateaus with terraced sandstone walls.
  const mesa = fbm(x / 5200 + 11.3, z / 5200 - 4.7, 4);
  const plateau = clampStep(mesa, 0.52, 0.6);
  const strata = fbm(x / 600, z / 600, 2) * 120;
  h += plateau * (900 + strata);
  // Winding canyon carved through everything.
  const ridge = Math.abs(fbm(x / 6500 - 3.1, z / 6500 + 8.2, 3) - 0.5);
  const canyon = 1 - clampStep(ridge, 0.012, 0.05);
  h = h * (1 - canyon) + -260 * canyon;
  return h;
}

function clampStep(v: number, a: number, b: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
