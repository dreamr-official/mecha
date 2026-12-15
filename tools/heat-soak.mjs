// node tools/heat-soak.mjs http://localhost:2567 10 [canyon-clash]
import assert from 'node:assert/strict';
import { Client } from '@colyseus/sdk';
import { once, EventEmitter } from 'node:events';

const [, , url, heats = '2', mode = 'breakaway'] = process.argv;
assert(Number.isSafeInteger(+heats) && +heats > 0);
const client = new Client(url);
const seats = [];
const pending = new Map();
const complete = new EventEmitter();
let start, previous, frames = 0, maxGap = 0, finished = 0;
const totals = { down:0, rescue:0, thread:0, cliff:0, return:0, passage:0, skim:0 };
const cup=[0,0,0,0];

function onFrame(room, slot, frame) {
  if (frame.lobby) {
    if (slot === frame.lobby.host && !start && frame.pack.filter(p => p.human).length === 3) {
      start = performance.now();
      room.send('start', {});
    }
    return;
  }
  const { round, time, pack } = frame;
  if (time < 0) {
    if (slot === frame.director && time < -6) room.send('skip', {});
    return;
  }
  const key = `${round}:${time}`;
  const group = pending.get(key) ?? { frame, slots:new Set() };
  assert.deepEqual(group.frame, frame, `Divergence at ${key}`);
  assert(!group.slots.has(slot), `Repeated frame at ${key}`);
  group.slots.add(slot);
  pending.set(key,group);
  assert(pending.size < 80, 'Frame backlog');
  const phase = time * .49 + slot*2 + round;
  const eagle=mode==='breakaway' && (round-1)%3===0 && slot===0 && time<4.2;
  const lake=mode==='breakaway' && (round-1)%3===0 && slot===2 && time<4.5;
  room.send('stick', lake ? { inputTick: Math.round(time*60), pitch:time<3.6 ? -1 : 1 } :
    { inputTick: Math.round(time*60), roll:eagle ? time<.36 ? -1 : 0 : Math.sin(phase),
    pitch:eagle ? 0 : .62*Math.cos(phase*1.5), fire:true, boost:eagle ? time>.6 && time<3 : Math.sin(phase)>.65,
    brake:!eagle && Math.cos(phase)<-.8, missile:true, flare:pack[slot].incoming>0 });
  if (group.slots.size !== 3) return;
  pending.delete(key);
  assert.equal(round,finished+1);
  const now = performance.now();
  if (previous) maxGap = Math.max(maxGap,now-previous);
  previous = now;
  for (const e of frame.events) {
    if (Object.hasOwn(totals,e.type)) totals[e.type]++;
    if (e.type==='passage') assert(pack[e.slot].passages & (1<<e.index));
    if (e.type==='skim') {
      assert([60,120,180].includes(e.points));
      assert(pack[e.slot].skims>=1 && pack[e.slot].skims<=3);
    }
    if (e.type==='down' && mode==='breakaway') assert(time>0.5,`Spawn collision: ${key} slot ${e.slot}`);
  }
  for (const p of pack) {
    assert.equal(p.human, p.slot<3);
    for (const value of Object.values(p)) if (typeof value === 'number') assert(Number.isFinite(value));
  }
  frames++;
  if (time < 78) return;
  if (mode==='breakaway') {
    if ((round-1)%3===0) cup.fill(0);
    for (const p of pack) cup[p.slot]+=pack.filter(r=>r.points<p.points).length;
    assert.deepEqual(pack.map(p=>p.cup),cup);
  }
  assert.equal(pending.size,0);
  assert(frames >= 1559 && frames <= 1562, `Unexpected snapshot count ${frames}`);
  console.log(JSON.stringify({mode, round, frames, maxGap:Math.round(maxGap), scores:pack.map(p=>p.points),
    elapsed:Math.round((now-start)/1000), totals}));
  frames = maxGap = 0;
  previous = undefined;
  if (++finished === +heats) complete.emit('done');
}

try {
  for (let slot=0; slot<3; slot++) {
    const room = slot ? await client.joinById(seats[0].roomId) : await client.create(mode,{ friends:true });
    seats.push(room);
    room.onMessage('seat', n => assert.equal(n,slot));
    room.onMessage('frame', frame => onFrame(room,slot,frame));
  }
  await once(complete,'done',{signal:AbortSignal.timeout((+heats*90+25)*1000)});
  if (mode==='breakaway' && +heats>=3) {
    assert(totals.passage>0);
    assert(totals.skim>0);
  }
} finally {
  await Promise.all(seats.map(r => r.leave()));
}
