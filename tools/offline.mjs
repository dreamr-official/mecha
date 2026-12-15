import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { build } from 'vite';

// A local file cannot fetch sibling files or start an external worker in Chrome.
// Keep the server build untouched and bundle the solo edition entirely in memory.
const { output } = await build({
  root: 'client',
  mode: 'offline',
  build: { write: false, copyPublicDir: false, sourcemap: false, license: { fileName: 'Licences.md' } },
});
const files = new Map(output.map((file) => [file.fileName, file.code ?? file.source]));
const assets = {};
const types = { '.webp': 'image/webp', '.glb': 'model/gltf-binary', '.ogg': 'audio/ogg', '.woff2': 'font/woff2' };
function dataUrl(path) {
  const data = readFileSync(join('client/public', path));
  return `data:${types[extname(path)]};base64,${data.toString('base64')}`;
}
for (const file of readdirSync('client/public/assets', { recursive: true })) {
  const path = file.replaceAll('\\', '/');
  if (path === 'textures/skyline.webp' || /^(aircraft\/.*\.(glb|webp)|audio\/.*\.ogg|textures\/.*_(color|normal_gl|arm)_1k\.webp)$/.test(path)) {
    assets[`/assets/${path}`] = dataUrl(`/assets/${path}`);
  }
}
const rocks = '/assets/models/terrain/namaqualand_boulders_01_lod1.glb';
assets[rocks] = dataUrl(rocks);

const html = files.get('index.html')
  .replace(/<link rel="preload"[^>]+>/g, '')
  .replace(/<link rel="stylesheet"[^>]*href="\/([^"]+)"[^>]*>/g, (_, path) => {
    const css = files.get(path).replace(/\/assets\/fonts\/[\w./-]+\.woff2/g, dataUrl);
    return `<style>${css}</style>`;
  })
  .replace(/<script type="module"[^>]*src="\/([^"]+)"[^>]*><\/script>/g, (_, path) => {
    const js = files.get(path).replace(/<\/script/gi, '<\\/script');
    return `<script type="module">window.machAssets=${JSON.stringify(assets)};\n${js}\n</script>`;
  });
if (!html.includes('window.machAssets=') || /(?:src|href)="\/assets\/|url\(["']?\/assets\//.test(html)) {
  throw new Error('Offline page still depends on external files');
}
const out = 'dist/offline';
mkdirSync(out, { recursive: true });
writeFileSync(`${out}/MACH.html`, html);
writeFileSync(`${out}/Licences.md`, files.get('Licences.md'));
for (const path of ['manifest.json', 'fonts/OFL-Archivo.txt', 'fonts/OFL-B612.txt', 'fonts/saira/OFL.txt']) {
  copyFileSync(`client/public/assets/${path}`, `${out}/${path.split('/').pop()}`);
}
console.log(`Wrote ${out}/MACH.html with ${Object.keys(assets).length} embedded assets`);
