import { describe, expect, it } from 'vitest';
import {
  AIRCRAFT, MAX_BOTS, MAX_PLAYERS, SPAWN_CLEAR_SECONDS, STRUCTURES, createFlightState, flightPathClear, heightAt, hitsWorld, neutralInput, safeSpawn, spawnState, stepFlight,
  type AircraftId, type FlightState,
} from './index';

const IDS: AircraftId[] = ['phantom', 'viper', 'titan', 'ghost'];

/** Flies `f` hands-off at the sim's own rate; true if it meets the world within `secs`. */
function crashes(f: FlightState, aircraft: AircraftId, secs: number): boolean {
  const input = { ...neutralInput(), throttle: f.thrust, boost: f.boost > 0.5 };
  for (let t = 0; t < secs * 60; t++) {
    stepFlight(f, input, AIRCRAFT[aircraft], 1 / 60);
    if (hitsWorld(f.pos[0], f.pos[1], f.pos[2])) return true;
  }
  return false;
}

/** The tallest member with open ground to its north, and a point 300 m north of it at mid-height. */
function wall(): { pos: [number, number, number]; yaw: number } {
  const tall = [...STRUCTURES].sort((a, b) => b.hy - a.hy).find((p) => p.kind === 'box' && heightAt(p.x, p.z - 300 - p.hz) < p.y)!;
  // Yaw 0 flies towards -Z, so from +Z of the member it heads straight in.
  const back = Math.hypot(tall.hx, tall.hz) + 300;
  return { pos: [tall.x, tall.y, tall.z + back], yaw: 0 };
}

describe('spawn safety', () => {
  it('gives every slot and aircraft a clear flight path, launching or respawning', () => {
    for (let slot = 0; slot < MAX_PLAYERS + MAX_BOTS; slot++) {
      for (const id of IDS) {
        for (const launch of [true, false]) {
          const s = spawnState(slot, id, launch);
          expect(flightPathClear(s, id)).toBe(true);
          expect(crashes(s, id, SPAWN_CLEAR_SECONDS)).toBe(false);
        }
      }
    }
  });

  it('sees a structure or a hillside ahead', () => {
    const w = wall();
    const facing = createFlightState(w.pos, w.yaw, AIRCRAFT.viper.cruiseSpeed);
    expect(crashes(createFlightState(w.pos, w.yaw, AIRCRAFT.viper.cruiseSpeed), 'viper', SPAWN_CLEAR_SECONDS)).toBe(true);
    expect(flightPathClear(facing, 'viper')).toBe(false);
    // Low over the ground: the flight path sinks into it.
    expect(flightPathClear(createFlightState([0, heightAt(0, 0) + 30, 0], 0, 200), 'titan')).toBe(false);
  });

  it('turns or raises a spawn that faces a wall, over the same spot', () => {
    const w = wall();
    for (const id of IDS) {
      const s = safeSpawn(w.pos, w.yaw, AIRCRAFT[id].cruiseSpeed, id);
      expect(flightPathClear(s, id)).toBe(true);
      expect(s.pos[0]).toBe(w.pos[0]);
      expect(s.pos[2]).toBe(w.pos[2]);
      expect(crashes(s, id, SPAWN_CLEAR_SECONDS)).toBe(false);
    }
    // A spawn that is already clear is left alone.
    const open: [number, number, number] = [0, heightAt(0, 0) + 3000, 0];
    expect(safeSpawn(open, 1, 200, 'ghost')).toEqual(createFlightState(open, 1, 200));
  });
});
