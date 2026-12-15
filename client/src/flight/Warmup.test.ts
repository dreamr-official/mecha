import { expect, it } from 'vitest';
import { clashPos, HEAT_SECONDS, idle, rival, TICK_RATE } from '@mach/shared';
import { FlightCues } from './FlightCues';
import { Warmup } from './Warmup';

function fly(delay:number) {
  const game=new Warmup();
  game.seat(0,'PLAYER');
  const cues=new FlightCues();
  let frame=game.frame();
  const events=[];
  while (!game.finished) {
    const me=frame.pack[0];
    const target=rival(me,frame.pack,frame.pack.map(p=>clashPos(frame.time,p)),frame.time,frame.round);
    const stick={...idle(),fire:frame.time>=delay && target===1 && !me.hot};
    cues.assist(frame,me,stick,!cues.releaseChase);
    game.step(new Map([[0,stick]]),1/TICK_RATE);
    frame=game.frame();
    for (const event of frame.events) {
      events.push(event);
      cues.event(event,frame,0);
    }
  }
  return {game,events};
}

it('gives a new pilot time to read the prompt, then ends after one takedown',()=>{
  const {game,events}=fly(1.5);
  expect(game.pack).toHaveLength(2);
  expect(game.hits).toBe(13);
  expect(game.finishTime).toBeGreaterThan(1.5);
  expect(game.finishTime).toBeLessThan(4);
  expect(game.time-game.finishTime).toBeGreaterThanOrEqual(1.19);
  expect(game.pack[0].hp).toBe(100);
  expect(events.filter(e=>e.type==='down')).toHaveLength(1);
});

it('never wins on chase alone or summons an SOS in a full warm-up',()=>{
  const {game,events}=fly(Infinity);
  expect(game.time).toBe(HEAT_SECONDS);
  expect(game.finishTime).toBe(0);
  expect(game.hits).toBe(0);
  expect(events.some(e=>e.type==='rescue')).toBe(false);
});
