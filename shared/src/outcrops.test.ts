import { expect, it } from 'vitest';
import { Clash, PACE, clashPos, courseDistance, idle, station } from './clash';
import { OUTCROPS, THREAD_BONUS, clearance } from './outcrops';
import { TICK_RATE } from './protocol';
import { trenchLine } from './terrain';
import { hitsWorld } from './structures';

it('keeps a flyable line at the front and back of the pack, even during the collapse', () => {
  const f = new Clash().pack[0];
  for (const o of OUTCROPS) {
    let min = Infinity;
    for (const ahead of [-134,-65,0,65,134]) {
      Object.assign(f,{ ahead, side:o.lane, lift:o.lift });
      for (let gap=-110; gap<=110; gap+=2) {
        const t = (o.d-gap-station(0,f))/PACE;
        const pos = clashPos(t,f);
        if (hitsWorld(...pos,5)) throw Error(`${o.name}: terrain intersects route`);
        min = Math.min(min,clearance(o,...pos,courseDistance(t)));
      }
    }
    expect(min,o.name).toBeGreaterThan(20);
  }
  const ice = OUTCROPS.at(-1)!;
  const x = trenchLine(ice.d)-30;
  expect(clearance(ice,x,226,-ice.d,ice.d-500)).toBeGreaterThan(5);
  expect(clearance(ice,x,226,-ice.d,ice.d)).toBeLessThan(0);
});

it('rewards a clean close pass only once, even across a mid-pass offline handoff', () => {
  const match = new Clash();
  const d = OUTCROPS[0].d;
  match.time = (d-courseDistance(0)-8)/PACE;
  match.seat(0,'ACE');
  Object.assign(match.pack[0],{ side:23, ahead:0, reserve:.05 });
  const inputs = new Map([[0,idle()]]);
  for (let i=0; i<5; i++) match.step(inputs,1/TICK_RATE);
  const solo = new Clash();
  solo.continueSolo(match.frame(),0);
  const me = solo.pack[0];
  const before = me.points;
  for (let i=0; i<34; i++) solo.step(inputs,1/TICK_RATE);
  expect(me.points-before).toBe(THREAD_BONUS);
  expect(me.reserve).toBeGreaterThan(.4);
  expect(me.brushes).toBe(1);
  expect(solo.events.filter(e=>e.slot===0 && e.type==='thread')).toHaveLength(1);
  solo.restart();
  expect(solo.pack[0].brushes).toBe(0);
});

it('charges one impact, not a close pass, for flying through the sandstone', () => {
  const m = new Clash();
  m.seat(0,'ACE');
  const me = m.pack[0];
  const inputs = new Map([[0,idle()]]);
  while (station(m.time,me)<OUTCROPS[0].d+130) m.step(inputs,1/TICK_RATE);
  expect(me.hp).toBe(55);
  expect(me.brushes).toBe(0);
  expect(m.events.filter(e=>e.slot===0 && e.type==='cliff')).toHaveLength(1);
});
