import { GRID_SPACING, STRUCTURES, SUN_DIR, primHit } from '@mach/shared';

// Project each solid onto the grid, then clip each ray to its bounding box.
// This retains the 9 m samples without marching across empty space between buildings.
export function castStructureShadows(shadow: Float32Array, surface: Float32Array, solids = STRUCTURES) {
  const n = Math.sqrt(surface.length);
  const half = n / 2;
  const [dx, dy, dz] = SUN_DIR.map(v => v * 9);
  const pad = 3;
  let floor = Infinity;
  for (let k = 0; k < surface.length; k++) floor = Math.min(floor, surface[k]);
  for (const p of solids) {
    const top = p.y + p.hy + pad, bottom = p.y - p.hy - pad;
    const reach = (top - floor - pad) / dy;
    if (reach < 1) continue;
    const scale = Math.max(1, p.taper);
    const hx = p.hx * scale + pad, hz = p.hz * scale + pad;
    const c = Math.abs(Math.cos(p.yaw)), s = Math.abs(Math.sin(p.yaw));
    const rx = hx * c + hz * s, rz = hz * c + hx * s;
    const x0 = p.x - rx, x1 = p.x + rx, z0 = p.z - rz, z1 = p.z + rz;
    // The fixed afternoon sun has negative X and Z components.
    const i0 = Math.max(0, half + Math.ceil(x0 / GRID_SPACING));
    const i1 = Math.min(n - 1, half + Math.floor((x1 - dx * reach) / GRID_SPACING));
    const j0 = Math.max(0, half + Math.ceil(z0 / GRID_SPACING));
    const j1 = Math.min(n - 1, half + Math.floor((z1 - dz * reach) / GRID_SPACING));
    for (let j = j0; j <= j1; j++) {
      const z = (j - half) * GRID_SPACING;
      const enter = Math.max(1, (z1 - z) / dz), exit = (z0 - z) / dz;
      for (let i = i0; i <= i1; i++) {
        const k = j * n + i;
        if (shadow[k] > 20) continue;
        const x = (i - half) * GRID_SPACING, y = surface[k] + pad;
        const first = Math.ceil(Math.max(enter, (x1 - x) / dx, (bottom - y) / dy));
        const last = Math.min(exit, (x0 - x) / dx, (top - y) / dy);
        for (let t = first; t <= last; t++) {
          if (!primHit(p, x + dx * t, y + dy * t, z + dz * t, pad)) continue;
          shadow[k] = 40;
          break;
        }
      }
    }
  }
}
