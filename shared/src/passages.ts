import { clamp, type Vec3 } from './math';

export const PASSAGE_BONUS = 125;
export const passageAward = (chain:number) => PASSAGE_BONUS * clamp(chain,1,3);

// A passage runs along (sin, 0, -cos). The two radii describe its clear bore.
function pass(name:string, x:number, y:number, z:number, yaw:number, rx:number, ry:number,
              depth:number, crown:number, seed:number, rock:'lime'|'slate'|'ochre'|'ice',
              left:number,right:number,base:number) {
  return { name,x,y,z,cos:Math.cos(yaw),sin:Math.sin(yaw),rx,ry,depth,crown,seed,rock,left,right,base };
}
export type Passage = ReturnType<typeof pass>;

export const PASSAGES = [
  pass('EAGLE WINDOW', -284, 335,-12925,-.24, 126,105, 110, 302,1,'lime',660,186,560),
  pass('THE NEEDLE', 480, 300,-13370,-.16, 96,141, 75, 320,2,'slate',149,416,530),
  pass('HOLLOW RIDGE',-620, 485,-13740,.36, 141,112, 274, 325,3,'lime',750,284,610),
  pass('TIDAL VAULT', 472, 109,-14330,.24, 139,126, 87, 178,4,'ochre',245,258,390),
  pass('GULL WING', 1168, 313,-14985,.03, 138,92, 113, 226,5,'lime',234,692,545),
  pass('HIGH ROAD', 1410, 1135,-15850,.17, 125,114, 186, 345,6,'slate',410,850,1420),
  pass('SUN DOOR', 537, 392,-11640,.67, 102,129, 95, 246,7,'ochre',170,520,630),
  pass('FROST VEIN', 740, 1030,-18350,.14, 114,149, 209, 326,8,'ice',205,715,1060),
];

export function passagePoint(p:Passage, side:number, up:number, along:number):Vec3 {
  return [p.x+side*p.cos+along*p.sin, p.y+up, p.z+side*p.sin-along*p.cos];
}

// Keep the visual profile and collision boundary in agreement, including
// flared mouths, the asymmetric spurs at the base and a tilted summit.
export function profile(p:Passage, a:number, t:number) {
  const s=p.seed, u=Math.sin(a), v=Math.cos(a);
  const lip=.054*Math.sin(3*a+s)+.048*Math.cos(5*a+2*t+s)+.035*Math.sin(9*a-4*t);
  const inner=1+lip+.12*t**6;
  // Independent half axes bury the long shoulder in the adjacent slope
  // without widening the short side into the flight lane.
  const width=v<0 ? p.left : p.right;
  const height=u<0 ? p.base : p.crown;
  const radius=1/Math.hypot(p.rx*v/width,p.ry*u/height);
  const crag=.066*Math.sin(5*a+s)+.047*Math.cos(11*a+3*t)+.026*Math.sin(22*a+s);
  const shoulder=width>400 ? .82*Math.max(0,u)*Math.abs(v) : 0;
  const foot=Math.max(0,-u)**2;
  const outer=Math.max(inner+.24,radius*(1+crag+shoulder+.17*foot-.18*(1-foot)*t**4));
  return {inner,outer};
}

// Recess the lip into a buttressed face. Both edges meet the bore and ridge
// at nominal depth; the shelves between them project towards the valley.
export function faceRelief(p:Passage,side:number,up:number,fraction:number) {
  const broad=Math.sin(side*.024+p.seed+.45*Math.sin(up*.017));
  const strata=Math.cos(up*.082+side*.007);
  const slope=clamp(-up/p.ry,0,3);
  return (14+10*broad+4*strata+10*slope)*Math.sin(Math.PI*fraction);
}

export function passageSection(p:Passage,x:number,y:number,z:number) {
  const along=(x-p.x)*p.sin-(z-p.z)*p.cos;
  const dx=((x-p.x)*p.cos+(z-p.z)*p.sin)/p.rx, dy=(y-p.y)/p.ry;
  const r=Math.hypot(dx,dy);
  const {inner,outer}=profile(p,Math.atan2(dy,dx),clamp(along/p.depth,-1,1));
  const scale=Math.min(p.rx,p.ry);
  return { along, gap:(inner-r)*scale, outside:(r-outer)*scale };
}

export function passageAt(x:number,y:number,z:number,pad=0) {
  for (const p of PASSAGES) {
    const dz=z-p.z, dx=x-p.x;
    const beyond=Math.abs(dx*p.sin-dz*p.cos)-p.depth-pad;
    if (beyond>58) continue;
    const {gap,outside}=passageSection(p,x,y,z);
    if (gap>pad || outside>pad) continue;
    if (beyond<=0 || beyond<=faceRelief(p,dx*p.cos+dz*p.sin,y-p.y,clamp(gap/(gap+outside),0,1))) return p;
  }
}

export function passageBlocked(a:Vec3,b:Vec3) {
  const steps=Math.ceil(Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2])/15);
  for (let i=1;i<steps;i++) {
    const t=i/steps;
    if (passageAt(a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t,4)) return true;
  }
  return false;
}
