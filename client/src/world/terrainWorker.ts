// Generates rows of the shared height grids off the main thread.
import { GRID_SIZE, GRID_SPACING, OUTER_SIZE, OUTER_SPACING, sampleTerrain, type TerrainSample } from '@mach/shared';

export interface TerrainJob { outer: boolean; row0: number; rows: number }
export interface TerrainJobResult extends TerrainJob {
  heights: Float32Array;
  /** RGBA per sample: rock, sand, playa, works. */
  masks: Uint8Array;
}

const s: TerrainSample = { sand: 0, rock: 0, playa: 0, works: 0 };

self.onmessage = (e: MessageEvent<TerrainJob>) => {
  const { outer, row0, rows } = e.data;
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
  const result: TerrainJobResult = { outer, row0, rows, heights, masks };
  (self as unknown as Worker).postMessage(result, [heights.buffer, masks.buffer]);
};
