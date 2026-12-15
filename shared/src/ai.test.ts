import { describe, expect, it } from 'vitest';
import {
  AIRCRAFT, CombatSim, STRUCTURES, WORLD_SIZE, hitsWorld, createAiBrain, createFlightState, dist, heightAt, neutralInput, steerToward, stepFlight, thinkAiInSim, v3,
  type AiBrain, type AircraftId, type GameEvent,
} from './index';

const DT = 1 / 60;
const IDS: AircraftId[] = ['phantom', 'viper', 'titan', 'ghost'];

/** Distance from a point to the nearest megastructure member, taking each as its bounding cylinder (m). Never over-reports. */
function openAir(x: number, y: number, z: number): number {
  let open = Infinity;
  for (const p of STRUCTURES) {
    const flat = Math.hypot(x - p.x, z - p.z) - Math.hypot(p.hx, p.hz) * Math.max(1, p.taper);
    open = Math.min(open, Math.max(flat, Math.abs(y - p.y) - p.hy));
  }
  return open;
}

/** Flies one bot from `pos` on heading `yaw` towards a waypoint 2.5 km past member `n`; true if it hits the world. */
function fliesInto(n: number, pos: [number, number, number], yaw: number, aircraft: AircraftId, secs: number): boolean {
  const prim = STRUCTURES[n]!;
  const f = createFlightState(pos, yaw, AIRCRAFT[aircraft].cruiseSpeed);
  const brain = createAiBrain({ seed: 5 + n, skill: 0.6 });
  brain.waypoint = [prim.x - Math.sin(yaw) * 2500, pos[1], prim.z - Math.cos(yaw) * 2500];
  const sim = new CombatSim({ seed: n });
  sim.add({ id: 'solo', aircraft, flight: f, input: neutralInput() });
  for (let t = 0; t < secs * 60; t++) {
    stepFlight(f, thinkAiInSim(brain, sim, 'solo', DT), AIRCRAFT[aircraft], DT);
    sim.step(DT);
    if (hitsWorld(f.pos[0], f.pos[1], f.pos[2])) return true;
  }
  return false;
}

function skirmish(n: number, secs: number, seed: number) {
  const sim = new CombatSim({ seed });
  const brains = new Map<string, AiBrain>();
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const x = Math.sin(a) * 3000, z = Math.cos(a) * 3000;
    const c = sim.add({ id: 'ai' + i, aircraft: IDS[i % 4]!, flight: createFlightState([x, heightAt(x, z) + 900, z], a), input: neutralInput() });
    brains.set(c.id, createAiBrain({ seed: seed * 31 + i, skill: 0.4 + 0.15 * i }));
  }
  const events: GameEvent[] = [];
  const modes = new Set<string>();
  let crashes = 0, outside = 0, badInput = 0;
  for (let t = 0; t < secs * 60; t++) {
    for (const c of sim.combatants.values()) {
      if (!c.alive) continue;
      const b = brains.get(c.id)!;
      const inp = (c.input = thinkAiInSim(b, sim, c.id, DT));
      modes.add(b.mode);
      for (const k of ['pitch', 'roll', 'yaw'] as const) if (!(Math.abs(inp[k]) <= 1)) badInput++;
      if (!(inp.throttle >= 0 && inp.throttle <= 1)) badInput++;
      stepFlight(c.flight, c.input, AIRCRAFT[c.aircraft], DT);
      const p = c.flight.pos;
      if (p[1] < heightAt(p[0], p[2]) + 3) { crashes++; sim.kill(c.id); }
      if (Math.max(Math.abs(p[0]), Math.abs(p[2])) > WORLD_SIZE / 2) outside++;
    }
    events.push(...sim.step(DT));
  }
  return { events, modes, crashes, outside, badInput, sim };
}

describe('ai', () => {
  it('dogfights: finds targets, shoots, launches, evades and scores kills without flying into the ground', () => {
    const r = skirmish(4, 240, 2);
    const n = (type: GameEvent['type']) => r.events.filter((e) => e.type === type).length;
    expect(r.badInput).toBe(0);
    expect(r.crashes).toBe(0);
    expect(r.outside).toBe(0);
    expect(n('fire')).toBeGreaterThan(50);
    expect(n('hit')).toBeGreaterThan(10);
    expect(n('missile')).toBeGreaterThan(3);
    expect(n('flare')).toBeGreaterThan(3);
    expect(n('destroyed')).toBeGreaterThan(1);
    for (const m of ['pursue', 'attack', 'evade']) expect(r.modes.has(m)).toBe(true);
  }, 30000);

  it('avoids terrain when started low and pointed at a ridge', () => {
    for (let k = 0; k < 8; k++) {
      const h = (k / 8) * Math.PI * 2;
      let x = Math.sin(h * 3) * 4000, z = Math.cos(h * 5) * 4000;
      let f = createFlightState([x, heightAt(x, z) + 120, z], h, 260);
      // One start (k = 7) sits 150 m from a 300 m step and is in it 0.45 s later whatever the controls
      // do: such a start is backed off along its heading until the first 2 s of level flight are open.
      const walled = (): boolean => {
        for (let t = 0.25; t <= 2; t += 0.25) if (heightAt(x + f.vel[0] * t, z + f.vel[2] * t) > f.pos[1]) return true;
        return false;
      };
      let moved = 0;
      while (walled()) {
        x -= (f.vel[0] / 260) * 200;
        z -= (f.vel[2] / 260) * 200;
        f = createFlightState([x, heightAt(x, z) + 120, z], h, 260);
        moved++;
      }
      expect(moved > 0).toBe(k === 7);
      const sim = new CombatSim({ seed: k });
      sim.add({ id: 'solo', aircraft: IDS[k % 4]!, flight: f, input: neutralInput() });
      const b = createAiBrain({ seed: k });
      let minAgl = 1e9;
      for (let t = 0; t < 90 * 60; t++) {
        stepFlight(f, thinkAiInSim(b, sim, 'solo', DT), AIRCRAFT[IDS[k % 4]!], DT);
        sim.step(DT);
        minAgl = Math.min(minAgl, f.pos[1] - heightAt(f.pos[0], f.pos[2]));
      }
      expect(minAgl).toBeGreaterThan(15);
      expect(b.mode).toBe('patrol');
    }
  });

  it('flies around megastructures when aimed straight at their members', () => {
    let runs = 0, crashes = 0;
    const stride = Math.max(1, Math.floor(STRUCTURES.length / 150));
    for (let n = 0; n < STRUCTURES.length; n += stride) {
      const prim = STRUCTURES[n]!;
      for (let k = 0; k < 2; k++) {
        const a = n * 0.7 + k * 1.9;
        const d = 2500;
        const x = prim.x + Math.sin(a) * d, z = prim.z + Math.cos(a) * d;
        let ground = heightAt(x, z);
        for (let r = 0; r <= d; r += 100) ground = Math.max(ground, heightAt(prim.x + Math.sin(a) * r, prim.z + Math.cos(a) * r));
        const y = prim.y;
        if (y < ground + 80 || openAir(x, y, z) < 400) continue;
        runs++;
        if (fliesInto(n, [x, y, z], a, IDS[runs % 4]!, 40)) crashes++;
      }
    }
    expect(runs).toBeGreaterThan(40);
    expect(crashes).toBe(0);
  }, 60_000);

  // The full sweep takes a minute or more: `MACH_FULL_SWEEP=1` (`npm run test:sweep`, as CI does) flies it
  // all; otherwise every `SWEEP_STRIDE`th member is flown, the same ones each run.
  const FULL_SWEEP = !!(globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.MACH_FULL_SWEEP;
  const SWEEP_STRIDE = FULL_SWEEP ? 1 : 8;

  it(`avoids ${FULL_SWEEP ? 'every megastructure member' : 'a spread of megastructure members'} from starts all around it`, () => {
    let runs = 0;
    const covered = new Set<number>();
    const crashed: string[] = [];
    for (let n = 0; n < STRUCTURES.length; n += SWEEP_STRIDE) {
      const prim = STRUCTURES[n]!;
      const reach = Math.hypot(prim.hx, prim.hz) * Math.max(1, prim.taper);
      for (let k = 0; k < 3; k++) {
        // Bearings turn with the member index so the sweep as a whole comes from every side; heights
        // cover the middle, near the top and near the foot, no lower than 150 m above the ground.
        const a = n * 0.7 + k * 2.1;
        const level = prim.y + prim.hy * [0, 0.8, -0.8][k]!;
        // The nearest start on this bearing with 400 m of open air around it, aimed at the member.
        const aircraft = IDS[(n + k) % 4]!;
        for (let back = reach + 400; back <= reach + 4000; back += 50) {
          const x = prim.x + Math.sin(a) * back, z = prim.z + Math.cos(a) * back;
          const y = Math.max(level, heightAt(x, z) + 150);
          if (openAir(x, y, z) < 400) continue;
          // Not a start that is already flying into a hillside.
          let hill = false;
          for (let r = 100; r <= 1000 && !hill; r += 100) hill = heightAt(x - Math.sin(a) * r, z - Math.cos(a) * r) > y - 100;
          // Nor one with a canyon wall, fin or pinnacle standing above it under 0.6 s ahead: no control
          // input clears that (0 of 1,350 held-control combinations did, for a 29 m rise 125 m in front
          // of a GHOST). Sampled every 5 m, as a pinnacle's tip is 20 m across.
          for (let r = 5; r <= AIRCRAFT[aircraft].cruiseSpeed * 0.6 && !hill; r += 5) hill = heightAt(x - Math.sin(a) * r, z - Math.cos(a) * r) > y;
          if (hill) continue;
          runs++;
          covered.add(n);
          if (fliesInto(n, [x, y, z], a, aircraft, 12)) crashed.push(`${prim.family} #${n} from ${back.toFixed(0)} m, ${aircraft}`);
          break;
        }
      }
    }
    const members = Math.ceil(STRUCTURES.length / SWEEP_STRIDE);
    expect(covered.size).toBe(members);
    expect(runs).toBeGreaterThan(members * 2);
    expect(crashed).toEqual([]);
  }, 180_000);

  it('holds formation on a manoeuvring leader', () => {
    const sim = new CombatSim({ seed: 3 });
    const lead = sim.add({ id: 'lead', aircraft: 'phantom', team: 1, flight: createFlightState([0, 2500, 0], 0, 220), input: neutralInput() });
    const wing = sim.add({ id: 'wing', aircraft: 'ghost', team: 1, flight: createFlightState([900, 2200, 1500], 1, 220), input: neutralInput() });
    const b = createAiBrain({ leader: 'lead', slot: [30, -3, 40] });
    let worst = 0;
    for (let t = 0; t < 80 * 60; t++) {
      const s = t / 60;
      // The leader flies a heading schedule: straight, a right turn, a climbing left turn, then a sprint.
      const h = s < 30 ? 0 : s < 45 ? (s - 30) * 0.08 : s < 62 ? 1.2 - (s - 45) * 0.1 : -0.5;
      const climb = s > 45 && s < 62 ? 0.12 : 0;
      lead.input = { ...neutralInput(), throttle: 0.7, ...steerToward(lead.flight, AIRCRAFT.phantom, [Math.sin(h), climb, -Math.cos(h)]), boost: s > 68 };
      stepFlight(lead.flight, lead.input, AIRCRAFT.phantom, DT);
      wing.input = thinkAiInSim(b, sim, 'wing', DT);
      stepFlight(wing.flight, wing.input, AIRCRAFT.ghost, DT);
      sim.step(DT);
      if (s > 15) worst = Math.max(worst, dist(v3.add(lead.flight.pos, v3.rotate(b.slot, lead.flight.quat)), wing.flight.pos));
    }
    expect(b.mode).toBe('formation');
    expect(wing.alive && lead.alive).toBe(true);
    expect(worst).toBeLessThan(150);
  });

  it('is deterministic', () => {
    const sig = () => JSON.stringify(skirmish(3, 40, 11).events);
    expect(sig()).toBe(sig());
  });
});
