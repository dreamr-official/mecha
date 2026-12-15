// Generates rows of the shared height grids off the main thread.
import { GRID_SIZE, GRID_SPACING, OUTER_SIZE, OUTER_SPACING, sampleTerrain, type TerrainSample } from '@mach/shared/src/terrain';

declare const __TERRAIN_VERSION__: string;

export interface TerrainJob { outer: boolean; row0: number; rows: number }
export interface TerrainJobResult extends TerrainJob {
  heights: Float32Array;
  /** RGBA per sample: rock, sand, playa, works. */
  masks: Uint8Array;
}

const s: TerrainSample = { sand: 0, rock: 0, playa: 0, works: 0 };

function generate({ outer, row0, rows }: TerrainJob): TerrainJobResult {
  const n = outer ? OUTER_SIZE : GRID_SIZE;
  const spacing = outer ? OUTER_SPACING : GRID_SPACING;
  const heights = new Float32Array(rows * n);
  const masks = new Uint8Array(rows * n * 4);
  let k = 0;
  for (let j = 0; j < rows; j++) {
    const z = (row0 + j - n / 2) * spacing;
    for (let i = 0; i < n; i++, k++) {
      heights[k] = sampleTerrain((i - n / 2) * spacing, z, s);
      masks[k * 4] = s.rock * 255 + 0.5;
      masks[k * 4 + 1] = s.sand * 255 + 0.5;
      masks[k * 4 + 2] = s.playa * 255 + 0.5;
      masks[k * 4 + 3] = s.works * 255 + 0.5;
    }
  }
  return { outer, row0, rows, heights, masks };
}

// Each worker handles one 1 MiB strip at a time. Overwrite stale strips in
// place, and regenerate only missing strips after a partial download or eviction.
const cache = new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('mach-terrain', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('strips');
  request.onsuccess = () => resolve(request.result);
  request.onerror = request.onblocked = () => reject();
}).catch(() => undefined);

async function load(job: TerrainJob) {
  let result: TerrainJobResult | undefined;
  try {
    const db = await cache;
    if (!db) return generate(job);
    const key = `${job.outer}:${job.row0}`;
    const strip = await new Promise<(TerrainJobResult & {version: string}) | undefined>((resolve, reject) => {
      const read = db.transaction('strips').objectStore('strips').get(key);
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject();
    });
    const count = job.rows * (job.outer ? OUTER_SIZE : GRID_SIZE);
    if (strip?.version === __TERRAIN_VERSION__ && strip.rows === job.rows &&
        strip.outer === job.outer && strip.row0 === job.row0 &&
        strip.heights instanceof Float32Array && strip.heights.length === count &&
        strip.masks instanceof Uint8Array && strip.masks.length === count * 4) return strip;
    result = generate(job);
    const tx = db.transaction('strips', 'readwrite', { durability: 'relaxed' });
    tx.objectStore('strips').put({ ...result, version: __TERRAIN_VERSION__ }, key);
    await new Promise<void>(resolve => { tx.oncomplete = tx.onabort = () => resolve(); });
  } catch {
    // Storage is optional, including in file:// and private browsing contexts.
  }
  return result ?? generate(job);
}

self.onmessage = async (e: MessageEvent<TerrainJob>) => {
  const result = await load(e.data);
  (self as unknown as Worker).postMessage(result, [result.heights.buffer, result.masks.buffer]);
};
