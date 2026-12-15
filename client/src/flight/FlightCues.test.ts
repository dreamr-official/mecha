import { expect, it } from 'vitest';
import { Clash, idle, type ClashEvent } from '@mach/shared';
import { bearing, FlightCues } from './FlightCues';

const hit=(slot:number,target=0):ClashEvent=>({type:'pulse',slot,target,shot:1,origin:[0,0,0],end:[0,0,0]});

it('keeps lake coaching local and temporary without replacing the attacker',()=>{
  const cues=new FlightCues();
  const frame=new Clash(true).frame();
  cues.event(hit(2),frame,0);
  cues.event({type:'skimMiss',slot:1,reason:'short'},frame,0);
  expect(cues.lakeHint(0)).toBe('');
  cues.event({type:'skimMiss',slot:0,reason:'shore'},frame,0);
  expect(cues.lakeHint(1)).toContain('SHORE');
  expect(cues.attacker(frame,frame.pack[0])).toBe(frame.pack[2]);
  expect(cues.lakeHint(2)).toBe('');
  cues.reset();
  expect(cues.lakeHint(0)).toBe('');
});

it('starts with the bracketed pilot unless hit, then keeps focus until release',()=>{
  const game=new Clash(true);
  game.seat(0,'ACE');
  const frame=game.frame();
  const [me]=frame.pack;
  const cues=new FlightCues();
  const stick=idle();
  cues.assist(frame,me,stick,true);
  expect(cues.chasing).toBe(3);
  expect(stick.focus).toBe(3);
  cues.assist(frame,me,stick,false);
  expect(stick.focus).toBeUndefined();
  cues.event(hit(1),frame,0);
  cues.assist(frame,me,stick,true);
  expect(stick.focus).toBe(1);
});

it('points at the attacker relative to the nose, including behind and across the wrap',()=>{
  const [me,f]=new Clash(true).pack;
  Object.assign(f,{x:me.x,y:me.y,z:me.z+200});
  expect(bearing(me,f,0,0).label).toBe('BEHIND');
  expect(bearing(me,f,0,Math.PI*5).label).toBe('AHEAD');
  f.x-=200;
  f.y+=180;
  expect(bearing(me,f,0,0).label).toBe('REAR LEFT HIGH');
  expect(bearing(me,f,0,Math.PI).label).toBe('FRONT RIGHT HIGH');
  const [back,front]=new Clash().pack;
  Object.assign(back,{side:front.side,lift:front.lift});
  expect(bearing(front,back,1,0).label).toBe('BEHIND');
});

it('chases the actual attacker on request without changing action buttons or switching mid-turn',()=>{
  const frame=new Clash(true).frame();
  const [me,a,b]=frame.pack;
  Object.assign(a,{x:me.x-300,z:me.z+250,y:me.y+60});
  const cues=new FlightCues();
  cues.event(hit(1),frame,0);
  const stick={...idle(),cursor:true,fire:true};
  cues.assist(frame,me,stick,true);
  expect(stick).toMatchObject({roll:-1,brake:true,fire:true,missile:false,flare:false,cursor:false});
  expect(stick.pitch).toBeGreaterThan(0);
  frame.time+=.1;
  cues.event(hit(2),frame,0);
  cues.assist(frame,me,stick,true);
  expect(cues.chasing).toBe(a.slot);
  cues.event({type:'down',slot:a.slot,by:0,pos:[0,0,0]},frame,0);
  const manual={...idle(),roll:.25};
  cues.assist(frame,me,manual,true);
  expect(cues.chasing).toBe(-1);
  expect(cues.releaseChase).toBe(true);
  cues.assist(frame,me,manual,false);
  expect(manual).toEqual({...idle(),roll:.25});
  cues.assist(frame,me,manual,true);
  expect(cues.chasing).toBe(b.slot);
});

it('leaves steering manual after override until a fresh chase press',()=>{
  const frame=new Clash(true).frame();
  const me=frame.pack[0];
  const cues=new FlightCues();
  cues.assist(frame,me,idle(),true);
  expect(cues.chasing).toBeGreaterThan(0);
  const manual={...idle(),roll:1};
  cues.assist(frame,me,manual,true,true);
  expect(manual).toEqual({...idle(),roll:1});
  const coast=idle();
  cues.assist(frame,me,coast,true);
  expect(coast).toEqual(idle());
  expect(cues.releaseChase).toBe(true);
  cues.assist(frame,me,coast,false);
  cues.assist(frame,me,coast,true);
  expect(cues.chasing).toBeGreaterThan(0);
});

it('does not assist a race, a countdown, or an unavailable pack',()=>{
  for (const arena of [true,false]) {
    const frame=new Clash(arena).frame();
    const cues=new FlightCues();
    const stick=idle();
    frame.time=arena ? -1 : 1;
    cues.assist(frame,frame.pack[0],stick,true);
    expect(cues.chasing).toBe(-1);
    frame.time=1;
    frame.pack.forEach(f=>f.shield=1);
    cues.assist(frame,frame.pack[0],stick,true);
    expect(stick).toEqual(idle());
    expect(cues.chasing).toBe(-1);
  }
});

it('counts rapid confirmed hits, not misses, and resets the tally after a break',()=>{
  const frame=new Clash(true).frame();
  const cues=new FlightCues();
  for (const target of [2,-1,2]) cues.event(hit(0,target),frame,0);
  expect(cues.streak).toBe(2);
  frame.time+=.6;
  cues.event(hit(0,2),frame,0);
  expect(cues.streak).toBe(1);
  cues.reset();
  expect(cues.streak).toBe(0);
});

it('tracks actual hits, gives incoming warnings priority and expires on game time',()=>{
  const frame=new Clash(true).frame();
  const [me,a,b,c]=frame.pack;
  const cues=new FlightCues();
  cues.event(hit(1,-1),frame,0);
  cues.event(hit(1,2),frame,0);
  expect(cues.attacker(frame,me)).toBeUndefined();
  cues.event(hit(3),frame,0);
  expect(cues.attacker(frame,me)).toBe(c);
  frame.time+=.3;
  cues.event(hit(2),frame,0);
  expect(cues.attacker(frame,me)).toBe(b);
  Object.assign(me,{source:1,incoming:1});
  expect(cues.attacker(frame,me)).toBe(a);
  me.incoming=0;
  cues.event({type:'down',slot:2,by:3,pos:[0,0,0]},frame,0);
  expect(cues.attacker(frame,me)).toBe(c);
  frame.time+=1.5;
  expect(cues.attacker(frame,me)).toBeUndefined();
});

it('distinguishes crashes, takedowns and respawns without carrying over damage cues',()=>{
  const frame=new Clash(true).frame();
  const cues=new FlightCues();
  cues.event({type:'burst',slot:2,target:0,pos:[0,0,0],mid:1},frame,0);
  expect(cues.attacker(frame,frame.pack[0])).toBe(frame.pack[2]);
  cues.event({type:'down',slot:0,by:2,pos:[0,0,0]},frame,0);
  expect(cues.loss).toContain(frame.pack[2].name);
  cues.event({type:'return',slot:0},frame,0);
  expect(cues.loss).toBe('');
  expect(cues.attacker(frame,frame.pack[0])).toBeUndefined();
  cues.event({type:'down',slot:0,by:-1,pos:[0,0,0]},frame,0);
  expect(cues.loss).toBe('CRASH');
});
