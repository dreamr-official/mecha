import { expect, it } from 'vitest';
import { Clash, idle, station } from './clash';
import { crossingHit, crossingPose, CROSSINGS, ROTOR_X, ROTOR_Y, trainX } from './crossings';
import { trenchLine } from './terrain';
import { TICK_RATE } from './protocol';
import { VIADUCT } from './structures';
import { OUTCROPS } from './outcrops';

it('matches moving hazards to the scene clock and leaves each escape lane open', () => {
  const [ship, tram, mill, train] = CROSSINGS;
  for (const round of [1,2]) {
    for (let offset=-120; offset<=120; offset+=8) {
      for (const [index, obj] of [ship,tram,mill].entries()) {
        const at = obj.d+offset;
        const { x,y,angle } = crossingPose(index,at,round);
        const r = obj === mill ? 136 : 0;
        expect(crossingHit([trenchLine(obj.d)+x+r*Math.cos(angle),y+r*Math.sin(angle),-obj.d],at,round)).toBe(index);
      }
      expect(crossingHit([trainX(train.d+offset),VIADUCT.y+12,-train.d],train.d+offset,round)).toBe(3);
      expect(crossingHit([trenchLine(ship.d),112,-ship.d],ship.d+offset,round)).toBe(-1);
      expect(crossingHit([trenchLine(tram.d),88,-tram.d],tram.d+offset,round)).toBe(-1);
      expect(crossingHit([trenchLine(mill.d)+45,ROTOR_Y,-mill.d],mill.d+offset,round)).toBe(-1);
    }
  }
  expect(crossingHit([trenchLine(mill.d)+ROTOR_X+105,ROTOR_Y,-mill.d],mill.d+200,1)).toBe(-1);
});

it('penalizes flying into the tram once and lets pilots steer around all crossings', () => {
  function race(dodge: boolean) {
    const m = new Clash();
    m.seat(0,'ACE');
    const stick = idle();
    const inputs = new Map([[0,stick]]);
    while (!m.finished) {
      const me = m.pack[0], d = station(m.time,me);
      if (dodge) {
        const approach = CROSSINGS.find(c => d >= c.d-350 && d < c.d+20);
        stick.pitch = approach?.move === 'CLIMB' && me.lift<30 ? 1 :
          approach?.move === 'DIVE' && me.lift>-32 ? -1 : 0;
        stick.roll = approach?.move === 'RIGHT' && me.side<55 ? 1 : 0;
        const cliff = OUTCROPS.find(o => d >= o.d-420 && d < o.d+55);
        if (cliff) {
          const dx = cliff.lane-me.side, dy = cliff.lift-me.lift;
          stick.roll = Math.abs(dx)>10 ? Math.sign(dx) : 0;
          stick.pitch = Math.abs(dy)>10 ? Math.sign(dy) : 0;
        }
      }
      m.step(inputs,1/TICK_RATE);
    }
    return m.events.filter(e => e.slot === 0 && (e.type === 'collision' || e.type === 'cliff' || (e.type === 'down' && e.by === -1)));
  }
  expect(race(false).filter(e => e.type === 'collision' && e.index === 1)).toHaveLength(1);
  expect(race(true)).toEqual([]);
});
