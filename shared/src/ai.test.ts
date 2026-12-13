import { describe, expect, it } from 'vitest';
import {
  AIRCRAFT, CombatSim, STRUCTURES, WORLD_SIZE, hitsWorld, structureAt, createAiBrain, createFlightState, dist, heightAt, neutralInput, steerToward, stepFlight, thinkAiInSim, v3,
  type AiBrain, type AircraftId, type GameEvent,
} from './index';

const DT = 1 / 60;
const IDS: AircraftId[] = ['phantom', 'viper', 'titan', 'ghost'];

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
  });

  it('avoids terrain when started low and pointed at a ridge', () => {
    for (let k = 0; k < 8; k++) {
      const h = (k / 8) * Math.PI * 2;
      const x = Math.sin(h * 3) * 4000, z = Math.cos(h * 5) * 4000;
      // A cliff closer than the aircraft can turn in is not a fair start: begin above anything in the first 3 s of flight.
      const probe = createFlightState([x, 0, z], h, 260);
      let y = heightAt(x, z) + 120;
      for (let t = 0.25; t <= 3; t += 0.25) y = Math.max(y, heightAt(x + probe.vel[0] * t, z + probe.vel[2] * t) + 60);
      const f = createFlightState([x, y, z], h, 260);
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
        // Level run at the member's height; skip legs the ground or another member already blocks.
        let ground = heightAt(x, z);
        for (let r = 0; r <= d; r += 100) ground = Math.max(ground, heightAt(prim.x + Math.sin(a) * r, prim.z + Math.cos(a) * r));
        const y = prim.y;
        if (y < ground + 80 || structureAt(x, y, z, 700) >= 0) continue;
        const aircraft = IDS[runs % 4]!;
        const f = createFlightState([x, y, z], a + Math.PI, AIRCRAFT[aircraft].cruiseSpeed);
        // The run starts heading away; skip starts that face a cliff closer than the aircraft can turn in.
        let facing = -Infinity;
        for (let t = 0.25; t <= 4; t += 0.25) facing = Math.max(facing, heightAt(x + f.vel[0] * t, z + f.vel[2] * t));
        if (facing > y - 60) continue;
        const brain = createAiBrain({ seed: 5 + runs, skill: 0.6 });
        brain.waypoint = [prim.x - Math.sin(a) * d, y, prim.z - Math.cos(a) * d];
        const sim = new CombatSim({ seed: runs });
        sim.add({ id: 'solo', aircraft, flight: f, input: neutralInput() });
        runs++;
        for (let t = 0; t < 40 * 60; t++) {
          stepFlight(f, thinkAiInSim(brain, sim, 'solo', DT), AIRCRAFT[aircraft], DT);
          sim.step(DT);
          if (hitsWorld(f.pos[0], f.pos[1], f.pos[2])) { crashes++; break; }
        }
      }
    }
    expect(runs).toBeGreaterThan(40);
    expect(crashes).toBe(0);
  });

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
