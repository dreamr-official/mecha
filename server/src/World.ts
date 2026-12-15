import {
  AIRCRAFT, MAX_BOTS, MAX_PLAYERS, SNAPSHOT_RATE, TICK_RATE, encodeSnapshot, encodeSnapshotBody, heightAt, hitsWorld, neutralInput, spawnState, stepFlight,
  type AircraftId, type FlightState, type GameEvent, type InputMsg, type PilotInput, type PlayerInfo, type Quat, type SnapshotEntity, type Vec3,
} from '@mach/shared';
import { botInput, steerToward } from './bots';

const DT = 1 / TICK_RATE;
/** Queued inputs above which the server runs two per tick to drain the backlog. */
const TARGET_DEPTH = 3;
/** Hard cap on queued inputs; older ones are dropped (and show up as a correction). */
const MAX_QUEUE = 30;
/** Ticks without input before a connected pilot's aircraft coasts on its last axes. */
const COAST_AFTER = 12;
/** Ticks of pose history kept for lag compensation (1 s). */
export const HISTORY_TICKS = 60;
/**
 * Ticks a pilot's view may trail the server beyond their measured round trip: the client's
 * minimum interpolation delay (one snapshot interval + 1), the input queue, and 100 ms of slack.
 */
const VIEW_TOLERANCE = TICK_RATE / SNAPSHOT_RATE + 1 + TARGET_DEPTH + 6;
/** Seconds after taking damage in which crashing still gives the attacker the kill. */
export const CRASH_CREDIT = 8;

export interface Pilot {
  id: string;
  slot: number;
  name: string;
  aircraft: AircraftId;
  ai: boolean;
  connected: boolean;
  kills: number;
  deaths: number;
  flight: FlightState;
  hp: number;
  alive: boolean;
  /** Tick at which a destroyed aircraft respawns. */
  respawnTick: number;
  /** Input applied on the most recent step (buttons included): what combat rules read. */
  input: PilotInput;
  /** Server tick the pilot was seeing remote aircraft at when `input` was made. */
  viewTick: number;
  /** Round trip to this pilot as the server measured it (ms), smoothed; `rttJitter` is its mean deviation. */
  rtt: number;
  rttJitter: number;
  /** Who last damaged this aircraft, and when: a crash soon after is their kill. */
  lastHitBy: string;
  lastHitTick: number;
  /** Sequence number of the last input applied; echoed in snapshots for reconciliation. */
  ack: number;
  queue: InputMsg[];
  lastQueuedSeq: number;
  starved: number;
}

export interface Pose {
  pos: Vec3;
  quat: Quat;
  alive: boolean;
}

/**
 * Game rules that run inside the authoritative loop (weapons, missiles, damage, AI).
 * `step` runs once per tick after all aircraft have moved.
 */
export interface WorldSystem {
  step(world: World, dt: number): void;
  onPilotAdded?(world: World, pilot: Pilot): void;
  onPilotRemoved?(world: World, pilot: Pilot): void;
  /** Lets a system drive AI aircraft; return null to fall back to the built-in patrol. */
  botInput?(world: World, pilot: Pilot): PilotInput | null;
}

/** Authoritative simulation of one room. No networking: MachRoom feeds inputs and ships snapshots. */
export class World {
  tick = 0;
  readonly pilots = new Map<string, Pilot>();
  readonly systems: WorldSystem[] = [];
  /** Events produced since the last drain; the room broadcasts them. */
  events: GameEvent[] = [];
  rosterDirty = false;
  /** Seconds a destroyed aircraft waits before respawning. */
  respawnDelay = 0;
  private history: Map<number, Pose>[] = [];

  addPilot(id: string, name: string, aircraft: AircraftId, ai = false): Pilot | null {
    const lo = ai ? MAX_PLAYERS : 0;
    const hi = ai ? MAX_PLAYERS + MAX_BOTS : MAX_PLAYERS;
    const used = new Set([...this.pilots.values()].map((p) => p.slot));
    let slot = lo;
    while (used.has(slot)) slot++;
    if (slot >= hi) return null;
    const pilot: Pilot = {
      id, slot, name, aircraft, ai, connected: true, kills: 0, deaths: 0,
      flight: spawnState(slot, aircraft, !ai), hp: AIRCRAFT[aircraft].hp, alive: true, respawnTick: 0,
      input: neutralInput(), viewTick: this.tick, rtt: 0, rttJitter: 0, lastHitBy: '', lastHitTick: 0, ack: 0, queue: [], lastQueuedSeq: 0, starved: 0,
    };
    this.pilots.set(id, pilot);
    this.rosterDirty = true;
    this.emit({ type: 'joined', id, name });
    this.emit({ type: 'spawn', id, pos: pilot.flight.pos, tick: this.tick });
    for (const s of this.systems) s.onPilotAdded?.(this, pilot);
    return pilot;
  }

  removePilot(id: string): void {
    const pilot = this.pilots.get(id);
    if (!pilot) return;
    this.pilots.delete(id);
    this.rosterDirty = true;
    this.emit({ type: 'left', id });
    for (const s of this.systems) s.onPilotRemoved?.(this, pilot);
  }

  setConnected(id: string, connected: boolean): void {
    const pilot = this.pilots.get(id);
    if (!pilot || pilot.connected === connected) return;
    pilot.connected = connected;
    pilot.queue.length = 0;
    pilot.starved = 0;
    this.rosterDirty = true;
    this.emit({ type: connected ? 'reconnected' : 'dropped', id });
  }

  /** Adds or removes AI aircraft until `count` remain. */
  setBots(count: number): void {
    const want = Math.max(0, Math.min(MAX_BOTS, Math.floor(count) || 0));
    const bots = [...this.pilots.values()].filter((p) => p.ai).sort((a, b) => a.slot - b.slot);
    for (let i = bots.length; i > want; i--) this.removePilot(bots[i - 1].id);
    const names = ['WRAITH', 'ORION', 'VANTA'];
    const types: AircraftId[] = ['viper', 'titan', 'ghost'];
    for (let i = bots.length; i < want; i++) {
      const used = new Set([...this.pilots.values()].map((p) => p.slot));
      let slot = MAX_PLAYERS;
      while (used.has(slot)) slot++;
      const n = slot - MAX_PLAYERS;
      this.addPilot(`ai-${n}`, names[n % names.length], types[n % types.length], true);
    }
  }

  /** Feeds one server-measured round trip (ms) for a pilot: it bounds how far back their shots are rewound. */
  setLatency(id: string, rtt: number): void {
    const p = this.pilots.get(id);
    if (!p || !(rtt >= 0)) return;
    const first = p.rtt === 0 && p.rttJitter === 0;
    p.rttJitter = first ? 0 : p.rttJitter + (Math.abs(rtt - p.rtt) - p.rttJitter) * 0.2;
    p.rtt = first ? rtt : p.rtt + (rtt - p.rtt) * 0.2;
  }

  /**
   * Oldest tick this pilot can honestly have been looking at: remote aircraft reach their screen
   * half a round trip late plus the interpolation delay (which itself grows with the downstream
   * latency and jitter), and the input takes the other half to come back.
   */
  private oldestView(p: Pilot): number {
    const lag = Math.ceil(((p.rtt + 2 * p.rttJitter) / 1000) * TICK_RATE) + VIEW_TOLERANCE;
    return this.tick - Math.min(HISTORY_TICKS, lag);
  }

  pushInput(id: string, msg: InputMsg): void {
    const p = this.pilots.get(id);
    if (!p || p.ai || !p.connected) return;
    // Sequence numbers only move forward: duplicates and replays are ignored.
    if (msg.seq <= p.lastQueuedSeq && p.lastQueuedSeq - msg.seq < 1e6) return;
    p.lastQueuedSeq = msg.seq;
    p.queue.push(msg);
    if (p.queue.length > MAX_QUEUE) p.queue.splice(0, p.queue.length - TARGET_DEPTH);
  }

  step(): void {
    for (const p of this.pilots.values()) this.stepPilot(p);
    const poses = new Map<number, Pose>();
    for (const p of this.pilots.values()) poses.set(p.slot, { pos: [...p.flight.pos], quat: [...p.flight.quat], alive: p.alive });
    this.history.push(poses);
    if (this.history.length > HISTORY_TICKS) this.history.shift();
    for (const s of this.systems) s.step(this, DT);
    this.tick++;
  }

  private stepPilot(p: Pilot): void {
    if (p.ai || !p.connected) {
      const driven = p.ai ? this.systems.reduce<PilotInput | null>((acc, s) => acc ?? s.botInput?.(this, p) ?? null, null) : null;
      // A dropped pilot's aircraft climbs gently straight ahead until they return.
      const ahead: Vec3 = [p.flight.pos[0] + p.flight.vel[0] * 4, Math.max(p.flight.pos[1], heightAt(p.flight.pos[0], p.flight.pos[2]) + 1500), p.flight.pos[2] + p.flight.vel[2] * 4];
      p.viewTick = this.tick;
      this.advance(p, driven ?? (p.ai ? botInput(p.flight, p.aircraft, this.tick, p.slot) : steerToward(p.flight, ahead)));
      return;
    }
    if (p.queue.length === 0) {
      // Late input: hold the aircraft for a few ticks so the client's prediction stays
      // exact, then coast so it never hangs in the air for other players.
      if (++p.starved > COAST_AFTER) this.advance(p, { ...p.input, fire: false, missile: false, flare: false });
      return;
    }
    p.starved = 0;
    const n = p.queue.length > TARGET_DEPTH ? 2 : 1;
    for (let i = 0; i < n; i++) {
      const msg = p.queue.shift()!;
      p.ack = msg.seq;
      p.viewTick = Math.max(this.oldestView(p), Math.min(this.tick, msg.viewTick));
      this.advance(p, msg.input);
    }
  }

  private advance(p: Pilot, input: PilotInput): void {
    p.input = input;
    if (!p.alive) {
      if (this.tick >= p.respawnTick) this.respawn(p);
      return;
    }
    stepFlight(p.flight, input, AIRCRAFT[p.aircraft], DT);
    const [x, y, z] = p.flight.pos;
    if (hitsWorld(x, y, z)) this.destroy(p);
  }

  /** Applies damage decided by a combat system. Returns true if the aircraft was destroyed. */
  damage(id: string, amount: number, by?: string): boolean {
    const p = this.pilots.get(id);
    if (!p || !p.alive || amount <= 0) return false;
    p.hp = Math.max(0, p.hp - amount);
    this.emit({ type: 'damage', id, by, amount, hp: p.hp, tick: this.tick });
    if (by && by !== p.id) {
      p.lastHitBy = by;
      p.lastHitTick = this.tick;
    }
    if (p.hp > 0) return false;
    this.destroy(p, by);
    return true;
  }

  private destroy(p: Pilot, by?: string): void {
    p.alive = false;
    p.deaths++;
    // Flown into the ground (or otherwise lost) soon after being hit: the last attacker gets the kill.
    if ((!by || by === p.id) && p.lastHitBy && this.tick - p.lastHitTick <= CRASH_CREDIT * TICK_RATE && this.pilots.has(p.lastHitBy)) by = p.lastHitBy;
    p.lastHitBy = '';
    const killer = by && by !== p.id ? this.pilots.get(by) : undefined;
    if (killer) killer.kills++;
    p.respawnTick = this.tick + Math.round(this.respawnDelay * TICK_RATE);
    this.rosterDirty = true;
    this.emit({ type: 'destroyed', id: p.id, by, pos: [...p.flight.pos], tick: this.tick });
    if (this.respawnDelay <= 0) this.respawn(p);
  }

  private respawn(p: Pilot): void {
    p.flight = spawnState(p.slot, p.aircraft);
    p.hp = AIRCRAFT[p.aircraft].hp;
    p.alive = true;
    this.emit({ type: 'spawn', id: p.id, pos: [...p.flight.pos], tick: this.tick });
  }

  emit(e: GameEvent): void {
    this.events.push(e);
  }

  drainEvents(): GameEvent[] {
    const out = this.events;
    this.events = [];
    return out;
  }

  /**
   * Where every aircraft was at an earlier tick (clamped to the kept history), for
   * lag-compensated hit tests: pass the shooter's `viewTick`.
   */
  rewind(tick: number): Map<number, Pose> {
    const newest = this.tick - 1;
    const i = this.history.length - 1 - Math.max(0, Math.min(this.history.length - 1, newest - tick));
    return this.history[i] ?? new Map();
  }

  roster(): PlayerInfo[] {
    return [...this.pilots.values()]
      .sort((a, b) => a.slot - b.slot)
      .map(({ slot, id, name, aircraft, ai, connected, kills, deaths }) => ({ slot, id, name, aircraft, ai, connected, kills, deaths }));
  }

  /** Quantised aircraft list shared by every client's snapshot this tick. */
  snapshotBody(): Uint8Array {
    const ents: SnapshotEntity[] = [];
    for (const p of this.pilots.values()) {
      const f = p.flight;
      ents.push({ slot: p.slot, alive: p.alive, pos: f.pos, quat: f.quat, vel: f.vel, angVel: f.angVel, thrust: f.thrust, boost: f.boost, hp: p.hp });
    }
    return encodeSnapshotBody(ents);
  }

  snapshotFor(id: string, body = this.snapshotBody()): Uint8Array {
    const p = this.pilots.get(id);
    return encodeSnapshot(this.tick, p?.ack ?? 0, p?.flight ?? null, p?.alive ?? false, body);
  }
}
