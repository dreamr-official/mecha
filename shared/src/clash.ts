import { lineOfSight } from './combat';
import {
  arenaBot, arenaPosition, arenaSpawn, arenaTarget, flyArena, forward, inRescueZone, rescueBeacon, RESCUE_BONUS,
  BANK_HEIGHT, SKIM_HEIGHT, SKIM_LIMIT, SKIM_STEP, skimAward, stageIndex, type Beacon,
} from './arena';
import { CROSSINGS, crossingHit, sceneryBlocksView } from './crossings';
import { OUTCROPS, THREAD_BONUS, clearance } from './outcrops';
import { clamp, damp, v3, type Vec3 } from './math';
import { hitsWorld } from './structures';
import { PASSAGES, passageAward, passageAt, passageSection } from './passages';
import { LAKE_LEVEL, heightAt, overWater, trenchLine } from './terrain';
import type { PilotInput } from './flight';
import type { AircraftId } from './aircraft';

export const CLASH_ROOM = 'canyon-clash';
export const HEAT_SECONDS = 78;
export const BRIEFING_SECONDS = 60;
export const COUNTDOWN_SECONDS = 6;
export const PACE = 180;
const START = 8510;
export const UPLINK = 22390;
export const courseDistance = (time: number) => START + PACE * time;
export const RELAYS = [11580, 15260, 18680];
export const RECOVERY = 21680;
export const SIGNAL_LANES = [62,-65,55,-55];
export const SIGNAL_HALF_WIDTH = 37;
export const SIGNALS_REQUIRED = 2;
export const signalWidth = (index: number) => index===RELAYS.length ? 21 : SIGNAL_HALF_WIDTH;
export const RELAY_BONUS = 120;
export const EXTRACTION_BONUS = 300;
const objectives = [...RELAYS, UPLINK];
const names = ['ROOK', 'EMBER', 'HALO', 'KITE'];
const aircraft: AircraftId[] = ['phantom', 'viper', 'ghost', 'titan'];
export const ROLL_SECONDS = .62;
export const PASS_BONUS = 85;
export const HIT_POINTS = 10;
export const DOWN_BONUS = 100;
export type Stick = Pick<PilotInput, 'roll' | 'pitch' | 'boost' | 'brake' | 'fire' | 'missile' | 'flare'> &
  { cursor?:boolean; dodge?:number; focus?:number };
export const idle = (): Stick => ({ roll: 0, pitch: 0, boost: false, brake: false, fire: false, missile: false, flare: false });

function fighter(slot: number, arena=false,round=1) {
  return {
    arena,...arenaSpawn(slot,arena ? round : 1), cup:0,
    slot, name: names[slot], aircraft: aircraft[slot], human: false, hp: 100, points: 0, kills: 0, dead: 0, shield: 0,
    relays: 0, signals: 0, extracted: false, firstOut: false,
    brushes: 0, scrape: 0, closest: 100, passages:0, entrance:0, chain:0,
    spin:0, spinDir:0, held:false, passCooldown:0, skims:0,
    ahead: slot * 62 - 92, side: [0, -26, 22, 4][slot], lift: [0, 8, -7, 18][slot],
    dx: 0, dy: 0, thrust: 0, reserve: 1, drafting: false, cooldown: 0, heat: 0, hot: false, skim: 0,
    seeker: 0, flare: 0, incoming: 0, source: -1, mid: 0, brakeTime: 0, inputTick: 0,
  };
}
export type Fighter = ReturnType<typeof fighter>;
export function standings(a: Fighter, b: Fighter) {
  return Number(b.extracted) - Number(a.extracted) || b.points - a.points;
}
export type ClashEvent =
  | { type: 'pulse'; slot: number; target: number; origin: Vec3; end: Vec3; shot: number }
  | { type: 'down'; slot: number; by: number; pos: Vec3 }
  | { type: 'return'; slot: number }
  | { type: 'relay'; slot: number; index: number }
  | { type: 'rescue'; slot: number }
  | { type: 'skim'; slot:number; points:number }
  | { type: 'skimMiss'; slot:number; reason:'shore'|'short'|'level'|'shield' }
  | { type: 'signal'; slot: number; secured: boolean }
  | { type: 'pass'; slot:number; target:number }
  | { type: 'collision'; slot: number; index: number; pos: Vec3 }
  | { type: 'cliff'; slot: number; index: number; pos: Vec3 }
  | { type: 'thread'; slot: number }
  | { type: 'passage'; slot:number; index:number; chain:number }
  | { type: 'launch' | 'burst' | 'evade'; slot: number; target: number; mid: number; pos: Vec3 }
  | { type: 'rock'; slot: number; pos: Vec3 };
export interface ClashFrame {
  time: number;
  round: number;
  claimed: number;
  pack: Fighter[];
  events: ClashEvent[];
  lobby?: { host: number; countdown: number };
  director?: number;
}

// The formation keeps moving even during a respawn. Lift together over the broken pipes.
export const station = (t: number, f: Fighter) => courseDistance(t) + f.ahead;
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
  if (f.arena) return arenaPosition(f,t);
  const d = station(t, f);
  // Cushion the dive over the lake; islands and bridge piers are still solid.
  const descent = clamp((-t-10)/48,0,1);
  return [trenchLine(d) + f.side, altitude(d, f)+880*descent*descent*(3-2*descent), -d];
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
export function rival(me: Fighter, pack: Fighter[], positions: Vec3[], time:number, round:number,focus=-1) {
  const distance=courseDistance(time);
  if (me.arena) return arenaTarget(me,pack,positions,distance,round,focus);
  let best = -1;
  let cost = Infinity;
  for (const f of pack) {
    const gap = f.ahead - me.ahead;
    if (gap < 12 || f.dead || f.shield || f.extracted || f.spin>.18) continue;
    const drift = Math.hypot(f.side - me.side, f.lift - me.lift);
    const score = drift + gap * 0.18;
    const lane = me.human ? 17 + Math.min(16, gap * .18) : 25 + gap * .13;
    if (drift > lane || gap > 188 || score >= cost || !lineOfSight(positions[me.slot], positions[f.slot])) continue;
    if (sceneryBlocksView(positions[me.slot],positions[f.slot],distance,round)) continue;
    best = f.slot;
    cost = score;
  }
  return best;
}

function bot(f: Fighter, time: number, pack: Fighter[], round: number): Stick {
  const phase = time * 0.63 + f.slot * 2.1 + (round-1)*1.7;
  // Take turns making short passes, leaving the pilot room to dodge each slide.
  const pass = (time + 3 * f.slot) % 12;
  const clear = time > 6 && !slides.some(start => time >= start - 1.5 && time < start + 4);
  const distance = station(time, f);
  const relay = RELAYS.findIndex(d => d > distance);
  const recovery = relay<0 && f.signals<SIGNALS_REQUIRED && distance<RECOVERY;
  const gap = (recovery ? RECOVERY : relay<0 ? UPLINK : RELAYS[relay])-distance;
  const avoidance = CROSSINGS.findIndex(({d}) => d - distance < 335 + 20 * f.slot && d - distance > -30);
  const line = OUTCROPS.find(({d}) => d-distance < 345 && d-distance > -70);
  const contest = gap<415 && (relay>=0 || recovery);
  const finale = distance > RELAYS[2];
  // Ember stalks the points leader, Halo races and Kite makes late passes.
  let prey: Fighter | undefined;
  for (const p of pack) {
    const lead = p.ahead-f.ahead;
    if (p.dead || p.extracted || p.shield || lead<16 || lead>180) continue;
    if (!prey || p.points>prey.points) prey=p;
  }
  const pursue = (f.slot===1 || finale || pass<3) && clear ? prey : undefined;
  const lane = line ? line.lane + 8*Math.sin(phase) : avoidance === 2 ? 48 :
    contest ? SIGNAL_LANES[recovery ? 3 : relay] + Math.sin(phase)*15 :
    pursue ? pursue.side : Math.sin(phase)*62;
  const lift = line ? line.lift : avoidance === 0 ? 37 : avoidance===1 || avoidance===3 ? -36 :
    pursue ? pursue.lift : Math.cos(phase*1.35)*34;
  const sprint = gap < (finale ? 560 : 360) + 39 * f.slot;
  const saving = !sprint && gap < 860;
  const attacking = clear && (pass < (finale ? 2.4 : 1.7) || (f.slot===1 && pass>7 && pass<7.85));
  return {
    roll: clamp((lane - f.side) / 17, -1, 1),
    pitch: clamp((lift - f.lift) / 25, -1, 1),
    boost: f.reserve > .03 && (sprint || (!saving && !pursue && Math.sin(phase * .7) > (f.slot===2 ? -.35 : .2))),
    brake: !sprint && !saving && !prey && f.slot!==2 && Math.sin(phase * .7) < -.6,
    fire: attacking,
    missile: clear && time > 14 && pass > 1.8 && pass < 2.2,
    flare: f.incoming > 0 && f.incoming < 0.42 && Math.cos(phase) > -.35,
    dodge: !line && !contest && avoidance<0 && f.incoming>0 && f.incoming<.33 &&
      (f.flare>0 || Math.cos(phase)<=-.35) ? (f.side>0 ? -1 : 1) : 0,
  };
}

// Measure the wake along the curved route, before moving any pilots this tick.
export function formationFlow(f: Fighter, pack: Fighter[], time: number) {
  let separation = 0, wake = false;
  if (f.arena) return { separation,wake };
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
  f.spin = Math.max(0,f.spin-dt);
  if (input.dodge && !f.held && !f.spin && f.reserve>=.25) {
    f.spinDir = Math.sign(input.dodge);
    f.spin = ROLL_SECONDS;
    f.reserve -= .25;
  }
  f.held = !!input.dodge;
  const surge = f.spin ? Math.sin(Math.PI*f.spin/ROLL_SECONDS) : 0;
  if (f.arena) {
    const boost=input.boost && !input.brake && f.reserve>0;
    f.reserve=clamp(f.reserve+dt*(boost ? -.25 : input.boost ? 0 : .18),0,1);
    f.thrust+=((input.brake ? -1 : boost ? 1 : 0)-f.thrust)*damp(6,dt);
    flyArena(f,input,dt,surge);
    return;
  }
  // Mouse coordinates request a position, not a permanent roll. The same
  // acceleration and stick limits apply on the client and in the room.
  const roll = input.cursor ? clamp(((input.roll*126-f.side)*5.2+.46*f.side-.28*f.dx)/107,-1,1) : input.roll;
  const pitch = input.cursor ? clamp(((input.pitch*106-f.lift)*5.2+.54*f.lift-.28*f.dy)/85,-1,1) : input.pitch;
  const velocity = (roll * 107 + separation - .46*f.side)*(1-surge) + f.spinDir*156*surge;
  f.dx += (velocity - f.dx) * damp(11, dt);
  f.dy += (pitch * 85 - 0.54 * f.lift - f.dy) * damp(11, dt);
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
  pack: Fighter[];
  constructor(readonly arena=false) {
    this.pack=names.map((_,i)=>fighter(i,arena));
  }
  time = 0;
  round = 1;
  events: ClashEvent[] = [];
  private shot = 0;
  private bonus = 2;
  protected claimed = 0;

  get finished() { return this.time >= HEAT_SECONDS; }

  beginBriefing() { this.time = -BRIEFING_SECONDS; }
  skipBriefing() { this.time = Math.max(this.time,-COUNTDOWN_SECONDS); }

  /** If the room is gone, finish this heat locally without replaying past bonuses or events. */
  continueSolo(frame: ClashFrame, slot: number) {
    this.time = frame.time;
    this.round = frame.round;
    this.claimed = frame.claimed;
    this.pack = frame.pack.map(f => ({ ...f, human: f.slot === slot }));
    this.events = [];
    this.shot = Math.max(...this.pack.map(f => f.mid));
    this.bonus = (Math.floor(Math.max(0, this.time) / 2) + 1) * 2;
  }

  seat(slot: number, name?: string, airframe: AircraftId = 'phantom') {
    for (const target of this.pack) {
      if (target.incoming && (target.source === slot || target.slot === slot)) this.resolve(target, true);
    }
    const f = this.pack[slot] = fighter(slot,this.arena,this.round);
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
    this.claimed = 0;
    this.pack = this.pack.map(f => ({ ...fighter(f.slot,this.arena,this.round),
      cup:stageIndex(this.round) ? f.cup : 0, human:f.human,name:f.name,aircraft:f.aircraft }));
  }

  frame(): ClashFrame {
    const events = this.events;
    this.events = [];
    return { time: this.time, round: this.round, claimed: this.claimed, pack: this.pack.map(f => ({ ...f })), events };
  }

  private traverse(f:Fighter, previous:Vec3) {
    for (const [i,p] of PASSAGES.entries()) {
      if (f.passages & (1<<i)) continue;
      if (Math.abs(f.z-p.z)>750 || Math.abs(f.x-p.x)>750) continue;
      const {gap,along}=passageSection(p,f.x,f.y,f.z);
      const before=(previous[0]-p.x)*p.sin-(previous[2]-p.z)*p.cos;
      if (gap<5 || f.shield) {
        if (Math.abs(f.entrance)===i+1) f.entrance=0;
        continue;
      }
      if (Math.abs(before)>p.depth && Math.abs(along)<=p.depth) f.entrance=Math.sign(before)*(i+1);
      if (Math.abs(f.entrance)!==i+1 || Math.abs(along)<=p.depth) continue;
      const crossed=f.entrance*along<0;
      f.entrance=0;
      if (!crossed) continue;
      f.passages|=1<<i;
      f.brushes++;
      f.chain++;
      f.points+=passageAward(f.chain);
      f.reserve=Math.min(1,f.reserve+.5);
      this.events.push({type:'passage', slot:f.slot,index:i,chain:f.chain});
    }
  }

  protected lakeRun(f:Fighter, previous:Vec3) {
    if (f.skims>=SKIM_LIMIT) return;
    if (!f.skim && f.y>SKIM_HEIGHT) return;
    const water=overWater(f.x,f.z);
    if (!f.dead && !f.shield && water && f.y<=SKIM_HEIGHT) {
      f.skim=Math.min(3*SKIM_STEP,f.skim+Math.hypot(f.x-previous[0],f.z-previous[2]));
    } else if (f.dead || f.shield || !water || f.skim<SKIM_STEP || f.el<=0) {
      if (!f.dead && f.human && f.skim>=20) this.events.push({type:'skimMiss',slot:f.slot,
        reason:f.shield ? 'shield' : !water ? 'shore' : f.skim<SKIM_STEP ? 'short' : 'level'});
      f.skim=0;
    } else if (f.y>=BANK_HEIGHT) {
      const points=skimAward(f.skim);
      f.points+=points;
      f.skims++;
      f.skim=0;
      f.reserve=Math.min(1,f.reserve+.25);
      this.events.push({type:'skim',slot:f.slot,points});
    }
  }

  private hurt(f: Fighter, amount: number, pos: Vec3, from?: Fighter) {
    if (f.dead || f.shield) return;
    f.hp = Math.max(0, f.hp - amount);
    if (from && !from.extracted) from.points += HIT_POINTS;
    if (f.hp) return;
    f.skim=0;
    f.entrance=0;
    f.chain=0;
    if (from && !from.extracted) {
      from.kills++;
      from.points += DOWN_BONUS;
    }
    f.dead = 1.6;
    f.closest = 100;
    f.drafting = false;
    if (f.incoming) this.resolve(f, true);
    this.events.push({ type: 'down', slot: f.slot, by: from?.slot ?? -1, pos });
  }

  private resolve(f: Fighter, evade: boolean) {
    f.incoming = 0;
    evade ||= f.shield>0;
    const pos = clashPos(this.time, f);
    this.events.push({ type: evade ? 'evade' : 'burst', slot: f.source, target: f.slot, mid: f.mid, pos });
    if (!evade) this.hurt(f, 50, pos, this.pack[f.source]);
  }

  private passCliffs(f: Fighter, pos: Vec3) {
    const index = OUTCROPS.findIndex(o => Math.abs(o.d + pos[2]) < 125);
    if (index < 0) return;
    const outcrop = OUTCROPS[index];
    const bit = 1 << index;
    if (f.scrape & bit) return;
    f.closest = Math.min(f.closest, clearance(outcrop,...pos,courseDistance(this.time)));
    const impact = f.closest < 5;
    if (!impact && -pos[2] < outcrop.d+96) return;
    f.scrape |= bit;
    if (impact && !f.shield) {
      this.events.push({ type: 'cliff', slot: f.slot, index, pos });
      this.hurt(f,45,pos);
      f.thrust = -1;
      f.shield = .55;
    } else if (!impact && f.closest < 25 && !f.shield) {
      f.brushes++;
      f.points += THREAD_BONUS;
      f.reserve = Math.min(1,f.reserve+.25);
      this.events.push({ type: 'thread', slot: f.slot });
    }
    f.closest = 100;
  }

  protected botInput(f:Fighter,beacon?:Beacon) {
    return this.arena ? arenaBot(f,this.pack,this.time,this.round,beacon) : bot(f,this.time,this.pack,this.round);
  }

  step(inputs: Map<number, Stick>, dt: number) {
    if (this.finished) return;
    if (this.time < 0) {
      this.time = Math.min(0, this.time + dt);
      return;
    }
    const previous = this.pack.map(f => station(this.time, f));
    this.time = Math.min(HEAT_SECONDS, this.time + dt);
    const beacon = this.arena ? rescueBeacon(this.time,this.round,this.claimed) : undefined;
    const sticks = this.pack.map(f => f.human ? inputs.get(f.slot) ?? idle() : this.botInput(f,beacon));
    const rocks = this.arena ? [] : rockfall(this.time);
    const flow = this.pack.map(f => formationFlow(f, this.pack, this.time));
    for (const f of this.pack) {
      if (f.extracted) continue;
      if (f.dead) {
        f.dead = Math.max(0, f.dead - dt);
        if (!f.dead) {
          Object.assign(f, { ahead: -108, side: 0, lift: 0, dx: 0, dy: 0, thrust: 0, brakeTime: 0, spin:0, hp: 100, shield: 1.4, heat: 0, hot: false });
          if (this.arena) {
            const leader=this.pack.filter(p=>p!==f && !p.dead).sort(standings)[0];
            if (leader) {
              const angle=leader.az+(f.slot%2 ? .7 : -.7);
              f.x=leader.x-780*Math.sin(angle);
              f.z=leader.z+780*Math.cos(angle);
              f.y=Math.max(leader.y+70,heightAt(f.x,f.z)+110);
              while (passageAt(f.x,f.y,f.z,50)) f.y+=100;
              f.az=angle;
              f.el=0;
            } else Object.assign(f,arenaSpawn(f.slot,this.round));
          }
          this.events.push({ type: 'return', slot: f.slot });
        }
        continue;
      }
      f.shield = Math.max(0, f.shield - dt);
      const from:Vec3 = [f.x,f.y,f.z];
      flyFormation(f, sticks[f.slot], dt, this.time, flow[f.slot]);
      const pos = clashPos(this.time, f);
      if (hitsWorld(...pos, 5) || (this.arena && passageAt(...pos,5))) {
        f.shield = 0;
        this.hurt(f, 100, pos);
      }
      if (this.arena && !f.dead && !f.shield) {
        const index=OUTCROPS.findIndex(o=>Math.abs(o.d+pos[2])<125 && clearance(o,...pos,courseDistance(this.time))<5);
        if (index>=0) {
          this.events.push({type:'cliff',slot:f.slot,index,pos});
          this.hurt(f,45,pos);
          f.shield=.55;
        }
      } else if (!f.dead && !this.arena) this.passCliffs(f,pos);
      if (!f.dead && !f.shield && rocks.some(r => v3.len(v3.add(pos, r.pos, -1)) < r.size + 5)) {
        this.events.push({ type: 'rock', slot: f.slot, pos });
        this.hurt(f, 40, pos);
        f.shield = 1.1;
      }
      if (!f.dead && !f.shield) {
        const index = crossingHit(pos, courseDistance(this.time), this.round);
        if (index >= 0) {
          this.events.push({ type: 'collision', slot: f.slot, index, pos });
          this.hurt(f, 55, pos);
          f.shield = .55;
          f.thrust = -1;
        }
      }
      if (this.arena) {
        if (!f.dead) this.traverse(f,from);
        this.lakeRun(f,from);
      } else {
        const skimming = !f.dead && pos[2] <= -12000 && pos[2] >= -15000 &&
          pos[1] <= SKIM_HEIGHT && overWater(pos[0], pos[2]);
        f.skim = skimming ? f.skim + dt : 0;
        if (f.skim >= 1) {
          f.points += 15;
          f.skim -= 1;
        }
      }
    }
    const positions = this.pack.map(f => clashPos(this.time, f));
    for (const f of this.pack) {
      f.passCooldown = Math.max(0,f.passCooldown-dt);
      if (!this.arena && !f.passCooldown && !f.dead && !f.extracted && !f.shield && f.thrust>.65) {
        for (const other of this.pack) {
          if (other.dead || other.shield || other.extracted || previous[f.slot]>=previous[other.slot] ||
            f.ahead<other.ahead || f.thrust-other.thrust<.45 || v3.len(v3.add(positions[f.slot],positions[other.slot],-1))>38) continue;
          f.passCooldown=4;
          f.points+=PASS_BONUS;
          f.reserve=Math.min(1,f.reserve+.25);
          this.events.push({ type:'pass', slot:f.slot, target:other.slot });
          break;
        }
      }
      f.cooldown = Math.max(0, f.cooldown - dt);
      if (this.arena && f.human && f.hot && sticks[f.slot].fire) {
        // Holding through an overheat costs time, but won't lock out a new pilot indefinitely.
        f.heat = Math.max(0, f.heat - dt * .3);
      } else if (!f.hot || f.heat < 1 || !sticks[f.slot].fire) f.heat = Math.max(0, f.heat - dt * 0.53);
      if (f.heat < 0.14) f.hot = false;
      if (f.dead || f.extracted) continue;
      f.seeker = Math.max(0, f.seeker - dt);
      f.flare = Math.max(0, f.flare - dt);
      const stick = sticks[f.slot];
      if (f.incoming) {
        f.incoming -= dt;
        if (f.spin>.12 && f.incoming<.4) this.resolve(f,true);
        else if (stick.flare && !f.flare) {
          f.flare = 4;
          this.resolve(f, true);
        } else if (f.incoming <= 0) this.resolve(f, false);
      }
      if (f.dead || (!(stick.missile && !f.seeker) && (!stick.fire || f.cooldown || f.hot))) continue;
      const origin = positions[f.slot];
      const target = rival(f, this.pack, positions,this.time,this.round,stick.focus);
      if (this.arena && target<0 && (stick.focus ?? -1)>=0) continue;
      if (stick.missile && !f.seeker && target >= 0 && !this.pack[target].incoming) {
        f.seeker = f.human ? 5 : 18;
        const mid = ++this.shot;
        Object.assign(this.pack[target], { incoming: 1.2, source: f.slot, mid });
        this.events.push({ type: 'launch', slot: f.slot, target, mid, pos: origin });
      }
      if (!stick.fire || f.cooldown || f.hot) continue;
      const end = target>=0 ? positions[target] : this.arena ? v3.add(origin,forward(f),620) : clashPos(this.time + 1.4, f);
      if (target < 0 && !this.arena) {
        end[0] += stick.roll * 145;
        end[1] += stick.pitch * 112;
      }
      this.events.push({ type: 'pulse', slot: f.slot, origin, end, shot: ++this.shot, target });
      f.cooldown = f.human ? 0.115 : this.arena ? .16 : 0.25;
      f.heat = Math.min(1, f.heat + 0.13);
      if (f.heat >= 1) f.hot = true;
      if (target >= 0) this.hurt(this.pack[target], f.human ? 8 : 5, end, f);
    }
    if (this.arena) {
      if (beacon) for (const f of this.pack) {
        if (!inRescueZone(f,beacon)) continue;
        this.claimed |= 1<<beacon.wave;
        f.signals++;
        f.points += RESCUE_BONUS;
        f.reserve = 1;
        this.events.push({ type:'rescue', slot:f.slot });
      }
      if (this.finished) {
        // Award one cup point per rival beaten. Ties never depend on seat order.
        for (const f of this.pack) f.cup+=this.pack.filter(r=>r.points<f.points).length;
      }
      return;
    }
    if (this.time >= this.bonus) {
      this.bonus += 2;
      const flying = this.pack.filter(f => !f.dead && !f.extracted);
      const lead = Math.max(...flying.map(f => f.ahead));
      for (const f of flying) if (f.ahead === lead) f.points += 45;
    }
    // Resolve after damage. Same-tick finishers share the bonus regardless of seat order.
    for (const [index, d] of objectives.entries()) {
      const bit = 1 << index;
      const first = !(this.claimed & bit);
      for (const f of this.pack) {
        if (f.dead || f.extracted || previous[f.slot] >= d || station(this.time, f) < d) continue;
        if (d === UPLINK) {
          if (f.signals < SIGNALS_REQUIRED) continue;
          f.extracted = true;
          f.firstOut = first;
          if (f.incoming) this.resolve(f, true);
          if (!first) continue;
        } else {
          const secured = Math.abs(f.side-SIGNAL_LANES[index])<=SIGNAL_HALF_WIDTH;
          if (secured) f.signals++;
          if (!first || !secured) {
            this.events.push({ type:'signal', slot:f.slot, secured });
            continue;
          }
          f.relays++;
        }
        this.claimed |= bit;
        f.points += d === UPLINK ? EXTRACTION_BONUS : RELAY_BONUS;
        this.events.push({ type: 'relay', slot: f.slot, index });
      }
    }
    for (const f of this.pack) {
      if (f.dead || f.signals>=SIGNALS_REQUIRED || previous[f.slot]>=RECOVERY || station(this.time,f)<RECOVERY) continue;
      const secured = Math.abs(f.side-SIGNAL_LANES[3])<=signalWidth(3);
      if (secured) f.signals=SIGNALS_REQUIRED;
      this.events.push({ type:'signal', slot:f.slot, secured });
    }
  }
}
