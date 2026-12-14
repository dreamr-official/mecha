import { describe, expect, it } from 'vitest';
import { createFlightState, damp, hitsWorld, neutralInput, TICK_RATE } from '@mach/shared';
import { CanyonRun, GATES, RADIUS, retryStation, gatePos } from './CanyonRun';

const dt = 1 / TICK_RATE;

function launch() {
  const run = new CanyonRun();
  const f = createFlightState([0, 0, 0]);
  const input = neutralInput();
  run.place(f);
  return { run, f, input };
}

describe('Canyon Run', () => {
  it('leaves clearance across the scoring circles, including the last arch', () => {
    for (const gate of GATES) {
      const [x, y, z] = gatePos(gate);
      for (let r = 0; r <= RADIUS; r += 6) {
        for (let i = 0; i < 48; i++) {
          const a = i * Math.PI / 24;
          expect(hitsWorld(x + r * Math.cos(a), y + r * Math.sin(a), z, 8), `${gate}`).toBe(false);
        }
      }
    }
  });

  it.each([false, true])('can clear every gate following the directional prompts (boost %s)', (boost) => {
    const { run, f, input } = launch();
    input.boost = boost;
    let guide = run.guidance(f.pos[1]);
    for (let tick = 0; tick < 110 * TICK_RATE && !run.finished; tick++) {
      if (tick % 14 === 0) guide = run.guidance(f.pos[1]);
      input.pitch += (guide.vertical - input.pitch) * damp(guide.vertical ? 9 : 16, dt);
      input.roll += (guide.horizontal - input.roll) * damp(guide.horizontal ? 9 : 16, dt);
      run.step(f, input, dt);
    }
    expect(run.crashes).toBe(0);
    expect(run.cleared).toBe(GATES.length);
    expect(run.finished).toBe(true);
    const time = run.time;
    run.step(f, input, dt);
    expect(run.time).toBe(time);
    run.restart(f);
    expect([run.time, run.next, run.cleared, run.finished]).toEqual([0, 0, 0, false]);
  });

  it('pauses, lets a missed ring go and puts a crashed pilot back before the next ring', () => {
    const { run, f, input } = launch();
    run.paused = true;
    run.step(f, input, dt);
    expect(run.time).toBe(0);
    run.paused = false;
    for (let tick = 0; tick < 20 * TICK_RATE && !run.crashes; tick++) run.step(f, input, dt);
    expect(run.crashes).toBe(1);
    expect(run.cleared).toBeLessThan(run.next);
    const index = run.next;
    const score = run.cleared;
    for (let tick = 0; tick < TICK_RATE; tick++) run.step(f, input, dt);
    expect(run.distance).toBeGreaterThan(GATES[index - 1][0]);
    expect(run.distance).toBeLessThan(GATES[index][0] - 300);
    expect(run.cleared).toBe(score);
    expect(hitsWorld(...f.pos, 12)).toBe(false);
    input.pitch = 1;
    for (let tick = 0; tick < 5 * TICK_RATE && run.next === index; tick++) {
      if (f.pos[1] >= GATES[index][2]) input.pitch = 0;
      run.step(f, input, dt);
    }
    expect(run.cleared).toBe(score + 1);
  });

  it('has a safe reset and clear approach from every checkpoint', () => {
    for (let next = 0; next < GATES.length; next++) {
      const { run, f, input } = launch();
      run.next = next;
      run.distance = retryStation(next);
      run.place(f);
      for (let tick = 0; tick < 8 * TICK_RATE && run.next === next && !run.crashes; tick++) {
        const guide = run.guidance(f.pos[1]);
        input.roll = guide.horizontal;
        input.pitch = guide.vertical;
        run.step(f, input, dt);
      }
      expect(run.cleared, `retry ${next}`).toBe(1);
    }
  });
});
