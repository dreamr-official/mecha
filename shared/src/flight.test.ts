import { describe, expect, it } from 'vitest';
import {
  AIRCRAFT, CEILING, createFlightState, deriveTelemetry, heightAt, neutralInput, steerToward, stepFlight, v3,
  type AircraftId, type FlightState, type PilotInput, type Vec3,
} from './index';

const DT = 1 / 60;
const IDS = Object.keys(AIRCRAFT) as AircraftId[];

type Pilot = Partial<PilotInput> | ((t: number, s: FlightState) => Partial<PilotInput>);

function fly(id: AircraftId, s: FlightState, seconds: number, pilot: Pilot = {}, each?: (s: FlightState, t: number) => void): FlightState {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    const p = typeof pilot === 'function' ? pilot(i * DT, s) : pilot;
    stepFlight(s, { ...neutralInput(), ...p }, AIRCRAFT[id], DT);
    each?.(s, i * DT);
  }
  return s;
}

/** Start at 3000 m heading -Z (north on the map), well clear of terrain. */
const start = (speed: number, alt = 3000) => createFlightState([0, alt, 0], 0, speed);
const nose = (s: FlightState) => v3.rotate([0, 0, -1], s.quat);
const rightWing = (s: FlightState) => v3.rotate([1, 0, 0], s.quat);
/** Compass-style heading: 0 along -Z, positive towards +X (a right turn). */
const heading = (s: FlightState) => Math.atan2(nose(s)[0], -nose(s)[2]);

describe('control directions', () => {
  it('positive pitch raises the nose and climbs', () => {
    const s = fly('phantom', start(220), 1, { pitch: 1 });
    expect(nose(s)[1]).toBeGreaterThan(0.3);
    expect(s.vel[1]).toBeGreaterThan(20);
    expect(s.surfaces.elevator).toBeGreaterThan(0.2);
  });

  it('negative pitch lowers the nose and descends', () => {
    const s = fly('phantom', start(220), 1, { pitch: -1 });
    expect(nose(s)[1]).toBeLessThan(-0.15);
    expect(s.vel[1]).toBeLessThan(-10);
  });

  it('positive roll drops the right wing', () => {
    const s = fly('phantom', start(220), 0.35, { roll: 1 });
    expect(rightWing(s)[1]).toBeLessThan(-0.2);
    expect(s.surfaces.aileron).toBeGreaterThan(0.5);
    const l = fly('phantom', start(220), 0.35, { roll: -1 });
    expect(rightWing(l)[1]).toBeGreaterThan(0.2);
  });

  it('positive yaw swings the nose right, towards +X', () => {
    const s = fly('phantom', start(220), 2, { yaw: 1 });
    expect(heading(s)).toBeGreaterThan(0.1);
    expect(s.surfaces.rudder).toBeGreaterThan(0.2);
    const l = fly('phantom', start(220), 2, { yaw: -1 });
    expect(heading(l)).toBeLessThan(-0.1);
  });

  it('banking right and pulling turns right', () => {
    const s = start(220);
    fly('phantom', s, 0.45, { roll: 1 });
    fly('phantom', s, 2, { pitch: 1 });
    expect(heading(s)).toBeGreaterThan(0.6);
    expect(s.pos[0]).toBeGreaterThan(100);
  });
});

describe('performance envelope', () => {
  it.each(IDS)('%s stays inside its g limit in a full pull under afterburner', (id) => {
    const spec = AIRCRAFT[id];
    let peak = 0;
    fly(id, start(spec.cruiseSpeed), 8, { pitch: 1, boost: true }, (s) => (peak = Math.max(peak, s.g)));
    expect(peak).toBeLessThan(spec.maxG * 1.06);
    expect(peak).toBeGreaterThan(spec.maxG * 0.9);
  });

  it.each(IDS)('%s stops accelerating as soon as the airbrake opens during afterburner spool-up', (id) => {
    const s = fly(id, start(AIRCRAFT[id].cruiseSpeed), 0.5, { boost: true });
    const before = s.speed;
    let peak = before;
    fly(id, s, 1, { brake: true }, (st) => (peak = Math.max(peak, st.speed)));
    expect(peak - before).toBeLessThan(1.5);
    expect(s.speed).toBeLessThan(before - 15);
  });

  it.each(IDS)('%s holds straight and level at cruise with hands off', (id) => {
    const spec = AIRCRAFT[id];
    const s = fly(id, start(spec.cruiseSpeed), 30);
    expect(Math.abs(s.pos[1] - 3000)).toBeLessThan(60);
    expect(Math.abs(s.speed - spec.cruiseSpeed)).toBeLessThan(spec.cruiseSpeed * 0.04);
    expect(s.g).toBeCloseTo(1, 1);
    expect(Math.abs(s.pos[0])).toBeLessThan(1);
  });

  it.each(IDS)('%s reaches its dry and afterburner top speeds', (id) => {
    const spec = AIRCRAFT[id];
    const dry = fly(id, start(spec.cruiseSpeed), 40, { throttle: 1 });
    expect(dry.speed).toBeGreaterThan(spec.maxSpeed * 0.97);
    expect(dry.speed).toBeLessThan(spec.maxSpeed * 1.01);
    const wet = fly(id, start(spec.cruiseSpeed), 40, { boost: true });
    expect(wet.speed).toBeGreaterThan(spec.boostSpeed * 0.98);
    expect(wet.speed).toBeLessThan(spec.boostSpeed * 1.01);
    expect(wet.boost).toBeGreaterThan(0.99);
    expect(wet.mach).toBeGreaterThan(1.4);
  });

  it('afterburner is a real kick: several times the dry acceleration', () => {
    const dry = fly('phantom', start(220), 2, { throttle: 1 });
    const wet = fly('phantom', start(220), 2, { boost: true });
    expect(wet.speed - 220).toBeGreaterThan(3 * (dry.speed - 220));
    expect(wet.speed - 220).toBeGreaterThan(100);
  });

  it('airbrake sheds speed far faster than idle throttle, and locks out the afterburner', () => {
    const spec = AIRCRAFT.phantom;
    const idle = fly('phantom', start(spec.maxSpeed), 3, { throttle: 0 });
    const braked = fly('phantom', start(spec.maxSpeed), 3, { brake: true, boost: true });
    expect(braked.speed).toBeLessThan(idle.speed - 60);
    expect(braked.speed).toBeLessThan(190);
    expect(braked.boost).toBeLessThan(0.01);
    expect(braked.surfaces.airbrake).toBeGreaterThan(0.95);
  });

  it('diving trades height for speed beyond the level top speed; climbing costs it', () => {
    const spec = AIRCRAFT.phantom;
    const dive = start(spec.maxSpeed, 8000);
    fly('phantom', dive, 11, (_t, s) => ({ pitch: nose(s)[1] > -0.6 ? -1 : 0, throttle: 1 }));
    expect(nose(dive)[1]).toBeLessThan(-0.4);
    expect(dive.speed).toBeGreaterThan(spec.maxSpeed * 1.15);

    const climb = start(spec.cruiseSpeed);
    fly('phantom', climb, 6, (_t, s) => ({ pitch: nose(s)[1] < 0.9 ? 1 : 0 }));
    expect(climb.pos[1]).toBeGreaterThan(3500);
    expect(climb.speed).toBeLessThan(spec.cruiseSpeed - 40);
  });

  it('afterburner sustains a vertical climb; cruise power does not', () => {
    const vertical = (boost: boolean) => {
      const s = start(AIRCRAFT.phantom.cruiseSpeed, 1500);
      fly('phantom', s, 14, (_t, st) => ({ pitch: nose(st)[1] < 0.995 ? 1 : 0, boost }));
      return s;
    };
    const wet = vertical(true);
    expect(wet.vel[1]).toBeGreaterThan(300);
    expect(wet.pos[1]).toBeGreaterThan(5000);
    const dry = vertical(false);
    expect(dry.speed).toBeLessThan(AIRCRAFT.phantom.cruiseSpeed * 0.6);
  });

  it('the sky has a soft lid: thrust and lift fade above the ceiling', () => {
    const s = start(AIRCRAFT.viper.cruiseSpeed, 1500);
    let top = 0;
    fly('viper', s, 120, (_t, st) => ({ pitch: nose(st)[1] < 0.995 ? 1 : 0, boost: true }), (st) => (top = Math.max(top, st.pos[1])));
    expect(top).toBeGreaterThan(CEILING);
    expect(top).toBeLessThan(CEILING * 2.2);
  });
});

describe('turning and energy', () => {
  const turn = (id: AircraftId, speed: number, seconds: number, extra: Partial<PilotInput> = {}) => {
    const s = start(speed);
    fly(id, s, 0.45, { roll: 1, ...extra });
    let peakG = 0;
    let turned = 0;
    let last = heading(s);
    fly(id, s, seconds, { pitch: 1, ...extra }, (st) => {
      peakG = Math.max(peakG, st.g);
      let d = heading(st) - last;
      if (d > Math.PI) d -= 2 * Math.PI;
      if (d < -Math.PI) d += 2 * Math.PI;
      turned += d;
      last = heading(st);
    });
    return { s, peakG, rate: turned / seconds };
  };

  it.each(IDS)('%s is held to its g limit at every speed', (id) => {
    const spec = AIRCRAFT[id];
    for (const v of [spec.cornerSpeed, spec.maxSpeed, spec.boostSpeed]) {
      const { peakG } = turn(id, v, 4, { boost: v > spec.maxSpeed });
      expect(peakG).toBeLessThan(spec.maxG * 1.25);
      expect(peakG).toBeGreaterThan(spec.maxG * 0.8);
    }
  });

  it('a hard turn bleeds speed', () => {
    const { s } = turn('phantom', 220, 6);
    expect(s.speed).toBeLessThan(185);
  });

  it('turns are tightest near corner speed and wide at extreme speed', () => {
    const spec = AIRCRAFT.phantom;
    const corner = turn('phantom', spec.cornerSpeed, 2).rate;
    const fast = turn('phantom', spec.boostSpeed, 2, { boost: true }).rate;
    expect(corner).toBeGreaterThan(0.45);
    expect(fast).toBeLessThan(corner * 0.5);
  });

  it('velocity lags the nose: the aircraft carries momentum into a turn', () => {
    const s = start(220);
    fly('phantom', s, 0.4, { pitch: 1 });
    expect(s.aoa).toBeGreaterThan(0.1);
    const path = Math.asin(s.vel[1] / s.speed);
    expect(Math.asin(nose(s)[1])).toBeGreaterThan(path + 0.1);
  });

  it('airbrake plus full aft stick allows post-stall angles of attack below corner speed', () => {
    const spec = AIRCRAFT.ghost;
    let normal = 0;
    fly('ghost', start(spec.cornerSpeed * 0.9), 2, { pitch: 1 }, (s) => (normal = Math.max(normal, s.aoa)));
    let post = 0;
    const s = fly('ghost', start(spec.cornerSpeed * 0.9), 2, { pitch: 1, brake: true }, (st) => (post = Math.max(post, st.aoa)));
    expect(normal).toBeLessThan(spec.stallAoa * 1.1);
    expect(post).toBeGreaterThan(spec.stallAoa * 1.6);
    expect(s.stall).toBeGreaterThan(0.9);
    expect(s.speed).toBeLessThan(spec.cornerSpeed * 0.6);
  });

  it('a full aileron roll holds heading and loses little height', () => {
    const s = start(220);
    fly('phantom', s, (2 * Math.PI) / AIRCRAFT.phantom.rollRate + 0.2, { roll: 1 });
    expect(Math.abs(heading(s))).toBeLessThan(0.15);
    expect(s.pos[1]).toBeGreaterThan(2900);
  });

  it('each aircraft handles differently', () => {
    const rate = (id: AircraftId) => turn(id, AIRCRAFT[id].cornerSpeed, 2).rate;
    expect(rate('ghost')).toBeGreaterThan(rate('phantom') * 1.1);
    expect(rate('phantom')).toBeGreaterThan(rate('viper') * 1.1);
    expect(rate('phantom')).toBeGreaterThan(rate('titan') * 1.3);
    expect(AIRCRAFT.viper.boostSpeed).toBeGreaterThan(AIRCRAFT.ghost.boostSpeed);
    expect(AIRCRAFT.ghost.boostSpeed).toBeGreaterThan(AIRCRAFT.phantom.boostSpeed);
    expect(AIRCRAFT.phantom.boostSpeed).toBeGreaterThan(AIRCRAFT.titan.boostSpeed);
    // Titan answers the stick slowest.
    const rollAfter = (id: AircraftId) => Math.abs(fly(id, start(AIRCRAFT[id].cruiseSpeed), 0.15, { roll: 1 }).angVel[2]);
    expect(rollAfter('titan')).toBeLessThan(rollAfter('phantom') * 0.6);
    expect(rollAfter('viper')).toBeGreaterThan(rollAfter('phantom'));
  });
});

describe('stall', () => {
  it('a zoom climb at idle runs out of speed, the nose falls through, and power recovers it', () => {
    const spec = AIRCRAFT.phantom;
    const s = start(spec.cruiseSpeed);
    let peakStall = 0;
    let lowestNose = 1;
    let slowest = Infinity;
    fly('phantom', s, 30, (_t, st) => ({ throttle: 0, pitch: st.speed > spec.minSpeed && nose(st)[1] < 0.85 ? 1 : 0 }), (st) => {
      peakStall = Math.max(peakStall, st.stall);
      lowestNose = Math.min(lowestNose, nose(st)[1]);
      slowest = Math.min(slowest, st.speed);
    });
    expect(slowest).toBeLessThan(spec.minSpeed * 0.8);
    expect(peakStall).toBeGreaterThan(0.95);
    expect(lowestNose).toBeLessThan(-0.5);
    fly('phantom', s, 4, { throttle: 1 });
    fly('phantom', s, 10, (_t, st) => ({ throttle: 1, pitch: nose(st)[1] < 0 ? 0.6 : 0 }));
    expect(s.speed).toBeGreaterThan(spec.minSpeed * 2);
    expect(s.stall).toBeLessThan(0.05);
    expect(nose(s)[1]).toBeGreaterThan(-0.1);
  });

  it('controls are weaker near the stall than at cruise', () => {
    const slow = fly('phantom', start(AIRCRAFT.phantom.minSpeed * 0.8), 0.3, { roll: 1 });
    const fast = fly('phantom', start(220), 0.3, { roll: 1 });
    expect(Math.abs(slow.angVel[2])).toBeLessThan(Math.abs(fast.angVel[2]) * 0.7);
  });
});

describe('low altitude', () => {
  it('skimming the surface is faster than flying high', () => {
    const x = 0;
    const z = 0;
    const low = createFlightState([x, heightAt(x, z) + 20, z], 0, 340);
    // Compare a single step so terrain shape does not enter into it.
    const high = createFlightState([x, heightAt(x, z) + 800, z], 0, 340);
    stepFlight(low, { ...neutralInput(), throttle: 1 }, AIRCRAFT.phantom, DT);
    stepFlight(high, { ...neutralInput(), throttle: 1 }, AIRCRAFT.phantom, DT);
    expect(low.speed).toBeGreaterThan(high.speed);
    expect(low.agl).toBeLessThan(25);
    expect(high.agl).toBeGreaterThan(790);
  });
});

describe('robustness', () => {
  it('is deterministic', () => {
    const run = () => {
      const s = createFlightState([10, 2500, -20], 1);
      fly('viper', s, 6, (t) => ({ pitch: Math.sin(t * 3) * 0.8, roll: -0.7, yaw: 0.2, boost: t > 1.5, brake: t > 4 }));
      return s;
    };
    expect(run()).toEqual(run());
  });

  it('depends only on the six kinematic fields, so a snapshot resimulates exactly', () => {
    const a = fly('ghost', start(230), 3, { pitch: 0.6, roll: 0.4, boost: true });
    const b = createFlightState([0, 0, 0]);
    Object.assign(b, {
      pos: [...a.pos], quat: [...a.quat], vel: [...a.vel], angVel: [...a.angVel], thrust: a.thrust, boost: a.boost,
    });
    const pilot = { pitch: -0.3, roll: -1, brake: true };
    fly('ghost', a, 2, pilot);
    fly('ghost', b, 2, pilot);
    expect(b.pos).toEqual(a.pos);
    expect(b.quat).toEqual(a.quat);
    expect(b.vel).toEqual(a.vel);
  });

  it('stays finite under abusive input from any attitude, including zero airspeed', () => {
    let seed = 12345;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) >>> 0) / 4294967296;
    for (const id of IDS) {
      for (const v0 of [0, 5, 60, 400, 900]) {
        const s = start(v0, 6000);
        let p: Partial<PilotInput> = {};
        fly(id, s, 20, (t) => {
          if (Math.round(t / DT) % 20 === 0) {
            p = { pitch: rnd() * 2 - 1, roll: rnd() * 2 - 1, yaw: rnd() * 2 - 1, throttle: rnd(), boost: rnd() > 0.5, brake: rnd() > 0.7 };
          }
          return p;
        });
        for (const n of [...s.pos, ...s.quat, ...s.vel, ...s.angVel, s.g, s.aoa, s.slip, s.stall, s.thrust, s.boost]) {
          expect(Number.isFinite(n)).toBe(true);
        }
        expect(s.speed).toBeLessThan(1500);
        expect(Math.hypot(...s.quat)).toBeCloseTo(1, 6);
      }
    }
  });

  it('behaves the same at a 30 Hz step', () => {
    const a = fly('phantom', start(220), 5, { pitch: 0.5, roll: 0.2 });
    const b = start(220);
    for (let i = 0; i < 150; i++) stepFlight(b, { ...neutralInput(), pitch: 0.5, roll: 0.2 }, AIRCRAFT.phantom, 1 / 30);
    expect(Math.abs(a.speed - b.speed)).toBeLessThan(8);
    expect(v3.len(v3.add(a.pos, b.pos, -1))).toBeLessThan(120);
  });

  it('deriveTelemetry reproduces the stepped telemetry from kinematics alone', () => {
    const a = start(220);
    const b = createFlightState([0, 0, 0]);
    fly('phantom', a, 3, { pitch: 0.7 }, (s) => {
      Object.assign(b, { pos: s.pos, quat: s.quat, vel: s.vel, angVel: s.angVel, thrust: s.thrust, boost: s.boost });
      deriveTelemetry(b, AIRCRAFT.phantom, DT);
    });
    expect(b.speed).toBeCloseTo(a.speed, 6);
    expect(Math.abs(b.aoa - a.aoa)).toBeLessThan(0.02);
    expect(Math.abs(b.g - a.g)).toBeLessThan(a.g * 0.25);
    expect(b.surfaces.elevator).toBeGreaterThan(0.2);
  });
});

describe('steerToward (mouse-aim and AI pointing)', () => {
  const unit = (v: Vec3): Vec3 => v3.scale(v, 1 / v3.len(v));
  const offAngle = (s: FlightState, d: Vec3) => Math.acos(Math.min(1, v3.dot(nose(s), d)));
  const chase = (id: AircraftId, d: Vec3, seconds: number) => {
    const s = start(AIRCRAFT[id].cruiseSpeed, 4000);
    fly(id, s, seconds, (_t, st) => ({ ...steerToward(st, AIRCRAFT[id], d), throttle: 0.8 }));
    return s;
  };

  it('steers the right way for each axis', () => {
    const s = start(220);
    const spec = AIRCRAFT.phantom;
    expect(steerToward(s, spec, unit([0.2, 0, -1])).roll).toBeGreaterThan(0.5);
    expect(steerToward(s, spec, unit([0.2, 0, -1])).yaw).toBeGreaterThan(0.2);
    expect(steerToward(s, spec, unit([-0.2, 0, -1])).roll).toBeLessThan(-0.5);
    expect(steerToward(s, spec, unit([-0.2, 0, -1])).yaw).toBeLessThan(-0.2);
    expect(steerToward(s, spec, unit([0, 0.2, -1])).pitch).toBeGreaterThan(0.3);
    expect(steerToward(s, spec, unit([0, -0.2, -1])).pitch).toBeLessThan(-0.3);
    const on = steerToward(s, spec, [0, 0, -1]);
    expect(Math.abs(on.pitch) + Math.abs(on.roll) + Math.abs(on.yaw)).toBeLessThan(0.01);
  });

  const targets: [string, Vec3, number][] = [
    ['5 degrees right', unit([Math.sin(0.087), 0, -Math.cos(0.087)]), 3],
    ['20 degrees left', unit([-Math.sin(0.35), 0, -Math.cos(0.35)]), 5],
    ['10 degrees up', unit([0, Math.sin(0.17), -Math.cos(0.17)]), 3],
    ['10 degrees down', unit([0, -Math.sin(0.17), -Math.cos(0.17)]), 3],
    ['abeam to the right', [1, 0, 0], 9],
    ['high and behind to the left', unit([-0.6, 0.5, 1]), 14],
    ['low to the right', unit([1, -1, -1]), 8],
  ];
  it.each(IDS)('%s settles on the target with wings level', (id) => {
    for (const [, d, seconds] of targets) {
      const s = chase(id, d, seconds);
      expect(offAngle(s, d)).toBeLessThan(0.035);
      if (Math.abs(d[1]) < 0.3) expect(Math.abs(rightWing(s)[1])).toBeLessThan(0.15);
    }
  });

  it('does not wander once on target', () => {
    const d = unit([0.3, 0.1, -1]);
    const s = chase('phantom', d, 8);
    let worst = 0;
    fly('phantom', s, 4, (_t, st) => steerToward(st, AIRCRAFT.phantom, d), (st) => (worst = Math.max(worst, offAngle(st, d))));
    expect(worst).toBeLessThan(0.02);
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
