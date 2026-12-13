// Lightweight pilot AI: turns what an aircraft can see into a PilotInput.
// Deterministic and render-free, so it runs on the server and in offline single-player.
// Behaviours: patrol, pursuit and gun/missile attack, missile and guns defence, formation flying,
// terrain, ceiling and map-edge avoidance.
import { AIRCRAFT, type AircraftId, type AircraftSpec } from './aircraft';
import { LOADOUT, angleOff, dist, leadPoint, norm, rand, sub, type CombatSim, type LockState } from './combat';
import { GRAVITY, NEUTRAL_THROTTLE, neutralInput, steerToward, type FlightState, type PilotInput, type Steering } from './flight';
import { clamp, damp, v3, type Vec3 } from './math';
import { structureAt } from './structures';
import { CEILING, WORLD_SIZE, heightAt } from './terrain';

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
    burst: 0, missileHold: 2, flareHold: 0, aimNoise: [0, 0, 0], sixTime: 0, out: neutralInput(),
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
  // Canyon walls and mesa faces rise hundreds of metres in a few: look further out and start the
  // climb while the wall is still shallow enough to clear.
  for (const t of [5.5, 7.5, 10]) {
    const dist = speed * t;
    const rise = heightAt(f.pos[0] + dir[0] * dist, f.pos[2] + dir[2] * dist) + need - f.pos[1];
    urgency = Math.max(urgency, Math.min(1.3, rise / (0.4 * dist)));
  }
  if (urgency <= 0) return { urgency: 0, side: 0 };
  // Which side has lower ground 1.5 s ahead?
  const right = norm([-dir[2], 0, dir[0]]);
  const ax = f.pos[0] + dir[0] * speed * 1.5;
  const az = f.pos[2] + dir[2] * speed * 1.5;
  const off = speed * 1.2;
  const hl = heightAt(ax - right[0] * off, az - right[2] * off);
  const hr = heightAt(ax + right[0] * off, az + right[2] * off);
  let side = clamp((hl - hr) / 300, -1, 1);
  // A cliff too steep to out-climb has to be turned away from: take whichever heading has the lowest skyline.
  const flat = norm([dir[0], 0, dir[2]]);
  const skyline = (turn: number): number => {
    const c = Math.cos(turn), s = Math.sin(turn);
    const dx = flat[0] * c - flat[2] * s, dz = flat[2] * c + flat[0] * s;
    let worst = -Infinity;
    for (let i = 1; i <= 6; i++) {
      const d = speed * 0.7 * i;
      worst = Math.max(worst, (heightAt(f.pos[0] + dx * d, f.pos[2] + dz * d) + 50 + pullOut - f.pos[1]) / d);
    }
    return worst;
  };
  const ahead = skyline(0);
  if (ahead > 0.3) {
    let best = ahead;
    for (const turn of [0.6, -0.6, 1.2, -1.2, 1.9, -1.9]) {
      const sky = skyline(turn);
      if (sky < best - 0.05) {
        best = sky;
        side = Math.sign(turn) * (1.5 + Math.abs(turn) * 2);
      }
    }
    urgency = Math.max(urgency, 1);
  }
  return { urgency, side };
}

/** Clearance kept from megastructure members, in metres. */
const STRUCT_MARGIN = 60;

/**
 * Megastructures are walls, towers and decks, so climbing is not always the way out. Sweeps the
 * flight path a few seconds ahead; when it is blocked, tries headings fanned out to the sides,
 * above and below, and returns the nearest one that stays clear with how urgently to take it.
 */
function structureDanger(f: FlightState): { urgency: number; escape: Vec3 } | null {
  const speed = Math.max(v3.len(f.vel), 60);
  const dir = v3.scale(f.vel, 1 / speed);
  const reach = speed * 4.5;
  const blockedAt = (d: Vec3): number => {
    for (let s = 60; s <= reach; s += 60) {
      if (structureAt(f.pos[0] + d[0] * s, f.pos[1] + d[1] * s, f.pos[2] + d[2] * s, STRUCT_MARGIN) >= 0) return s;
    }
    return Infinity;
  };
  const hit = blockedAt(dir);
  if (hit === Infinity) return null;
  const flat = norm([dir[0], 0, dir[2]]);
  const right: Vec3 = [-flat[2], 0, flat[0]];
  let best: Vec3 | null = null;
  let bestClear = hit;
  // Smallest turn first, so the nearest open heading wins; a wider one must be clear for longer.
  for (const a of [0.35, 0.7, 1.05, 1.4]) {
    for (const [side, up] of [[1, 0], [-1, 0], [0, 1], [0.7, 0.7], [-0.7, 0.7], [0, -1]] as const) {
      const d = norm(v3.add(v3.add(v3.scale(dir, Math.cos(a)), right, Math.sin(a) * side), UP, Math.sin(a) * up));
      // Never trade a wall for the ground.
      if (up < 0 && f.pos[1] + d[1] * reach * 0.5 < heightAt(f.pos[0] + d[0] * reach * 0.5, f.pos[2] + d[2] * reach * 0.5) + FLOOR * 2) continue;
      const clear = blockedAt(d);
      if (clear === Infinity) return { urgency: clamp(1.6 - hit / reach, 0.3, 1.5), escape: d };
      if (clear > bestClear) {
        bestClear = clear;
        best = d;
      }
    }
  }
  return { urgency: clamp(1.6 - hit / reach, 0.3, 1.5), escape: best ?? norm(v3.add(v3.scale(dir, -0.2), UP, 1)) };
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
  const wall = structureDanger(f);
  if (wall) {
    const w = clamp(wall.urgency * 1.4, 0, 1);
    steer.dir = norm(v3.add(v3.scale(steer.dir, 1 - w), wall.escape, w));
    if (w > 0.5) {
      b.mode = 'recover';
      steer.up = null;
      steer.gain = 1;
      fire = false;
      wantSpeed = Math.min(wantSpeed, spec.cornerSpeed * 1.3);
    }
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
