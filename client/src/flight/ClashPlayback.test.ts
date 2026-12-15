import { expect, it } from 'vitest';
import { Clash, HEAT_SECONDS, idle, TICK_RATE, type Stick } from '@mach/shared';
import { ClashPlayback } from './ClashPlayback';

const dt = 1 / TICK_RATE;

it('sends focus changes immediately, including release between scheduled sends',()=>{
  const game=new Clash(true);
  game.seat(0,'ACE');
  const playback=new ClashPlayback();
  const sent:number[]=[];
  for (const focus of [undefined,undefined,1,1,undefined]) {
    playback.push(game.frame());
    playback.advance(0,{...idle(),focus},dt,tick=>sent.push(tick));
    game.step(new Map(),dt);
  }
  expect(sent).toEqual([1,2,3,4,5]);
});

it('responds on the first tick, reconciles with delayed inputs and never predicts score or damage', () => {
  const server = new Clash();
  server.seat(0, 'ACE');
  const playback = new ClashPlayback();
  const delivered = [server.frame()];
  playback.push(delivered[0]);
  const inputs = new Map<number, Stick>();
  const wire: { tick: number; stick: Stick }[] = [];
  const frames: ReturnType<typeof server.frame>[] = [];
  let time = 0;
  let stalls = 0;
  let score = 0;
  let seen = 0;
  for (let tick = 1; tick <= 420; tick++) {
    // 67 ms each way, batching some snapshots and delaying others.
    while (wire.length && wire[0].tick <= tick - 4) {
      const msg = wire.shift()!;
      server.pack[0].inputTick = msg.tick;
      inputs.set(0, msg.stick);
    }
    server.step(inputs, dt);
    if (tick % 3 === 0) frames.push(server.frame());
    if (tick % 10 !== 0) while (frames.length && frames[0].time <= (tick - 4) * dt) {
      const frame = frames.shift()!;
      score = frame.pack[0].points;
      delivered.unshift(frame);
      playback.push(frame);
    }
    const stick = { ...idle(), roll: tick < 32 ? 1 : tick < 63 ? -1 : 0, fire: tick < 64 };
    const view = playback.advance(0, stick, dt, seq => wire.push({ tick: seq, stick }))!;
    if (tick === 1) {
      expect(view.pack[0].side).toBeGreaterThan(0);
      expect(view.pack[0].points).toBe(0);
    }
    if (tick > 40 && view.time === time) stalls++;
    expect(view.time).toBeGreaterThanOrEqual(time);
    const authoritative = delivered.find(f => f.time <= view.time + 1e-6)!.pack[0];
    expect(view.pack[0].points).toBe(authoritative.points);
    expect(view.pack[0].hp).toBe(authoritative.hp);
    if (tick > 100) expect(Math.abs(view.pack[0].side - server.pack[0].side)).toBeLessThan(4);
    time = view.time;
    seen += view.events.filter(e => e.type === 'pulse' && e.slot === 0).length;
  }
  expect(stalls).toBeLessThan(3);
  expect(seen).toBeGreaterThan(4);
  expect(score).toBeGreaterThan(0);
  expect(delivered.some(f => f.events.some(e => e.type === 'cliff' && e.slot === 0))).toBe(true);
});

it('lets queued snapshots catch up after an expensive draw without blocking on a silent server', () => {
  const playback = new ClashPlayback();
  const server = new Clash();
  function receive(time: number) {
    server.time = time;
    playback.push(server.frame());
    return playback.advance(0, idle(), dt, () => {})!;
  }
  receive(27);
  expect(playback.deferDraw(1000)).toBe(false);
  receive(27.05);
  expect(playback.deferDraw(1590)).toBe(true);
  for (let i = 2; i <= 11; i++) {
    server.time = 27 + i * .05;
    playback.push(server.frame());
  }
  expect(receive(27.6).time).toBeCloseTo(27.55);
  expect(playback.deferDraw(1610)).toBe(false);
  expect(playback.deferDraw(2000)).toBe(true);
  expect(playback.deferDraw(2100)).toBe(false);
  playback.reset();
  receive(29);
  expect(playback.deferDraw(5500)).toBe(false);
});

it('cuts to a new heat or reconnect and emits each event only once', () => {
  const playback = new ClashPlayback();
  const server = new Clash();
  server.seat(0, 'ACE');
  const step = () => playback.advance(0, idle(), dt, () => {})!;
  server.time = HEAT_SECONDS;
  server.events.push({ type: 'return', slot: 0 });
  playback.push(server.frame());
  expect(step().events).toHaveLength(1);
  expect(step().events).toHaveLength(0);
  expect(step().time).toBe(HEAT_SECONDS);
  server.restart();
  playback.push(server.frame());
  expect(step().time).toBe(0);
  playback.reset();
  expect(step()).toBeUndefined();
  server.time = 24;
  playback.push(server.frame());
  expect(step().time).toBe(24);
});
