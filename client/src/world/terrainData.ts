import * as THREE from 'three';
import { GRID_SIZE, GRID_SPACING, OUTER_SIZE, OUTER_SPACING, SUN_DIR, installHeightGrids, lakeSample } from '@mach/shared';
import type { TerrainJob, TerrainJobResult } from './terrainWorker';
import TerrainWorker from './terrainWorker?worker&inline';

/** Leaf node of the LOD quadtree: 16 grid cells. */
export const LEAF_SIZE = 256;
export const LEAVES = (OUTER_SIZE * OUTER_SPACING) / LEAF_SIZE; // 512 across the whole outer grid
export const SHAFT_SIZE = 1024;

export interface TerrainData {
  inner: Float32Array;
  outer: Float32Array;
  /** R32F control points, read with texelFetch and splined in the vertex shader. */
  heightTex: THREE.DataTexture;
  outerHeightTex: THREE.DataTexture;
  /** RGBA8: normal.x, normal.z, ambient occlusion, rock mask. */
  surfTex: THREE.DataTexture;
  outerSurfTex: THREE.DataTexture;
  /** RGBA8: sand, playa, works, lake. Inner one is half resolution. */
  maskTex: THREE.DataTexture;
  outerMaskTex: THREE.DataTexture;
  /** R16F: height of the sun-shadow volume above the surface (0 where lit), inner grid. */
  shadowTex: THREE.DataTexture;
  /** R16F 1024²: absolute shadow-volume height, for light shafts and objects. */
  shaftTex: THREE.DataTexture;
  /** min/max height per quadtree node, per level; level 0 is LEAVES x LEAVES. */
  minMax: Float32Array[];
}

/** Adds shadows the height sweep cannot know about (structures): writes shadow depth in metres, given the surface heights. */
export type ShadowCaster = (shadow: Float32Array, surface: Float32Array) => void;

function runJobs(onProgress: (f: number) => void): Promise<{ inner: Float32Array; outer: Float32Array; innerMasks: Uint8Array; outerMasks: Uint8Array }> {
  const inner = new Float32Array(GRID_SIZE * GRID_SIZE);
  const outer = new Float32Array(OUTER_SIZE * OUTER_SIZE);
  const innerMasks = new Uint8Array(GRID_SIZE * GRID_SIZE * 4);
  const outerMasks = new Uint8Array(OUTER_SIZE * OUTER_SIZE * 4);
  const jobs: TerrainJob[] = [];
  for (let r = 0; r < OUTER_SIZE; r += 128) jobs.push({ outer: true, row0: r, rows: 128 });
  for (let r = 0; r < GRID_SIZE; r += 32) jobs.push({ outer: false, row0: r, rows: 32 });
  const total = jobs.length;
  let done = 0;
  const count = Math.max(2, Math.min(12, (navigator.hardwareConcurrency || 4) - 1));
  return new Promise((resolve, reject) => {
    const workers: Worker[] = [];
    const next = (w: Worker) => {
      const job = jobs.pop();
      if (job) w.postMessage(job);
    };
    for (let i = 0; i < count; i++) {
      const w = new TerrainWorker();
      workers.push(w);
      w.onerror = (e) => reject(new Error(`terrain worker failed: ${e.message}`));
      w.onmessage = (e: MessageEvent<TerrainJobResult>) => {
        const r = e.data;
        const n = r.outer ? OUTER_SIZE : GRID_SIZE;
        (r.outer ? outer : inner).set(r.heights, r.row0 * n);
        (r.outer ? outerMasks : innerMasks).set(r.masks, r.row0 * n * 4);
        onProgress(++done / total);
        if (done === total) {
          workers.forEach((x) => x.terminate());
          resolve({ inner, outer, innerMasks, outerMasks });
        } else next(w);
      };
      next(w);
    }
  });
}

/** The spline surface at the knots: control points filtered by [1 4 1]/6 in both axes. */
function splineSurface(h: Float32Array, n: number): Float32Array {
  const tmp = new Float32Array(n * n);
  const out = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    const o = j * n;
    for (let i = 0; i < n; i++) {
      const a = h[o + (i > 0 ? i - 1 : 0)];
      const c = h[o + (i < n - 1 ? i + 1 : n - 1)];
      tmp[o + i] = (a + 4 * h[o + i] + c) / 6;
    }
  }
  for (let j = 0; j < n; j++) {
    const o = j * n;
    const oa = (j > 0 ? j - 1 : 0) * n;
    const oc = (j < n - 1 ? j + 1 : n - 1) * n;
    for (let i = 0; i < n; i++) out[o + i] = (tmp[oa + i] + 4 * tmp[o + i] + tmp[oc + i]) / 6;
  }
  return out;
}

function boxBlur(src: Float32Array, n: number, r: number): Float32Array {
  const tmp = new Float32Array(n * n);
  const out = new Float32Array(n * n);
  const inv = 1 / (2 * r + 1);
  const cl = (i: number) => (i < 0 ? 0 : i > n - 1 ? n - 1 : i);
  for (let j = 0; j < n; j++) {
    const o = j * n;
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += src[o + cl(i)];
    for (let i = 0; i < n; i++) {
      tmp[o + i] = sum * inv;
      sum += src[o + cl(i + r + 1)] - src[o + cl(i - r)];
    }
  }
  const col = new Float32Array(n);
  for (let i = 0; i < n; i++) col[i] = 0;
  for (let j = -r; j <= r; j++) {
    const o = cl(j) * n;
    for (let i = 0; i < n; i++) col[i] += tmp[o + i];
  }
  for (let j = 0; j < n; j++) {
    const o = j * n;
    const oa = cl(j + r + 1) * n;
    const os = cl(j - r) * n;
    for (let i = 0; i < n; i++) {
      out[o + i] = col[i] * inv;
      col[i] += tmp[oa + i] - tmp[os + i];
    }
  }
  return out;
}

/** RGBA8 surface texture: normal xz, AO from two scales of concavity, rock mask. */
function surfaceTexture(surf: Float32Array, masks: Uint8Array, n: number, spacing: number, aoRadii: [number, number]): Uint8Array {
  const out = new Uint8Array(n * n * 4);
  const b1 = boxBlur(surf, n, aoRadii[0]);
  const b2 = boxBlur(surf, n, aoRadii[1]);
  const k1 = 1.6 / (aoRadii[0] * spacing);
  const k2 = 1.3 / (aoRadii[1] * spacing);
  const inv = 1 / (2 * spacing);
  for (let j = 0; j < n; j++) {
    const ja = (j > 0 ? j - 1 : 0) * n;
    const jc = (j < n - 1 ? j + 1 : n - 1) * n;
    const o = j * n;
    for (let i = 0; i < n; i++) {
      const ia = i > 0 ? i - 1 : 0;
      const ic = i < n - 1 ? i + 1 : n - 1;
      const dx = (surf[o + ic] - surf[o + ia]) * inv;
      const dz = (surf[jc + i] - surf[ja + i]) * inv;
      const l = 1 / Math.sqrt(1 + dx * dx + dz * dz);
      const p = (o + i) * 4;
      out[p] = (-dx * l * 0.5 + 0.5) * 255 + 0.5;
      out[p + 1] = (-dz * l * 0.5 + 0.5) * 255 + 0.5;
      const h = surf[o + i];
      const occ = Math.max(0, (b1[o + i] - h) * k1) + Math.max(0, (b2[o + i] - h) * k2);
      out[p + 2] = 255 / (1 + occ * (1 + 0.5 * occ)) + 0.5;
      out[p + 3] = masks[p];
    }
  }
  return out;
}

/**
 * Sweep the height field away from the sun: each cell's shadow height is the larger of its own
 * height and its sunward neighbour's shadow height less the sun's drop over that step.
 */
export function sunShadow(surf: Float32Array, n: number, spacing: number): Float32Array {
  const [sx, sy, sz] = SUN_DIR;
  if (Math.abs(sz) < Math.abs(sx)) throw new Error('shadow sweep assumes the sun azimuth is nearer the z axis');
  const out = new Float32Array(n * n);
  const step = sz > 0 ? -1 : 1; // march away from the sun
  const dxPerRow = (sx / Math.abs(sz)); // sunward x offset in cells, per row
  const drop = (sy / Math.hypot(sx, sz)) * spacing * Math.hypot(1, dxPerRow);
  const i0 = Math.floor(dxPerRow);
  const f = dxPerRow - i0;
  let j = sz > 0 ? n - 1 : 0;
  out.set(surf.subarray(j * n, j * n + n), j * n);
  for (let c = 1; c < n; c++) {
    const prev = j * n;
    j += step;
    const o = j * n;
    for (let i = 0; i < n; i++) {
      let a = i + i0;
      let b = a + 1;
      a = a < 0 ? 0 : a > n - 1 ? n - 1 : a;
      b = b < 0 ? 0 : b > n - 1 ? n - 1 : b;
      const s = out[prev + a] * (1 - f) + out[prev + b] * f - drop;
      const h = surf[o + i];
      out[o + i] = s > h ? s : h;
    }
  }
  return out;
}

function halfFloats(src: Float32Array): Uint16Array {
  const out = new Uint16Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = THREE.DataUtils.toHalfFloat(src[i]);
  return out;
}

function dataTex(data: Float32Array | Uint8Array | Uint16Array, n: number, format: THREE.PixelFormat, type: THREE.TextureDataType, filtered: boolean, mips = false): THREE.DataTexture {
  const t = new THREE.DataTexture(data, n, n, format, type);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.magFilter = filtered ? THREE.LinearFilter : THREE.NearestFilter;
  t.minFilter = mips ? THREE.LinearMipmapLinearFilter : t.magFilter;
  t.generateMipmaps = mips;
  if (mips) t.anisotropy = 8;
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

function buildMinMax(inner: Float32Array, outer: Float32Array): Float32Array[] {
  const levels: Float32Array[] = [];
  let n = LEAVES;
  const l0 = new Float32Array(n * n * 2);
  const innerLeaves = (GRID_SIZE * GRID_SPACING) / LEAF_SIZE;
  const off = (LEAVES - innerLeaves) / 2;
  const ic = LEAF_SIZE / GRID_SPACING;
  const oc = LEAF_SIZE / OUTER_SPACING;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      let lo = Infinity;
      let hi = -Infinity;
      // Outer control points under this leaf (one ring wider, the spline's support).
      for (let b = j * oc - 2; b <= j * oc + oc + 2; b++) {
        const bb = b < 0 ? 0 : b > OUTER_SIZE - 1 ? OUTER_SIZE - 1 : b;
        for (let a = i * oc - 2; a <= i * oc + oc + 2; a++) {
          const v = outer[bb * OUTER_SIZE + (a < 0 ? 0 : a > OUTER_SIZE - 1 ? OUTER_SIZE - 1 : a)];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      const ii = i - off;
      const jj = j - off;
      if (ii >= 0 && jj >= 0 && ii < innerLeaves && jj < innerLeaves) {
        const interior = ii > 3 && jj > 3 && ii < innerLeaves - 4 && jj < innerLeaves - 4;
        if (interior) { lo = Infinity; hi = -Infinity; }
        for (let b = jj * ic - 1; b <= jj * ic + ic + 1; b++) {
          const bb = b < 0 ? 0 : b > GRID_SIZE - 1 ? GRID_SIZE - 1 : b;
          for (let a = ii * ic - 1; a <= ii * ic + ic + 1; a++) {
            const v = inner[bb * GRID_SIZE + (a < 0 ? 0 : a > GRID_SIZE - 1 ? GRID_SIZE - 1 : a)];
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        }
      }
      l0[(j * n + i) * 2] = lo;
      l0[(j * n + i) * 2 + 1] = hi;
    }
  }
  levels.push(l0);
  while (n > 1) {
    const prev = levels[levels.length - 1];
    const m = n / 2;
    const cur = new Float32Array(m * m * 2);
    for (let j = 0; j < m; j++) {
      for (let i = 0; i < m; i++) {
        let lo = Infinity;
        let hi = -Infinity;
        for (let k = 0; k < 4; k++) {
          const p = ((j * 2 + (k >> 1)) * n + i * 2 + (k & 1)) * 2;
          if (prev[p] < lo) lo = prev[p];
          if (prev[p + 1] > hi) hi = prev[p + 1];
        }
        cur[(j * m + i) * 2] = lo;
        cur[(j * m + i) * 2 + 1] = hi;
      }
    }
    levels.push(cur);
    n = m;
  }
  return levels;
}

/** The sun-shadow field at a lower resolution (a power-of-two fraction of the grid), for the lower quality tiers. */
export function shadowTexture(data: TerrainData, size: number): THREE.DataTexture {
  const full = data.shadowTex.image.data as Uint16Array;
  const q = Math.max(1, Math.round(GRID_SIZE / size));
  if (q === 1) return data.shadowTex;
  const n = GRID_SIZE / q;
  const out = new Uint16Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let b = 0; b < q; b++) for (let a = 0; a < q; a++) sum += THREE.DataUtils.fromHalfFloat(full[(j * q + b) * GRID_SIZE + i * q + a]);
      out[j * n + i] = THREE.DataUtils.toHalfFloat(sum / (q * q));
    }
  }
  return dataTex(out, n, THREE.RedFormat, THREE.HalfFloatType, true);
}

export async function buildTerrainData(onProgress: (f: number) => void, caster?: ShadowCaster): Promise<TerrainData> {
  const { inner, outer, innerMasks, outerMasks } = await runJobs(f => onProgress(f * .8));
  installHeightGrids(inner, outer);
  const progress = (f: number) => {
    onProgress(f);
    return new Promise<void>(resolve => setTimeout(resolve, 0));
  };
  await progress(.81);

  const surf = splineSurface(inner, GRID_SIZE);
  const outerSurf = splineSurface(outer, OUTER_SIZE);

  const shadow = sunShadow(surf, GRID_SIZE, GRID_SPACING);
  const shaft = new Float32Array(SHAFT_SIZE * SHAFT_SIZE);
  const q = GRID_SIZE / SHAFT_SIZE;
  for (let j = 0; j < SHAFT_SIZE; j++) {
    for (let i = 0; i < SHAFT_SIZE; i++) {
      let sum = 0;
      for (let b = 0; b < q; b++) for (let a = 0; a < q; a++) sum += shadow[(j * q + b) * GRID_SIZE + i * q + a];
      shaft[j * SHAFT_SIZE + i] = sum / (q * q);
    }
  }
  for (let i = 0; i < shadow.length; i++) shadow[i] -= surf[i];
  caster?.(shadow, surf);
  await progress(.85);

  const half = GRID_SIZE / 2;
  const mask = new Uint8Array(half * half * 4);
  for (let j = 0; j < half; j++) {
    for (let i = 0; i < half; i++) {
      const p = (j * half + i) * 4;
      const x = (2 * i - half) * GRID_SPACING, z = (2 * j - half) * GRID_SPACING;
      if (lakeSample(x, z, inner[2 * j * GRID_SIZE + 2 * i])) mask[p + 3] = 255;
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += innerMasks[((j * 2 + (k >> 1)) * GRID_SIZE + i * 2 + (k & 1)) * 4 + 1 + c];
        mask[p + c] = sum / 4 + 0.5;
      }
    }
  }
  const outerMask = new Uint8Array(OUTER_SIZE * OUTER_SIZE * 4);
  for (let i = 0; i < OUTER_SIZE * OUTER_SIZE; i++) {
    outerMask[i * 4] = outerMasks[i * 4 + 1];
    outerMask[i * 4 + 1] = outerMasks[i * 4 + 2];
    outerMask[i * 4 + 2] = outerMasks[i * 4 + 3];
  }

  await progress(.89);
  const surface = surfaceTexture(surf, innerMasks, GRID_SIZE, GRID_SPACING, [5, 22]);
  await progress(.95);
  return {
    inner,
    outer,
    heightTex: dataTex(inner, GRID_SIZE, THREE.RedFormat, THREE.FloatType, false),
    outerHeightTex: dataTex(outer, OUTER_SIZE, THREE.RedFormat, THREE.FloatType, false),
    surfTex: dataTex(surface, GRID_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType, true, true),
    outerSurfTex: dataTex(surfaceTexture(outerSurf, outerMasks, OUTER_SIZE, OUTER_SPACING, [2, 6]), OUTER_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType, true, true),
    maskTex: dataTex(mask, half, THREE.RGBAFormat, THREE.UnsignedByteType, true, true),
    outerMaskTex: dataTex(outerMask, OUTER_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType, true, true),
    shadowTex: dataTex(halfFloats(shadow), GRID_SIZE, THREE.RedFormat, THREE.HalfFloatType, true),
    shaftTex: dataTex(halfFloats(shaft), SHAFT_SIZE, THREE.RedFormat, THREE.HalfFloatType, true),
    minMax: buildMinMax(inner, outer),
  };
}
