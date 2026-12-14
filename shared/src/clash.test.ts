import { describe, expect, it } from 'vitest';
import { Clash, HEAT_SECONDS, clashPos, idle, rockfall } from './clash';
import { hitsWorld } from './structures';
import { TICK_RATE } from './protocol';

const dt = 1 / TICK_RATE;

describe('Canyon Clash', () => {
  it('awards every pilot tied at the boost limit the advertised lead bonus', () => {
    const match = new Clash();
    match.pack.forEach(f => match.seat(f.slot, `PILOT ${f.slot}`));
    const boosts = new Map([0, 2].map(slot => [slot, { ...idle(), boost: true }]));
    for (const slot of boosts.keys()) match.pack[slot].ahead = 134;
    for (let i = 0; i <= 2 * TICK_RATE; i++) match.step(boosts, dt);
    expect(match.pack.map(f => f.points)).toEqual([45, 0, 45, 0]);
  });

  it('gives the first player a target immediately and scores hits, destruction and respawn', () => {
    const match = new Clash();
    match.seat(0, 'ACE');
    match.seat(1, 'FOIL');
    const inputs = new Map([[0, { ...idle(), fire: true, missile: true }]]);
    match.step(inputs, dt);
    expect(match.pack[0].points).toBe(10);
    expect(match.pack[1].incoming).toBeGreaterThan(0);
    for (let i = 0; i < 4 * TICK_RATE; i++) match.step(inputs, dt);
    expect(match.events).toContainEqual(expect.objectContaining({ type: 'down', slot: 1, by: 0 }));
    expect(match.events).toContainEqual({ type: 'return', slot: 1 });
    expect(match.pack[0].kills).toBeGreaterThan(0);
  });

  it('synchronizes a successful evade without granting a hit and does not transfer it on leave', () => {
    const match = new Clash();
    match.seat(0, 'ONE');
    match.seat(1, 'TWO');
    match.step(new Map([[0, { ...idle(), missile: true }], [1, { ...idle(), flare: true }]]), dt);
    expect(match.events.map(e => e.type)).toContain('evade');
    expect(match.pack[1].incoming).toBe(0);
    expect(match.pack[1].hp).toBe(100);
    expect(match.pack[1].flare).toBeGreaterThan(0);
    match.seat(1);
    expect(match.pack[1].human).toBe(false);
    expect(match.pack[1].flare).toBe(0);
  });

  it('flies the assisted centre line under every span and over the pipes', () => {
    const f = new Clash().pack[0];
    f.ahead = 0;
    for (let t = 0; t <= HEAT_SECONDS; t += dt) {
      if (hitsWorld(...clashPos(t, f), 5)) throw Error(`Unsafe centre at ${t}`);
    }
  });

  it('keeps cruising human pilots apart without steering input', () => {
    const match = new Clash();
    for (let slot = 0; slot < 3; slot++) match.seat(slot, `PILOT ${slot}`);
    for (let i = 0; i < 12 * TICK_RATE; i++) match.step(new Map(), dt);
    const lanes = match.pack.slice(0, 3).map(f => f.side).sort((a, b) => a - b);
    expect(lanes[1] - lanes[0]).toBeGreaterThan(16);
    expect(lanes[2] - lanes[1]).toBeGreaterThan(16);
  });

  it('shares rockfall timing, AI pressure, intermission standings and a clean rematch', () => {
    const match = new Clash();
    match.seat(0, 'ACE');
    const saved = match.frame();
    while (!match.finished) match.step(new Map(), dt);
    expect(saved.pack[0].ahead).toBe(-92);
    expect(match.events.some(e => e.type === 'pulse' && e.slot > 0)).toBe(true);
    expect(match.events.some(e => e.type === 'rock')).toBe(true);
    expect(match.pack.some(p => p.points > 0)).toBe(true);
    match.frame();
    const end = match.frame();
    match.step(new Map(), dt);
    expect(match.frame()).toEqual(end);
    match.restart();
    expect(match.frame()).toEqual({ ...saved, round: 2 });
  });

  it('leaves the opening clear and separates rockslides from AI attacks', () => {
    const match = new Clash();
    match.seat(0, 'ACE');
    let slides = 0, falling = false, shots = 0;
    while (!match.finished) {
      match.step(new Map(), dt);
      const rocks = rockfall(match.time);
      if (rocks.length && !falling) slides++;
      falling = !!rocks.length;
      const attacks = match.events.filter(e => e.type === 'pulse' || e.type === 'launch');
      if (falling || match.time < 6) expect(attacks).toHaveLength(0);
      if (match.time < 6) expect(falling).toBe(false);
      shots += attacks.length;
      match.events = [];
    }
    expect(slides).toBe(3);
    expect(shots).toBeGreaterThan(20);
    expect(shots).toBeLessThan(140);
  });
});
