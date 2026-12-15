// Network protocol shared by client and server.
//
// Transport is a Colyseus room (WebSocket). Hot-path traffic is hand-packed binary
// (`sendBytes`): inputs up at TICK_RATE, snapshots down at SNAPSHOT_RATE, clock pings.
// Low-rate traffic (welcome, roster, gameplay events) is JSON.
import { AIRCRAFT, type AircraftId } from './aircraft';
import { createFlightState, type FlightState, type PilotInput } from './flight';
import { safeSpawn } from './spawn';
import type { Quat, Vec3 } from './math';
import { heightAt } from './terrain';

export const ROOM_NAME = 'mach';
export const MAX_PLAYERS = 3;
export const MAX_BOTS = 3;
export const TICK_RATE = 60;
export const SNAPSHOT_RATE = 30;
/** Seconds a dropped player's aircraft is kept (on autopilot) while they reconnect. */
export const RECONNECT_WINDOW = 30;

/** Join error code: the room already has MAX_PLAYERS pilots. */
export const ERR_ROOM_FULL = 4101;

export interface JoinOptions {
  name: string;
  aircraft: AircraftId;
  /** Invite code; players with the same code share a room. */
  code?: string;
  /** AI aircraft to add when this join creates the room (0..MAX_BOTS). */
  bots?: number;
}

/** Client → server message types. */
export const C2S = { input: 'i', ping: 'p', bots: 'b', echo: 'e' } as const;
/** Server → client message types. */
export const S2C = { welcome: 'w', snapshot: 's', event: 'e', roster: 'r', pong: 'p', fire: 'f', missiles: 'm' } as const;

/** One simulation tick of pilot input (binary on the wire, see encodeInput). */
export interface InputMsg {
  /** Monotonic per-client sequence number, one per fixed step. */
  seq: number;
  /**
   * Server tick the client was rendering remote aircraft at when this input was made.
   * The server rewinds targets to this tick to lag-compensate hits.
   */
  viewTick: number;
  input: PilotInput;
}

/** Network view of one aircraft. */
export interface EntitySnapshot {
  id: string;
  name: string;
  aircraft: AircraftId;
  ai: boolean;
  alive: boolean;
  pos: Vec3;
  quat: Quat;
  vel: Vec3;
  angVel: Vec3;
  thrust: number;
  boost: number;
  hp: number;
  /** Server tick this state was sampled at. */
  tick: number;
}

/** Roster entry: slow-changing facts about a pilot. `slot` keys the binary snapshots. */
export interface PlayerInfo {
  slot: number;
  id: string;
  name: string;
  aircraft: AircraftId;
  ai: boolean;
  connected: boolean;
  kills: number;
  deaths: number;
}

export interface RosterMsg {
  players: PlayerInfo[];
}

/**
 * Where the pilot in `slot` enters the sky: slots are spread around a circle so nobody spawns
 * inside anybody else. `launch` is a first entry, fast and level on afterburner, as the aircraft
 * leaves the hangar; otherwise it is a respawn or an AI aircraft at cruise speed.
 * The spot is checked for a clear flight path and turned or raised if it has none (`safeSpawn`).
 * The server decides the real one; the client uses the same function to fly solo and to be in
 * the right place the moment it is welcomed.
 */
export function spawnState(slot: number, aircraft: AircraftId, launch = false): FlightState {
  const spec = AIRCRAFT[aircraft];
  const a = (slot / (MAX_PLAYERS + MAX_BOTS)) * Math.PI * 2;
  const x = Math.sin(a) * 1800;
  const z = Math.cos(a) * 1800;
  return safeSpawn([x, heightAt(x, z) + 1200 + (slot >= MAX_PLAYERS ? 300 : 0), z], a + Math.PI / 2, launch ? spec.maxSpeed : spec.cruiseSpeed, aircraft, launch);
}

export interface WelcomeMsg {
  id: string;
  slot: number;
  code: string;
  tickRate: number;
  snapshotRate: number;
  /** Server tick when the welcome was sent. */
  tick: number;
}

export interface BotsMsg {
  count: number;
}

/** A guided missile in flight. Missiles are server-owned state (bullets are events, see `fire`). */
export interface MissileSnapshot {
  /** Unique per room for the lifetime of the missile. */
  mid: number;
  owner: string;
  /** Aircraft being chased, if any. */
  target?: string;
  pos: Vec3;
  vel: Vec3;
}

export type WeaponKind = 'cannon' | 'missile' | 'collision' | 'ground';

/**
 * Gameplay events, broadcast reliably and in order. Combat adds its own members here
 * (projectile spawns carry origin, velocity, seed and tick so every peer simulates the
 * same shot; the server alone decides hits).
 */
export type GameEvent =
  | { type: 'spawn'; id: string; pos?: Vec3; tick?: number }
  | { type: 'destroyed'; id: string; by?: string; pos: Vec3; tick?: number; vel?: Vec3; weapon?: WeaponKind }
  | { type: 'left'; id: string }
  | { type: 'joined'; id: string; name: string }
  | { type: 'dropped'; id: string }
  | { type: 'reconnected'; id: string }
  | { type: 'damage'; id: string; by?: string; amount: number; hp: number; tick?: number }
  /** One cannon round left `id`'s gun. Peers simulate it with `stepBullet`; only the authority decides hits. */
  | { type: 'fire'; id: string; shot: number; tick: number; origin: Vec3; vel: Vec3; seed: number }
  /** `id` launched missile `mid`, guided at `target` when present. */
  | { type: 'missile'; id: string; mid: number; target?: string; pos: Vec3; vel: Vec3 }
  /** Missile `mid` (launched by `id`) ended. `hit` is set when it detonated on an aircraft. */
  | { type: 'missileEnd'; id: string; mid: number; pos: Vec3; reason: 'hit' | 'ground' | 'expired'; hit?: string }
  /** Missile `mid` was fooled by a flare dropped by `id`. */
  | { type: 'decoyed'; id: string; mid: number }
  /** `id` released a flare. */
  | { type: 'flare'; id: string; fid: number; pos: Vec3; vel: Vec3; seed: number }
  /** `id` took damage. `shot` names the cannon round that hit, so peers can remove its tracer. */
  | { type: 'hit'; id: string; by?: string; weapon: WeaponKind; damage: number; hp: number; pos: Vec3; shot?: number }
  /** A warhead went off at `pos` (missile `id`'s owner). Raised on each client for sound and interface; not sent by the server. */
  | { type: 'explosion'; id: string; by?: string; pos: Vec3 }
  /** `by` started tracking, locked, or lost `id` with its missile seeker. */
  | { type: 'lock'; id: string; by: string; state: 'tracking' | 'locked' | 'lost' };

// ---------------------------------------------------------------------------------------
// Binary codecs. All little-endian.

const LE = true;
const BTN_BOOST = 1, BTN_BRAKE = 2, BTN_FIRE = 4, BTN_MISSILE = 8, BTN_FLARE = 16;

export const INPUT_BYTES = 23;

/** seq u32 | viewTick u32 → low 16 bits | pitch, roll, yaw, throttle f32 | buttons u8 */
export function encodeInput(m: InputMsg): Uint8Array {
  const out = new Uint8Array(INPUT_BYTES);
  const v = new DataView(out.buffer);
  const i = m.input;
  v.setUint32(0, m.seq >>> 0, LE);
  v.setUint16(4, m.viewTick & 0xffff, LE);
  v.setFloat32(6, i.pitch, LE);
  v.setFloat32(10, i.roll, LE);
  v.setFloat32(14, i.yaw, LE);
  v.setFloat32(18, i.throttle, LE);
  v.setUint8(22, (i.boost ? BTN_BOOST : 0) | (i.brake ? BTN_BRAKE : 0) | (i.fire ? BTN_FIRE : 0) | (i.missile ? BTN_MISSILE : 0) | (i.flare ? BTN_FLARE : 0));
  return out;
}

const unit = (x: number, lo: number) => (Number.isFinite(x) ? (x < lo ? lo : x > 1 ? 1 : x) : 0);

/**
 * Decodes and sanitises an input. `nowTick` (the receiver's current tick) expands the
 * 16-bit viewTick back to a full tick. Returns null for malformed packets.
 */
export function decodeInput(bytes: Uint8Array, nowTick = 0): InputMsg | null {
  if (bytes.byteLength !== INPUT_BYTES) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const b = v.getUint8(22);
  return {
    seq: v.getUint32(0, LE),
    viewTick: expandTick(v.getUint16(4, LE), nowTick),
    input: {
      pitch: unit(v.getFloat32(6, LE), -1),
      roll: unit(v.getFloat32(10, LE), -1),
      yaw: unit(v.getFloat32(14, LE), -1),
      throttle: unit(v.getFloat32(18, LE), 0),
      boost: (b & BTN_BOOST) !== 0,
      brake: (b & BTN_BRAKE) !== 0,
      fire: (b & BTN_FIRE) !== 0,
      missile: (b & BTN_MISSILE) !== 0,
      flare: (b & BTN_FLARE) !== 0,
    },
  };
}

/** Nearest full tick to `nowTick` whose low 16 bits equal `low`. */
export function expandTick(low: number, nowTick: number): number {
  const base = nowTick - (nowTick & 0xffff) + low;
  if (base - nowTick > 0x8000) return base - 0x10000;
  if (nowTick - base > 0x8000) return base + 0x10000;
  return base;
}

/** What the input must match on both sides of the wire for prediction to be exact. */
export function quantizeInput(i: PilotInput): PilotInput {
  return {
    ...i,
    pitch: Math.fround(unit(i.pitch, -1)),
    roll: Math.fround(unit(i.roll, -1)),
    yaw: Math.fround(unit(i.yaw, -1)),
    throttle: Math.fround(unit(i.throttle, 0)),
  };
}

/** One aircraft inside a binary snapshot. */
export interface SnapshotEntity {
  slot: number;
  alive: boolean;
  pos: Vec3;
  quat: Quat;
  vel: Vec3;
  angVel: Vec3;
  thrust: number;
  boost: number;
  hp: number;
}

/** A decoded snapshot as seen by one client. */
export interface SnapshotMsg {
  tick: number;
  /** Sequence number of the last input the server applied for the receiving client. */
  ack: number;
  /** Exact authoritative state of the receiver's own aircraft after input `ack`. */
  self: FlightState | null;
  selfAlive: boolean;
  entities: SnapshotEntity[];
}

const HEADER_BYTES = 10;
const SELF_BYTES = 64;
export const ENTITY_BYTES = 30;
const FLAG_ALIVE = 1;
const VEL_SCALE = 32; // 1/32 m/s steps, ±1024 m/s
const ANG_SCALE = 24; // 1/24 rad/s steps, ±5.3 rad/s
const HAS_SELF = 1, SELF_ALIVE = 2;

const i16 = (x: number) => Math.max(-32768, Math.min(32767, Math.round(x)));
const i8 = (x: number) => Math.max(-128, Math.min(127, Math.round(x)));
const u8 = (x: number) => Math.max(0, Math.min(255, Math.round(x)));

/** Smallest-three quaternion packing: 2 bits for the dropped component, 3 × 10 bits. */
export function packQuat(q: Quat): number {
  let big = 0;
  for (let i = 1; i < 4; i++) if (Math.abs(q[i]) > Math.abs(q[big])) big = i;
  const sign = q[big] < 0 ? -1 : 1;
  let out = big;
  let shift = 2;
  for (let i = 0; i < 4; i++) {
    if (i === big) continue;
    // Remaining components lie in ±1/√2.
    const n = Math.max(0, Math.min(1023, Math.round((q[i] * sign * Math.SQRT1_2 + 0.5) * 1023)));
    out |= n << shift;
    shift += 10;
  }
  return out >>> 0;
}

export function unpackQuat(p: number): Quat {
  const big = p & 3;
  const q: Quat = [0, 0, 0, 0];
  let shift = 2;
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    if (i === big) continue;
    const c = (((p >>> shift) & 1023) / 1023 - 0.5) * Math.SQRT2;
    q[i] = c;
    sum += c * c;
    shift += 10;
  }
  q[big] = Math.sqrt(Math.max(0, 1 - sum));
  return q;
}

/** Encodes the part of a snapshot every client receives: the quantised aircraft list. */
export function encodeSnapshotBody(entities: SnapshotEntity[]): Uint8Array {
  const out = new Uint8Array(entities.length * ENTITY_BYTES);
  const v = new DataView(out.buffer);
  let o = 0;
  for (const e of entities) {
    v.setUint8(o, e.slot);
    v.setUint8(o + 1, e.alive ? FLAG_ALIVE : 0);
    v.setFloat32(o + 2, e.pos[0], LE);
    v.setFloat32(o + 6, e.pos[1], LE);
    v.setFloat32(o + 10, e.pos[2], LE);
    v.setUint32(o + 14, packQuat(e.quat), LE);
    v.setInt16(o + 18, i16(e.vel[0] * VEL_SCALE), LE);
    v.setInt16(o + 20, i16(e.vel[1] * VEL_SCALE), LE);
    v.setInt16(o + 22, i16(e.vel[2] * VEL_SCALE), LE);
    v.setInt8(o + 24, i8(e.angVel[0] * ANG_SCALE));
    v.setInt8(o + 25, i8(e.angVel[1] * ANG_SCALE));
    v.setInt8(o + 26, i8(e.angVel[2] * ANG_SCALE));
    v.setUint8(o + 27, u8(e.thrust * 255));
    v.setUint8(o + 28, u8(e.boost * 255));
    v.setUint8(o + 29, u8(e.hp));
    o += ENTITY_BYTES;
  }
  return out;
}

/**
 * Full snapshot for one client: header (tick, ack), the receiver's own aircraft at full
 * precision for reconciliation, then the shared body.
 * tick u32 | ack u32 | flags u8 | count u8 | [self 16 × f32] | count × entity
 */
export function encodeSnapshot(tick: number, ack: number, self: FlightState | null, selfAlive: boolean, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(HEADER_BYTES + (self ? SELF_BYTES : 0) + body.byteLength);
  const v = new DataView(out.buffer);
  v.setUint32(0, tick >>> 0, LE);
  v.setUint32(4, ack >>> 0, LE);
  v.setUint8(8, (self ? HAS_SELF : 0) | (selfAlive ? SELF_ALIVE : 0));
  v.setUint8(9, body.byteLength / ENTITY_BYTES);
  let o = HEADER_BYTES;
  if (self) {
    const f = [...self.pos, ...self.quat, ...self.vel, ...self.angVel, self.thrust, self.boost, self.g];
    for (const x of f) {
      v.setFloat32(o, x, LE);
      o += 4;
    }
  }
  out.set(body, o);
  return out;
}

export function decodeSnapshot(bytes: Uint8Array): SnapshotMsg | null {
  if (bytes.byteLength < HEADER_BYTES) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = v.getUint8(8);
  const count = v.getUint8(9);
  const hasSelf = (flags & HAS_SELF) !== 0;
  if (bytes.byteLength !== HEADER_BYTES + (hasSelf ? SELF_BYTES : 0) + count * ENTITY_BYTES) return null;
  let o = HEADER_BYTES;
  let self: FlightState | null = null;
  if (hasSelf) {
    const f = (k: number) => v.getFloat32(o + k * 4, LE);
    // Only the six simulated fields travel; the telemetry is rewritten by the next stepFlight.
    self = Object.assign(createFlightState([f(0), f(1), f(2)]), {
      quat: [f(3), f(4), f(5), f(6)], vel: [f(7), f(8), f(9)], angVel: [f(10), f(11), f(12)], thrust: f(13), boost: f(14), g: f(15),
    });
    o += SELF_BYTES;
  }
  const entities: SnapshotEntity[] = [];
  for (let n = 0; n < count; n++, o += ENTITY_BYTES) {
    entities.push({
      slot: v.getUint8(o),
      alive: (v.getUint8(o + 1) & FLAG_ALIVE) !== 0,
      pos: [v.getFloat32(o + 2, LE), v.getFloat32(o + 6, LE), v.getFloat32(o + 10, LE)],
      quat: unpackQuat(v.getUint32(o + 14, LE)),
      vel: [v.getInt16(o + 18, LE) / VEL_SCALE, v.getInt16(o + 20, LE) / VEL_SCALE, v.getInt16(o + 22, LE) / VEL_SCALE],
      angVel: [v.getInt8(o + 24) / ANG_SCALE, v.getInt8(o + 25) / ANG_SCALE, v.getInt8(o + 26) / ANG_SCALE],
      thrust: v.getUint8(o + 27) / 255,
      boost: v.getUint8(o + 28) / 255,
      hp: v.getUint8(o + 29),
    });
  }
  return { tick: v.getUint32(0, LE), ack: v.getUint32(4, LE), self, selfAlive: (flags & SELF_ALIVE) !== 0, entities };
}

/**
 * Clock sync. ping: client time f64 (ms). pong: echoed client time f64 | server time f64 (ms).
 * The client returns the pong's server time at once as an `echo` (f64), which gives the server
 * its own measurement of the round trip.
 */
export function encodePing(clientTime: number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setFloat64(0, clientTime, LE);
  return out;
}

export function encodePong(ping: Uint8Array, serverTime: number): Uint8Array | null {
  if (ping.byteLength !== 8) return null;
  const out = new Uint8Array(16);
  out.set(ping, 0);
  new DataView(out.buffer).setFloat64(8, serverTime, LE);
  return out;
}

export function encodeEcho(serverTime: number): Uint8Array {
  return encodePing(serverTime);
}

export function decodeEcho(bytes: Uint8Array): number | null {
  if (bytes.byteLength !== 8) return null;
  const t = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(0, LE);
  return Number.isFinite(t) ? t : null;
}

export function decodePong(bytes: Uint8Array): { clientTime: number; serverTime: number } | null {
  if (bytes.byteLength !== 16) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { clientTime: v.getFloat64(0, LE), serverTime: v.getFloat64(8, LE) };
}

// ---------------------------------------------------------------------------------------
// Combat wire messages. Aircraft are named by roster slot, as in the snapshot.

/** A cannon round as it travels: the `fire` event with the shooter as a slot. */
export interface FireRecord {
  slot: number;
  shot: number;
  tick: number;
  seed: number;
  origin: Vec3;
  vel: Vec3;
}

export const FIRE_BYTES = 35;

/**
 * Cannon rounds fired since the last flush (`S2C.fire`, reliable). Rounds are frequent,
 * so they travel packed instead of as JSON `fire` events.
 * count u8 | count × (slot u8 | shot u32 | tick u32 | seed u16 | origin 3 × f32 | vel 3 × f32)
 */
export function encodeFire(shots: FireRecord[]): Uint8Array {
  const n = Math.min(shots.length, 255);
  const out = new Uint8Array(1 + n * FIRE_BYTES);
  const v = new DataView(out.buffer);
  v.setUint8(0, n);
  for (let i = 0, o = 1; i < n; i++, o += FIRE_BYTES) {
    const s = shots[i]!;
    v.setUint8(o, s.slot);
    v.setUint32(o + 1, s.shot >>> 0, LE);
    v.setUint32(o + 5, s.tick >>> 0, LE);
    v.setUint16(o + 9, s.seed & 0xffff, LE);
    for (let k = 0; k < 3; k++) {
      v.setFloat32(o + 11 + k * 4, s.origin[k]!, LE);
      v.setFloat32(o + 23 + k * 4, s.vel[k]!, LE);
    }
  }
  return out;
}

export function decodeFire(bytes: Uint8Array): FireRecord[] | null {
  if (bytes.byteLength < 1) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = v.getUint8(0);
  if (bytes.byteLength !== 1 + n * FIRE_BYTES) return null;
  const shots: FireRecord[] = [];
  for (let i = 0, o = 1; i < n; i++, o += FIRE_BYTES) {
    const f = (k: number) => v.getFloat32(o + 11 + k * 4, LE);
    shots.push({
      slot: v.getUint8(o), shot: v.getUint32(o + 1, LE), tick: v.getUint32(o + 5, LE), seed: v.getUint16(o + 9, LE),
      origin: [f(0), f(1), f(2)], vel: [f(3), f(4), f(5)],
    });
  }
  return shots;
}

/** A missile in the missile snapshot. `target` is NO_SLOT when it flies unguided. */
export interface MissileRecord {
  mid: number;
  owner: number;
  target: number;
  pos: Vec3;
  vel: Vec3;
}

export interface MissilesMsg {
  tick: number;
  missiles: MissileRecord[];
}

export const NO_SLOT = 255;
export const MISSILE_BYTES = 24;
const MISSILE_VEL_SCALE = 16; // 1/16 m/s steps, ±2048 m/s

/**
 * Every missile in flight (`S2C.missiles`), sent alongside each aircraft snapshot while any
 * exist and once more, empty, when the last one ends. Launch and end still arrive as
 * reliable `missile` / `missileEnd` events; this keeps positions and targets authoritative.
 * tick u32 | count u8 | count × (mid u32 | owner u8 | target u8 | pos 3 × f32 | vel 3 × i16)
 */
export function encodeMissiles(tick: number, missiles: MissileRecord[]): Uint8Array {
  const n = Math.min(missiles.length, 255);
  const out = new Uint8Array(5 + n * MISSILE_BYTES);
  const v = new DataView(out.buffer);
  v.setUint32(0, tick >>> 0, LE);
  v.setUint8(4, n);
  for (let i = 0, o = 5; i < n; i++, o += MISSILE_BYTES) {
    const m = missiles[i]!;
    v.setUint32(o, m.mid >>> 0, LE);
    v.setUint8(o + 4, m.owner);
    v.setUint8(o + 5, m.target);
    for (let k = 0; k < 3; k++) {
      v.setFloat32(o + 6 + k * 4, m.pos[k]!, LE);
      v.setInt16(o + 18 + k * 2, i16(m.vel[k]! * MISSILE_VEL_SCALE), LE);
    }
  }
  return out;
}

export function decodeMissiles(bytes: Uint8Array): MissilesMsg | null {
  if (bytes.byteLength < 5) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = v.getUint8(4);
  if (bytes.byteLength !== 5 + n * MISSILE_BYTES) return null;
  const missiles: MissileRecord[] = [];
  for (let i = 0, o = 5; i < n; i++, o += MISSILE_BYTES) {
    missiles.push({
      mid: v.getUint32(o, LE), owner: v.getUint8(o + 4), target: v.getUint8(o + 5),
      pos: [v.getFloat32(o + 6, LE), v.getFloat32(o + 10, LE), v.getFloat32(o + 14, LE)],
      vel: [v.getInt16(o + 18, LE) / MISSILE_VEL_SCALE, v.getInt16(o + 20, LE) / MISSILE_VEL_SCALE, v.getInt16(o + 22, LE) / MISSILE_VEL_SCALE],
    });
  }
  return { tick: v.getUint32(0, LE), missiles };
}
