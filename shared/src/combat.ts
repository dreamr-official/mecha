// Deterministic, render-free combat rules: weapon stats, cannon rounds, lock-on, missile guidance,
// flares, hit tests, damage and respawn. The same code runs on the authoritative server and in
// offline single-player, so it uses no three.js, no DOM, no Node APIs and no Math.random.
import { AIRCRAFT, type AircraftId } from './aircraft';
import { GRAVITY, createFlightState, type FlightState, type PilotInput } from './flight';
import { clamp, v3, type Vec3 } from './math';
import type { GameEvent, MissileSnapshot, WeaponKind } from './protocol';
import { structureAt } from './structures';
import { CEILING, WORLD_SIZE, heightAt } from './terrain';

// ---------------------------------------------------------------------------------------------
// Small vector helpers (tuples, like math.ts).

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, -1];
};
export const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const FORWARD: Vec3 = [0, 0, -1];

/** Small seeded generator (mulberry32). Returns a float in [0, 1). */
export function rand(state: { seed: number }): number {
  let t = (state.seed = (state.seed + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// ---------------------------------------------------------------------------------------------
// Weapon stats.

export interface CannonSpec {
  /** Rounds per second across all barrels. */
  rate: number;
  /** Muzzle velocity relative to the aircraft (m/s). */
  muzzleSpeed: number;
  damage: number;
  /** Half-angle of the dispersion cone (rad). */
  spread: number;
  /** Seconds before a round self-destructs. */
  life: number;
  /** Heat added per round; the gun stops at 1 and resumes below `resumeHeat`. */
  heatPerShot: number;
  /** Heat lost per second while not firing. */
  coolRate: number;
  /** Barrel positions in the body frame (-Z forward). Rounds alternate between them. */
  muzzles: Vec3[];
}

export interface MissileSpec {
  capacity: number;
  /** Seconds to rearm one missile. */
  reload: number;
  /** Minimum seconds between launches. */
  cooldown: number;
  lockRange: number;
  /** Half-angle of the lock cone around the nose (rad). */
  lockCone: number;
  /** Seconds of continuous tracking to reach a lock. */
  lockTime: number;
  /** Motor acceleration (m/s²) and burn time (s). */
  accel: number;
  burn: number;
  maxSpeed: number;
  /** Lateral acceleration limit (m/s²). Sets how hard it can turn. */
  maxTurn: number;
  /** Proportional-navigation gain. */
  navGain: number;
  life: number;
  damage: number;
  /** Damage falls off linearly to zero at this distance (m). */
  blastRadius: number;
  /** Proximity fuse: detonates at its closest approach if that is within this distance (m). */
  fuse: number;
  /** Seeker field of view half-angle (rad). A target outside it is lost. */
  seekerCone: number;
  /** Launch rail positions in the body frame. */
  hardpoints: Vec3[];
}

export interface FlareSpec {
  capacity: number;
  /** Flares per release. */
  salvo: number;
  cooldown: number;
  /** Seconds to restock one flare. */
  reload: number;
  /** Seconds a flare burns and can hold a missile. */
  burn: number;
  /** Chance that one flare pulls one inbound missile off. */
  decoyChance: number;
}

export interface Loadout {
  cannon: CannonSpec;
  missile: MissileSpec;
  flare: FlareSpec;
  /** Collision sphere radius for hit tests (m). */
  hitRadius: number;
}

const missileBase: Omit<MissileSpec, 'capacity' | 'hardpoints'> = {
  reload: 7, cooldown: 0.55, lockRange: 5200, lockCone: 0.42, lockTime: 1.15, accel: 420, burn: 3.2, maxSpeed: 1250,
  maxTurn: 650, navGain: 4, life: 9, damage: 62, blastRadius: 45, fuse: 24, seekerCone: 1.05,
};
const flareBase: FlareSpec = { capacity: 12, salvo: 2, cooldown: 0.5, reload: 5, burn: 3.6, decoyChance: 0.3 };
const pair = (x: number, y: number, z: number): Vec3[] => [[-x, y, z], [x, y, z]];

/** Weapon fit per airframe. Muzzle and hardpoint positions match the models in client/public/assets/aircraft. */
export const LOADOUT: Record<AircraftId, Loadout> = {
  // Balanced: twin cannons in the wing roots, six missiles.
  phantom: {
    cannon: { rate: 26, muzzleSpeed: 1250, damage: 6, spread: 0.0035, life: 1.7, heatPerShot: 0.011, coolRate: 0.3, muzzles: pair(1.2, 0.22, -3.1) },
    missile: { ...missileBase, capacity: 6, hardpoints: [...pair(2.6, -0.54, 1.9), ...pair(3.9, -0.52, 3.2)] },
    flare: flareBase,
    hitRadius: 7.5,
  },
  // Interceptor: one long, hard-hitting gun and fast missiles with a narrow seeker.
  viper: {
    cannon: { rate: 15, muzzleSpeed: 1500, damage: 11, spread: 0.002, life: 1.7, heatPerShot: 0.02, coolRate: 0.3, muzzles: [[0, -0.36, -5.1]] },
    missile: { ...missileBase, capacity: 4, accel: 520, maxSpeed: 1450, maxTurn: 600, lockRange: 6500, lockCone: 0.3, hardpoints: pair(2.3, -0.32, 1.3) },
    flare: { ...flareBase, capacity: 8 },
    hitRadius: 7,
  },
  // Gunship: four barrels, a wall of rounds, heavy missiles that lock slowly.
  titan: {
    cannon: { rate: 40, muzzleSpeed: 1100, damage: 5, spread: 0.007, life: 1.8, heatPerShot: 0.0065, coolRate: 0.26, muzzles: [...pair(0.5, -0.72, -8.1), ...pair(0.95, -0.8, -7.3)] },
    missile: { ...missileBase, capacity: 8, reload: 6, lockTime: 1.5, damage: 78, blastRadius: 60, fuse: 30, maxTurn: 560, hardpoints: [...pair(4.7, -0.54, 0.5), ...pair(6.0, -0.54, 1.0), ...pair(7.3, -0.54, 1.5)] },
    flare: { ...flareBase, capacity: 16, salvo: 3 },
    hitRadius: 9.5,
  },
  // Recon: light guns, a quick seeker and extra countermeasures.
  ghost: {
    cannon: { rate: 22, muzzleSpeed: 1250, damage: 5, spread: 0.003, life: 1.6, heatPerShot: 0.011, coolRate: 0.34, muzzles: pair(1.1, -0.02, -4.3) },
    missile: { ...missileBase, capacity: 4, lockTime: 0.7, lockCone: 0.5, hardpoints: pair(2.3, -0.3, 0.2) },
    flare: { ...flareBase, capacity: 18, decoyChance: 0.4 },
    hitRadius: 7,
  },
};

/** Seconds between destruction and respawn. */
export const RESPAWN_DELAY = 4;
/** Seconds of invulnerability after a respawn. */
export const SPAWN_SHIELD = 2.5;
const RESUME_HEAT = 0.45;
/** The northern mountain range rises above the desert plateau. */
function belowGround(x: number, y: number, z: number) {
  return (y < 1250 || (z < -9800 && z > -25000 && Math.abs(x) < 11100)) && y <= heightAt(x,z);
}

// ---------------------------------------------------------------------------------------------
// State.

export interface LockState {
  /** Aircraft id under the seeker, or '' when searching. */
  target: string;
  /** 0..1; a lock is held at 1. */
  progress: number;
  locked: boolean;
}

export interface WeaponState {
  cannonTimer: number;
  /** 0..1 barrel heat. */
  heat: number;
  overheated: boolean;
  barrel: number;
  missiles: number;
  missileTimer: number;
  missileReload: number;
  rail: number;
  flares: number;
  flareTimer: number;
  flareReload: number;
  lock: LockState;
}

export interface Combatant {
  id: string;
  aircraft: AircraftId;
  /** Aircraft with the same non-zero team never lock or target each other. 0 = no team. */
  team: number;
  /** Owned by the host, which steps it with `stepFlight` before calling `CombatSim.step`. */
  flight: FlightState;
  input: PilotInput;
  hp: number;
  alive: boolean;
  /** Seconds until respawn while dead. */
  respawn: number;
  /** Seconds of invulnerability left. */
  shield: number;
  weapons: WeaponState;
  /** Who last damaged this aircraft, for crediting crashes after a hit. */
  lastHitBy: string;
  lastHitAge: number;
}

export interface Bullet {
  shot: number;
  owner: string;
  pos: Vec3;
  vel: Vec3;
  life: number;
  damage: number;
  /** Ticks the shooter's view trailed the authority when this round was fired (lag compensation). */
  lag?: number;
}

export interface Missile {
  mid: number;
  owner: string;
  /** Aircraft id being chased, '' when ballistic. */
  target: string;
  /** Flare id it has been fooled by, or -1. */
  decoy: number;
  pos: Vec3;
  vel: Vec3;
  age: number;
  spec: MissileSpec;
}

export interface Flare {
  fid: number;
  owner: string;
  pos: Vec3;
  vel: Vec3;
  life: number;
}

const newWeapons = (l: Loadout): WeaponState => ({
  cannonTimer: 0, heat: 0, overheated: false, barrel: 0,
  missiles: l.missile.capacity, missileTimer: 0, missileReload: 0, rail: 0,
  flares: l.flare.capacity, flareTimer: 0, flareReload: 0,
  lock: { target: '', progress: 0, locked: false },
});

// ---------------------------------------------------------------------------------------------
// Pure helpers, also used by the client to draw what the authority simulates.

/** True when a point is under the ground or inside a megastructure. */
export function blocked(x: number, y: number, z: number): boolean {
  return belowGround(x,y,z) || structureAt(x, y, z) >= 0;
}

/**
 * True when the path from `pos` along `vel` for `t` seconds (negative = the path just flown) meets the
 * ground or a structure. Samples are at most 10 m apart and each covers half that spacing, so a
 * member of any thickness is caught.
 */
export function sweepBlocked(pos: Vec3, vel: Vec3, t: number): boolean {
  const len = Math.hypot(vel[0], vel[1], vel[2]) * Math.abs(t);
  const n = Math.max(1, Math.ceil(len / 10));
  const r = len / n / 2;
  for (let i = 0; i < n; i++) {
    const k = (t * (i + 0.5)) / n;
    const x = pos[0] + vel[0] * k, y = pos[1] + vel[1] * k, z = pos[2] + vel[2] * k;
    if (belowGround(x,y,z) || structureAt(x, y, z, r) >= 0) return true;
  }
  return blocked(pos[0] + vel[0] * Math.max(t, 0), pos[1] + vel[1] * Math.max(t, 0), pos[2] + vel[2] * Math.max(t, 0));
}

/** Advance a cannon round by dt. Returns false once it is spent or has hit the ground or a structure. */
export function stepBullet(b: { pos: Vec3; vel: Vec3; life: number }, dt: number): boolean {
  b.vel[1] -= GRAVITY * dt;
  b.pos[0] += b.vel[0] * dt;
  b.pos[1] += b.vel[1] * dt;
  b.pos[2] += b.vel[2] * dt;
  b.life -= dt;
  if (b.life <= 0) return false;
  return !sweepBlocked(b.pos, b.vel, -dt);
}

/** Advance a flare by dt: it decelerates quickly and sinks. */
export function stepFlare(f: { pos: Vec3; vel: Vec3; life: number }, dt: number): boolean {
  const drag = Math.exp(-0.9 * dt);
  f.vel[0] *= drag;
  f.vel[1] = f.vel[1] * drag - GRAVITY * 0.7 * dt;
  f.vel[2] *= drag;
  f.pos[0] += f.vel[0] * dt;
  f.pos[1] += f.vel[1] * dt;
  f.pos[2] += f.vel[2] * dt;
  f.life -= dt;
  return f.life > 0 && !blocked(f.pos[0], f.pos[1], f.pos[2]);
}

/**
 * Advance a missile by dt toward `aim` (position and velocity of what it chases), or ballistically
 * when `aim` is null. Proportional navigation with a lateral acceleration limit.
 * Returns false if the seeker lost the target this step (outside its field of view).
 */
export function stepMissile(m: { pos: Vec3; vel: Vec3; age: number; spec: MissileSpec }, aim: { pos: Vec3; vel: Vec3 } | null, dt: number): boolean {
  const spec = m.spec;
  let speed = v3.len(m.vel);
  let dir = norm(m.vel);
  let tracking = true;
  if (aim) {
    const r = sub(aim.pos, m.pos);
    const range = Math.max(v3.len(r), 1);
    const los: Vec3 = [r[0] / range, r[1] / range, r[2] / range];
    if (v3.dot(los, dir) < Math.cos(spec.seekerCone)) tracking = false;
    else {
      const vr = sub(aim.vel, m.vel);
      const closing = Math.max(-v3.dot(vr, los), speed * 0.3);
      const omega = v3.scale(cross(r, vr), 1 / (range * range));
      // a = N · Vc · (ω × los), plus a little pure pursuit so it never flies a lazy parallel course.
      let a = v3.scale(cross(omega, los), spec.navGain * closing);
      const lateral = sub(los, v3.scale(dir, v3.dot(los, dir)));
      a = v3.add(a, lateral, speed * 1.2);
      a = sub(a, v3.scale(dir, v3.dot(a, dir)));
      const mag = v3.len(a);
      // The motor needs a moment to bring the fins up to full authority.
      const limit = spec.maxTurn * clamp(m.age / 0.5, 0.25, 1);
      if (mag > limit) a = v3.scale(a, limit / mag);
      dir = norm(v3.add(v3.scale(dir, speed), a, dt));
    }
  }
  speed = m.age < spec.burn ? Math.min(speed + spec.accel * dt, Math.max(spec.maxSpeed, speed)) : Math.max(speed - 60 * dt, 200);
  m.vel = v3.scale(dir, speed);
  if (m.age >= spec.burn || !aim || !tracking) m.vel[1] -= GRAVITY * 0.5 * dt;
  m.pos = v3.add(m.pos, m.vel, dt);
  m.age += dt;
  return tracking;
}

/**
 * Closest approach between two points moving linearly over one step.
 * `rel` is target minus projectile at the start of the step, `relVel` likewise for velocity.
 * Returns the distance and the fraction of the step (0..1) at which it occurs.
 */
export function closestApproach(rel: Vec3, relVel: Vec3, dt: number): { d: number; t: number } {
  const vv = v3.dot(relVel, relVel);
  const t = vv > 1e-9 ? clamp(-v3.dot(rel, relVel) / vv, 0, dt) : 0;
  return { d: v3.len(v3.add(rel, relVel, t)), t: dt > 0 ? t / dt : 0 };
}

/** True when the straight line between two points clears the terrain and the megastructures. */
export function lineOfSight(a: Vec3, b: Vec3): boolean {
  // Samples 24 m apart, each covering 12 m, leave no gap for a thin member out to 3 km; 60 m fly-through gaps stay open.
  const d = dist(a, b);
  const steps = Math.min(128, Math.max(3, Math.ceil(d / 24)));
  const r = Math.min(12, d / steps / 2);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t, z = a[2] + (b[2] - a[2]) * t;
    if (belowGround(x,y,z) || structureAt(x, y, z, r) >= 0) return false;
  }
  return true;
}

/**
 * Where to aim so a round fired now meets a target flying straight: first-order intercept
 * including the shooter's own velocity. Used by the AI and by lead-computing gunsights.
 */
export function leadPoint(shooterPos: Vec3, shooterVel: Vec3, targetPos: Vec3, targetVel: Vec3, muzzleSpeed: number): Vec3 {
  const r = sub(targetPos, shooterPos);
  const v = sub(targetVel, shooterVel);
  const a = v3.dot(v, v) - muzzleSpeed * muzzleSpeed;
  const b = 2 * v3.dot(r, v);
  const c = v3.dot(r, r);
  let t = 0;
  const disc = b * b - 4 * a * c;
  if (Math.abs(a) > 1e-6 && disc >= 0) {
    const s = Math.sqrt(disc);
    const t1 = (-b - s) / (2 * a);
    const t2 = (-b + s) / (2 * a);
    t = t1 > 0 && t2 > 0 ? Math.min(t1, t2) : Math.max(t1, t2, 0);
  }
  t = Math.min(t, 3);
  // Rounds drop under gravity over the flight time; aim that much higher.
  // The round inherits the shooter's velocity, so the nose points along the relative intercept.
  return [targetPos[0] + v[0] * t, targetPos[1] + v[1] * t + 0.5 * GRAVITY * t * t, targetPos[2] + v[2] * t];
}

/** Angle (rad) between an aircraft's nose and a world position. */
export function angleOff(f: FlightState, p: Vec3): number {
  const fwd = v3.rotate(FORWARD, f.quat);
  return Math.acos(clamp(v3.dot(fwd, norm(sub(p, f.pos))), -1, 1));
}

// ---------------------------------------------------------------------------------------------
// The simulation.

export interface CombatOptions {
  seed?: number;
  /** Returns the flight state for a respawning aircraft. Defaults to a ring around the map centre. */
  respawn?: (c: Combatant, sim: CombatSim) => FlightState;
  /** Mid-air collisions between aircraft destroy both. Default true. */
  collisions?: boolean;
  /** Lag compensation: how many ticks behind the authority the shooter `id` sees other aircraft. */
  lagOf?: (id: string) => number;
  /** Lag compensation: where `c` was `lag` ticks ago; rounds fired by a lagging shooter are tested there. */
  rewind?: (c: Combatant, lag: number) => Vec3 | null | undefined;
}

export class CombatSim {
  readonly combatants = new Map<string, Combatant>();
  private lastPos = new Map<string, Vec3>();
  readonly bullets: Bullet[] = [];
  readonly missiles: Missile[] = [];
  readonly flares: Flare[] = [];
  tick = 0;
  readonly rng: { seed: number };
  private nextId = 1;
  private events: GameEvent[] = [];
  private opts: CombatOptions;

  constructor(opts: CombatOptions = {}) {
    this.opts = opts;
    this.rng = { seed: opts.seed ?? 0x4d414348 };
  }

  add(c: { id: string; aircraft: AircraftId; flight: FlightState; input: PilotInput; team?: number }): Combatant {
    const combatant: Combatant = {
      id: c.id, aircraft: c.aircraft, team: c.team ?? 0, flight: c.flight, input: c.input,
      hp: AIRCRAFT[c.aircraft].hp, alive: true, respawn: 0, shield: SPAWN_SHIELD,
      weapons: newWeapons(LOADOUT[c.aircraft]), lastHitBy: '', lastHitAge: 99,
    };
    this.combatants.set(c.id, combatant);
    return combatant;
  }

  remove(id: string): void {
    this.combatants.delete(id);
    this.lastPos.delete(id);
    for (const key of this.sight.keys()) if (key.startsWith(id + '>') || key.endsWith('>' + id)) this.sight.delete(key);
    for (const m of this.missiles) if (m.target === id) m.target = '';
  }

  /** Missiles as they go into a network snapshot. */
  missileSnapshots(): MissileSnapshot[] {
    return this.missiles.map((m) => ({ mid: m.mid, owner: m.owner, target: m.target || undefined, pos: m.pos, vel: m.vel }));
  }

  /** Missiles currently guiding on `id`. */
  threats(id: string): Missile[] {
    return this.missiles.filter((m) => m.target === id && m.decoy < 0);
  }

  /** Destroy an aircraft for a reason outside the weapons model (terrain, leaving the map). */
  kill(id: string, weapon: WeaponKind = 'ground', by?: string): void {
    const c = this.combatants.get(id);
    if (c?.alive) this.destroy(c, weapon, by ?? (c.lastHitAge < 6 ? c.lastHitBy : undefined));
  }

  /**
   * Tell the sim the host already respawned `id` itself (for example the local flight system after a crash).
   * Restores hit points and weapons without emitting events.
   */
  restore(id: string): void {
    const c = this.combatants.get(id);
    if (!c) return;
    c.hp = AIRCRAFT[c.aircraft].hp;
    c.alive = true;
    c.respawn = 0;
    c.shield = SPAWN_SHIELD;
    c.weapons = newWeapons(LOADOUT[c.aircraft]);
    c.lastHitBy = '';
  }

  /** Advance combat by one fixed step. Returns everything that happened, including `kill` calls since the last step. */
  step(dt: number): GameEvent[] {
    this.tick++;
    for (const c of this.combatants.values()) {
      if (c.alive) {
        c.shield = Math.max(0, c.shield - dt);
        c.lastHitAge += dt;
        this.updateWeapons(c, dt);
      } else if ((c.respawn -= dt) <= 0) this.respawnNow(c);
    }
    this.stepBullets(dt);
    this.stepFlares(dt);
    this.stepMissiles(dt);
    if (this.opts.collisions !== false) this.collide();
    for (const c of this.combatants.values()) this.lastPos.set(c.id, [...c.flight.pos]);
    const out = this.events;
    this.events = [];
    return out;
  }

  // -- weapons ----------------------------------------------------------------------------------

  private updateWeapons(c: Combatant, dt: number) {
    const w = c.weapons;
    const load = LOADOUT[c.aircraft];
    const f = c.flight;

    // Cannon.
    const gun = load.cannon;
    const firing = c.input.fire && !w.overheated;
    // Held trigger: keep the part of the tick past the shot so the rate is exact at any tick length.
    w.cannonTimer -= dt;
    if (!firing) w.cannonTimer = Math.max(0, w.cannonTimer);
    if (firing) {
      while (w.cannonTimer <= 0) {
        w.cannonTimer += 1 / gun.rate;
        this.fireRound(c, gun);
        w.heat += gun.heatPerShot;
      }
      if (w.heat >= 1) w.overheated = true;
    } else {
      w.heat = Math.max(0, w.heat - gun.coolRate * dt);
      if (w.overheated && w.heat < RESUME_HEAT) w.overheated = false;
    }

    // Missiles: rearm, track, launch.
    const ms = load.missile;
    w.missileTimer = Math.max(0, w.missileTimer - dt);
    if (w.missiles < ms.capacity && (w.missileReload += dt) >= ms.reload) {
      w.missileReload = 0;
      w.missiles++;
    }
    this.updateLock(c, ms, dt);
    if (c.input.missile && w.missiles > 0 && w.missileTimer <= 0) {
      w.missiles--;
      w.missileTimer = ms.cooldown;
      const rail = ms.hardpoints[w.rail++ % ms.hardpoints.length]!;
      const pos = v3.add(f.pos, v3.rotate(rail, f.quat));
      // Drop clear of the airframe, then the motor lights.
      const vel = v3.add(v3.add(f.vel, v3.rotate(FORWARD, f.quat), 40), v3.rotate([0, -6, 0], f.quat));
      const target = w.lock.locked ? w.lock.target : '';
      const mid = this.nextId++;
      this.missiles.push({ mid, owner: c.id, target, decoy: -1, pos, vel, age: 0, spec: ms });
      this.events.push({ type: 'missile', id: c.id, mid, target: target || undefined, pos: [...pos], vel: [...vel] });
    }

    // Flares.
    const fl = load.flare;
    w.flareTimer = Math.max(0, w.flareTimer - dt);
    if (w.flares < fl.capacity && (w.flareReload += dt) >= fl.reload) {
      w.flareReload = 0;
      w.flares++;
    }
    if (c.input.flare && w.flares > 0 && w.flareTimer <= 0) {
      w.flareTimer = fl.cooldown;
      const n = Math.min(fl.salvo, w.flares);
      w.flares -= n;
      for (let i = 0; i < n; i++) this.dropFlare(c, fl, n === 1 ? 0 : (i / (n - 1)) * 2 - 1);
    }
  }

  private fireRound(c: Combatant, gun: CannonSpec) {
    const f = c.flight;
    const w = c.weapons;
    const muzzle = gun.muzzles[w.barrel++ % gun.muzzles.length]!;
    // Dispersion: uniform over a small disc around the boresight.
    const a = rand(this.rng) * Math.PI * 2;
    const r = Math.sqrt(rand(this.rng)) * gun.spread;
    const dir = v3.rotate(norm([Math.cos(a) * r, Math.sin(a) * r, -1]), f.quat);
    const origin = v3.add(f.pos, v3.rotate(muzzle, f.quat));
    const vel = v3.add(f.vel, dir, gun.muzzleSpeed);
    const shot = this.nextId++;
    this.bullets.push({ shot, owner: c.id, pos: origin, vel, life: gun.life, damage: gun.damage, lag: this.opts.lagOf?.(c.id) ?? 0 });
    this.events.push({ type: 'fire', id: c.id, shot, tick: this.tick, origin: [...origin], vel: [...vel], seed: (this.rng.seed >>> 0) % 65536 });
  }

  private dropFlare(c: Combatant, fl: FlareSpec, side: number) {
    const f = c.flight;
    const pos = v3.add(f.pos, v3.rotate([side * 1.5, -0.8, 4], f.quat));
    const eject = v3.rotate([side * 28 + (rand(this.rng) - 0.5) * 10, -22 - rand(this.rng) * 10, 30], f.quat);
    const vel = v3.add(v3.scale(f.vel, 0.85), eject);
    const fid = this.nextId++;
    this.flares.push({ fid, owner: c.id, pos, vel, life: fl.burn });
    this.events.push({ type: 'flare', id: c.id, fid, pos: [...pos], vel: [...vel], seed: (this.rng.seed >>> 0) % 65536 });
    // Each flare gets one roll against every missile chasing its owner.
    for (const m of this.missiles) {
      if (m.target !== c.id || m.decoy >= 0) continue;
      // A missile about to hit has the real aircraft filling its seeker.
      const range = dist(m.pos, f.pos);
      const chance = fl.decoyChance * clamp(range / 350, 0.25, 1);
      if (rand(this.rng) < chance) {
        m.decoy = fid;
        this.events.push({ type: 'decoyed', id: c.id, mid: m.mid });
      }
    }
    // Flares also shake seekers that are still acquiring.
    for (const o of this.combatants.values()) {
      const lock = o.weapons.lock;
      if (o.alive && lock.target === c.id && !lock.locked && rand(this.rng) < 0.5) lock.progress *= 0.3;
    }
  }

  /** Last line-of-sight answer per seeker and target: the walk over terrain and structures is the costly part of a lock. */
  private sight = new Map<string, { clear: boolean; tick: number }>();
  /** Line of sight from `c` to `o`, re-tested every 6 ticks (0.1 s) rather than every tick. */
  private sees(c: Combatant, o: Combatant): boolean {
    const key = c.id + '>' + o.id;
    let s = this.sight.get(key);
    if (!s) this.sight.set(key, (s = { clear: false, tick: -Infinity }));
    if (this.tick - s.tick >= 6 || this.tick < s.tick) {
      s.clear = lineOfSight(c.flight.pos, o.flight.pos);
      s.tick = this.tick;
    }
    return s.clear;
  }

  private updateLock(c: Combatant, ms: MissileSpec, dt: number) {
    const lock = c.weapons.lock;
    const f = c.flight;
    const fwd = v3.rotate(FORWARD, f.quat);
    let best: Combatant | null = null;
    let bestScore = Infinity;
    for (const o of this.combatants.values()) {
      if (o === c || !o.alive || (c.team !== 0 && o.team === c.team)) continue;
      const r = sub(o.flight.pos, f.pos);
      const range = v3.len(r);
      if (range > ms.lockRange || range < 1) continue;
      const cos = v3.dot(r, fwd) / range;
      // The aircraft already under the seeker is held a little past the edge of the cone.
      const held = o.id === lock.target;
      const cone = ms.lockCone * (held ? 1.25 : 1);
      if (cos < Math.cos(cone)) continue;
      const score = Math.acos(clamp(cos, -1, 1)) / cone + (range / ms.lockRange) * 0.35 - (held ? 0.3 : 0);
      if (score < bestScore && this.sees(c, o)) {
        bestScore = score;
        best = o;
      }
    }
    if (!best) {
      if (lock.target) this.events.push({ type: 'lock', id: lock.target, by: c.id, state: 'lost' });
      lock.target = '';
      lock.progress = 0;
      lock.locked = false;
      return;
    }
    if (best.id !== lock.target) {
      if (lock.target) this.events.push({ type: 'lock', id: lock.target, by: c.id, state: 'lost' });
      lock.target = best.id;
      lock.progress = 0;
      lock.locked = false;
      this.events.push({ type: 'lock', id: best.id, by: c.id, state: 'tracking' });
    }
    if (!lock.locked) {
      lock.progress = Math.min(1, lock.progress + dt / ms.lockTime);
      if (lock.progress >= 1) {
        lock.locked = true;
        this.events.push({ type: 'lock', id: best.id, by: c.id, state: 'locked' });
      }
    }
  }

  // -- projectiles ------------------------------------------------------------------------------

  private stepBullets(dt: number) {
    const bullets = this.bullets;
    for (let i = bullets.length - 1; i >= 0; i--) {
      const b = bullets[i]!;
      let hit: Combatant | null = null;
      let hitT = 2;
      for (const c of this.combatants.values()) {
        if (!c.alive || c.id === b.owner) continue;
        const rel = sub((b.lag && this.opts.rewind?.(c, b.lag)) || c.flight.pos, b.pos);
        // Cheap reject: rounds cover about 25 m per step.
        if (Math.abs(rel[0]) > 80 || Math.abs(rel[1]) > 80 || Math.abs(rel[2]) > 80) continue;
        const ca = closestApproach(rel, sub(c.flight.vel, b.vel), dt);
        // A structure between the round and the aircraft takes the round instead.
        if (ca.d <= LOADOUT[c.aircraft].hitRadius && ca.t < hitT && !sweepBlocked(b.pos, b.vel, dt * ca.t)) {
          hit = c;
          hitT = ca.t;
        }
      }
      if (hit) {
        const pos = v3.add(b.pos, b.vel, dt * hitT);
        this.damage(hit, b.damage, b.owner, 'cannon', pos, b.shot);
      }
      if (hit || !stepBullet(b, dt)) {
        bullets[i] = bullets[bullets.length - 1]!;
        bullets.pop();
      }
    }
  }

  private stepFlares(dt: number) {
    const flares = this.flares;
    for (let i = flares.length - 1; i >= 0; i--) {
      if (!stepFlare(flares[i]!, dt)) {
        flares[i] = flares[flares.length - 1]!;
        flares.pop();
      }
    }
  }

  private stepMissiles(dt: number) {
    const missiles = this.missiles;
    for (let i = missiles.length - 1; i >= 0; i--) {
      const m = missiles[i]!;
      let aim: { pos: Vec3; vel: Vec3 } | null = null;
      if (m.decoy >= 0) {
        aim = this.flares.find((f) => f.fid === m.decoy) ?? null;
        // The flare burnt out: the missile has nothing left to chase.
        if (!aim) m.target = '';
      } else if (m.target) {
        const t = this.combatants.get(m.target);
        if (t?.alive) aim = t.flight;
        else m.target = '';
      }

      // Proximity fuse against every aircraft except the launcher, checked across the whole step.
      let end: 'hit' | 'ground' | 'expired' | '' = '';
      let victim = '';
      let at = m.pos;
      if (m.age > 0.25) {
        for (const c of this.combatants.values()) {
          if (!c.alive || c.id === m.owner) continue;
          const rel = sub(c.flight.pos, m.pos);
          if (Math.abs(rel[0]) > 200 || Math.abs(rel[1]) > 200 || Math.abs(rel[2]) > 200) continue;
          const ca = closestApproach(rel, sub(c.flight.vel, m.vel), dt);
          // Detonate at the closest point of the pass, or on contact. Still closing at the end of the step: wait.
          if (ca.d <= m.spec.fuse && (ca.t < 1 || ca.d <= LOADOUT[c.aircraft].hitRadius) && !sweepBlocked(m.pos, m.vel, dt * ca.t)) {
            end = 'hit';
            victim = c.id;
            at = v3.add(m.pos, m.vel, dt * ca.t);
            break;
          }
        }
      }
      if (!end) {
        if (!stepMissile(m, aim, dt) && m.decoy < 0) m.target = '';
        at = m.pos;
        if (m.age >= m.spec.life) end = 'expired';
        else if (sweepBlocked(m.pos, m.vel, -dt)) end = 'ground';
        else if (m.decoy >= 0 && aim && dist(m.pos, aim.pos) < m.spec.fuse * 1.5) end = 'expired';
      }
      if (!end) continue;
      if (end === 'hit') this.detonate(m, at);
      this.events.push({ type: 'missileEnd', id: m.owner, mid: m.mid, pos: [...at], reason: end, hit: victim || undefined });
      missiles[i] = missiles[missiles.length - 1]!;
      missiles.pop();
    }
  }

  private detonate(m: Missile, at: Vec3) {
    for (const c of this.combatants.values()) {
      if (!c.alive) continue;
      const d = Math.max(0, dist(c.flight.pos, at) - LOADOUT[c.aircraft].hitRadius * 0.5);
      if (d >= m.spec.blastRadius) continue;
      const amount = Math.round(m.spec.damage * (1 - d / m.spec.blastRadius));
      if (amount > 0) this.damage(c, amount, m.owner, 'missile', at);
    }
  }

  private collide() {
    const list = [...this.combatants.values()];
    const moved = (c: Combatant): Vec3 => {
      const from = this.lastPos.get(c.id);
      const m = from ? sub(c.flight.pos, from) : ([0, 0, 0] as Vec3);
      // A respawn is a jump, not a flight path.
      return v3.dot(m, m) < 200 * 200 ? m : [0, 0, 0];
    };
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      if (!a.alive || a.shield > 0) continue;
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j]!;
        if (!b.alive || b.shield > 0) continue;
        const r = (LOADOUT[a.aircraft].hitRadius + LOADOUT[b.aircraft].hitRadius) * 0.6;
        // Closest approach along what each actually flew since the last step (the host may hold an
        // aircraft still or step it twice), so fast head-on passes cannot skip through.
        const d = sub(a.flight.pos, b.flight.pos);
        const w = sub(moved(a), moved(b));
        const ww = v3.dot(w, w);
        const back = ww > 1e-6 ? clamp(v3.dot(d, w) / ww, 0, 1) : 0;
        if (Math.hypot(d[0] - w[0] * back, d[1] - w[1] * back, d[2] - w[2] * back) > r) continue;
        this.destroy(a, 'collision', b.id);
        this.destroy(b, 'collision', a.id);
        break;
      }
    }
  }

  // -- damage -----------------------------------------------------------------------------------

  private damage(c: Combatant, amount: number, by: string, weapon: WeaponKind, pos: Vec3, shot?: number) {
    if (!c.alive) return;
    if (c.shield > 0) amount = 0;
    c.hp = Math.max(0, c.hp - amount);
    if (by !== c.id) {
      c.lastHitBy = by;
      c.lastHitAge = 0;
    }
    this.events.push({ type: 'hit', id: c.id, by, weapon, damage: amount, hp: c.hp, pos: [...pos], shot });
    if (c.hp <= 0) this.destroy(c, weapon, by);
  }

  private destroy(c: Combatant, weapon: WeaponKind, by?: string) {
    if (!c.alive) return;
    c.alive = false;
    c.hp = 0;
    c.respawn = RESPAWN_DELAY;
    const lock = c.weapons.lock;
    if (lock.target) this.events.push({ type: 'lock', id: lock.target, by: c.id, state: 'lost' });
    lock.target = '';
    lock.progress = 0;
    lock.locked = false;
    for (const m of this.missiles) if (m.target === c.id) m.target = '';
    this.events.push({ type: 'destroyed', id: c.id, by: by && by !== c.id ? by : undefined, pos: [...c.flight.pos], vel: [...c.flight.vel], weapon });
  }

  private respawnNow(c: Combatant) {
    const flight = (this.opts.respawn ?? defaultRespawn)(c, this);
    // Keep the object identity: hosts and renderers hold references to it.
    Object.assign(c.flight, flight);
    this.restore(c.id);
    this.events.push({ type: 'spawn', id: c.id });
  }
}

/** Respawn on a ring around the map centre, facing inward, away from other aircraft where possible. */
export function defaultRespawn(c: Combatant, sim: CombatSim): FlightState {
  let best: Vec3 = [0, 1500, 0];
  let bestClear = -1;
  let bestAngle = 0;
  for (let i = 0; i < 6; i++) {
    const a = rand(sim.rng) * Math.PI * 2;
    const r = 2500 + rand(sim.rng) * 3500;
    const x = clamp(Math.sin(a) * r, -WORLD_SIZE / 2, WORLD_SIZE / 2);
    const z = clamp(Math.cos(a) * r, -WORLD_SIZE / 2, WORLD_SIZE / 2);
    const p: Vec3 = [x, Math.min(Math.max(heightAt(x, z), 0) + 1300, CEILING - 500), z];
    let clear = Infinity;
    for (const o of sim.combatants.values()) if (o !== c && o.alive) clear = Math.min(clear, dist(o.flight.pos, p));
    if (clear > bestClear) {
      bestClear = clear;
      best = p;
      bestAngle = a;
    }
  }
  // Yaw so the nose (-Z) points back at the centre.
  return createFlightState(best, bestAngle, AIRCRAFT[c.aircraft].cruiseSpeed);
}
