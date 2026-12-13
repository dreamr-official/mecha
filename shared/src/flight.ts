import type { AircraftSpec } from './aircraft';
import { clamp, damp, quat, v3, type Quat, type Vec3 } from './math';
import { CEILING, heightAt } from './terrain';

/** One frame of pilot intent. Axes are -1..1. Shared by local input, AI and the network. */
export interface PilotInput {
  pitch: number; // +1 pulls the nose up
  roll: number; // +1 rolls right
  yaw: number; // +1 yaws right
  throttle: number; // 0..1
  boost: boolean;
  brake: boolean;
  fire: boolean;
  missile: boolean;
  flare: boolean;
}

export const NEUTRAL_THROTTLE = 0.6;

export const neutralInput = (): PilotInput => ({
  pitch: 0, roll: 0, yaw: 0, throttle: NEUTRAL_THROTTLE, boost: false, brake: false, fire: false, missile: false, flare: false,
});

/** Control surface positions for animation. Signs follow PilotInput. */
export interface ControlSurfaces {
  /** -1..1, positive deflects to pitch the nose up. */
  elevator: number;
  /** -1..1, positive rolls right. */
  aileron: number;
  /** -1..1, positive yaws right. */
  rudder: number;
  /** 0..1 airbrake extension. */
  airbrake: number;
}

/**
 * Complete state of an aircraft. Body frame: -Z forward, +Y up, +X right (three.js convention).
 *
 * Only `pos`, `quat`, `vel`, `angVel`, `thrust` and `boost` feed the next step. Everything
 * after them is telemetry written by `stepFlight` (or `deriveTelemetry` for aircraft that
 * arrive as network snapshots), so resimulating from a snapshot of those six is exact.
 */
export interface FlightState {
  pos: Vec3;
  quat: Quat;
  vel: Vec3;
  /** Body-frame angular rates: x pitch, y yaw, z roll. */
  angVel: Vec3;
  /** Smoothed 0..1 engine output, drives exhaust and audio. */
  thrust: number;
  /** Smoothed 0..1 afterburner level. */
  boost: number;

  /** Load factor in g along the body up axis (1 in level flight). */
  g: number;
  /** Airspeed, m/s. */
  speed: number;
  /** Airspeed as a Mach number at sea-level speed of sound. */
  mach: number;
  /** Angle of attack, radians. Positive when the nose is above the flight path. */
  aoa: number;
  /** Sideslip, radians. Positive when the flight path is to the right of the nose. */
  slip: number;
  /** 0 flying, 1 fully stalled. Drives buffet, warnings and vapour. */
  stall: number;
  /** Height above the terrain surface, metres. */
  agl: number;
  surfaces: ControlSurfaces;
}

export const GRAVITY = 9.81;
export const SPEED_OF_SOUND = 340;

const FORWARD: Vec3 = [0, 0, -1];
const UP: Vec3 = [0, 1, 0];
const RIGHT: Vec3 = [1, 0, 0];

/** Diving gains and climbing costs this much more speed than plain gravity would give. */
const ENERGY_GAIN = 1;
/** Share of wing lift slope the fuselage produces sideways when slipping. */
const SIDE_FORCE = 0.45;
/** How hard the nose weathervanes back into the airflow (1/s). */
const YAW_STABILITY = 4;
/** How firmly the flight computer drives the nose to the commanded angle of attack (1/s). */
const AOA_HOLD = 6;
const GROUND_EFFECT_HEIGHT = 45;
const STEER_GAIN = 5;
const STEER_DAMP = 0.5;

export function createFlightState(pos: Vec3, yaw = 0, speed = 200): FlightState {
  const q = quat.fromYaw(yaw);
  return {
    pos: [pos[0], pos[1], pos[2]],
    quat: q,
    vel: v3.scale(v3.rotate(FORWARD, q), speed),
    angVel: [0, 0, 0],
    thrust: NEUTRAL_THROTTLE,
    boost: 0,
    g: 1,
    speed,
    mach: speed / SPEED_OF_SOUND,
    aoa: 0,
    slip: 0,
    stall: 0,
    agl: pos[1] - heightAt(pos[0], pos[2]),
    surfaces: { elevator: 0, aileron: 0, rudder: 0, airbrake: 0 },
  };
}

const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Air density relative to the canyon floor. Thins towards the ceiling so the sky has a soft lid. */
export function airDensity(altitude: number): number {
  return Math.max(0.02, 1 - 0.55 * smoothstep(3500, CEILING, altitude) - 0.43 * smoothstep(CEILING, CEILING * 1.25, altitude));
}

/** Normalised lift curve: linear to 1 at the stall angle, then a post-stall drop. */
export function liftCoefficient(aoa: number, stallAoa: number): number {
  const a = Math.abs(aoa);
  const x = a / stallAoa;
  let c: number;
  if (x <= 1) c = x;
  else c = (Math.max(0, Math.cos(a)) / Math.cos(stallAoa)) * (0.6 + 0.4 * Math.exp(-(x - 1) * 3));
  // The wing is cambered: it lifts less well inverted.
  return aoa < 0 ? -c * 0.7 : c;
}

/** Level-flight speed the engine settles at for a throttle setting, without afterburner. */
export function throttleSpeed(spec: AircraftSpec, throttle: number): number {
  const idle = spec.minSpeed * 0.5;
  return throttle <= NEUTRAL_THROTTLE
    ? idle + (spec.cruiseSpeed - idle) * (throttle / NEUTRAL_THROTTLE)
    : spec.cruiseSpeed + (spec.maxSpeed - spec.cruiseSpeed) * ((throttle - NEUTRAL_THROTTLE) / (1 - NEUTRAL_THROTTLE));
}

interface Airflow {
  speed: number;
  aoa: number;
  slip: number;
  /** Velocity components along body forward, up and right. */
  vF: number;
  vU: number;
  vR: number;
}

function airflow(vel: Vec3, fwd: Vec3, up: Vec3, right: Vec3): Airflow {
  const speed = v3.len(vel);
  const vF = v3.dot(vel, fwd);
  const vU = v3.dot(vel, up);
  const vR = v3.dot(vel, right);
  if (speed < 1) return { speed, aoa: 0, slip: 0, vF, vU, vR };
  return { speed, aoa: Math.atan2(-vU, vF), slip: Math.asin(clamp(vR / speed, -1, 1)), vF, vU, vR };
}

function stallLevel(aoa: number, speed: number, density: number, spec: AircraftSpec): number {
  const byAngle = smoothstep(0.9 * spec.stallAoa, 1.5 * spec.stallAoa, Math.abs(aoa));
  const bySpeed = smoothstep(1.1, 0.8, (speed * Math.sqrt(density)) / spec.minSpeed);
  return Math.max(byAngle, bySpeed);
}

/** Unit vector along `axis` with its component along `dir` removed, or null when they are parallel. */
function perpendicular(axis: Vec3, dir: Vec3): Vec3 | null {
  const p = v3.add(axis, dir, -v3.dot(axis, dir));
  const l = v3.len(p);
  return l > 1e-4 ? v3.scale(p, 1 / l) : null;
}

/**
 * Deterministic flight step. The same function runs for local prediction, AI aircraft and
 * the authoritative server, so it must stay free of rendering code and hidden state.
 *
 * Attitude is rate-commanded through a simple flight computer: the stick asks for nose
 * rates, the computer limits them so the wing stays inside its angle-of-attack and g
 * limits. The flight path is moved by real forces (thrust, quadratic drag, lift from
 * angle of attack, side force from slip, gravity), so the aircraft has momentum: the nose
 * leads, the velocity follows, and hard turns cost speed.
 */
export function stepFlight(s: FlightState, input: PilotInput, spec: AircraftSpec, dt: number): void {
  const fwd = v3.rotate(FORWARD, s.quat);
  const up = v3.rotate(UP, s.quat);
  const right = v3.rotate(RIGHT, s.quat);
  const air = airflow(s.vel, fwd, up, right);
  const V = air.speed;
  const dir: Vec3 = V > 1 ? v3.scale(s.vel, 1 / V) : fwd;

  const ground = heightAt(s.pos[0], s.pos[2]);
  const agl = s.pos[1] - ground;
  const density = airDensity(s.pos[1]);
  // Dynamic pressure in units of "g of lift available at the stall angle".
  const q = density * (V / spec.minSpeed) * (V / spec.minSpeed);
  // Skimming the surface rides a cushion of air: a little more lift, a little less drag.
  const cushion = clamp(1 - agl / GROUND_EFFECT_HEIGHT, 0, 1);
  const liftGain = 1 + 0.25 * cushion * cushion;
  const skim = clamp(1 - agl / (GROUND_EFFECT_HEIGHT * 3), 0, 1);

  // Engine. The airbrake pulls the engine to idle and locks out the afterburner.
  const braking = input.brake;
  const wantBoost = input.boost && !braking;
  s.thrust += ((braking ? 0 : wantBoost ? 1 : clamp(input.throttle, 0, 1)) - s.thrust) * damp(braking ? 5 : 2.5, dt);
  s.boost += ((wantBoost ? 1 : 0) - s.boost) * damp(wantBoost ? 5 : braking ? 14 : 2.5, dt);
  const dry = throttleSpeed(spec, s.thrust);
  const thrustAccel = (spec.drag * dry * dry + spec.boostAccel * s.boost) * (1 - smoothstep(CEILING * 0.75, CEILING * 1.05, s.pos[1]));

  // Aerodynamic forces, as accelerations.
  const sinA = Math.sin(air.aoa);
  const sinB = Math.sin(air.slip);
  const liftDir = perpendicular(up, dir);
  const sideDir = perpendicular(right, dir);
  const liftG = clamp(liftCoefficient(air.aoa, spec.stallAoa) * q * liftGain, -spec.maxG * 0.7, spec.maxG * 1.15);
  const sideG = clamp((-SIDE_FORCE * sinB * q) / spec.stallAoa, -4, 4);
  const dragFactor =
    (1 + spec.turnDrag * Math.min(sinA * sinA, 0.3) + 8 * sinB * sinB + (braking ? spec.brakeDecel / spec.accel - 1 : 0)) *
    (1 - 0.12 * skim);
  const over = Math.max(0, V - spec.maxSpeed);
  const dragAccel = (spec.drag * V * V * dragFactor + spec.waveDrag * over * over) * density;

  // Specific force (everything except gravity), then gravity.
  let acc = v3.scale(fwd, thrustAccel);
  acc = v3.add(acc, dir, -dragAccel);
  if (sideDir) acc = v3.add(acc, sideDir, sideG * GRAVITY);
  if (liftDir) {
    // Drag at an angle loads the airframe too, so the wing sheds lift to keep the total inside the limit.
    const share = v3.dot(liftDir, up);
    const spare = (spec.maxG * 1.05 - v3.dot(acc, up) / GRAVITY) / Math.max(share, 0.5);
    acc = v3.add(acc, liftDir, Math.min(liftG, Math.max(spare, 0)) * GRAVITY);
  }
  const load = v3.dot(acc, up) / GRAVITY;
  acc[1] -= GRAVITY;
  if (V > 1) acc = v3.add(acc, dir, -ENERGY_GAIN * GRAVITY * dir[1]);

  // Control authority: weak when slow, roll stiffens at extreme speed and washes out in a stall.
  const slow = 0.2 + 0.8 * smoothstep(0.4, 1.3, (V * Math.sqrt(density)) / spec.minSpeed);
  const fast = 1 - 0.3 * clamp((V - spec.maxSpeed) / (spec.boostSpeed - spec.maxSpeed), 0, 1);
  const stall = stallLevel(air.aoa, V, density, spec);
  const aero = clamp(q * 4, 0, 1);

  // Pitch: the stick commands angle of attack, which is to say g. Neutral holds the flight
  // path straight, full aft asks for the most the wing or the airframe allows. Opening the
  // airbrake while pulling releases the limit below corner speed for post-stall manoeuvring.
  const maxRate = spec.pitchRate * slow;
  const stick = clamp(input.pitch, -1, 1);
  const perG = q > 1e-3 ? spec.stallAoa / (q * liftGain) : Math.PI;
  const aoaLimit = braking && stick > 0.5 ? spec.maxAoa : spec.stallAoa * 0.9;
  const aoaMax = Math.min(aoaLimit, perG * spec.maxG);
  const aoaMin = -0.4 * Math.min(spec.stallAoa * 0.9, perG * spec.maxG);
  // Trim: the angle where lift plus the engine's upward share carries the weight.
  const aoaTrim = clamp(((liftDir ? liftDir[1] : 0) * GRAVITY) / (GRAVITY / perG + thrustAccel), aoaMin, aoaMax);
  const aoaTarget = stick >= 0 ? aoaTrim + (aoaMax - aoaTrim) * stick : aoaTrim + (aoaTrim - aoaMin) * stick;
  // Rate at which the flight path itself is pitching; holding an angle of attack means matching it.
  const pathRate = liftDir ? v3.dot(acc, liftDir) / Math.max(V, 30) : 0;
  const held = clamp(pathRate + AOA_HOLD * (aoaTarget - air.aoa), -maxRate, maxRate);
  // With no airflow there is nothing to hold: fall back to a plain rate command.
  // Too slow to carry its own weight, the nose falls through until speed returns.
  const sink = smoothstep(1.05, 0.75, (V * Math.sqrt(density)) / spec.minSpeed) * (aoaLimit > spec.stallAoa ? 0.3 : 1);
  const pitchTarget = stick * maxRate + (held - stick * maxRate) * aero - 0.7 * sink;

  // Yaw: rudder skids the nose, directional stability swings it back into the airflow.
  const yawCmd = clamp(input.yaw, -1, 1) * spec.yawRate * slow;
  const yawTarget = -yawCmd - YAW_STABILITY * air.slip * aero;
  const rollTarget = -clamp(input.roll, -1, 1) * spec.rollRate * slow * fast * (1 - 0.5 * stall);

  s.angVel[0] += (pitchTarget - s.angVel[0]) * damp(spec.response * 0.9, dt);
  s.angVel[1] += (yawTarget - s.angVel[1]) * damp(spec.response, dt);
  s.angVel[2] += (rollTarget - s.angVel[2]) * damp(spec.response, dt);

  // Roll around the flight path rather than the nose, so rolling under load does not
  // turn angle of attack into sideslip.
  let wx = s.angVel[0];
  let wy = s.angVel[1];
  let wz = s.angVel[2];
  if (V > 30 && air.vF > 0) {
    const c = 0.85 * aero;
    const ax = (air.vR / V) * c;
    const ay = (air.vU / V) * c;
    const az = -(1 - c) - (air.vF / V) * c;
    const l = Math.hypot(ax, ay, az) || 1;
    const p = -s.angVel[2];
    wx += (p * ax) / l;
    wy += (p * ay) / l;
    wz = (p * az) / l;
  }
  s.quat = quat.integrate(s.quat, wx, wy, wz, dt);

  s.vel = v3.add(s.vel, acc, dt);
  s.pos = v3.add(s.pos, s.vel, dt);

  // Telemetry.
  s.g += (load - s.g) * damp(10, dt);
  s.speed = v3.len(s.vel);
  s.mach = s.speed / SPEED_OF_SOUND;
  s.aoa = air.aoa;
  s.slip = air.slip;
  s.stall = stall;
  s.agl = agl + s.vel[1] * dt;
  const k = damp(14, dt);
  const sf = s.surfaces;
  sf.elevator += (clamp(stick * 0.5 + (pitchTarget - pathRate) / maxRate, -1, 1) - sf.elevator) * k;
  sf.aileron += (clamp(input.roll, -1, 1) - sf.aileron) * k;
  sf.rudder += (clamp(input.yaw + (0.3 * YAW_STABILITY * air.slip * aero) / spec.yawRate, -1, 1) - sf.rudder) * k;
  sf.airbrake += ((braking ? 1 : 0) - sf.airbrake) * damp(7, dt);
}

/**
 * Fills the telemetry fields of a state whose kinematics came from somewhere other than
 * `stepFlight` (a network snapshot of a remote aircraft). Estimates g and surface
 * positions from the motion itself, since the remote pilot's input is not known.
 */
export function deriveTelemetry(s: FlightState, spec: AircraftSpec, dt: number): void {
  const fwd = v3.rotate(FORWARD, s.quat);
  const up = v3.rotate(UP, s.quat);
  const right = v3.rotate(RIGHT, s.quat);
  const air = airflow(s.vel, fwd, up, right);
  const density = airDensity(s.pos[1]);
  s.speed = air.speed;
  s.mach = air.speed / SPEED_OF_SOUND;
  s.aoa = air.aoa;
  s.slip = air.slip;
  s.stall = stallLevel(air.aoa, air.speed, density, spec);
  s.agl = s.pos[1] - heightAt(s.pos[0], s.pos[2]);
  // Centripetal load of the pitching flight path plus the share of gravity the wing carries.
  const load = (s.angVel[0] * air.speed) / GRAVITY + up[1];
  s.g += (load - s.g) * damp(10, dt);
  const k = damp(14, dt);
  const sf = (s.surfaces ??= { elevator: 0, aileron: 0, rudder: 0, airbrake: 0 });
  sf.elevator += (clamp(s.angVel[0] / spec.pitchRate, -1, 1) - sf.elevator) * k;
  sf.aileron += (clamp(-s.angVel[2] / spec.rollRate, -1, 1) - sf.aileron) * k;
  sf.rudder += (clamp(-s.angVel[1] / spec.yawRate, -1, 1) - sf.rudder) * k;
  const braking = s.thrust < 0.08 && air.speed > spec.minSpeed;
  sf.airbrake += ((braking ? 1 : 0) - sf.airbrake) * damp(7, dt);
}

/** Stick positions from `steerToward`. Signs follow PilotInput. */
export interface Steering {
  pitch: number;
  roll: number;
  yaw: number;
}

/**
 * Fly-by-wire pointing: the stick positions that bring the nose onto the world direction
 * `dir` (unit length). Small errors are flown with a coordinated bank and gentle pitch and
 * rudder; large ones by rolling the lift vector onto the target and pulling. Pure, so it
 * serves mouse-aim flight on the client and AI pilots on the server alike.
 */
export function steerToward(s: FlightState, spec: AircraftSpec, dir: Vec3, out: Steering = { pitch: 0, roll: 0, yaw: 0 }): Steering {
  const inv: Quat = [-s.quat[0], -s.quat[1], -s.quat[2], s.quat[3]];
  const [lx, ly, lz] = v3.rotate(dir, inv);
  const f = -lz;
  const off = Math.acos(clamp(f, -1, 1));
  const up = v3.rotate(UP, s.quat);
  const right = v3.rotate(RIGHT, s.quat);
  const noseY = -(2 * (s.quat[1] * s.quat[2] - s.quat[3] * s.quat[0]));

  const ex = Math.atan2(lx, Math.max(f, 0.05));
  // Angle of the target around the nose, measured from the lift vector: 0 is "straight up the canopy".
  const around = Math.atan2(lx, ly);
  const lateral = off * Math.abs(Math.sin(around));

  // Pitch. The stick commands g, so ask for the g that swings the flight path at a rate
  // proportional to the error in the lift plane, damped by the pitch rate the nose already has.
  const V = Math.max(v3.len(s.vel), spec.minSpeed);
  const gAvail = clamp(airDensity(s.pos[1]) * (V / spec.minSpeed) * (V / spec.minSpeed), 1, spec.maxG);
  out.pitch = clamp(((off * Math.cos(around) * STEER_GAIN - s.angVel[0] * STEER_DAMP) * V) / (GRAVITY * gAvail), -1, 1);

  // Roll. Put the lift vector on the target when it is off to the side (or far below),
  // otherwise bring the wings level with the horizon.
  const onto = clamp(around * 2.2 + s.angVel[2] * 0.22, -1, 1);
  const bank = Math.atan2(-right[1], up[1]);
  const level = clamp(-bank * 2.2 + s.angVel[2] * 0.22, -1, 1) * (1 - smoothstep(0.75, 0.97, Math.abs(noseY)));
  const w = Math.max(smoothstep(0.012, 0.07, lateral), smoothstep(0.3, 0.6, off));
  out.roll = level + (onto - level) * w;

  // Rudder trims out what is left when nearly on target.
  out.yaw = clamp(ex * 5, -1, 1) * (1 - smoothstep(0.2, 0.5, off));
  return out;
}
