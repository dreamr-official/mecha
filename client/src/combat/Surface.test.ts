import { expect, it } from 'vitest';
import { CASCADES, cliffEdge, heightAt, LAKE_LEVEL, trenchLine, VIADUCT, type Vec3 } from '@mach/shared';
import { advanceTracer, contact, Ripples, surfaceKind } from './Surface';

it('shows a splash during the last partial frame but not for a miss above the lake', () => {
  const make = (y: number) => ({pos: [trenchLine(13100),y,-13100] as Vec3, vel: [0,-400,-1500] as Vec3, life: .19});
  const diving = make(90), high = make(110);
  expect(advanceTracer(diving,.1)).toBeUndefined();
  expect(surfaceKind(advanceTracer(diving,.1)!)).toBe('water');
  expect(advanceTracer(high,.1)).toBeUndefined();
  expect(advanceTracer(high,.1)).toBeUndefined();
  expect(high.life).toBe(0);
  expect(surfaceKind([471,heightAt(471,-12940),-12940])).toBe('forest');
});

it('locates the visible waterline, cascade wall and steel deck across long render steps', () => {
  const x = trenchLine(13100);
  const wet = contact([x,-15,-13100],[0,-540,0],.1);
  expect(wet[1]).toBeCloseTo(LAKE_LEVEL + .3, 0);
  expect(surfaceKind(wet)).toBe('water');
  for (const f of CASCADES) {
    const wall = contact([cliffEdge(f,f.d)+f.side*24,100,-f.d],[f.side*900,0,0],.1);
    expect(Math.abs(heightAt(wall[0],wall[2])-wall[1])).toBeLessThan(1);
    expect(surfaceKind(wall)).toBe('stone');
  }
  const deck = contact([VIADUCT.x, VIADUCT.y, VIADUCT.z - 50],[0,0,-1050],.1);
  expect(surfaceKind(deck)).toBe('metal');
  expect(deck[2]).toBeCloseTo(VIADUCT.z + 12.3, 0);
});

it('recycles splash rings and removes them after the last wave', () => {
  const pool = new Ripples();
  for (let i = 0; i < 80; i++) pool.add(1,2,1);
  pool.update(.3);
  expect(pool.mesh.count).toBe(32);
  pool.update(2);
  expect(pool.mesh.count).toBe(0);
});
