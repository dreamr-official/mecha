import { expect, it } from 'vitest';
import { Clash, clashPos, HEAT_SECONDS,idle } from './clash';
import { arenaSpawn, arenaTarget, forward, BEACONS, RESCUE_BONUS, RESCUE_HEIGHT, rescueBeacon, skimAward, SKIM_LIMIT } from './arena';
import { passageAt } from './passages';
import { overWater } from './terrain';
import { hitsWorld } from './structures';
import { TICK_RATE } from './protocol';

const dt=1/TICK_RATE;

it('builds a lake run from spawn, banks it only after pulling up and preserves it on disconnect',()=>{
  const game=new Clash(true);
  for (const f of game.pack) game.seat(f.slot,'PLAYER');
  const stick={...idle(),pitch:-1,boost:true};
  const inputs=new Map([[0,stick]]);
  for(let i=0;i<3*TICK_RATE;i++) game.step(inputs,dt);
  expect(game.pack[0]).toMatchObject({skim:300,skims:0,points:0});
  const copy=new Clash(true);
  copy.continueSolo(game.frame(),0);
  stick.pitch=1;
  for (const m of [game,copy]) {
    for(let i=0;i<TICK_RATE;i++) m.step(inputs,dt);
    expect(m.pack[0]).toMatchObject({skim:0,skims:1,points:180});
    expect(m.pack[0].reserve).toBeCloseTo(.25);
    expect(m.events.filter(e=>e.type==='skim')).toEqual([{type:'skim',slot:0,points:180}]);
  }
});

it('requires open water, a clean pull-up and an unused run each time',()=>{
  expect([99,100,199,200,300,400].map(skimAward)).toEqual([0,60,60,120,180,180]);
  const game=new Clash(true);
  for (const f of game.pack) game.seat(f.slot,'PLAYER');
  const me=game.pack[0];
  const inputs=new Map([[0,{...idle(),pitch:1}]]);
  for (const [reason,invalid] of Object.entries({shield:{shield:.4},shore:{z:-9400},short:{skim:95},level:{el:-.25}})) {
    Object.assign(me,{x:135,y:65,z:-12400,shield:0,skim:190,el:.6,...invalid});
    game.step(inputs,dt);
    expect(me.skim).toBe(0);
    expect(me.points).toBe(0);
    expect(game.frame().events).toContainEqual({type:'skimMiss',reason,slot:0});
  }
  Object.assign(me,{x:135,y:38,z:-12400,skims:SKIM_LIMIT});
  for(let i=0;i<TICK_RATE;i++) game.step(new Map(),dt);
  expect(me.skim).toBe(0);
  expect(me.points).toBe(0);
  game.restart();
  expect(game.pack[0].skims).toBe(0);
});

it('lets a pilot bank three times but not farm a fourth on the same lake',()=>{
  const game=new Clash(true);
  for (const f of game.pack) game.seat(f.slot,'PILOT');
  const me=game.pack[0];
  const stick={...idle(),pitch:-1};
  const inputs=new Map([[0,stick]]);
  for (let tick=0;tick<9*TICK_RATE;tick++) {
    stick.pitch=me.skim>=105 || (stick.pitch>0 && me.skim>0) || tick>=8*TICK_RATE ? 1 : -1;
    game.step(inputs,dt);
    if (tick===8*TICK_RATE) expect(me).toMatchObject({skims:3,skim:0,points:180});
  }
  expect(me.skims).toBe(3);
  expect(game.events.filter(e=>e.type==='skim')).toHaveLength(3);
  expect(me.points).toBe(180);
});

it('keeps chase brackets and scoring on one eligible pilot even when another crosses the center',()=>{
  const game=new Clash(true);
  for (const f of game.pack) game.seat(f.slot,'ACE');
  const [me,focus,,center]=game.pack;
  Object.assign(focus,{x:me.x-35,y:me.y,z:me.z-240});
  const aim=()=>arenaTarget(me,game.pack,game.pack.map(f=>clashPos(0,f)),0,1,1);
  expect(aim()).toBe(1);
  const input=new Map([[0,{...idle(),focus:1,fire:true}]]);
  game.step(input,dt);
  expect(focus.hp).toBe(92);
  expect(center.hp).toBe(100);
  focus.shield=1;
  expect(aim()).toBe(-1);
  focus.shield=0;
  focus.z=me.z+200;
  expect(aim()).toBe(-1);
  me.cooldown=0;
  const heat=me.heat;
  game.step(input,dt);
  expect(center.hp).toBe(100);
  expect(me.points).toBe(10);
  expect(me.heat).toBeLessThan(heat);
  expect(game.events.filter(e=>e.type==='pulse')).toHaveLength(1);
  game.step(new Map([[0,{...idle(),fire:true}]]),dt);
  expect(center.hp).toBe(92);
});

it('does not signal a scored hit if the target is protected on arrival',()=>{
  const m=new Clash(true);
  Object.assign(m.pack[1],{shield:1,incoming:dt/2,source:0,mid:7});
  m.step(new Map(),dt);
  expect(m.events.map(e=>e.type)).toEqual(['evade']);
  expect(m.pack[0].points).toBe(0);
  expect(m.pack[1].hp).toBe(100);
});

it('recovers from overheat even when held, but releasing cools faster',()=>{
  function cooled(fire:boolean) {
    const m=new Clash(true);
    for (const f of m.pack) m.seat(f.slot,'PILOT');
    const me=m.pack[0];
    Object.assign(me,{hot:true,heat:1});
    const inputs=new Map([[0,{...idle(),fire}]]);
    for (let i=1;i<=3*TICK_RATE;i++) {
      m.step(inputs,dt);
      if (!me.hot) return i;
    }
    throw Error('Still overheated');
  }
  expect(cooled(true)).toBeGreaterThan(cooled(false));
});

it('ties by score, carries the cup through rematches, resets replacements and starts the next cup clean',()=>{
  const m=new Clash(true);
  for (let i=0;i<4;i++) m.seat(i,`ACE${i}`);
  for(let round=1;round<=3;round++){
    m.time=HEAT_SECONDS-dt/2;
    m.pack.forEach((f,i)=>{f.points=[170,160,160,70][i];});
    m.step(new Map(),dt);
    m.step(new Map(),dt);
    expect(m.pack.map(f=>f.cup)).toEqual([round*3,round,round,0]);
    m.restart();
    expect(m.pack[0].points).toBe(0);
  }
  expect(m.pack.every(f=>!f.cup)).toBe(true);
  m.pack[1].cup=3;
  m.seat(1,'NEW');
  expect(m.pack[1].cup).toBe(0);
});

it('starts every stage with space to react before a collision',()=>{
  const m=new Clash(true);
  for (let i=0;i<4;i++) m.seat(i,`ACE${i}`);
  for(let round=1;round<=3;round++){
    for(const f of m.pack) {
      const {x,y,z,az}=arenaSpawn(f.slot,round);
      for(let d=-40;d<850;d+=5) {
        const ahead=z-d*Math.cos(az);
        if (hitsWorld(x,y,ahead,25) || passageAt(x,y,ahead,25)) throw Error(`Unsafe start ${round}:${f.slot} at ${d}m`);
      }
    }
    for(let tick=0;tick<TICK_RATE*3;tick++) m.step(new Map(),dt);
    expect(m.events,`stage ${round}`).toEqual([]);
    expect(m.pack.map(f=>f.hp),`stage ${round}`).toEqual([100,100,100,100]);
    m.restart();
  }
});

it('opens three optional rescue windows over unobstructed water, rotating on rematch',()=>{
  expect(rescueBeacon(8,1,0)).toBeUndefined();
  expect(rescueBeacon(29,1,0)).toBeUndefined();
  expect(rescueBeacon(74,1,0)).toBeUndefined();
  for (const [i,b] of BEACONS.entries()) {
    expect(overWater(b.x,b.z)).toBe(true);
    expect(hitsWorld(b.x,100,b.z,10)).toBe(false);
    expect(rescueBeacon(9+i*22,1,0)).toMatchObject(b);
    expect(rescueBeacon(9,1+i,0)).toMatchObject(b);
  }
});

it('shares a simultaneous low pass, excluding high and shielded pilots, and persists claims offline',()=>{
  const m=new Clash(true);
  m.time=10;
  for (const {slot} of m.pack) {
    m.seat(slot,'ACE');
    Object.assign(m.pack[slot],{x:BEACONS[0].x,z:BEACONS[0].z,y:slot===1 ? RESCUE_HEIGHT+10 : 90,
      shield:slot===2 ? .5 : 0,reserve:.25});
  }
  m.step(new Map(),dt);
  expect(m.pack.map(f=>f.points)).toEqual([RESCUE_BONUS,0,0,RESCUE_BONUS]);
  expect(m.pack[0].reserve).toBe(1);
  expect(m.events.map(e=>e.type)).toEqual(['rescue','rescue']);
  const copy=new Clash(true);
  copy.continueSolo(m.frame(),1);
  copy.pack[1].y=90;
  copy.step(new Map(),dt);
  expect(copy.pack[1].points).toBe(0);
  expect(copy.pack[0].signals).toBe(1);
  copy.restart();
  expect(copy.frame().claimed).toBe(0);
});

it('can reverse over the lake, leave the route and fly back without earning race points',()=>{
  const m=new Clash(true);
  for (const f of m.pack) m.seat(f.slot,'PILOT');
  const me=m.pack[0];
  const input={...idle(),cursor:true,roll:1};
  const sticks=new Map([[0,input]]);
  while (me.az<3.04 && m.time<4) m.step(sticks,dt);
  input.roll=0;
  for (let i=0;i<120;i++) m.step(sticks,dt);
  expect(forward(me)[2]).toBeGreaterThan(.98);
  expect(me.z).toBeGreaterThan(-12000);
  expect(me.x).toBeGreaterThan(330);
  expect(me.points).toBe(0);
  expect(me.signals).toBe(0);
  const solo=new Clash(true);
  solo.continueSolo(m.frame(),0);
  expect(solo.pack[0]).toEqual(me);
  solo.restart();
  expect(solo.pack[0].arena).toBe(true);
  expect(solo.pack[0].az).toBe(0);
});

it('tracks visible rivals at any heading, never behind the jet',()=>{
  const m=new Clash(true);
  m.seat(0,'ACE');
  const me=m.pack[0];
  const pos=m.pack.map(f=>clashPos(0,f));
  expect(arenaTarget(me,m.pack,pos,0,1)).toBe(3);
  me.az=Math.PI;
  expect(arenaTarget(me,m.pack,pos,0,1)).toBe(-1);
  pos[1]=[me.x,me.y,me.z+180];
  expect(arenaTarget(me,m.pack,pos,0,1)).toBe(1);
});

it('breaks up turning circles and contests the match through the final seconds',()=>{
  const m=new Clash(true);
  const inputs=new Map();
  let lateHits=0;
  while (!m.finished) {
    m.step(inputs,dt);
    if(m.time>60) lateHits+=m.events.filter(e=>e.type==='pulse'&&e.target>=0).length;
    m.events.length=0;
  }
  expect(lateHits).toBeGreaterThan(5);
  expect(m.pack.every(f=>f.points>0 && !f.extracted)).toBe(true);
  expect(m.pack.reduce((n,f)=>n+f.kills,0)).toBeGreaterThan(2);
});
