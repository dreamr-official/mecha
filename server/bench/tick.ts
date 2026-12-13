// Cost of the authoritative loop with a full room: `npx tsx server/bench/tick.ts [seconds]`.
import { MAX_BOTS, SNAPSHOT_RATE, TICK_RATE, encodeFire, encodeMissiles, type PilotInput } from '@mach/shared';
import { CombatSystem } from '../src/CombatSystem';
import { World } from '../src/World';

const seconds = Number(process.argv[2]) || 120;
const world = new World();
const combat = new CombatSystem();
world.systems.push(combat);
world.setBots(MAX_BOTS);
const humans = ['a', 'b', 'c'];
humans.forEach((id, i) => world.addPilot(id, id.toUpperCase(), (['phantom', 'viper', 'titan'] as const)[i]));

/** A pilot who turns hard, fires in bursts and launches missiles, to keep rounds and missiles in the air. */
function input(tick: number, i: number): PilotInput {
  const t = tick / TICK_RATE + i * 7;
  return {
    pitch: 0.5 * Math.sin(t * 0.7), roll: 0.8 * Math.sin(t * 0.4), yaw: 0, throttle: 0.9,
    boost: Math.sin(t * 0.1) > 0.5, brake: false, fire: Math.sin(t * 0.9) > 0, missile: tick % 300 === i * 40, flare: tick % 420 === 0,
  };
}

const every = TICK_RATE / SNAPSHOT_RATE;
const ms: number[] = [];
let bytes = 0;
for (let n = 0; n < seconds * TICK_RATE; n++) {
  const t0 = performance.now();
  humans.forEach((id, i) => world.pushInput(id, { seq: n + 1, viewTick: world.tick - 6, input: input(n, i) }));
  world.step();
  if (world.tick % every === 0) {
    const body = world.snapshotBody();
    for (const id of humans) bytes += world.snapshotFor(id, body).byteLength;
    const missiles = combat.missileRecords();
    if (missiles) bytes += encodeMissiles(world.tick, missiles).byteLength * humans.length;
  }
  const shots = combat.drainShots();
  if (shots.length) bytes += encodeFire(shots.slice(0, 255)).byteLength * humans.length;
  bytes += JSON.stringify(world.drainEvents()).length * humans.length;
  world.rosterDirty = false;
  ms.push(performance.now() - t0);
}
ms.splice(0, TICK_RATE * 2); // JIT warm-up
ms.sort((a, b) => a - b);
const mean = ms.reduce((a, b) => a + b, 0) / ms.length;
const at = (q: number) => ms[Math.min(ms.length - 1, Math.floor(q * ms.length))];
const f = (v: number) => v.toFixed(3);
console.log(`${world.pilots.size} aircraft, ${seconds} s at ${TICK_RATE} Hz`);
console.log(`ms per tick: mean ${f(mean)}  p50 ${f(at(0.5))}  p99 ${f(at(0.99))}  max ${f(at(1))}  (budget ${f(1000 / TICK_RATE)})`);
console.log(`simulation alone: ${f((mean * TICK_RATE) / 10)} % of one core; payload ${(bytes / seconds / humans.length / 1024).toFixed(1)} kB/s per client`);
