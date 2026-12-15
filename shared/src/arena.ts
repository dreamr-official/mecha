import { clamp, damp, v3, type Vec3 } from './math';
import { heightAt, LAKE_LEVEL } from './terrain';
import { lineOfSight } from './combat';
import { passageAt, passageBlocked } from './passages';
import { sceneryBlocksView } from './crossings';
import type { Fighter, Stick } from './clash';

export const ARENA_ROOM='breakaway';
export const RESCUE_BONUS = 180;
export const RESCUE_RADIUS = 165;
export const RESCUE_HEIGHT = LAKE_LEVEL + 145;
export const SKIM_HEIGHT = LAKE_LEVEL + 27;
export const BANK_HEIGHT = LAKE_LEVEL + 45;
export const SKIM_STEP = 100;
export const SKIM_LIMIT = 3;
export const skimAward = (meters:number) => 60*clamp(Math.floor(meters/SKIM_STEP),0,3);
export const BEACONS = [
  { name:'WEST INLET', x:-370, z:-13250 },
  { name:'RED SPAN', x:810, z:-14600 },
  { name:'FALLS', x:425, z:-12600 },
] as const;

export function rescueBeacon(time:number,round:number,claimed:number) {
  const wave = Math.floor((time-9)/22);
  if (wave<0 || wave>=BEACONS.length || claimed & (1<<wave)) return;
  const start=9+22*wave;
  const end=start+20;
  if (time>=end) return;
  return { ...BEACONS[(wave+round-1)%BEACONS.length], wave, start, end };
}

export type Beacon = NonNullable<ReturnType<typeof rescueBeacon>>;

export function inRescueZone(f:Fighter, beacon:Beacon) {
  return !f.dead && !f.shield && f.y<=RESCUE_HEIGHT &&
    Math.hypot(f.x-beacon.x,f.z-beacon.z)<=RESCUE_RADIUS;
}
export const STAGES = ['MIRROR LAKE','BRAID RIVER','RED SPAN'] as const;
export const stageIndex=(round:number)=>(round-1)%STAGES.length;
export function arenaSpawn(slot:number,round=1) {
  const stage=stageIndex(round);
  const x=[135,-65,305,130][slot], y=[335,360,315,405][slot], z=[-12100,-12450,-12580,-12810][slot];
  if (stage===1) return {x:x-380,y:y+125,z:z-4660,az:0,el:0};
  if (stage===2) return {x:780-x,y:y+230,z:-27950-z,az:Math.PI,el:0};
  return {x:[135,-10,270,130][slot],y,z,az:0,el:0};
}

export function arenaPosition(f:Fighter,time:number):Vec3 {
  if (time>=0) return [f.x,f.y,f.z];
  const t=clamp(-time/13,0,1);
  return [f.x,f.y+1750*t*t*(3-2*t),f.z-time*180];
}

export function forward(f:Fighter):Vec3 {
  return [Math.sin(f.az)*Math.cos(f.el),Math.sin(f.el),-Math.cos(f.az)*Math.cos(f.el)];
}

export function arenaTarget(f:Fighter,pack:Fighter[],positions:Vec3[],distance:number,round:number,focus=-1) {
  let best=-1, cost=Infinity;
  const look=forward(f);
  for (const p of pack) {
    if (focus>=0 && p.slot!==focus) continue;
    if (p.slot===f.slot || p.dead || p.shield || p.spin>.18) continue;
    const delta=v3.add(positions[p.slot],positions[f.slot],-1);
    const range=v3.len(delta);
    if (range>1450 || range<1) continue;
    const cosine=v3.dot(delta,look)/range;
    const score=1-cosine+range*.000009;
    if (cosine<(f.human ? .955 : .98) || score>=cost || !lineOfSight(positions[f.slot],positions[p.slot])) continue;
    if (passageBlocked(positions[f.slot],positions[p.slot])) continue;
    if (sceneryBlocksView(positions[f.slot],positions[p.slot],distance,round)) continue;
    best=p.slot;
    cost=score;
  }
  return best;
}

export const arenaSpeed=(f:Fighter)=>188+f.thrust*(f.thrust>0 ? 180 : 96);

export function flyArena(f:Fighter,stick:Stick,dt:number,surge:number) {
  const axis = (a:number) => stick.cursor ? Math.sign(a)*Math.max(0,Math.abs(a)-.046)/.954 : a;
  f.dx+=(axis(stick.roll)*105-f.dx)*damp(12,dt);
  f.dy+=(axis(stick.pitch)*84-f.dy)*damp(11,dt);
  f.az+=dt*(f.dx*.013*(1-.46*f.thrust)+f.spinDir*surge*.95);
  f.el+=(f.dy*.012-f.el)*damp(3.7,dt);
  const travel=dt*arenaSpeed(f);
  const [vx,vy,vz]=forward(f);
  f.x+=vx*travel;
  f.z+=vz*travel;
  const floor=heightAt(f.x,f.z)+16;
  const ridge=heightAt(f.x+vx*115,f.z+vz*115);
  // Climb over ridges with a little lead rather than snapping up their faces.
  const assist=clamp((ridge+38-f.y)/108,0,1);
  f.el+=(1.16-f.el)*damp(6*assist,dt);
  f.y=clamp(f.y+vy*travel,floor,5200);
  if (f.y===floor && f.el<0) f.el=0;
}

export function passageSteering(f:Fighter) {
  const [vx,vy,vz]=forward(f);
  for (let d=35;d<=arenaSpeed(f)*1.25;d+=35) {
    const x=f.x+vx*d,z=f.z+vz*d;
    const wall=passageAt(x,f.y+vy*d,z,12);
    if (!wall) continue;
    const side=(wall.x-f.x)*Math.cos(f.az)+(wall.z-f.z)*Math.sin(f.az);
    const bore=Math.abs(vx*wall.sin-vz*wall.cos)>.7 && Math.abs(side)<wall.rx*1.55 && Math.abs(f.y-wall.y)<wall.ry*1.6;
    return {
      roll:bore ? clamp(side/d*1.5,-1,1) : side>0 ? -1 : 1,
      pitch:bore ? clamp((wall.y-f.y)/d*1.6,-1,1) : 1,
    };
  }
}

export function arenaBot(f:Fighter,pack:Fighter[],time:number,round:number,beacon?:Beacon):Stick {
  const steer=passageSteering(f);
  if (steer) return {...steer,boost:false,brake:true,fire:false,missile:false,flare:f.incoming>0};
  // One rival peels off to search. Leave a window for players to respond first.
  if (beacon && time>beacon.start+3 && !f.incoming && f.slot===2+(beacon.wave+round)%2) {
    const dx=beacon.x-f.x, dz=beacon.z-f.z;
    const angle=Math.atan2(dx,-dz)-f.az;
    const turn=Math.atan2(Math.sin(angle),Math.cos(angle));
    const range=Math.hypot(dx,dz);
    return {
      roll:clamp(turn*2.6,-1,1),
      pitch:clamp(Math.atan2(LAKE_LEVEL+60-f.y,range)*1.55,-1,1),
      boost:range>1350 && Math.abs(turn)<.32 && f.reserve>.1,
      brake:Math.abs(turn)>1 || range<360,
      fire:false, missile:false, flare:false,
    };
  }
  let prey:Fighter|undefined, distance=Infinity, cost=Infinity;
  for (const p of pack) {
    if (p.slot===f.slot || p.dead || p.shield) continue;
    const range=Math.hypot(p.x-f.x,p.y-f.y,p.z-f.z);
    const assignment=(f.slot+1+Math.floor(time/7+f.slot*.42)%3)%4;
    const priority=range-(f.slot===1 ? .48 : .12)*p.points
      -(p.slot===assignment ? 580 : 0)-(f.slot===1 && p.human ? 30000 : 0);
    if (priority<cost) { prey=p; distance=range; cost=priority; }
  }
  const phase=time*1.8+f.slot*2+round;
  const dx=(prey?.x ?? 120)-f.x, dz=(prey?.z ?? -13200)-f.z;
  const angle=Math.atan2(dx,-dz)-f.az;
  const turn=Math.atan2(Math.sin(angle),Math.cos(angle));
  // Stagger breaks so the pack can't settle into a permanent turning circle.
  const breakOff=distance<560 && (time+2.3*f.slot)%7<2.3;
  const evading=f.incoming>0 || breakOff;
  const y=(prey?.y ?? 320)+Math.sin(phase*.6)*(evading ? 190 : 60);
  const attack=time>2+f.slot && Math.sin(phase*.7)>-.32;
  return {
    roll:breakOff ? Math.sin(phase)*.28 : clamp(turn*2.3+Math.sin(phase)*(evading ? .75 : .12),-1,1),
    pitch:clamp(Math.atan2(y-f.y,Math.hypot(dx,dz))*1.2,-1,1),
    boost:(breakOff || distance>870 && Math.abs(turn)<.65) && f.reserve>.09,
    brake:!breakOff && distance<490 && Math.abs(turn)>1.1,
    fire:attack && Math.abs(turn)<.3,
    missile:attack && time>7 && distance>300,
    flare:f.incoming>0 && f.incoming<.35 && Math.cos(phase)>.1,
    dodge:f.incoming>0 && f.incoming<.28 && (f.flare || Math.cos(phase)<=.1) ? Math.sign(turn) : 0,
  };
}
