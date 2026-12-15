import { Client } from '@colyseus/sdk';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

// Exercise the production WebSocket service without drawing three copies of the world.
const client = new Client(process.argv[2] ?? 'http://localhost:2567');
const arena = process.argv.includes('--arena');
const mode = arena ? 'breakaway' : 'canyon-clash';
const rooms = new Set();
async function watch(join) {
  const room = await join;
  rooms.add(room);
  const pilot = { room, frames: [], arrivals: [] };
  room.onMessage('seat', slot => { pilot.slot = slot; });
  room.onMessage('frame', frame => {
    pilot.frames.push(frame);
    if (frame.time > 0) pilot.arrivals.push(performance.now());
  });
  return pilot;
}
async function until(check, label, timeout = 7000) {
  const start = performance.now();
  while (!check()) {
    assert(performance.now() - start < timeout, label);
    await wait(25);
  }
}
async function leave(pilot) {
  await pilot.room.leave();
  rooms.delete(pilot.room);
}

try {
  const host = await watch(client.create(mode, { friends: true }));
  const id = host.room.roomId;
  const join = (aircraft = 'phantom') => watch(client.joinById(id, { aircraft }));
  const guest = await join();
  const open = await watch(client.joinOrCreate(mode));
  assert.notEqual(open.room.roomId, id, 'Quick play entered private lobby');
  await leave(open);
  const third = await join('titan');
  await assert.rejects(join);
  await until(() => third.frames.at(-1)?.lobby?.host === 0, 'Lobby not received');
  guest.room.send('start', {});
  await wait(500);
  assert.equal(third.frames.at(-1).lobby.countdown, 0);
  await leave(host);
  await until(() => guest.frames.at(-1)?.lobby?.host === guest.slot, 'Host did not transfer');
  const replacement = await join();
  const pilots = [replacement, guest, third];
  await until(() => pilots.every(p => p.frames.at(-1)?.pack.filter(f => f.human).length === 3), 'Seats missing');
  assert.deepEqual(pilots.map(p => p.slot), [0, 1, 2]);
  for (const p of pilots) assert.equal(p.frames.at(-1).pack[2].aircraft, 'titan');
  guest.room.send('start', {});
  await until(() => pilots.every(p => p.frames.at(-1)?.director===guest.slot), 'Prologue never started');
  third.room.send('skip',{});
  await wait(300);
  assert(pilots.every(p => p.frames.at(-1).time < -50));
  guest.room.send('skip',{});
  await until(() => pilots.every(p => p.frames.at(-1).time > 0), 'Heat did not start', 12000);
  for (const p of pilots) {
    assert(p.frames.some(f => f.lobby?.countdown > 0));
    assert(p.frames.some(f => !f.lobby && f.time < 0));
    assert.equal(p.frames.at(-1).pack[0].arena,arena);
    p.room.send('stick', { fire: p.slot === 0, missile: !arena && p.slot === 0, inputTick: 1,
      cursor: arena, roll: arena && p.slot===1 ? -.8 : 0 });
  }
  await until(() => pilots.every(p => p.frames.at(-1).time >= 5), 'Heat stalled', 9000);
  for (const p of pilots) {
    const frames = p.frames.filter(f => f.time > 0 && f.time < 5);
    assert(frames.some(f => f.pack[0].points > 0 && f.pack[0].inputTick === 1));
    if (arena) assert(frames.some(f => f.pack[1].az < -Math.PI));
    assert(frames.some(f => f.events.some(e => e.type === 'down')));
    assert(frames.some(f => f.events.some(e => e.type === 'return')));
    assert.deepEqual(frames, guest.frames.filter(f => f.time > 0 && f.time < 5));
  }
  const gaps = guest.arrivals.slice(1).map((t,i) => t - guest.arrivals[i]).sort((a,b) => a-b);
  console.log(`Three pilots synchronized. Local snapshot gaps: p50 ${gaps[Math.floor(gaps.length * .5)].toFixed(1)} ms, p95 ${gaps[Math.floor(gaps.length * .95)].toFixed(1)} ms, max ${gaps.at(-1).toFixed(1)} ms.`);
  let reconnected = false;
  third.room.onReconnect(() => { reconnected = true; });
  const before = third.frames.at(-1);
  void third.room.leave(false);
  await until(() => reconnected && third.frames.at(-1).time > before.time, 'Guest failed to reconnect');
  assert.equal(third.slot, 2);
  assert.equal(third.frames.at(-1).round, before.round);
  assert.equal(third.frames.at(-1).pack[2].aircraft, 'titan');
  console.log('Guest reconnected to the same seat and heat.');
} finally {
  await Promise.all([...rooms].map(r => r.leave()));
}
