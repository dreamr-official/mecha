import { clamp } from './math';
import { trenchLine } from './terrain';

export const THREAD_BONUS = 65;
export type Rib = {
  x: number; y: number; dx: number; dy: number; z: number; radius: number; breaks: boolean;
};
type Outcrop = {
  d: number; name: string; rock: 'sandstone' | 'karst' | 'basalt' | 'ice';
  lane: number; lift: number; ribs: Rib[];
};
const rib = (x:number,y:number,endX:number,endY:number,radius:number,z=0,breaks=false): Rib =>
  ({ x,y,dx:endX-x,dy:endY-y,z,radius,breaks });

// Ribs are capsules in a plane across the gorge, in metres relative to the route.
export const OUTCROPS: Outcrop[] = [
  { d: 9370, name: 'THE FANGS', rock: 'sandstone', lane: 44, lift: 0, ribs: [
    rib(-122,4,-98,245,42,-11), rib(-76,21,-43,198,32), rib(-42,6,-23,126,24,18),
    rib(123,10,117,184,29,-14), rib(155,10,134,297,35,11),
  ] },
  { d: 12060, name: 'WATER ARCH', rock: 'karst', lane: 0, lift: -15, ribs: [
    rib(-124,0,-84,156,40), rib(-83,151,17,164,29), rib(18,164,79,148,26),
    rib(114,0,78,150,32), rib(142,6,115,225,25,-23), rib(-127,0,-140,206,31,21),
  ] },
  { d: 13830, name: 'REEF', rock: 'karst', lane: 0, lift: 41, ribs: [
    rib(-125,2,-99,114,28,16), rib(-86,12,-70,67,30), rib(-41,17,27,43,29),
    rib(58,16,116,30,25,-17), rib(120,12,108,140,18),
  ] },
  { d: 15500, name: 'SPLIT BLUFF', rock: 'karst', lane: -42, lift: 0, ribs: [
    rib(-149,0,-117,143,36), rib(-123,24,-112,186,20,-17),
    rib(36,8,51,213,35), rib(80,7,103,182,45,14), rib(27,0,24,86,24,-23),
  ] },
  { d: 18280, name: 'ORGAN PIPES', rock: 'basalt', lane: -54, lift: 0, ribs: [
    ...Array.from({ length: 10 },(_,i) => rib(16+i*15,5,4+i*15,144+65*Math.sin(i*3.75)+8*i,14,19*Math.sin(i*4))),
    rib(-138,7,-121,96,26), rib(-158,7,-147,168,29,-12),
  ] },
  { d: 19380, name: 'BLUE GROTTO', rock: 'ice', lane: 0, lift: -32, ribs: [
    rib(-120,4,-101,335,45), rib(125,0,84,304,54), rib(-96,211,102,222,43),
    rib(-28,201,-21,158,18,14), rib(42,194,37,170,21,-8), rib(75,276,-72,295,59,-20),
  ] },
  { d: 21180, name: 'ICE BREAK', rock: 'ice', lane: 74, lift: 0, ribs: [
    rib(-133,0,-146,464,62), rib(-138,400,-54,427,45), rib(-154,23,-98,192,41),
    rib(-42,331,-10,429,41,4,true), rib(-79,364,-57,305,23,-16,true), rib(-22,460,-3,483,27,14,true),
  ] },
];

export function iceDrop(gap: number) {
  const fall = clamp((515-gap)/515,0,1.52);
  return 150*fall*fall;
}

const centers=new Map(OUTCROPS.map(o=>[o,trenchLine(o.d)]));

export function clearance(outcrop: Outcrop, x: number, y: number, z: number, distance: number) {
  let nearest = Infinity;
  const side = x - (centers.get(outcrop) ?? trenchLine(outcrop.d));
  for (const r of outcrop.ribs) {
    const px = side-r.x, py = y-r.y+(r.breaks ? iceDrop(outcrop.d-distance) : 0);
    const t = clamp((px*r.dx + py*r.dy)/(r.dx*r.dx + r.dy*r.dy),0,1);
    nearest = Math.min(nearest,Math.hypot(px-r.dx*t,py-r.dy*t,z+outcrop.d-r.z)-r.radius);
  }
  return nearest;
}
