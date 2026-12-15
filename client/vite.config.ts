import { defineConfig } from 'vite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const terrain = createHash('sha256');
for (const path of ['../shared/src/terrain.ts', './src/world/terrainWorker.ts']) {
  terrain.update(readFileSync(new URL(path, import.meta.url)));
}

export default defineConfig({
  define: { __TERRAIN_VERSION__: JSON.stringify(terrain.digest('hex')) },
  server: { port: 5173, host: true },
  build: { target: 'es2022', sourcemap: true },
});
