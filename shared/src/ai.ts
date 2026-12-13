// Lightweight pilot AI: turns what an aircraft can see into a PilotInput.
// Deterministic and render-free, so it runs on the server and in offline single-player.
// Behaviours: patrol, pursuit and gun/missile attack, missile and guns defence, formation flying,
// terrain, ceiling and map-edge avoidance.
import { AIRCRAFT, type AircraftId, type AircraftSpec } from './aircraft';
import { LOADOUT, angleOff, dist, leadPoint, norm, rand, sub, type CombatSim, type LockState } from './combat';
import { GRAVITY, NEUTRAL_THROTTLE, createFlightState, neutralInput, stepFlight, steerToward, type FlightState, type PilotInput, type Steering } from './flight';
import { clamp, damp, v3, type Vec3 } from './math';
import { STRUCTURES, STRUCTURE_SITES, structureAt } from './structures';
import { CEILING, WORLD_SIZE, heightAt, sampleTerrain } from './terrain';

export interface AiContact {
  id: string;
  aircraft: AircraftId;
  team: number;
  alive: boolean;
  flight: FlightState;
}

/** Everything the AI is allowed to know this step. */
export interface AiView {
  /** All aircraft in the sky, including the AI's own. */
  contacts: Iterable<AiContact>;
  /** Missiles currently guiding on this aircraft. */
  threats: { pos: Vec3; vel: Vec3 }[];
  /** This aircraft's own missile seeker, if combat is running. */
  lock?: LockState;
  missiles?: number;
  flares?: number;
  overheated?: boolean;
}

export type AiMode = 'patrol' | 'formation' | 'pursue' | 'attack' | 'evade' | 'defend' | 'recover';

export interface AiBrain {
  rng: { seed: number };
  /** 0 = rookie, 1 = ace. Scales aim error, reaction time and how hard it pulls. */
  skill: number;
  /** Aircraft id to fly formation on, or ''. */
  leader: string;
  /** Formation slot relative to the leader, in the leader's body frame. */
  slot: Vec3;
  /** Distance at which hostiles are noticed (m). */
  sensorRange: number;
  mode: AiMode;
  target: string;
  /** Internal timers and scratch state. */
  retarget: number;
  waypoint: Vec3;
  jink: number;
  jinkSide: number;
  burst: number;
  missileHold: number;
  flareHold: number;
  aimNoise: Vec3;
  sixTime: number;
  /** Heading taken around a structure, and how long to keep preferring it (s). */
  escape: Vec3;
  escapeHold: number;
  escapeScan: number;
  escapeClear: boolean;
  /** Countdown to the next check of the wanted heading (s), and what the last one found. */
  escapeCheck: number;
  escapeNeeded: boolean;
  /** A scan of ways out in progress: the fan, cheapest first, how far through it is and the best found so far. */
  scan: {
    fan: Vec3[]; cost: number[]; order: number[]; pos: number; from: Vec3 | null; want: Vec3;
    best: (Vec3 | null)[]; bestCost: number[]; longest: Vec3; longestScore: number;
  } | null;
  out: PilotInput;
}

export interface AiOptions {
  seed?: number;
  skill?: number;
  leader?: string;
  slot?: Vec3;
  sensorRange?: number;
}

export function createAiBrain(opts: AiOptions = {}): AiBrain {
  return {
    rng: { seed: opts.seed ?? 1 }, skill: clamp(opts.skill ?? 0.6, 0, 1), leader: opts.leader ?? '', slot: opts.slot ?? [35, -4, 45],
    sensorRange: opts.sensorRange ?? 7000, mode: 'patrol', target: '', retarget: 0, waypoint: [0, 0, 0], jink: 0, jinkSide: 1,
    burst: 0, missileHold: 2, flareHold: 0, aimNoise: [0, 0, 0], sixTime: 0, escape: [0, 0, 0], escapeHold: 0, escapeScan: 0,
    escapeClear: false, escapeCheck: (((opts.seed ?? 1) % 9) + 9) % 9 / 60, escapeNeeded: false, scan: null, out: neutralInput(),
  };
}

const FWD: Vec3 = [0, 0, -1];
const UP: Vec3 = [0, 1, 0];
/** Height above ground the AI tries never to go below (m). */
const FLOOR = 140;
const EDGE = WORLD_SIZE / 2 - 3500;

interface Steer {
  /** World direction to point the nose at. */
  dir: Vec3;
  /** World direction the top of the aircraft should face once on target; null = whatever the turn needs. */
  up: Vec3 | null;
  /** 0..1 how much of the airframe's turn rate to use. */
  gain: number;
}

const angleBetween = (a: Vec3, b: Vec3) => Math.acos(clamp(v3.dot(a, b), -1, 1));
const steering: Steering = { pitch: 0, roll: 0, yaw: 0 };

/** Points the nose along `s.dir` with the flight model's own fly-by-wire law, scaled by how hard this pilot pulls. */
export function aiSteer(f: FlightState, spec: AircraftSpec, s: Steer, out: PilotInput): void {
  steerToward(f, spec, s.dir, steering);
  out.roll = steering.roll;
  out.pitch = steering.pitch * (steering.pitch > 0 ? 0.55 + 0.45 * s.gain : 1);
  out.yaw = steering.yaw;
}

/** Throttle, afterburner and airbrake to hold a speed. */
function holdSpeed(f: FlightState, spec: AircraftSpec, want: number, out: PilotInput): void {
  const speed = v3.len(f.vel);
  const idle = spec.minSpeed * 0.5;
  const base = want <= spec.cruiseSpeed
    ? (NEUTRAL_THROTTLE * (want - idle)) / (spec.cruiseSpeed - idle)
    : NEUTRAL_THROTTLE + ((1 - NEUTRAL_THROTTLE) * (want - spec.cruiseSpeed)) / (spec.maxSpeed - spec.cruiseSpeed);
  out.throttle = clamp(base + (want - speed) * 0.012, 0, 1);
  out.boost = want > spec.maxSpeed + 15 && speed < want - 5;
  out.brake = speed > want + 60;
}

/** Radius of the tightest pull-out the airframe can fly at this speed, with a margin for reaction time (m). */
function pullRadius(spec: AircraftSpec, speed: number): number {
  const g = Math.min(spec.maxG, (speed / spec.minSpeed) ** 2) * 0.6 - 1;
  return (speed * speed) / (GRAVITY * Math.max(g, 0.5));
}

/**
 * How urgently the aircraft must climb, 0 (fine) to 1+ (about to hit), and which way is lower ground.
 * Looks along the velocity vector and to both sides, and keeps enough height to pull out of the current dive.
 */
function terrainDanger(f: FlightState, spec: AircraftSpec): { urgency: number; side: number } {
  const speed = Math.max(v3.len(f.vel), 60);
  const dir = v3.scale(f.vel, 1 / speed);
  const pullOut = dir[1] < 0 ? pullRadius(spec, speed) * (1 - Math.sqrt(Math.max(0, 1 - dir[1] * dir[1]))) : 0;
  const need = FLOOR + speed * 0.25;
  let urgency = (need + pullOut - (f.pos[1] - heightAt(f.pos[0], f.pos[2]))) / need;
  for (let i = 1; i <= 5; i++) {
    const t = i * 0.8;
    const x = f.pos[0] + f.vel[0] * t;
    const z = f.pos[2] + f.vel[2] * t;
    // Assume it can arrest some of its sink rate over the look-ahead.
    const y = f.pos[1] + Math.min(f.vel[1], 0) * t + Math.max(f.vel[1], 0) * t * 0.5;
    const margin = y - heightAt(x, z);
    urgency = Math.max(urgency, (need - margin) / need + (margin < 0 ? 0.5 : 0));
  }
  if (urgency <= 0) return { urgency: 0, side: 0 };
  // Which side has lower ground 1.5 s ahead?
  const right = norm([-dir[2], 0, dir[0]]);
  const ax = f.pos[0] + dir[0] * speed * 1.5;
  const az = f.pos[2] + dir[2] * speed * 1.5;
  const off = speed * 1.2;
  const hl = heightAt(ax - right[0] * off, az - right[2] * off);
  const hr = heightAt(ax + right[0] * off, az + right[2] * off);
  return { urgency, side: clamp((hl - hr) / 300, -1, 1) };
}

/** Clearance kept from megastructure members, in metres; closer passes are accepted only when nothing wider is open. */
const STRUCT_MARGIN = [60, 30, 10] as const;
/** Sideways clearance kept from cliff faces at the same three levels (m). */
const WALL_MARGIN = [50, 25, 0] as const;
/** Height kept above the ground along a predicted path at the same three levels (m). */
const GROUND_MARGIN = [100, 50, 12] as const;
/** Time step of a predicted flight (s). At 380 m/s that is 38 m between samples, under the first two margins. */
const ROLL_DT = 0.1;
/** How far ahead a flight is predicted (s), and how much further it must stay clear flying straight on (s). */
const HORIZON = 6;
const BEYOND = 2;
/** How often the wanted heading is re-checked (s). */
const CHECK = 0.15;
/** The wanted heading is left alone unless it meets something within this long (s). */
const REACT = 5;
/** How long a chosen way out is flown before the fan is scanned again (s). */
const COMMIT = 0.5;
/** Test flights of ways out made per tick while a scan is under way. */
const SCAN_BATCH = 6;

/**
 * Sites packed with members (the refinery's hall grid, the comb, the galleries) are flown around or
 * over as one block: their streets are narrower than a turn. An aircraft already inside is not held
 * to this and threads its way out between the members.
 */
const BLOCKS = STRUCTURE_SITES.filter((s) => s.radius <= 2000).map((s) => {
  let top = -Infinity, n = 0;
  for (const p of STRUCTURES) {
    if (Math.hypot(p.x - s.x, p.z - s.z) <= s.radius) {
      top = Math.max(top, p.y + p.hy);
      n++;
    }
  }
  return { x: s.x, z: s.z, r: s.radius + STRUCT_MARGIN[0], top: top + STRUCT_MARGIN[0], n };
}).filter((b) => b.n >= 8);

/** Escape headings as [right, up] around the flight direction: level turns first, then over, then under. */
const FAN: readonly (readonly [number, number])[] = [[1, 0], [-1, 0], [0.8, 0.6], [-0.8, 0.6], [0, 1], [0.8, -0.6], [-0.8, -0.6], [0, -1]];

const ROOF_CELL = 256;
const ROOF_STEP = ROOF_CELL / 4;
const roofSamples = new Map<number, number>();
const roofs = new Map<number, number>();
function roofSample(ix: number, iz: number): number {
  const key = (ix + 16384) * 32768 + (iz + 16384);
  let h = roofSamples.get(key);
  if (h === undefined) roofSamples.set(key, (h = sampleTerrain(ix * ROOF_STEP, iz * ROOF_STEP)));
  return h;
}
/**
 * Height no ground within 64 m of the 256 m cell around a point rises above: lets the predicted
 * flights skip the terrain lookups for every sample well above the land, which is most of them.
 * Read from the terrain function on a 64 m lattice shared between cells, not through the height grid.
 */
function roofAt(x: number, z: number): number {
  const cx = Math.floor(x / ROOF_CELL), cz = Math.floor(z / ROOF_CELL);
  const key = (cx + 4096) * 8192 + (cz + 4096);
  let roof = roofs.get(key);
  if (roof === undefined) {
    roof = -Infinity;
    for (let i = -1; i <= 5; i++) for (let j = -1; j <= 5; j++) roof = Math.max(roof, roofSample(cx * 4 + i, cz * 4 + j));
    // The lattice is 64 m: allow for what stands between its points.
    roofs.set(key, (roof += 40));
  }
  return roof;
}

/**
 * How close a point on a flight path heading (hx, hz) comes to the world: 0 clear of everything by
 * the widest margins, 1 to 3 inside the first, second or third margin of a member, cliff or the ground.
 */
function crowding(x: number, y: number, z: number, hx: number, hz: number, floor: number): number {
  let level = 0;
  while (level < 3 && structureAt(x, y, z, STRUCT_MARGIN[level]!) >= 0) level++;
  if (level === 3 || y >= roofAt(x, z) + GROUND_MARGIN[0]) return level;
  const ground = heightAt(x, z);
  const hl = Math.hypot(hx, hz) || 1;
  for (; level < 3; level++) {
    // A cliff face beside the path counts as well as the floor under it.
    const w = WALL_MARGIN[level]!;
    const sx = (-hz / hl) * w, sz = (hx / hl) * w;
    const g = w > 0 ? Math.max(ground, heightAt(x + sx, z + sz), heightAt(x - sx, z - sz)) : ground;
    if (y >= g + Math.min(GROUND_MARGIN[level]!, floor)) break;
  }
  return level;
}

/** Speed held while flying a way out: the present one, kept between a tight turn's and the cruise; all the engine has in a climb. */
function escapeSpeed(spec: AircraftSpec, speed: number, dir: Vec3): number {
  return dir[1] > 0.3 ? spec.maxSpeed : clamp(speed, spec.cornerSpeed * 1.3, Math.max(spec.cruiseSpeed, spec.cornerSpeed * 1.3));
}

/** Aims past the way out so the controls stay hard over until the flight path is on it. */
function escapeAim(vel: Vec3, dir: Vec3): Vec3 {
  const sp = v3.len(vel) || 1;
  return norm([dir[0] * 3 - (vel[0] / sp) * 2, dir[1] * 3 - (vel[1] / sp) * 2, dir[2] * 3 - (vel[2] / sp) * 2]);
}

/** Angle between two unit vectors (rad). */
function between(a: Vec3, b: Vec3): number {
  return Math.acos(clamp(v3.dot(a, b), -1, 1));
}

const ghost: FlightState = createFlightState([0, 0, 0]);
const ghostIn: PilotInput = neutralInput();
const ghostSteer: Steer = { dir: [0, 0, -1], up: null, gain: 1 };
/** When a predicted flight first came inside each margin (s); Infinity if it never did. [3] is for the packed sites. */
const hitAt = [0, 0, 0, 0];

/**
 * Megastructures are walls, fins, decks and towers up to 900 m tall and the canyons have walls as
 * high and near vertical, so climbing is not always the way out. Rather than guess at turn radii,
 * each heading is test-flown: a copy of the aircraft is stepped through the real flight model with
 * the controls the pilot would use, and checked against structures, cliffs and the ground. When the
 * wanted heading does not survive, returns the nearest one that does, or the one that lasts longest.
 */
function worldEscape(b: AiBrain, f: FlightState, spec: AircraftSpec, want: Steer, wantSpeed: number, dt: number): { dir: Vec3; clear: boolean } | null {
  const speed = Math.max(v3.len(f.vel), 60);
  const dir = v3.scale(f.vel, 1 / speed);
  const floor = Math.max(12, (f.pos[1] - heightAt(f.pos[0], f.pos[2])) * 0.7);
  const blocks = BLOCKS.filter((k) => f.pos[1] > k.top || (f.pos[0] - k.x) ** 2 + (f.pos[2] - k.z) ** 2 > k.r * k.r);
  const ease = damp(8 + b.skill * 10, ROLL_DT);
  /** Test-flies towards `d`, as a way out or with the pilot's own steering; fills `hitAt`. */
  // A flight is abandoned once it comes inside this margin: 2 flies on to the closest, 0 stops at the widest.
  let stopAt = 2;
  const fly = (d: Vec3, escaping: boolean): void => {
    ghost.pos = [f.pos[0], f.pos[1], f.pos[2]];
    ghost.quat = [f.quat[0], f.quat[1], f.quat[2], f.quat[3]];
    ghost.vel = [f.vel[0], f.vel[1], f.vel[2]];
    ghost.angVel = [f.angVel[0], f.angVel[1], f.angVel[2]];
    ghost.thrust = f.thrust;
    ghost.boost = f.boost;
    ghostIn.pitch = b.out.pitch;
    ghostIn.roll = b.out.roll;
    ghostIn.yaw = b.out.yaw;
    hitAt[0] = hitAt[1] = hitAt[2] = hitAt[3] = Infinity;
    const mark = (level: number, t: number): void => {
      for (let i = 0; i < level; i++) if (hitAt[i] === Infinity) hitAt[i] = t;
    };
    const sample = (x: number, y: number, z: number, hx: number, hz: number, t: number): void => {
      mark(crowding(x, y, z, hx, hz, floor), t);
      if (hitAt[3] === Infinity) {
        for (const k of blocks) if (y < k.top && (x - k.x) ** 2 + (z - k.z) ** 2 < k.r * k.r) hitAt[3] = t;
      }
    };
    const until = escaping ? HORIZON : REACT;
    for (let t = ROLL_DT; t <= until + 1e-6 && hitAt[stopAt] === Infinity; t += ROLL_DT) {
      const pitch = ghostIn.pitch, roll = ghostIn.roll, yaw = ghostIn.yaw;
      const v = v3.len(ghost.vel);
      if (escaping) {
        ghostSteer.dir = escapeAim(ghost.vel, d);
        ghostSteer.gain = 1;
        aiSteer(ghost, spec, ghostSteer, ghostIn);
        holdSpeed(ghost, spec, escapeSpeed(spec, v, d), ghostIn);
      } else {
        ghostSteer.dir = d;
        ghostSteer.gain = want.gain;
        aiSteer(ghost, spec, ghostSteer, ghostIn);
        holdSpeed(ghost, spec, wantSpeed, ghostIn);
      }
      ghostIn.pitch = pitch + (ghostIn.pitch - pitch) * ease;
      ghostIn.roll = roll + (ghostIn.roll - roll) * ease;
      ghostIn.yaw = yaw + (ghostIn.yaw - yaw) * ease;
      stepFlight(ghost, ghostIn, spec, ROLL_DT);
      sample(ghost.pos[0], ghost.pos[1], ghost.pos[2], ghost.vel[0], ghost.vel[2], t);
    }
    if (hitAt[stopAt] < Infinity || !escaping) return;
    const v = v3.len(ghost.vel);
    // Arriving with no speed left is no way out.
    if (v < spec.minSpeed * 1.3) return mark(3, HORIZON);
    // What it would meet flying straight on from there.
    for (let s = 50; s <= v * BEYOND; s += 50) {
      const k = s / v;
      sample(ghost.pos[0] + ghost.vel[0] * k, ghost.pos[1] + ghost.vel[1] * k, ghost.pos[2] + ghost.vel[2] * k, ghost.vel[0], ghost.vel[2], HORIZON + k);
    }
  };

  // The wanted heading is re-flown a few times a second; in between, the last verdict stands.
  b.escapeCheck -= dt;
  const checked = b.escapeCheck <= 0;
  if (checked) {
    b.escapeCheck = CHECK;
    stopAt = 0;
    fly(want.dir, false);
    b.escapeNeeded = hitAt[0] < Infinity || hitAt[3] < Infinity;
  }
  if (!b.escapeNeeded) {
    b.scan = null;
    return null;
  }
  const held = b.escapeHold > 0;
  // A way out is flown for a moment before it is judged again: the airframe needs that long to
  // show it is following, and swapping between two ways out flies into what lies between them.
  b.escapeScan -= dt;
  // Scans wait for the check's turn, which differs from bot to bot, so two bots seldom scan in one tick.
  if (held && !b.scan && (b.escapeScan > 0 || !checked)) return { dir: b.escape, clear: b.escapeClear };
  let sc = b.scan;
  if (!sc) {
    b.escapeScan = COMMIT;
    if (held) {
      stopAt = 0;
      fly(b.escape, true);
      if (hitAt[0] === Infinity && hitAt[3] === Infinity) return { dir: b.escape, clear: true };
    }
    const flat = norm(Math.abs(dir[1]) > 0.98 ? [1, 0, 0] : [dir[0], 0, dir[2]]);
    const right: Vec3 = [-flat[2], 0, flat[0]];
    const up: Vec3 = norm([right[1] * dir[2] - right[2] * dir[1], right[2] * dir[0] - right[0] * dir[2], right[0] * dir[1] - right[1] * dir[0]]);
    const fan: Vec3[] = held ? [b.escape] : [];
    for (const a of [0.3, 0.6, 0.9, 1.25, 1.6, 2.1]) {
      for (const [sx, sy] of FAN) fan.push(norm(v3.add(v3.add(v3.scale(dir, Math.cos(a)), right, Math.sin(a) * sx), up, Math.sin(a) * sy)));
    }
    // Back the way it came, for a dead end; and straight over the top.
    fan.push(norm(v3.add(v3.scale(flat, -0.9), right, 0.4)), norm(v3.add(v3.scale(flat, -0.9), right, -0.4)));
    fan.push(norm([flat[0] * 0.5, 1, flat[2] * 0.5]));
    const from = held ? b.escape : null;
    // Least change from the wanted heading, staying with the way out already chosen; climbing costs
    // speed and diving costs height.
    const cost = fan.map((d) => between(d, want.dir) + (from ? 1.5 * between(d, from) : 0) + (d[1] > 0 ? d[1] * 0.8 : -d[1]));
    // Cheapest first: nothing a costlier heading can offer beats one that is already wholly clear.
    const order = fan.map((_, i) => i).sort((i, j) => cost[i]! - cost[j]! || i - j);
    sc = b.scan = {
      fan, cost, order, pos: 0, from, want: want.dir,
      best: [null, null, null, null], bestCost: [Infinity, Infinity, Infinity, Infinity], longest: dir, longestScore: -Infinity,
    };
  }
  const { best, bestCost } = sc;
  // A scan is spread over ticks, a batch of test flights in each, so no one tick pays for the whole fan.
  for (const end = Math.min(sc.order.length, sc.pos + SCAN_BATCH); sc.pos < end && !best[0]; sc.pos++) {
    const i = sc.order[sc.pos]!;
    const d = sc.fan[i]!;
    // Once some heading passes at a margin, the rest need only be flown far enough to see if they pass at a wider one.
    stopAt = best[1] ? 0 : best[2] ? 1 : 2;
    fly(d, true);
    const clearOf = [hitAt[0] === Infinity && hitAt[3] === Infinity, hitAt[0] === Infinity, hitAt[1] === Infinity, hitAt[2] === Infinity];
    for (let k = 0; k < 4; k++) {
      if (clearOf[k] && sc.cost[i]! < bestCost[k]!) {
        best[k] = d;
        bestCost[k] = sc.cost[i]!;
      }
    }
    // Staying with the last choice outweighs a slightly longer flight.
    const score = Math.min(hitAt[2]!, HORIZON + BEYOND) - (sc.from ? 1.5 * between(d, sc.from) : 0) - 0.2 * between(d, sc.want);
    if (score > sc.longestScore) {
      sc.longestScore = score;
      sc.longest = d;
    }
  }
  if (best[0] || sc.pos >= sc.order.length) b.scan = null;
  // Until the scan is through, the best found so far is flown.
  if (best[0]) return { dir: best[0], clear: true };
  if (best[1]) return { dir: best[1], clear: true };
  // Nothing passes at a comfortable distance: accept a closer pass, or failing that whatever flies longest.
  return { dir: best[2] ?? best[3] ?? sc.longest, clear: false };
}

function pickWaypoint(b: AiBrain): void {
  const a = rand(b.rng) * Math.PI * 2;
  const r = 2000 + rand(b.rng) * 9000;
  const x = Math.sin(a) * r;
  const z = Math.cos(a) * r;
  b.waypoint = [x, Math.max(heightAt(x, z), 0) + 500 + rand(b.rng) * 1400, z];
}

function hostile(self: AiContact, o: AiContact): boolean {
  return o.id !== self.id && o.alive && (self.team === 0 || o.team !== self.team);
}

/**
 * One AI decision step. Call at the simulation rate, before `stepFlight`.
 * Returns `brain.out`, which is reused between calls.
 */
export function thinkAi(b: AiBrain, self: AiContact, view: AiView, dt: number): PilotInput {
  const out = b.out;
  const f = self.flight;
  const spec = AIRCRAFT[self.aircraft];
  const gun = LOADOUT[self.aircraft].cannon;
  const speed = v3.len(f.vel);
  const fwd = v3.rotate(FWD, f.quat);
  let fire = false;
  let missile = false;
  let flare = false;
  const steer: Steer = { dir: fwd, up: null, gain: 0.6 + 0.4 * b.skill };
  let wantSpeed = spec.cruiseSpeed;

  // --- pick a target -------------------------------------------------------------------------
  b.retarget -= dt;
  let target: AiContact | null = null;
  let leader: AiContact | null = null;
  let nearestHostile = Infinity;
  let best: AiContact | null = null;
  let bestScore = Infinity;
  let onSix: AiContact | null = null;
  for (const o of view.contacts) {
    if (o.id === b.leader && o.alive) leader = o;
    if (o.id === b.target && o.alive && hostile(self, o)) target = o;
    if (!hostile(self, o)) continue;
    const d = dist(o.flight.pos, f.pos);
    nearestHostile = Math.min(nearestHostile, d);
    if (d > b.sensorRange) continue;
    // Prefer close targets in front; strongly prefer whoever is pointing at us.
    const theirOff = angleOff(o.flight, f.pos);
    const score = d * (1 + angleOff(f, o.flight.pos) * 0.35) * (theirOff < 0.5 ? 0.6 : 1);
    if (score < bestScore) {
      bestScore = score;
      best = o;
    }
    const behind = v3.dot(sub(o.flight.pos, f.pos), fwd) < 0;
    if (behind && d < 1100 && theirOff < 0.35) onSix = o;
  }
  if (!target || b.retarget <= 0) {
    if (best && best !== target) b.retarget = 4 + rand(b.rng) * 4;
    target = best ?? target;
    b.target = target?.id ?? '';
  }
  if (target && dist(target.flight.pos, f.pos) > b.sensorRange * 1.4) {
    target = null;
    b.target = '';
  }

  // --- choose a behaviour --------------------------------------------------------------------
  let threat: { pos: Vec3; vel: Vec3 } | null = null;
  let threatRange = Infinity;
  for (const m of view.threats) {
    const d = dist(m.pos, f.pos);
    if (d < threatRange) {
      threatRange = d;
      threat = m;
    }
  }
  b.sixTime = onSix ? b.sixTime + dt : Math.max(0, b.sixTime - dt * 2);
  b.jink -= dt;
  b.flareHold -= dt;
  b.missileHold -= dt;
  b.burst -= dt;

  // Rookies notice an inbound missile late.
  if (threat && threatRange < 1400 + b.skill * 2000) {
    // Missile defence: put it on the beam, burn, drop flares as it closes, break into it at the end.
    b.mode = 'evade';
    const los = norm(sub(threat.pos, f.pos));
    if (b.jink <= 0) {
      b.jink = 1.2 + rand(b.rng) * 1.2;
      b.jinkSide = rand(b.rng) < 0.5 ? -1 : 1;
    }
    let beam = norm(sub(fwd, v3.scale(los, v3.dot(fwd, los))));
    if (threatRange < 550) beam = v3.add(beam, los, 0.9);
    steer.dir = norm(v3.add(v3.add(beam, UP, 0.25 * b.jinkSide), los, -0.2));
    steer.gain = 1;
    wantSpeed = spec.boostSpeed;
    if (threatRange < 1500 && b.flareHold <= 0 && (view.flares ?? 1) > 0) {
      flare = true;
      b.flareHold = 1.2 + (1 - b.skill) * 1.5;
    }
  } else if (b.sixTime > 0.6 + (1 - b.skill) * 1.2 && onSix) {
    // Guns defence: unpredictable hard breaks, sometimes chopping the throttle to force an overshoot.
    b.mode = 'defend';
    if (b.jink <= 0) {
      b.jink = 1 + rand(b.rng) * 1.6;
      b.jinkSide = rand(b.rng) < 0.5 ? -1 : 1;
      b.burst = rand(b.rng) < 0.3 ? -1.2 : 0;
    }
    const right = v3.rotate([1, 0, 0], f.quat);
    steer.dir = norm(v3.add(v3.add(v3.scale(right, b.jinkSide), UP, 0.35 * Math.sin(b.jink * 3)), fwd, 0.15));
    steer.gain = 1;
    wantSpeed = b.burst < -0.2 ? spec.minSpeed * 1.6 : spec.cornerSpeed * 1.5;
  } else if (target && !(leader && nearestHostile > b.sensorRange * 0.6)) {
    const tf = target.flight;
    const range = dist(tf.pos, f.pos);
    const closure = -v3.dot(sub(tf.vel, f.vel), norm(sub(tf.pos, f.pos)));
    // Aim error wanders slowly; better pilots hold it tighter.
    const k = damp(1.5, dt);
    for (let i = 0; i < 3; i++) b.aimNoise[i] = b.aimNoise[i]! + ((rand(b.rng) - 0.5) * 2 - b.aimNoise[i]!) * k;
    const err = (1 - b.skill) * 0.03 * range;
    const aim = v3.add(leadPoint(f.pos, f.vel, tf.pos, tf.vel, gun.muzzleSpeed), b.aimNoise, err);
    if (range < 220 && closure > 20) {
      // About to collide or overshoot: go over the top.
      b.mode = 'pursue';
      steer.dir = norm(v3.add(norm(sub(f.pos, tf.pos)), UP, 0.8));
      wantSpeed = spec.maxSpeed;
    } else if (range < 1600) {
      b.mode = 'attack';
      steer.dir = norm(sub(aim, f.pos));
      // Match the target's speed with a little overtake, so it stays in the gun envelope.
      wantSpeed = clamp(v3.len(tf.vel) + (range - 450) * 0.25, spec.cornerSpeed, spec.maxSpeed * 1.15);
      const off = angleOff(f, aim);
      const window = Math.max(0.012, Math.atan2(LOADOUT[target.aircraft].hitRadius * (1.5 + 1.5 * (1 - b.skill)), range));
      if (off < window && !view.overheated) {
        if (b.burst <= -0.4 - (1 - b.skill)) b.burst = 0.5 + rand(b.rng) * 0.9;
        fire = b.burst > 0;
      }
    } else {
      b.mode = 'pursue';
      // Lead pursuit: fly to where the target will be, not where it is.
      const tGo = clamp(range / Math.max(closure, 150), 0, 6) * 0.6;
      steer.dir = norm(sub(v3.add(tf.pos, tf.vel, tGo), f.pos));
      wantSpeed = spec.boostSpeed;
    }
    if (view.lock?.locked && view.lock.target === target.id && range > 500 && b.missileHold <= 0 && (view.missiles ?? 0) > 0) {
      missile = true;
      b.missileHold = 3 + (1 - b.skill) * 5 + rand(b.rng) * 3;
    }
  } else if (leader) {
    b.mode = 'formation';
    const lf = leader.flight;
    const lfwd = v3.rotate(FWD, lf.quat);
    const lspeed = v3.len(lf.vel);
    const slot = v3.add(lf.pos, v3.rotate(b.slot, lf.quat));
    const toSlot = sub(slot, f.pos);
    const along = v3.dot(toSlot, lfwd);
    const off = v3.len(toSlot);
    // Chase a point ahead of the slot; the closer we are, the further ahead, so the nose settles on the leader's heading.
    const ahead = clamp(lspeed * 1.2, 150, 900) + Math.max(0, 300 - off);
    steer.dir = norm(sub(v3.add(slot, lfwd, ahead), f.pos));
    if (off < 120) steer.up = v3.rotate(UP, lf.quat);
    wantSpeed = clamp(lspeed + along * 0.6, spec.minSpeed * 1.2, spec.boostSpeed);
    // Light the burner with the leader instead of waiting to fall behind.
    if (lf.boost > 0.3 && along > -30) wantSpeed = Math.max(wantSpeed, spec.maxSpeed + 40);
    steer.gain = off > 400 ? 1 : 0.7;
  } else {
    b.mode = 'patrol';
    if ((b.waypoint[0] === 0 && b.waypoint[2] === 0) || dist(b.waypoint, f.pos) < 700) pickWaypoint(b);
    steer.dir = norm(sub(b.waypoint, f.pos));
    // Do not dive at the waypoint: approach it in a shallow climb or descent.
    steer.dir = norm([steer.dir[0], clamp(steer.dir[1], -0.25, 0.35), steer.dir[2]]);
    steer.gain = 0.5;
    wantSpeed = spec.cruiseSpeed * 1.05;
  }

  // --- safety overrides: map edge, ceiling, ground -------------------------------------------
  const edge = Math.max(Math.abs(f.pos[0]), Math.abs(f.pos[2]));
  if (edge > EDGE) {
    const home = norm([-f.pos[0], 0, -f.pos[2]]);
    steer.dir = norm(v3.add(steer.dir, home, clamp((edge - EDGE) / 1500, 0, 3)));
  }
  if (f.pos[1] > CEILING - 1200) steer.dir = norm(v3.add(steer.dir, UP, -clamp((f.pos[1] - (CEILING - 1200)) / 600, 0, 2)));
  // A fight is won at corner speed: when the target is well off the nose, slow down to turn tighter.
  if ((b.mode === 'pursue' || b.mode === 'attack') && angleBetween(fwd, steer.dir) > 0.5) wantSpeed = Math.min(wantSpeed, spec.cornerSpeed * 1.35);
  // Never dive steeper than the height in hand can absorb.
  const spare = f.pos[1] - heightAt(f.pos[0], f.pos[2]) - FLOOR * 2.5;
  const minY = -Math.sin(Math.acos(clamp(1 - Math.max(spare, 0) / pullRadius(spec, Math.max(speed, spec.cruiseSpeed)), 0.35, 1)));
  if (steer.dir[1] < minY) {
    const flatLen = Math.hypot(steer.dir[0], steer.dir[2]);
    const flat: Vec3 = flatLen > 0.05 ? [steer.dir[0] / flatLen, 0, steer.dir[2] / flatLen] : norm([fwd[0], 0, fwd[2]]);
    const c = Math.sqrt(1 - minY * minY);
    steer.dir = [flat[0] * c, minY, flat[2] * c];
  }
  const diving = speed > 1 ? -f.vel[1] / speed : 0;
  // Steep and fast is how aircraft get buried: shed speed before the pull-out gets too wide.
  if (diving > 0.5 && speed > spec.maxSpeed) wantSpeed = Math.min(wantSpeed, spec.maxSpeed);
  const danger = terrainDanger(f, spec);
  if (danger.urgency > 0) {
    const flat = norm([f.vel[0], 0, f.vel[2]]);
    const right: Vec3 = [-flat[2], 0, flat[0]];
    const escape = norm(v3.add(v3.add(flat, UP, 0.5 + danger.urgency * 1.5), right, danger.side * 0.8));
    const w = clamp(danger.urgency * 1.5, 0, 1);
    steer.dir = norm(v3.add(v3.scale(steer.dir, 1 - w), escape, w));
    if (w > 0.5) {
      b.mode = 'recover';
      steer.up = null;
      steer.gain = 1;
      fire = false;
      wantSpeed = diving > 0.2 ? spec.cornerSpeed * 1.3 : Math.max(wantSpeed, spec.cruiseSpeed);
    }
  }
  b.escapeHold = Math.max(0, b.escapeHold - dt);
  const wall = worldEscape(b, f, spec, steer, wantSpeed, dt);
  if (wall) {
    steer.dir = escapeAim(f.vel, wall.dir);
    b.escape = wall.dir;
    b.escapeClear = wall.clear;
    b.escapeHold = 1.5;
    b.mode = 'recover';
    steer.up = null;
    steer.gain = 1;
    fire = false;
    wantSpeed = escapeSpeed(spec, speed, wall.dir);
  }
  // Too slow to manoeuvre: unload and accelerate.
  if (speed < spec.minSpeed * 1.25) wantSpeed = Math.max(wantSpeed, spec.maxSpeed);

  // --- to controls -----------------------------------------------------------------------------
  const prevPitch = out.pitch;
  const prevRoll = out.roll;
  const prevYaw = out.yaw;
  aiSteer(f, spec, steer, out);
  // Hands are not infinitely fast: ease the stick, quicker for better pilots.
  const k = damp(8 + b.skill * 10, dt);
  out.pitch = prevPitch + (out.pitch - prevPitch) * k;
  out.roll = prevRoll + (out.roll - prevRoll) * k;
  out.yaw = prevYaw + (out.yaw - prevYaw) * k;
  holdSpeed(f, spec, wantSpeed, out);
  out.fire = fire;
  out.missile = missile;
  out.flare = flare;
  return out;
}

/** Convenience for hosts running `CombatSim`: builds the view for one of its combatants and thinks. */
export function thinkAiInSim(b: AiBrain, sim: CombatSim, id: string, dt: number): PilotInput {
  const self = sim.combatants.get(id);
  if (!self) return b.out;
  const w = self.weapons;
  return thinkAi(b, self, { contacts: sim.combatants.values(), threats: sim.threats(id), lock: w.lock, missiles: w.missiles, flares: w.flares, overheated: w.overheated }, dt);
}
