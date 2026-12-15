import { clamp, type Vec3 } from './math';
import { LAKE_LEVEL, trenchLine } from './terrain';
import { VIADUCT } from './structures';
import { OUTCROPS, clearance } from './outcrops';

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

export function sceneryBlocksView(a:Vec3,b:Vec3,distance:number,round:number) {
  const near=-Math.max(a[2],b[2]),far=-Math.min(a[2],b[2]);
  const crossing=CROSSINGS.some(c=>c.d+c.depth>=near && c.d-c.depth<=far);
  const rocks=OUTCROPS.filter(o=>o.d+100>=near && o.d-100<=far);
  if (!crossing && !rocks.length) return false;
  const dx=b[0]-a[0],dy=b[1]-a[1],dz=b[2]-a[2];
  const steps=Math.ceil(Math.hypot(dx,dy,dz)/6);
  const point:Vec3=[0,0,0];
  for (let i=0;i<=steps;i++) {
    const t=i/Math.max(1,steps);
    point[0]=a[0]+dx*t;
    point[1]=a[1]+dy*t;
    point[2]=a[2]+dz*t;
    if (crossing && crossingHit(point,distance,round)>=0) return true;
    for (const o of rocks) {
      if (Math.abs(point[2]+o.d)<100 && clearance(o,...point,distance)<1) return true;
    }
  }
  return false;
}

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
