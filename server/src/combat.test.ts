import { describe, expect, it } from 'vitest';
import {
  NO_SLOT, TICK_RATE, decodeFire, decodeMissiles, encodeFire, encodeMissiles, neutralInput,
  type FireRecord, type GameEvent, type MissileRecord,
} from '@mach/shared';
import { CombatSystem } from './CombatSystem';
import { World } from './World';

function room(bots = 0) {
  const world = new World();
  const combat = new CombatSystem();
  world.systems.push(combat);
  world.setBots(bots);
  return { world, combat };
}

/** Puts `b` straight ahead of `a`, both flying level along -Z. */
function lineUp(world: World, a: string, b: string, range: number) {
  const pa = world.pilots.get(a)!, pb = world.pilots.get(b)!;
  for (const p of [pa, pb]) {
    p.flight.quat = [0, 0, 0, 1];
    p.flight.vel = [0, 0, -220];
    p.flight.angVel = [0, 0, 0];
  }
  pa.flight.pos = [0, 2500, 0];
  pb.flight.pos = [0, 2500, -range];
}

describe('combat wire messages', () => {
  it('round-trips cannon rounds', () => {
    const shots: FireRecord[] = [
      { slot: 2, shot: 70001, tick: 123456, seed: 65535, origin: [1.5, 2000.25, -3], vel: [-900, 12.5, 30] },
      { slot: 5, shot: 1, tick: 0, seed: 0, origin: [0, 0, 0], vel: [0, 0, -1100] },
    ];
    expect(decodeFire(encodeFire(shots))).toEqual(shots);
    expect(decodeFire(encodeFire([]))).toEqual([]);
    expect(decodeFire(encodeFire(shots).subarray(0, 40))).toBeNull();
  });

  it('round-trips missiles within quantisation', () => {
    const list: MissileRecord[] = [{ mid: 9, owner: 0, target: NO_SLOT, pos: [10, 20, 30], vel: [600.03, -12.5, 1000] }];
    const out = decodeMissiles(encodeMissiles(77, list))!;
    expect(out.tick).toBe(77);
    expect(out.missiles[0]).toMatchObject({ mid: 9, owner: 0, target: NO_SLOT, pos: [10, 20, 30] });
    out.missiles[0]!.vel.forEach((x, k) => expect(Math.abs(x - list[0]!.vel[k]!)).toBeLessThanOrEqual(1 / 32));
    expect(decodeMissiles(new Uint8Array(3))).toBeNull();
  });
});

describe('CombatSystem on the authoritative World', () => {
  it('cannon fire damages and destroys through World, and rounds go out packed', () => {
    const { world, combat } = room();
    world.addPilot('a', 'A', 'phantom');
    world.addPilot('b', 'B', 'viper');
    const events: GameEvent[] = [];
    let shots = 0;
    for (let i = 0; i < TICK_RATE * 8 && world.pilots.get('b')!.alive; i++) {
      lineUp(world, 'a', 'b', 300);
      world.pushInput('a', { seq: i + 1, viewTick: world.tick, input: { ...neutralInput(), fire: true } });
      world.step();
      shots += combat.drainShots().length;
      events.push(...world.drainEvents());
    }
    expect(shots).toBeGreaterThan(5);
    expect(events.some((e) => e.type === 'fire')).toBe(false);
    expect(events.some((e) => e.type === 'hit' && e.id === 'b' && e.by === 'a' && e.weapon === 'cannon')).toBe(true);
    expect(events.filter((e) => e.type === 'destroyed' && e.id === 'b')).toHaveLength(1);
    expect(world.pilots.get('b')!.alive).toBe(false);
    expect(world.pilots.get('a')!.kills).toBe(1);
    // World respawns the aircraft; the sim follows.
    for (let i = 0; i < TICK_RATE * 6; i++) world.step();
    expect(world.pilots.get('b')!.alive).toBe(true);
    expect(combat.sim.combatants.get('b')!.alive).toBe(true);
  });

  it('tests a lagging shooter\'s rounds against where the target was on their screen', () => {
    const run = (lagTicks: number, claimed = lagTicks, rtt = (lagTicks / TICK_RATE) * 1000) => {
      const { world, combat } = room();
      world.addPilot('a', 'A', 'phantom');
      world.addPilot('b', 'B', 'viper');
      world.setLatency('a', rtt);
      let hits = 0;
      for (let i = 0; i < TICK_RATE * 3; i++) {
        lineUp(world, 'a', 'b', 100);
        // The target crosses at 60 m/s and passes dead ahead of the shooter at tick 60.
        const b = world.pilots.get('b')!.flight;
        b.pos = [i - 60, 2500, -100];
        b.vel = [60, 0, -220];
        // The shooter fires when their (delayed) screen shows the target dead ahead.
        const seen = i - lagTicks - 60;
        world.pushInput('a', { seq: i + 1, viewTick: world.tick - claimed, input: { ...neutralInput(), fire: seen >= -4 && seen <= 0 } });
        world.step();
        combat.drainShots();
        hits += world.drainEvents().filter((e) => e.type === 'hit').length;
      }
      return hits;
    };
    expect(run(0)).toBeGreaterThan(0);
    expect(run(30)).toBeGreaterThan(0);
    // Without compensation the same late shots pass behind the target.
    expect(run(30, 0)).toBe(0);
    // A rewind the shooter's measured round trip does not warrant is cut short: no hit a full half second back.
    expect(run(30, 30, 20)).toBe(0);
  });

  it('missiles are server-owned state and reach the wire', () => {
    const { world, combat } = room();
    world.addPilot('a', 'A', 'phantom');
    world.addPilot('b', 'B', 'titan');
    const events: GameEvent[] = [];
    let seen = 0, sawEmpty = false;
    for (let i = 0; i < TICK_RATE * 14; i++) {
      if (world.pilots.get('b')!.alive && events.every((e) => e.type !== 'missileEnd')) lineUp(world, 'a', 'b', 900);
      world.pushInput('a', { seq: i + 1, viewTick: world.tick, input: { ...neutralInput(), missile: i > 150 && i < 160 } });
      world.step();
      events.push(...world.drainEvents());
      const list = combat.missileRecords();
      if (list?.length) {
        seen++;
        expect(list[0]!.owner).toBe(world.pilots.get('a')!.slot);
      } else if (list && seen) sawEmpty = true;
    }
    expect(events.some((e) => e.type === 'lock' && e.by === 'a' && e.state === 'locked')).toBe(true);
    expect(events.some((e) => e.type === 'missile' && e.id === 'a')).toBe(true);
    expect(events.some((e) => e.type === 'missileEnd')).toBe(true);
    expect(seen).toBeGreaterThan(10);
    expect(sawEmpty).toBe(true);
    expect(combat.missileRecords()).toBeNull();
  });

  it('bots fly the shared AI: three humans and three AI fight without anyone hitting the ground', () => {
    const { world } = room(3);
    for (const id of ['a', 'b', 'c']) world.addPilot(id, id.toUpperCase(), 'phantom');
    expect(world.pilots.size).toBe(6);
    const events: GameEvent[] = [];
    let botFired = false;
    for (let i = 0; i < TICK_RATE * 90; i++) {
      world.step();
      for (const p of world.pilots.values()) if (p.ai && (p.input.fire || p.input.missile)) botFired = true;
      events.push(...world.drainEvents());
    }
    expect(botFired).toBe(true);
    const bots = [...world.pilots.values()].filter((p) => p.ai).map((p) => p.id);
    expect(events.filter((e) => e.type === 'destroyed' && bots.includes(e.id) && !e.by)).toHaveLength(0);
  }, 30000);
});
