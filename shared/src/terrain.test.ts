import { describe, expect, it } from 'vitest';
import { CASCADES, GRID_SPACING, LAKE_LEVEL, LANDMARKS, WORLD_SIZE, gridHeight, heightAt, lakeSample, overWater, riverX, sampleTerrain, trenchLine } from './terrain';
import { STRUCTURES, STRUCTURE_SITES, VIADUCT, hitsWorld, structureAt } from './structures';
import { blocked } from './combat';

describe('terrain', () => {
  it('separates islands, waterfall ledges and high granite peaks from the water', () => {
    for (const [x,d] of [[471,12940],[25,14300],[988,15070]]) {
      expect(overWater(x,-d)).toBe(false);
      expect(heightAt(x,-d)).toBeGreaterThan(LAKE_LEVEL + 35);
      expect(overWater(trenchLine(d),-d)).toBe(true);
    }
    for (const f of CASCADES) {
      expect(heightAt(f.x + 55*f.side,-f.d)).toBeGreaterThan(LAKE_LEVEL + f.drop - 1);
      expect(overWater(f.x - 55*f.side,-f.d)).toBe(true);
    }
    expect(heightAt(1350,-21500)).toBeGreaterThan(1900);
    expect(blocked(1350,1850,-21500)).toBe(true);
  });

  it('keeps water and collision together through the winding mountain river', () => {
    for (let d = 17800; d <= 20900; d += 50) {
      const x = riverX(-d);
      expect(lakeSample(x, -d, sampleTerrain(x, -d))).toBe(true);
      expect(heightAt(x, -d)).toBeLessThan(LAKE_LEVEL + 1);
      expect(hitsWorld(x, LAKE_LEVEL + 2, -d, 3)).toBe(true);
      expect(heightAt(x + 160, -d)).toBeGreaterThan(LAKE_LEVEL);
    }
  });

  it('opens out into a level lake and rises to mountain ridges beyond the narrows', () => {
    for (let d = 12000; d <= 15000; d += 100) {
      const x = trenchLine(d);
      expect(heightAt(x, -d)).toBeCloseTo(LAKE_LEVEL);
      expect(lakeSample(x, -d, sampleTerrain(x, -d))).toBe(true);
      expect(hitsWorld(x, LAKE_LEVEL + 2, -d, 3)).toBe(true);
    }
    const width = (d: number) => {
      let span = 0;
      for (let side = -900; side <= 900; side += 10) if (heightAt(trenchLine(d) + side, -d) < 70) span += 10;
      return span;
    };
    expect(width(13500)).toBeGreaterThan(3 * width(9000));
    expect(heightAt(trenchLine(19500) - 1700, -19500)).toBeGreaterThan(1100);
  });

  it('is deterministic and finite across the world', () => {
    for (let i = 0; i < 120; i++) {
      const x = ((i * 7919) % 1000) / 1000 * WORLD_SIZE - WORLD_SIZE / 2;
      const z = ((i * 104729) % 1000) / 1000 * WORLD_SIZE - WORLD_SIZE / 2;
      const h = heightAt(x, z);
      expect(Number.isFinite(h)).toBe(true);
      expect(h).toBe(heightAt(x, z));
      expect(h).toBeGreaterThan(-200);
      expect(h).toBeLessThan(2500);
    }
  }, 30000);

  it('heightAt is the cubic B-spline of the height grid', () => {
    // At a grid knot the spline is the [1 4 1]/6 filter of the control points in both axes.
    const ix = 2100;
    const iz = 1990;
    let expected = 0;
    const w = [1 / 6, 4 / 6, 1 / 6];
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) expected += w[i + 1] * w[j + 1] * gridHeight(ix + i, iz + j);
    expect(heightAt((ix - 2048) * GRID_SPACING, (iz - 2048) * GRID_SPACING)).toBeCloseTo(expected, 3);
  });

  it('is smooth: no steps between neighbouring samples', () => {
    let worst = 0;
    for (let i = 0; i < 2000; i++) {
      const x = -3000 + i * 3.1;
      const z = 1200 + i * 1.7;
      worst = Math.max(worst, Math.abs(heightAt(x + 0.5, z) - heightAt(x, z)));
    }
    expect(worst).toBeLessThan(4);
  });

  it('digs the pit and the crater below the surrounding desert', () => {
    const { pit, crater } = LANDMARKS;
    expect(heightAt(pit.x, pit.z)).toBeLessThan(heightAt(pit.x + pit.radius * 1.4, pit.z) - 200);
    expect(heightAt(crater.x + crater.radius * 0.5, crater.z)).toBeLessThan(heightAt(crater.x + crater.radius * 2.5, crater.z) - 80);
  });

  it('samples fast enough for the server to build tiles on demand', () => {
    const t0 = performance.now();
    for (let i = 0; i < 4096; i++) sampleTerrain(i * 13.7 - 20000, i * 9.1 - 15000);
    expect(performance.now() - t0).toBeLessThan(250);
  });
});

describe('structures', () => {
  it('has every family and stays inside the world', () => {
    const families = new Set(STRUCTURE_SITES.map((s) => s.family));
    for (const f of ['spine', 'comb', 'anvil', 'well', 'monolith', 'refinery', 'gate', 'gallery', 'viaduct']) expect(families.has(f as never)).toBe(true);
    for (const p of STRUCTURES) {
      expect(Math.abs(p.x)).toBeLessThan(WORLD_SIZE / 2);
      expect(Math.abs(p.z)).toBeLessThan(WORLD_SIZE / 2);
      expect(p.hx > 0 && p.hy > 0 && p.hz > 0).toBe(true);
    }
  });

  it('hits solid parts and leaves the openings clear', () => {
    const {x,y,z} = VIADUCT;
    expect(hitsWorld(x,y,z)).toBe(true);
    expect(hitsWorld(x+178,80,z)).toBe(true);
    for (let lane = -126; lane <= 126; lane += 7) {
      expect(hitsWorld(x+lane,95,z,10)).toBe(false);
    }
    const gate = STRUCTURE_SITES.find((s) => s.family === 'gate')!;
    // The lintel is solid; 90 m below it, mid-span, is open air.
    expect(structureAt(gate.x, gate.y + 30, gate.z)).toBeGreaterThanOrEqual(0);
    expect(structureAt(gate.x, gate.y - 90, gate.z, 15)).toBe(-1);
    expect(hitsWorld(gate.x, gate.y - 90, gate.z, 15)).toBe(false);

    const gallery = STRUCTURE_SITES.find((s) => s.family === 'gallery')!;
    expect(structureAt(gallery.x, gallery.y + 60, gallery.z, 25)).toBe(-1);
    expect(structureAt(gallery.x, gallery.y + 140, gallery.z)).toBeGreaterThanOrEqual(0);

    const anvil = STRUCTURE_SITES.find((s) => s.family === 'anvil')!;
    expect(structureAt(anvil.x, anvil.y - 30, anvil.z)).toBeGreaterThanOrEqual(0);
    expect(structureAt(anvil.x + 2500, anvil.y - 30, anvil.z)).toBe(-1);
  });

  it('respects taper: a point beside the top of a monolith misses, beside the base hits', () => {
    const i = STRUCTURES.findIndex((p) => p.family === 'monolith' && p.taper < 0.7);
    const p = STRUCTURES[i];
    const c = Math.cos(p.yaw);
    const s = Math.sin(p.yaw);
    const off = p.hx * 0.8;
    const x = p.x + c * off;
    const z = p.z - s * off;
    expect(structureAt(x, p.y - p.hy * 0.9, z)).toBe(i);
    expect(structureAt(x, p.y + p.hy * 0.9, z)).toBe(-1);
  });

  it('has an enclosed hall that can be flown end to end', () => {
    const site = STRUCTURE_SITES.find((q) => q.family === 'hall')!;
    const c = Math.cos(0.54), s = Math.sin(0.54);
    for (let l = -900; l <= 900; l += 25) {
      const x = site.x + c * l, z = site.z - s * l;
      for (const o of [-20, 0, 20]) expect(structureAt(x + s * o, site.y, z + c * o, 30)).toBe(-1);
      expect(site.y - 30).toBeGreaterThan(heightAt(x, z));
      // Roofed and walled for its whole length.
      if (Math.abs(l) < 740) {
        expect(structureAt(x, site.y + 60, z)).toBeGreaterThanOrEqual(0);
        for (const o of [-70, 70]) expect(structureAt(x + s * o, site.y, z + c * o)).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('leaves a slot at least 60 m wide through every monolith', () => {
    const sites = STRUCTURE_SITES.filter((q) => q.family === 'monolith');
    expect(sites.length).toBeGreaterThan(3);
    for (const site of sites) {
      const g = sampleTerrain(site.x, site.z);
      const height = site.y - g;
      // The aircraft test radius is 3 m; a 30 m sphere on the axis leaves 60 m clear.
      for (const f of [0.15, 0.3, 0.42]) expect(structureAt(site.x, g + height * f, site.z, 30)).toBe(-1);
      expect(structureAt(site.x, g + height * 0.54, site.z)).toBeGreaterThanOrEqual(0);
    }
  });

  it('finds flared tops from every grid cell they reach', () => {
    for (const p of STRUCTURES) {
      if (p.taper <= 1 || p.kind !== 'box') continue;
      const c = Math.cos(p.yaw);
      const s = Math.sin(p.yaw);
      for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const lx = sx * p.hx * p.taper * 0.98;
        const lz = sz * p.hz * p.taper * 0.98;
        expect(structureAt(p.x + c * lx + s * lz, p.y + p.hy * 0.99, p.z - s * lx + c * lz)).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('ground still counts', () => {
    expect(hitsWorld(100, heightAt(100, 100) + 1, 100)).toBe(true);
    expect(hitsWorld(100, heightAt(100, 100) + 400, 100)).toBe(false);
  });
});
