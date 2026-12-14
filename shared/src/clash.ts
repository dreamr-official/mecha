import { lineOfSight } from './combat';
import { clamp, damp, v3, type Vec3 } from './math';
import { hitsWorld } from './structures';
import { LAKE_LEVEL, overWater, trenchLine } from './terrain';
import type { PilotInput } from './flight';
import type { AircraftId } from './aircraft';

export const CLASH_ROOM = 'canyon-clash';
export const HEAT_SECONDS = 78;
export const PACE = 180;
const START = 8510;
const names = ['ROOK', 'EMBER', 'HALO', 'KITE'];
const aircraft: AircraftId[] = ['phantom', 'viper', 'ghost', 'titan'];
export type Stick = Pick<PilotInput, 'roll' | 'pitch' | 'boost' | 'brake' | 'fire' | 'missile' | 'flare'>;
export const idle = (): Stick => ({ roll: 0, pitch: 0, boost: false, brake: false, fire: false, missile: false, flare: false });

function fighter(slot: number) {
  return {
    slot, name: names[slot], aircraft: aircraft[slot], human: false, hp: 100, points: 0, kills: 0, dead: 0, shield: 0,
    ahead: slot * 62 - 92, side: [0, -26, 22, 4][slot], lift: [0, 8, -7, 18][slot],
    dx: 0, dy: 0, thrust: 0, reserve: 1, drafting: false, cooldown: 0, heat: 0, hot: false, skim: 0,
    seeker: 0, flare: 0, incoming: 0, source: -1, mid: 0, brakeTime: 0, inputTick: 0,
  };
}
export type Fighter = ReturnType<typeof fighter>;
export type ClashEvent =
  | { type: 'pulse'; slot: number; target: number; origin: Vec3; end: Vec3; shot: number }
  | { type: 'down'; slot: number; by: number; pos: Vec3 }
  | { type: 'return'; slot: number }
  | { type: 'launch' | 'burst' | 'evade'; slot: number; target: number; mid: number; pos: Vec3 }
  | { type: 'rock'; slot: number; pos: Vec3 };
export interface ClashFrame {
  time: number;
  round: number;
  pack: Fighter[];
  events: ClashEvent[];
  lobby?: { host: number; countdown: number };
}

// The formation keeps moving even during a respawn. Lift together over the broken pipes.
export const station = (t: number, f: Fighter) => START + PACE * t + f.ahead;
function level(d: number) {
  let y = 117 + 13 * Math.sin(d / 385);
  for (const pipe of [11000, 17600]) {
    const u = clamp(1 - (Math.abs(d - pipe) - 125) / 530, 0, 1);
    y += 87 * u * u * (3 - 2 * u);
  }
  const skim = clamp(1 - (Math.abs(d - 13300) - 1300) / 800, 0, 1);
  y -= 34 * skim * skim * (3 - 2 * skim);
  const climb = clamp(1 - Math.abs(d - 20600) / 1430, 0, 1);
  y += 190 * climb * climb * (3 - 2 * climb);
  return y;
}
function lakeFloor(d: number) {
  return LAKE_LEVEL + 9 - .22 * Math.max(0, 11700 - d, d - 15400);
}
function altitude(d: number, f: Fighter) {
  return Math.max(lakeFloor(d), level(d) + f.lift);
}
export function clashPos(t: number, f: Fighter): Vec3 {
  const d = station(t, f);
  // Cushion the dive over the lake; islands and bridge piers are still solid.
  return [trenchLine(d) + f.side, altitude(d, f), -d];
}

const slides = [8, 39, 73];
export const ROCKS_PER_SLIDE = 5;
export interface Rock { pos: Vec3; size: number; id: number; side: number }
export function rockfall(time: number): Rock[] {
  const rocks: Rock[] = [];
  for (const [n, start] of slides.entries()) {
    if (time < start || time > start + 4) continue;
    const side = n % 2 ? -1 : 1;
    for (let i = 0; i < ROCKS_PER_SLIDE; i++) {
      const age = time - start - i * 0.085;
      if (age < 0 || age > 3.5) continue;
      const d = START + start * PACE + 420 + i * 22;
      const y = 351 + 55 * Math.sin(n + i * 4) - 38 * age * age;
      if (y < 10) continue;
      const x = trenchLine(d) + side * (125 - age * (32 + (i * 7 % 23)));
      rocks.push({ pos: [x, y, -d], size: 7 + (i * 17 + n * 3) % 12, id: n * ROCKS_PER_SLIDE + i, side });
    }
  }
  return rocks;
}

/** Assisted arcade aim: favour the closest rival in the player's lane, never through rock. */
export function rival(me: Fighter, pack: Fighter[], positions: Vec3[]) {
  let best = -1;
  let cost = Infinity;
  for (const f of pack) {
    const gap = f.ahead - me.ahead;
    if (gap < 12 || f.dead || f.shield) continue;
    const drift = Math.hypot(f.side - me.side, f.lift - me.lift);
    const score = drift + gap * 0.18;
    const lane = me.human ? 17 + Math.min(16, gap * .18) : 25 + gap * .13;
    if (drift > lane || gap > 188 || score >= cost || !lineOfSight(positions[me.slot], positions[f.slot])) continue;
    best = f.slot;
    cost = score;
  }
  return best;
}

function bot(f: Fighter, time: number): Stick {
  const phase = time * 0.63 + f.slot * 2.1;
  // Take turns making short passes, leaving the pilot room to dodge each slide.
  const pass = (time + 3 * f.slot) % 12;
  const clear = time > 6 && !slides.some(start => time >= start - 1.5 && time < start + 4);
  return {
    roll: clamp((Math.sin(phase) * 46 - f.side) / 24, -1, 1),
    pitch: clamp((Math.cos(phase * 1.35) * 29 - f.lift) / 25, -1, 1),
    boost: Math.sin(phase * 0.7) > 0.2, brake: Math.sin(phase * 0.7) < -0.6,
    fire: clear && pass < 1.7,
    missile: clear && time > 14 && pass > 1.8 && pass < 2.2,
    flare: f.incoming > 0 && f.incoming < 0.42 && Math.cos(phase) > 0.2,
  };
}

// Measure the wake along the curved route, before moving any pilots this tick.
export function formationFlow(f: Fighter, pack: Fighter[], time: number) {
  let separation = 0, wake = false;
  for (const other of pack) {
    if (other.slot === f.slot || other.dead) continue;
    const lead = other.ahead - f.ahead;
    const lateral = f.side - other.side;
    if (!wake && lead >= 24 && lead <= 110 && Math.abs(lateral) < 22) {
      const vertical = altitude(station(time, f), f) - altitude(station(time, other), other);
      wake = vertical * vertical + lateral * lateral < 22 ** 2;
    }
    const gap = Math.sqrt(lead * lead + (f.lift - other.lift) ** 2 + lateral * lateral);
    const direction = Math.sign(f.side - other.side || f.slot - other.slot);
    separation += direction * Math.max(0, 32 - gap) * 2;
  }
  return { separation, wake };
}

export function flyFormation(f: Fighter, input: Stick, dt: number, time: number, { separation, wake }: ReturnType<typeof formationFlow>) {
  f.dx += (input.roll * 94 + separation - 0.6 * f.side - f.dx) * damp(9, dt);
  f.dy += (input.pitch * 76 - 0.65 * f.lift - f.dy) * damp(9, dt);
  // Airbraking is a short manoeuvre, not a way to camp behind the entire pack.
  f.brakeTime = clamp(f.brakeTime + (input.brake ? dt : -dt * 0.6), 0, 1.35);
  const braking = input.brake && f.brakeTime < 1.35;
  const boosting = input.boost && !braking && f.reserve > 0;
  f.drafting = wake && !input.boost && f.reserve < 1;
  const recharge = f.drafting ? .36 : .18;
  f.reserve = clamp(f.reserve + dt * (boosting ? -.25 : input.boost ? 0 : recharge), 0, 1);
  f.thrust += ((braking ? -1 : boosting ? 1 : 0) - f.thrust) * damp(5, dt);
  f.side = clamp(f.side + f.dx * dt, -126, 126);
  f.ahead = clamp(f.ahead + (f.thrust * 81 - f.ahead * 0.42) * dt, -134, 134);
  const d = station(time, f);
  const minLift = d > 11300 && d < 15800 ? Math.max(-95, lakeFloor(d) - level(d)) : -95;
  f.lift = clamp(f.lift + f.dy * dt, minLift, 106);
  if (f.lift === minLift && f.dy < 0) f.dy = 0;
  if (f.lift === 106 && f.dy > 0) f.dy = 0;
  if (Math.abs(f.side) === 126 && f.dx * f.side > 0) f.dx = 0;
}

export class Clash {
  pack = names.map((_, i) => fighter(i));
  time = 0;
  round = 1;
  events: ClashEvent[] = [];
  private shot = 0;
  private bonus = 2;

  get finished() { return this.time >= HEAT_SECONDS; }

  /** If the room is gone, finish this heat locally without replaying past bonuses or events. */
  continueSolo(frame: ClashFrame, slot: number) {
    this.time = frame.time;
    this.round = frame.round;
    this.pack = frame.pack.map(f => ({ ...f, human: f.slot === slot }));
    this.events = [];
    this.shot = Math.max(...this.pack.map(f => f.mid));
    this.bonus = (Math.floor(this.time / 2) + 1) * 2;
  }

  seat(slot: number, name?: string, airframe: AircraftId = 'phantom') {
    for (const target of this.pack) {
      if (target.incoming && (target.source === slot || target.slot === slot)) this.resolve(target, true);
    }
    const f = this.pack[slot] = fighter(slot);
    if (name) {
      f.human = true;
      f.name = name;
      f.aircraft = airframe;
    }
  }

  restart() {
    this.round++;
    this.time = 0;
    this.events = [];
    this.bonus = 2;
    this.pack = this.pack.map(f => ({ ...fighter(f.slot), human: f.human, name: f.name, aircraft: f.aircraft }));
  }

  frame(): ClashFrame {
    const events = this.events;
    this.events = [];
    return { time: this.time, round: this.round, pack: this.pack.map(f => ({ ...f })), events };
  }

  private hurt(f: Fighter, amount: number, pos: Vec3, from?: Fighter) {
    if (f.dead || f.shield) return;
    f.hp = Math.max(0, f.hp - amount);
    if (from) from.points += 10;
    if (f.hp) return;
    if (from) {
      from.kills++;
      from.points += 100;
    }
    f.dead = 1.6;
    f.drafting = false;
    if (f.incoming) this.resolve(f, true);
    this.events.push({ type: 'down', slot: f.slot, by: from?.slot ?? -1, pos });
  }

  private resolve(f: Fighter, evade: boolean) {
    f.incoming = 0;
    const pos = clashPos(this.time, f);
    this.events.push({ type: evade ? 'evade' : 'burst', slot: f.source, target: f.slot, mid: f.mid, pos });
    if (!evade) this.hurt(f, 50, pos, this.pack[f.source]);
  }

  step(inputs: Map<number, Stick>, dt: number) {
    if (this.finished) return;
    this.time = Math.min(HEAT_SECONDS, this.time + dt);
    const sticks = this.pack.map(f => f.human ? inputs.get(f.slot) ?? idle() : bot(f, this.time));
    const rocks = rockfall(this.time);
    const flow = this.pack.map(f => formationFlow(f, this.pack, this.time));
    for (const f of this.pack) {
      if (f.dead) {
        f.dead = Math.max(0, f.dead - dt);
        if (!f.dead) {
          Object.assign(f, { ahead: -108, side: 0, lift: 0, dx: 0, dy: 0, thrust: 0, brakeTime: 0, hp: 100, shield: 1.4, heat: 0, hot: false });
          this.events.push({ type: 'return', slot: f.slot });
        }
        continue;
      }
      f.shield = Math.max(0, f.shield - dt);
      flyFormation(f, sticks[f.slot], dt, this.time, flow[f.slot]);
      const pos = clashPos(this.time, f);
      if (hitsWorld(...pos, 5)) {
        f.shield = 0;
        this.hurt(f, 100, pos);
      }
      if (!f.dead && !f.shield && rocks.some(r => v3.len(v3.add(pos, r.pos, -1)) < r.size + 5)) {
        this.events.push({ type: 'rock', slot: f.slot, pos });
        this.hurt(f, 40, pos);
        f.shield = 1.1;
      }
      const skimming = !f.dead && pos[2] <= -12000 && pos[2] >= -15000 &&
        pos[1] <= LAKE_LEVEL + 27 && overWater(pos[0], pos[2]);
      f.skim = skimming ? f.skim + dt : 0;
      if (f.skim >= 1) {
        f.points += 15;
        f.skim -= 1;
      }
    }
    const positions = this.pack.map(f => clashPos(this.time, f));
    for (const f of this.pack) {
      f.cooldown = Math.max(0, f.cooldown - dt);
      if (!f.hot || f.heat < 1 || !sticks[f.slot].fire) f.heat = Math.max(0, f.heat - dt * 0.53);
      if (f.heat < 0.14) f.hot = false;
      if (f.dead) continue;
      f.seeker = Math.max(0, f.seeker - dt);
      f.flare = Math.max(0, f.flare - dt);
      const stick = sticks[f.slot];
      if (f.incoming) {
        f.incoming -= dt;
        if (stick.flare && !f.flare) {
          f.flare = 4;
          this.resolve(f, true);
        } else if (f.incoming <= 0) this.resolve(f, false);
      }
      if (f.dead || (!(stick.missile && !f.seeker) && (!stick.fire || f.cooldown || f.hot))) continue;
      const origin = positions[f.slot];
      const target = rival(f, this.pack, positions);
      if (stick.missile && !f.seeker && target >= 0 && !this.pack[target].incoming) {
        f.seeker = f.human ? 5 : 18;
        const mid = ++this.shot;
        Object.assign(this.pack[target], { incoming: 1.2, source: f.slot, mid });
        this.events.push({ type: 'launch', slot: f.slot, target, mid, pos: origin });
      }
      if (!stick.fire || f.cooldown || f.hot) continue;
      const end = target < 0 ? clashPos(this.time + 1.4, f) : positions[target];
      if (target < 0) {
        end[0] += stick.roll * 145;
        end[1] += stick.pitch * 112;
      }
      this.events.push({ type: 'pulse', slot: f.slot, origin, end, shot: ++this.shot, target });
      f.cooldown = f.human ? 0.115 : 0.25;
      f.heat = Math.min(1, f.heat + 0.13);
      if (f.heat >= 1) f.hot = true;
      if (target >= 0) this.hurt(this.pack[target], f.human ? 8 : 5, end, f);
    }
    if (this.time >= this.bonus) {
      this.bonus += 2;
      const flying = this.pack.filter(f => !f.dead);
      const lead = Math.max(...flying.map(f => f.ahead));
      for (const f of flying) if (f.ahead === lead) f.points += 45;
    }
  }
}
