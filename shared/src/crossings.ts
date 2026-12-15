import { clamp, type Vec3 } from './math';
import { LAKE_LEVEL, trenchLine } from './terrain';
import { VIADUCT } from './structures';

export const CROSSINGS = [
  { d: 13080, name: 'FREIGHTER', move: 'CLIMB', depth: 23 },
  { d: 16950, name: 'SKY TRAM', move: 'DIVE', depth: 16 },
  { d: 20100, name: 'TURBINE', move: 'RIGHT', depth: 10 },
  { d: -VIADUCT.z, name: 'EXPRESS', move: 'DIVE', depth: 12 },
] as const;
export const ROTOR_RADIUS = 175;
export const ROTOR_X = -154;
export const ROTOR_Y = 266;
export const trainX = (distance: number) => VIADUCT.x + (distance+VIADUCT.z)*.46;

// Local to the centre of the valley. The renderer and collision checks run on the same clock.
export function crossingPose(index: number, distance: number, round: number) {
  const offset = distance - CROSSINGS[index].d;
  const dir = round % 2 ? 1 : -1;
  if (index === 0) return { x: dir * clamp(offset * .115,-290,290), y: LAKE_LEVEL, angle: 0 };
  if (index === 1) return { x: -dir * clamp(offset * .17,-330,330), y: 123, angle: 0 };
  return { x: ROTOR_X, y: ROTOR_Y, angle: dir * offset * .0048 + (round-1)*.25 };
}

export function crossingHit([x,y,z]: Vec3, distance: number, round: number) {
  for (let i=0; i<CROSSINGS.length; i++) {
    const d = CROSSINGS[i].d;
    if (Math.abs(z + d) > CROSSINGS[i].depth) continue;
    if (i === 3) {
      if (Math.abs(x - trainX(distance)) < 185 && Math.abs(y - VIADUCT.y - 12) < 11) return i;
      continue;
    }
    const pose = crossingPose(i,distance,round);
    const dx = x - trenchLine(d) - pose.x, dy = y - pose.y;
    if (i === 0) {
      if ((Math.abs(dx) < 84 && dy < 36) || (Math.abs(dx) < 29 && dy < 65)) return i;
    } else if (i === 1) {
      if ((Math.abs(dx) < 33 && Math.abs(dy) < 23) || (Math.abs(dx) < 10 && dy > 0 && dy < 105)) return i;
    } else {
      for (let j=0; j<3; j++) {
        const a = pose.angle + j * Math.PI * 2/3;
        const r = clamp(dx * Math.cos(a) + dy * Math.sin(a), 0, ROTOR_RADIUS);
        if (Math.hypot(dx - r*Math.cos(a),dy - r*Math.sin(a)) < 13 - .028*r) return i;
      }
    }
  }
  return -1;
}
