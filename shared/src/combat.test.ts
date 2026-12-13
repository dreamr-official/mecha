import { describe, expect, it } from 'vitest';
import {
  AIRCRAFT, CombatSim, LOADOUT, SPAWN_SHIELD, RESPAWN_DELAY, STRUCTURES, closestApproach, createFlightState, dist, heightAt, leadPoint, lineOfSight, structureAt,
  neutralInput, stepBullet, stepFlight, type AircraftId, type Combatant, type GameEvent, type Vec3,
} from './index';

const DT = 1 / 60;

function duel(range: number, opts: { heading?: number; target?: AircraftId; seed?: number } = {}) {
  const sim = new CombatSim({ seed: opts.seed ?? 7, collisions: false });
  const a = sim.add({ id: 'a', aircraft: 'phantom', flight: createFlightState([0, 3000, 0], 0, 300), input: neutralInput() });
  const b = sim.add({ id: 'b', aircraft: opts.target ?? 'phantom', flight: createFlightState([0, 3000, -range], opts.heading ?? 0, 300), input: neutralInput() });
  a.shield = b.shield = 0;
  return { sim, a, b };
}

function run(sim: CombatSim, secs: number, each?: (t: number) => void): GameEvent[] {
  const events: GameEvent[] = [];
  for (let t = 0; t < secs * 60; t++) {
    each?.(t);
    for (const c of sim.combatants.values()) if (c.alive) stepFlight(c.flight, c.input, AIRCRAFT[c.aircraft], DT);
    events.push(...sim.step(DT));
  }
  return events;
}

const ofType = <T extends GameEvent['type']>(ev: GameEvent[], type: T) => ev.filter((e): e is Extract<GameEvent, { type: T }> => e.type === type);

describe('helpers', () => {
  it('finds the closest approach inside a step', () => {
    const ca = closestApproach([-10, 3, 0], [1200, 0, 0], DT);
    expect(ca.d).toBeCloseTo(3, 5);
    expect(ca.t).toBeCloseTo(0.5, 5);
    expect(closestApproach([100, 0, 0], [60, 0, 0], DT).t).toBe(0);
  });

  it('rounds fall under gravity and die on the ground or by age', () => {
    const b = { pos: [0, 5000, 0] as Vec3, vel: [0, 0, -1000] as Vec3, life: 1 };
    let n = 0;
    while (stepBullet(b, DT)) n++;
    expect(n).toBeGreaterThan(55);
    expect(n).toBeLessThan(62);
    expect(b.pos[1]).toBeLessThan(5000);
    expect(b.pos[1]).toBeGreaterThan(4990);
  });

  it('lead point lets a round meet a crossing target', () => {
    const target = { pos: [400, 3000, -900] as Vec3, vel: [-180, 10, 60] as Vec3 };
    const aim = leadPoint([0, 3000, 0], [0, 0, 0], target.pos, target.vel, 1100);
    const d = Math.hypot(...aim);
    const b = { pos: [0, 3000, 0] as Vec3, vel: [(aim[0] / d) * 1100, ((aim[1] - 3000) / Math.hypot(aim[0], aim[1] - 3000, aim[2])) * 1100, 0] as Vec3, life: 3 };
    const dir: Vec3 = [aim[0], aim[1] - 3000, aim[2]];
    const l = Math.hypot(...dir);
    b.vel = [(dir[0] / l) * 1100, (dir[1] / l) * 1100, (dir[2] / l) * 1100];
    let best = 1e9;
    for (let i = 0; i < 120; i++) {
      stepBullet(b, DT);
      target.pos = [target.pos[0] + target.vel[0] * DT, target.pos[1] + target.vel[1] * DT, target.pos[2] + target.vel[2] * DT];
      best = Math.min(best, dist(b.pos, target.pos));
    }
    expect(best).toBeLessThan(12);
  });
});

describe('cannon', () => {
  it('fires at the listed rate, hits a target dead ahead and credits the kill', () => {
    const { sim, a, b } = duel(450);
    a.input.fire = true;
    const ev = run(sim, 6);
    const fires = ofType(ev, 'fire');
    expect(fires.length).toBeGreaterThan(20);
    expect(fires[0]!.id).toBe('a');
    const hits = ofType(ev, 'hit');
    expect(hits.length).toBeGreaterThan(3);
    expect(hits.every((h) => h.id === 'b' && h.by === 'a' && h.weapon === 'cannon')).toBe(true);
    const dead = ofType(ev, 'destroyed');
    expect(dead[0]).toMatchObject({ id: 'b', by: 'a', weapon: 'cannon' });
    expect(ofType(ev, 'spawn').some((e) => e.id === 'b') || !b.alive).toBe(true);
  });

  it('overheats under a held trigger and recovers', () => {
    const { sim, a } = duel(20000);
    a.input.fire = true;
    const ev = run(sim, 12);
    expect(a.weapons.overheated || ofType(ev, 'fire').length < 12 * LOADOUT.phantom.cannon.rate * 0.9).toBe(true);
    const before = ofType(ev, 'fire').length;
    a.input.fire = false;
    run(sim, 8);
    expect(a.weapons.overheated).toBe(false);
    a.input.fire = true;
    expect(ofType(run(sim, 1), 'fire').length).toBeGreaterThan(0);
    expect(before).toBeGreaterThan(10);
  });

  it('misses a target well off the nose', () => {
    const { sim, a } = duel(450);
    sim.combatants.get('b')!.flight.pos[0] = 200;
    a.input.fire = true;
    expect(ofType(run(sim, 2), 'hit')).toHaveLength(0);
  });
});

describe('missiles', () => {
  const launchWhenLocked = (a: Combatant) => () => { a.input.missile = a.weapons.lock.locked; };

  it('needs time on target to lock, then guides onto a non-manoeuvring target', () => {
    const { sim, a, b } = duel(2500);
    a.input.throttle = b.input.throttle = 1;
    const ev = run(sim, 12, launchWhenLocked(a));
    const lock = ofType(ev, 'lock').find((l) => l.state === 'locked');
    expect(lock).toMatchObject({ id: 'b', by: 'a' });
    expect(ev.indexOf(lock!)).toBeGreaterThan(0);
    const launch = ofType(ev, 'missile')[0]!;
    expect(launch).toMatchObject({ id: 'a', target: 'b' });
    expect(ofType(ev, 'missileEnd').some((m) => m.reason === 'hit')).toBe(true);
    expect(ofType(ev, 'hit').some((h) => h.id === 'b' && h.weapon === 'missile' && h.damage > 20)).toBe(true);
    expect(a.weapons.missiles).toBeLessThan(LOADOUT.phantom.missile.capacity);
  });

  it('does not lock outside the seeker cone or beyond range', () => {
    const far = duel(LOADOUT.phantom.missile.lockRange + 1500);
    far.b.input.throttle = far.a.input.throttle = 0.6;
    run(far.sim, 3);
    expect(far.a.weapons.lock.target).toBe('');
    const side = duel(1500);
    side.b.flight.pos[0] = 4000;
    expect(ofType(run(side.sim, 3), 'lock')).toHaveLength(0);
  });

  it('never locks a team mate', () => {
    const { sim, a, b } = duel(1500);
    a.team = b.team = 2;
    expect(ofType(run(sim, 4), 'lock')).toHaveLength(0);
  });

  it('flares decoy a share of inbound missiles', () => {
    let decoyed = 0, hits = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const { sim, a, b } = duel(3000, { seed });
      a.input.throttle = b.input.throttle = 1;
      let launched = false;
      const ev = run(sim, 14, (t) => {
        a.input.missile = a.weapons.lock.locked && !launched;
        if (sim.missiles.length) launched = true;
        const m = sim.missiles[0];
        b.input.flare = !!m && dist(m.pos, b.flight.pos) < 1500 && t % 30 === 0;
      });
      expect(ofType(ev, 'flare').length).toBeGreaterThan(0);
      decoyed += ofType(ev, 'decoyed').length ? 1 : 0;
      hits += ofType(ev, 'missileEnd').some((m) => m.reason === 'hit') ? 1 : 0;
    }
    expect(decoyed).toBeGreaterThan(3);
    expect(hits).toBeLessThan(10);
  });

  it('reports server-owned missile state for snapshots', () => {
    const { sim, a } = duel(3500);
    run(sim, 6, () => { a.input.missile = a.weapons.lock.locked && sim.missiles.length === 0; });
    const snap = sim.missileSnapshots();
    expect(snap.length).toBeGreaterThan(0);
    expect(snap[0]).toMatchObject({ owner: 'a' });
  });
});

describe('megastructures', () => {
  // The tallest monolith: a wall of structure well clear of the ground.
  const wall = STRUCTURES.reduce((best, p) => (p.family === 'monolith' && p.hy > best.hy ? p : best), STRUCTURES.find((p) => p.family === 'monolith')!);
  const y = wall.y;
  const from: Vec3 = [wall.x, y, wall.z + 900];
  const beyond: Vec3 = [wall.x, y, wall.z - 900];

  it('the test wall stands clear of the terrain', () => {
    expect(structureAt(wall.x, y, wall.z)).toBeGreaterThanOrEqual(0);
    expect(y - heightAt(wall.x, wall.z)).toBeGreaterThan(100);
    expect(structureAt(from[0], from[1], from[2], 100)).toBe(-1);
  });

  it('stops cannon rounds', () => {
    const b = { pos: [...from] as Vec3, vel: [0, 0, -1100] as Vec3, life: 3 };
    while (stepBullet(b, DT));
    expect(b.life).toBeGreaterThan(0);
    expect(b.pos[2]).toBeGreaterThan(beyond[2]);
    expect(structureAt(b.pos[0], b.pos[1], b.pos[2], 25)).toBeGreaterThanOrEqual(0);
  });

  it('stops rounds on thin floors whatever the tick phase', () => {
    // Thinnest horizontal slab that stands clear of the ground: a round dropped through it must not slip between samples.
    const slab = STRUCTURES.filter((p) => p.kind === 'box' && p.hx > 20 && p.hz > 20 && p.y - p.hy - heightAt(p.x, p.z) > 150)
      .reduce((best, p) => (p.hy < best.hy ? p : best));
    expect(slab.hy).toBeLessThan(6);
    for (let k = 0; k < 12; k++) {
      const b = { pos: [slab.x, slab.y + 100 + k * 1.7, slab.z] as Vec3, vel: [0, -1100, 0] as Vec3, life: 3 };
      while (stepBullet(b, DT));
      expect(b.pos[1]).toBeGreaterThan(slab.y - slab.hy - 25);
    }
  });

  it('blocks line of sight, so no lock through them', () => {
    expect(lineOfSight(from, beyond)).toBe(false);
    expect(lineOfSight([from[0], y + wall.hy + 400, from[2]], [beyond[0], y + wall.hy + 400, beyond[2]])).toBe(true);
  });

  it('detonates missiles', () => {
    const { sim, a } = duel(1500);
    let ev = run(sim, 6, () => { a.input.missile = a.weapons.lock.locked && sim.missiles.length === 0; });
    const m = sim.missiles[0]!;
    expect(m).toBeDefined();
    a.input.missile = false;
    m.target = '';
    m.age = 0;
    m.pos = [...from];
    m.vel = [0, 0, -600];
    ev = run(sim, 4);
    const end = ofType(ev, 'missileEnd').find((e) => e.mid === m.mid)!;
    expect(end.reason).toBe('ground');
    expect(end.pos[2]).toBeGreaterThan(beyond[2]);
    expect(structureAt(end.pos[0], end.pos[1], end.pos[2], 25)).toBeGreaterThanOrEqual(0);
  });
});

describe('damage and respawn', () => {
  it('spawn shield blocks damage', () => {
    const { sim, a, b } = duel(450);
    b.shield = SPAWN_SHIELD;
    a.input.fire = true;
    run(sim, 1);
    expect(b.hp).toBe(AIRCRAFT.phantom.hp);
  });

  it('respawns a destroyed aircraft with full state after the delay', () => {
    const { sim, b } = duel(2000);
    sim.kill('b', 'ground');
    const ev = run(sim, RESPAWN_DELAY + 0.5);
    expect(ofType(ev, 'destroyed')[0]).toMatchObject({ id: 'b', weapon: 'ground' });
    expect(ofType(ev, 'spawn').map((e) => e.id)).toEqual(['b']);
    expect(b.alive).toBe(true);
    expect(b.hp).toBe(AIRCRAFT.phantom.hp);
    expect(b.shield).toBeGreaterThan(0);
  });

  it('a crash shortly after being hit is credited to the attacker', () => {
    const { sim, a, b } = duel(450);
    a.input.fire = true;
    run(sim, 0.7);
    expect(b.alive).toBe(true);
    expect(b.hp).toBeLessThan(AIRCRAFT.phantom.hp);
    sim.kill('b', 'ground');
    expect(ofType(sim.step(DT), 'destroyed')[0]).toMatchObject({ by: 'a' });
  });

  it('mid-air collisions destroy both aircraft', () => {
    const sim = new CombatSim({ seed: 1 });
    const a = sim.add({ id: 'a', aircraft: 'titan', flight: createFlightState([0, 3000, 0], 0, 250), input: neutralInput() });
    const b = sim.add({ id: 'b', aircraft: 'viper', flight: createFlightState([0, 3000, -600], Math.PI, 250), input: neutralInput() });
    a.shield = b.shield = 0;
    const dead = ofType(run(sim, 3), 'destroyed');
    expect(dead.map((d) => d.id).sort()).toEqual(['a', 'b']);
    expect(dead.every((d) => d.weapon === 'collision')).toBe(true);
  });
});

describe('determinism', () => {
  it('the same seed and inputs give identical events and state', () => {
    const once = () => {
      const { sim, a, b } = duel(1200, { seed: 99, heading: 0.6 });
      const ev = run(sim, 10, (t) => {
        a.input.fire = t % 90 < 40;
        a.input.pitch = Math.sin(t / 50) * 0.3;
        a.input.missile = a.weapons.lock.locked;
        b.input.roll = Math.sin(t / 70);
        b.input.flare = t % 200 === 0;
      });
      return JSON.stringify([ev, [...sim.combatants.values()].map((c) => [c.hp, c.flight.pos])]);
    };
    expect(once()).toBe(once());
  });
});
