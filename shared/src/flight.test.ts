import { describe, expect, it } from 'vitest';
import { AIRCRAFT, createFlightState, heightAt, neutralInput, stepFlight, v3 } from './index';

describe('stepFlight', () => {
  it('holds level flight and accelerates under boost', () => {
    const s = createFlightState([0, 2000, 0], 0, 220);
    const input = { ...neutralInput(), throttle: 1, boost: true };
    for (let i = 0; i < 600; i++) stepFlight(s, input, AIRCRAFT.phantom, 1 / 60);
    expect(v3.len(s.vel)).toBeGreaterThan(AIRCRAFT.phantom.maxSpeed);
    expect(Math.abs(s.pos[1] - 2000)).toBeLessThan(5);
    expect(s.pos[2]).toBeLessThan(-2000);
  });

  it('pitch input climbs and roll input banks right', () => {
    const s = createFlightState([0, 2000, 0]);
    for (let i = 0; i < 60; i++) stepFlight(s, { ...neutralInput(), pitch: 1 }, AIRCRAFT.phantom, 1 / 60);
    expect(s.vel[1]).toBeGreaterThan(20);
    const r = createFlightState([0, 2000, 0]);
    for (let i = 0; i < 20; i++) stepFlight(r, { ...neutralInput(), roll: 1 }, AIRCRAFT.phantom, 1 / 60);
    // Rolling right drops the right wing: body +X points below the horizon.
    expect(v3.rotate([1, 0, 0], r.quat)[1]).toBeLessThan(-0.2);
  });

  it('is deterministic', () => {
    const run = () => {
      const s = createFlightState([10, 500, -20], 1);
      for (let i = 0; i < 300; i++) stepFlight(s, { ...neutralInput(), pitch: 0.4, roll: -0.7, boost: i > 100 }, AIRCRAFT.viper, 1 / 60);
      return s;
    };
    expect(run()).toEqual(run());
  });
});

describe('heightAt', () => {
  it('is deterministic and bounded', () => {
    for (let i = 0; i < 200; i++) {
      const x = i * 317.3 - 30000;
      const z = i * -211.7 + 20000;
      const h = heightAt(x, z);
      expect(h).toBe(heightAt(x, z));
      expect(h).toBeGreaterThan(-400);
      expect(h).toBeLessThan(1400);
    }
  });
});
