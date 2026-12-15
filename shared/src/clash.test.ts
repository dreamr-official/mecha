import { describe, expect, it } from 'vitest';
import { Clash, HEAT_SECONDS, clashPos, courseDistance, flyFormation, formationFlow, idle, rockfall,
  BRIEFING_SECONDS, EXTRACTION_BONUS, RELAY_BONUS, RELAYS, RECOVERY, SIGNAL_LANES, standings, station, UPLINK, PACE } from './clash';
import { LAKE_LEVEL } from './terrain';
import { hitsWorld } from './structures';
import { TICK_RATE } from './protocol';
import { CROSSINGS } from './crossings';
import { OUTCROPS } from './outcrops';

const dt = 1 / TICK_RATE;

describe('Canyon Clash', () => {
  it.each([
    ['Sky Tram',CROSSINGS[1].d,0,0],
    ['The Fangs',OUTCROPS[0].d,-50,0],
  ] as const)('blocks scoring through %s but leaves the open lane clear',(_,distance,side,lift)=>{
    function play(lane:number) {
      const m=new Clash();
      m.time=(distance-courseDistance(0))/PACE-dt;
      for(let i=0;i<4;i++) m.seat(i,'ACE');
      for (const f of m.pack) Object.assign(f,{ahead:f.slot===1?60:-60,side:lane,lift});
      m.step(new Map([[0,{...idle(),fire:true}]]),dt);
      return [m.pack[0].points,m.pack[1].hp];
    }
    expect(play(55)).toEqual([10,92]);
    expect(play(side)).toEqual([0,100]);
  });

  it('spends one bar on a held dodge and clears a late incoming threat', () => {
    const m=new Clash();
    m.seat(0,'ACE');
    const p=m.pack[0];
    Object.assign(p,{incoming:.37,source:1});
    const inputs=new Map([[0,{...idle(),dodge:1}]]);
    m.step(inputs,dt);
    expect(p.incoming).toBe(0);
    expect(p.reserve).toBeCloseTo(.75,2);
    for (let i=0;i<48;i++) m.step(inputs,dt);
    expect(p.spin).toBe(0);
    expect(p.side).toBeGreaterThan(40);
  });

  it('rewards a close boosted overtake but not a distant one', () => {
    for (const side of [20,90]) {
      const m=new Clash();
      m.pack.forEach(p=>m.seat(p.slot,'ACE'));
      Object.assign(m.pack[0],{ahead:-31,side,thrust:1});
      m.pack[1].side=0;
      m.step(new Map([[0,{...idle(),boost:true}]]),dt);
      expect(m.events.some(e=>e.type==='pass')).toBe(side===20);
    }
  });
  it('settles at the mouse position without drifting and reverses across the centre', () => {
    const p = new Clash().pack[0];
    for (const sign of [1,-1,0]) {
      const input={ ...idle(),cursor:true,roll:.5*sign,pitch:.4*sign };
      for (let i=0; i<150; i++) {
        flyFormation(p,input,dt,i*dt,{separation:0,wake:false});
        expect(Math.abs(p.side)).toBeLessThan(64);
      }
      expect(p.side).toBeCloseTo(63*sign,1);
      expect(p.lift).toBeCloseTo(42.4*sign,1);
    }
  });
  it('keeps the formation on rails and scores nothing during the opening flyby', () => {
    const m = new Clash();
    m.seat(0, 'ACE');
    m.beginBriefing();
    const before = m.frame();
    const inputs = new Map([[0, { ...idle(), boost: true, fire: true, pitch: 1 }]]);
    for (let i = 0; i < TICK_RATE * BRIEFING_SECONDS; i++) m.step(inputs,dt);
    expect(m.time).toBeCloseTo(0);
    expect(m.pack).toEqual(before.pack);
    expect(m.events).toEqual([]);
  });

  function approach(distance: number) {
    const m = new Clash();
    for (const f of m.pack) m.seat(f.slot, `P${f.slot}`);
    m.pack.forEach((f,i) => { f.ahead = i < 2 ? 0 : -50; });
    m.time = (distance - station(0,m.pack[0]) - 1) / PACE;
    const sim = new Clash();
    sim.continueSolo(m.frame(),0);
    sim.pack.forEach(f => f.human = true);
    return sim;
  }

  it('shares a photo finish, without reopening a claimed relay on seat change or fallback', () => {
    const m = approach(RELAYS[0]);
    m.pack.forEach(f => f.side=SIGNAL_LANES[0]);
    m.step(new Map(),dt);
    expect(m.pack.map(f => f.points)).toEqual([RELAY_BONUS, RELAY_BONUS, 0, 0]);
    m.seat(0);
    m.seat(1);
    const solo = new Clash();
    solo.continueSolo(m.frame(),2);
    for (let i=0; i<30; i++) solo.step(new Map(),dt);
    expect(solo.pack.map(f => f.relays)).toEqual([0,0,0,0]);
    expect(solo.pack[2].signals).toBe(1);
  });

  it('locks out a coasting pilot and restores a lost link only in the narrow recovery lane', () => {
    const missed = approach(UPLINK);
    missed.pack[0].points=9999;
    missed.step(new Map(),dt);
    expect(missed.pack[0].extracted).toBe(false);
    const m = approach(RECOVERY);
    m.pack[0].side=SIGNAL_LANES[3];
    m.pack[1].side=SIGNAL_LANES[3]+27;
    m.step(new Map(),dt);
    expect(m.pack.map(p=>p.signals)).toEqual([2,0,0,0]);
  });

  it('requires a live crossing even with the best score, and protects extracted pilots', () => {
    const m = approach(UPLINK);
    m.pack.forEach(f => f.signals=2);
    const [first, down, late] = m.pack;
    down.dead = 1.6;
    down.points = 5000;
    m.step(new Map(),dt);
    expect(first.points).toBe(EXTRACTION_BONUS);
    expect(first.firstOut).toBe(true);
    const inputs = new Map([[2, { ...idle(), fire: true }]]);
    while (!m.finished) m.step(inputs,dt);
    expect(first.hp).toBe(100);
    expect(first.points).toBe(EXTRACTION_BONUS);
    expect(late.extracted).toBe(true);
    expect(late.firstOut).toBe(false);
    expect(late.points).toBeLessThan(EXTRACTION_BONUS);
    expect(m.events.filter(e=>e.type==='relay').map(e=>e.slot)).toEqual([first.slot]);
    expect(down.extracted).toBe(false);
    expect([...m.pack].sort(standings).at(-1)).toBe(down);
    m.restart();
    expect(m.frame().claimed).toBe(0);
    expect(m.pack.some(f => f.extracted || f.firstOut || f.relays)).toBe(false);
  });

  it('pulls up on the first tick even after holding a dive at the lake floor', () => {
    const me = new Clash().pack[0];
    const flow = formationFlow(me, [me], 23);
    let t = 23;
    for (let i = 0; i < 4 * TICK_RATE; i++) {
      t += dt;
      flyFormation(me, { ...idle(), pitch: -1 }, dt, t, flow);
    }
    expect(clashPos(t, me)[1]).toBeCloseTo(LAKE_LEVEL + 9);
    expect(me.dy).toBe(0);
    flyFormation(me, { ...idle(), pitch: 1 }, dt, t + dt, flow);
    expect(clashPos(t + dt, me)[1]).toBeGreaterThan(LAKE_LEVEL + 9);
  });

  it('doubles recharge only when coasting in a live wake, without stacking wakes', () => {
    const [me, lead] = new Clash().pack;
    me.reserve = .2;
    lead.side = lead.lift = 0;
    const pack = [me, lead, { ...lead, slot: 2 }];
    flyFormation(me, idle(), dt, dt, formationFlow(me, pack, dt));
    expect(me.drafting).toBe(true);
    expect(me.reserve).toBeCloseTo(.2 + .36 * dt, 6);
    flyFormation(me, { ...idle(), boost: true }, dt, 2 * dt, formationFlow(me, pack, 2 * dt));
    expect(me.drafting).toBe(false);
    expect(me.reserve).toBeCloseTo(.2 + (.36 - .25) * dt, 6);
    for (const change of [{ dead: 1 }, { side: 25 }, { lift: -30 }, { ahead: -100 }, { ahead: 60 }]) {
      expect(formationFlow(me, [me, { ...lead, ...change }], 0).wake).toBe(false);
    }
  });

  it('requires matching actual altitude on the climb over the first pipeline', () => {
    const [me, lead] = new Clash().pack;
    me.ahead = 0;
    lead.ahead = 108;
    lead.side = lead.lift = 0;
    const time = (10540 - 8510) / 180;
    const rise = clashPos(time, lead)[1] - clashPos(time, me)[1];
    expect(rise).toBeGreaterThan(22);
    expect(formationFlow(me, [me, lead], time).wake).toBe(false);
    me.lift = rise;
    expect(formationFlow(me, [me, lead], time).wake).toBe(true);
  });

  it('continues a dropped guest locally without resetting points, time or slot', () => {
    const match = new Clash();
    match.seat(0, 'HOST');
    match.seat(2, 'GUEST', 'ghost');
    for (let i = 0; i < 11 * TICK_RATE; i++) match.step(new Map(), dt);
    const frame = match.frame();
    const solo = new Clash();
    solo.continueSolo(frame,2);
    expect(solo.pack.filter(f => f.human)).toEqual([frame.pack[2]]);
    expect(solo.events).toHaveLength(0);
    expect(solo.time).toBe(frame.time);
    solo.step(new Map([[2, { ...idle(), boost: true }]]),dt);
    expect(solo.pack[2].thrust).toBeGreaterThan(frame.pack[2].thrust);
    expect(solo.pack.map(f => f.points)).toEqual(frame.pack.map(f => f.points));
  });

  it('awards continuous low flight only over the reservoir, not at cruise or after climbing', () => {
    const match = new Clash();
    match.time = 24;
    match.seat(0, 'SKIM');
    match.seat(1, 'CRUISE');
    const me = match.pack[0];
    me.lift = -74;
    const controls = new Map([[0, { ...idle(), pitch: -1 }]]);
    for (let i = 0; i < TICK_RATE + 1; i++) match.step(controls,dt);
    expect(me.points).toBe(15);
    expect(me.hp).toBe(100);
    expect(match.pack[1].points).toBe(0);
    controls.get(0)!.pitch = 1;
    for (let i = 0; i < TICK_RATE; i++) match.step(controls,dt);
    expect(me.skim).toBe(0);
    expect(me.points).toBe(15);
  });

  it('rewards timed bursts over holding a single button for an entire heat', () => {
    function fly(fire: boolean, boost: boolean, manage = false) {
      const match = new Clash();
      match.seat(0, 'ACE');
      const me = match.pack[0];
      const stick = { ...idle(), fire, boost };
      const input = new Map([[0, stick]]);
      while (!match.finished) {
        if (manage) stick.fire = !me.hot;
        match.step(input, dt);
      }
      return me.points - Math.max(...match.pack.slice(1).map(f => f.points));
    }
    expect(fly(true, false)).toBeLessThan(0);
    expect(fly(false, true)).toBeLessThan(0);
    expect(fly(true, false, true)).toBeGreaterThan(0);
  });

  it('recharges boost only after release', () => {
    const match = new Clash();
    match.seat(0, 'ACE');
    const stick = { ...idle(), boost: true };
    const inputs = new Map([[0, stick]]);
    for (let i = 0; i < 6 * TICK_RATE; i++) match.step(inputs, dt);
    expect(match.pack[0].reserve).toBe(0);
    expect(match.pack[0].thrust).toBeLessThan(.01);
    stick.boost = false;
    for (let i = 0; i < 3 * TICK_RATE; i++) match.step(inputs, dt);
    expect(match.pack[0].reserve).toBeCloseTo(.54);
  });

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
