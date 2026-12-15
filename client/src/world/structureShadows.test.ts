import { expect, it } from 'vitest';
import { GRID_SPACING, STRUCTURES, SUN_DIR, primHit } from '@mach/shared';
import { castStructureShadows } from './structureShadows';

it('matches brute-force sunlight samples on sloping ground, including elevated decks and tapered stacks', () => {
  const n = 48;
  const surface = Float32Array.from({ length: n*n }, (_, k) => k/n/n*75-35);
  const actual = new Float32Array(n*n);
  actual.fill(55, n*30, n*32);
  const expected = actual.slice();
  const solids = [
    { ...STRUCTURES[0], x: -260, y: 95, z: -280, taper: 1.6, yaw: .54 },
    { ...STRUCTURES[1], x: 5, y: 115, z: -380, hy: 135 },
    { ...STRUCTURES[0], x: -180, y: 60, z: 190, hx: 160, hz: 8, hy: 6 },
  ];
  const [dx, dy, dz] = SUN_DIR.map(v => v*9);
  for (let k = 0; k < expected.length; k++) {
    if (expected[k] > 20) continue;
    const x = (k%n-n/2)*GRID_SPACING, z = (Math.floor(k/n)-n/2)*GRID_SPACING;
    for (let t = 1; t <= 100; t++) {
      if (solids.some(p => primHit(p, x+t*dx, surface[k]+3+t*dy, z+t*dz, 3))) {
        expected[k] = 40;
        break;
      }
    }
  }
  castStructureShadows(actual, surface, solids);
  expect(actual).toEqual(expected);
});
