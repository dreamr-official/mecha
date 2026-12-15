import { describe, expect, it } from 'vitest';
import {
  AIRCRAFT, MAX_BOTS, TICK_RATE, createFlightState, flightPathClear, decodeInput, decodeSnapshot, encodeInput, heightAt, neutralInput, quantizeInput, spawnState, stepFlight,
  type FlightState, type PilotInput,
} from '@mach/shared';
import { Reconciler } from '../../client/src/net/Reconciler';
import { RemoteBuffer } from '../../client/src/net/RemoteBuffer';
import { World } from './World';

const DT = 1 / TICK_RATE;
const spec = AIRCRAFT.phantom;

/** Hard manoeuvring: rolls, pulls, boosts. */
function pilotInput(tick: number): PilotInput {
  const t = tick / 60;
  return quantizeInput({
    ...neutralInput(), pitch: Math.sin(t * 1.3) * 0.5 + 0.3, roll: Math.sin(t * 2.1), yaw: Math.cos(t * 0.7) * 0.4,
    throttle: 0.9, boost: Math.sin(t * 0.5) > 0.3, brake: false,
  });
}

/** In-order delayed delivery, in ticks. */
class Pipe<T> {
  private q: { at: number; m: T }[] = [];
  private last = 0;
  send(now: number, delay: number, m: T) {
    this.last = Math.max(this.last, now + delay);
    this.q.push({ at: this.last, m });
  }
  receive(now: number): T[] {
    const out: T[] = [];
    while (this.q.length && this.q[0].at <= now) out.push(this.q.shift()!.m);
    return out;
  }
}

/** One client flying against a World through a simulated link. */
function fly(ticks: number, delay: (tick: number, dir: 'up' | 'down') => number) {
  const world = new World();
  world.addPilot('a', 'A', 'phantom');
  const up = new Pipe<Uint8Array>();
  const down = new Pipe<Uint8Array>();
  const rec = new Reconciler();
  let flight: FlightState = createFlightState([0, 3000, 0]);
  let maxSmoothedOffset = 0;
  const step = (s: FlightState, i: PilotInput) => stepFlight(s, i, spec, DT);
  for (let tick = 0; tick < ticks; tick++) {
    // Client: predict, record, send, reconcile against the newest snapshot.
    const input = pilotInput(tick);
    step(flight, input);
    const seq = rec.record(input, flight);
    up.send(tick, delay(tick, 'up'), encodeInput({ seq, viewTick: tick, input }));
    const snaps = down.receive(tick);
    if (snaps.length) {
      const snap = decodeSnapshot(snaps[snaps.length - 1])!;
      const fixed = rec.reconcile(snap.ack, snap.self!, flight, step);
      if (fixed) flight = fixed;
    }
    maxSmoothedOffset = Math.max(maxSmoothedOffset, Math.hypot(...rec.offsetPos));
    rec.decay(DT);
    // Server.
    for (const bytes of up.receive(tick)) world.pushInput('a', decodeInput(bytes, world.tick)!);
    world.step();
    if (world.tick % 2 === 0) down.send(tick, delay(tick, 'down'), world.snapshotFor('a'));
  }
  return { world, rec, flight, maxSmoothedOffset };
}

describe('prediction and reconciliation', () => {
  it('needs only the initial correction on a clean link', () => {
    const { rec, world } = fly(1200, () => 0);
    // One to sync on join, plus one per terrain crash (the respawn point is the server's call).
    expect(rec.corrections).toBeLessThanOrEqual(1 + world.pilots.get('a')!.deaths);
  });

  it('stays exact under 200 ms round trip with jitter', () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const { rec, world, flight } = fly(2400, () => 6 + Math.floor(rand() * 4));
    // Join sync, then possibly a few when jitter empties the server's input queue for long.
    expect(rec.corrections).toBeLessThanOrEqual(3 + world.pilots.get('a')!.deaths);
    // The prediction is ahead of the server by the unacknowledged inputs only.
    const server = world.pilots.get('a')!;
    const lead = rec.seq - server.ack;
    expect(lead).toBeGreaterThan(0);
    expect(lead).toBeLessThan(30);
    expect(Math.hypot(flight.pos[0] - server.flight.pos[0], flight.pos[1] - server.flight.pos[1], flight.pos[2] - server.flight.pos[2])).toBeLessThan(lead * DT * 700);
  });

  it('recovers from a half-second stall without a visible pop', () => {
    const { rec, world, flight, maxSmoothedOffset } = fly(1800, (tick, dir) => (dir === 'up' && tick > 600 && tick < 604 ? 36 : 3));
    expect(rec.corrections).toBeGreaterThan(1);
    // Whatever was blended stayed within the snap limit...
    expect(maxSmoothedOffset).toBeLessThanOrEqual(40);
    // ...and afterwards prediction is exact again: replaying from the server lands on the client.
    const server = world.pilots.get('a')!;
    expect(rec.seq - server.ack).toBeLessThan(12);
    expect(Math.hypot(...rec.offsetPos)).toBeLessThan(0.01);
    expect(Number.isFinite(flight.pos[0])).toBe(true);
  });
});

describe('remote interpolation', () => {
  it('tracks a manoeuvring aircraft to well under a metre between 30 Hz snapshots', () => {
    const world = new World();
    world.addPilot('a', 'A', 'phantom');
    const truth: FlightState['pos'][] = [];
    const buffer = new RemoteBuffer();
    let seq = 0;
    let worst = 0;
    let respawnedAt = -100;
    for (let tick = 0; tick < 1200; tick++) {
      world.pushInput('a', { seq: ++seq, viewTick: tick, input: pilotInput(tick) });
      const deaths = world.pilots.get('a')!.deaths;
      world.step();
      if (world.pilots.get('a')!.deaths !== deaths) respawnedAt = world.tick;
      truth[world.tick] = [...world.pilots.get('a')!.flight.pos];
      if (world.tick % 2 === 0) {
        const snap = decodeSnapshot(world.snapshotFor('b'))!;
        buffer.push(snap.tick, snap.entities[0]);
      }
      const at = world.tick - 5; // rendered ~83 ms in the past
      const s = at > 2 && Math.abs(at - respawnedAt) > 3 ? buffer.sample(at) : null;
      if (s) worst = Math.max(worst, Math.hypot(s.pos[0] - truth[at][0], s.pos[1] - truth[at][1], s.pos[2] - truth[at][2]));
    }
    expect(worst).toBeLessThan(0.25);
  });

  it('dead-reckons briefly past the newest snapshot, then holds', () => {
    const buffer = new RemoteBuffer();
    buffer.push(100, { slot: 0, alive: true, pos: [0, 1000, 0], quat: [0, 0, 0, 1], vel: [0, 0, -300], angVel: [0, 0, 0], thrust: 1, boost: 0, hp: 100 });
    expect(buffer.sample(90)!.pos[2]).toBe(0); // before the only snapshot: hold it
    expect(buffer.sample(106)!.pos[2]).toBeCloseTo(-30, 5);
    expect(buffer.sample(400)!.pos[2]).toBeCloseTo(-75, 5);
  });

  it('cuts instead of sweeping across the map on respawn', () => {
    const buffer = new RemoteBuffer();
    const e = { slot: 0, alive: true, quat: [0, 0, 0, 1] as [number, number, number, number], vel: [0, 0, -300] as [number, number, number], angVel: [0, 0, 0] as [number, number, number], thrust: 1, boost: 0, hp: 100 };
    buffer.push(100, { ...e, pos: [0, 1000, 0] });
    buffer.push(102, { ...e, pos: [5000, 1000, 0] });
    const x = buffer.sample(100.6)!.pos[0];
    expect(x === 0 || x === 5000).toBe(true);
  });
});

describe('world', () => {
  it('spawns and respawns humans and bots with a clear flight path', () => {
    const world = new World();
    world.addPilot('a', 'A', 'viper');
    world.addPilot('b', 'B', 'titan');
    world.setBots(MAX_BOTS);
    for (const p of world.pilots.values()) expect(flightPathClear(p.flight, p.aircraft)).toBe(true);
    for (const p of [...world.pilots.values()]) {
      world.damage(p.id, 1e9);
      expect(p.alive).toBe(true);
      expect(flightPathClear(p.flight, p.aircraft)).toBe(true);
    }
  });

  it('launches a joining pilot fast and level from the slot spawn the client also computes', () => {
    const world = new World();
    const a = world.addPilot('a', 'A', 'viper')!;
    world.addPilot('b', 'B', 'titan');
    const b = world.pilots.get('b')!;
    expect(a.flight).toEqual(spawnState(0, 'viper', true));
    expect(b.flight).toEqual(spawnState(1, 'titan', true));
    expect(a.flight.boost).toBe(1);
    expect(Math.hypot(...a.flight.vel)).toBeCloseTo(AIRCRAFT.viper.maxSpeed, 3);
    expect(Math.hypot(a.flight.pos[0] - b.flight.pos[0], a.flight.pos[2] - b.flight.pos[2])).toBeGreaterThan(1000);
    world.setBots(1);
    const bot = [...world.pilots.values()].find((p) => p.ai)!;
    expect(bot.flight.boost).toBe(0);
  });

  it('assigns slots, holds a dropped pilot in the air and frees the slot on leave', () => {
    const world = new World();
    expect(world.addPilot('a', 'A', 'phantom')!.slot).toBe(0);
    expect(world.addPilot('b', 'B', 'viper')!.slot).toBe(1);
    expect(world.addPilot('c', 'C', 'titan')!.slot).toBe(2);
    expect(world.addPilot('d', 'D', 'ghost')).toBeNull();
    world.setConnected('b', false);
    for (let i = 0; i < 60 * 30; i++) world.step();
    expect(world.pilots.get('b')!.deaths).toBe(0);
    world.removePilot('b');
    expect(world.addPilot('d', 'D', 'ghost')!.slot).toBe(1);
    expect(world.drainEvents().map((e) => e.type)).toContain('dropped');
  });

  it('flies AI aircraft for five minutes without hitting the ground', () => {
    const world = new World();
    world.setBots(3);
    expect(world.roster().map((p) => p.slot)).toEqual([3, 4, 5]);
    for (let i = 0; i < 60 * 300; i++) world.step();
    for (const p of world.pilots.values()) expect(p.deaths).toBe(0);
    world.setBots(1);
    expect(world.roster()).toHaveLength(1);
  });

  it('rewinds aircraft poses for lag compensation and applies damage', () => {
    const world = new World();
    world.setBots(2);
    const seen: number[] = [];
    for (let i = 0; i < 40; i++) {
      world.step();
      seen[world.tick - 1] = world.pilots.get('ai-0')!.flight.pos[0];
    }
    expect(world.rewind(25).get(3)!.pos[0]).toBe(seen[25]);
    expect(world.rewind(-100).get(3)!.pos[0]).toBe(seen[0]);
    expect(world.damage('ai-0', 30, 'ai-1')).toBe(false);
    expect(world.damage('ai-0', 500, 'ai-1')).toBe(true);
    expect(world.pilots.get('ai-1')!.kills).toBe(1);
    expect(world.pilots.get('ai-0')!.hp).toBe(AIRCRAFT.viper.hp);
    const types = world.drainEvents().map((e) => e.type);
    expect(types.filter((t) => t === 'destroyed')).toHaveLength(1);
    expect(types.at(-1)).toBe('spawn');
  });

  it('gives a terrain crash to whoever damaged the pilot in the last 8 s, and to nobody after that', () => {
    const crash = (wait: number) => {
      const world = new World();
      world.addPilot('a', 'A', 'phantom');
      world.addPilot('b', 'B', 'viper');
      world.damage('a', 10, 'b');
      world.tick += wait * TICK_RATE;
      const a = world.pilots.get('a')!;
      a.flight.pos[1] = heightAt(a.flight.pos[0], a.flight.pos[2]) - 50;
      world.pushInput('a', { seq: 1, viewTick: world.tick, input: neutralInput() });
      world.step();
      const destroyed = world.drainEvents().find((e) => e.type === 'destroyed');
      return { by: destroyed && 'by' in destroyed ? destroyed.by : 'none', kills: world.pilots.get('b')!.kills, deaths: a.deaths };
    };
    expect(crash(5)).toEqual({ by: 'b', kills: 1, deaths: 1 });
    expect(crash(9)).toEqual({ by: undefined, kills: 0, deaths: 1 });
  });

  it('ignores replayed and stale inputs', () => {
    const world = new World();
    world.addPilot('a', 'A', 'phantom');
    world.pushInput('a', { seq: 5, viewTick: 0, input: neutralInput() });
    world.pushInput('a', { seq: 5, viewTick: 0, input: neutralInput() });
    world.pushInput('a', { seq: 3, viewTick: 0, input: neutralInput() });
    expect(world.pilots.get('a')!.queue).toHaveLength(1);
  });
});

describe('lag simulator', () => {
  it('delays messages but never reorders them, even when timers fire out of order', async () => {
    const { LagSim } = await import('../../client/src/net/LagSim');
    let now = 0;
    const timers: { at: number; fn: () => void }[] = [];
    let seed = 3;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const sim = new LagSim(() => now, (fn, ms) => void timers.push({ at: now + Math.floor(ms), fn }), rand);
    sim.settings = { latency: 100, jitter: 40, loss: 5 };
    const got: number[] = [];
    const sentAt: number[] = [];
    for (let i = 0; i < 500; i++) {
      now = i * 16.67;
      // Fire due timers newest-first: the worst order a browser could pick.
      for (const t of timers.filter((t) => t.at <= now).reverse()) { timers.splice(timers.indexOf(t), 1); t.fn(); }
      if (i < 400) { sentAt[i] = now; sim.schedule('up', () => { got.push(i); expect(now - sentAt[i]).toBeGreaterThanOrEqual(49); }); }
      expect(timers.length).toBeLessThanOrEqual(1); // one pending timer, however long the queue
    }
    expect(got).toEqual([...Array(400).keys()]);
  });
});
