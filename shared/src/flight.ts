import type { AircraftSpec } from './aircraft';
import { clamp, damp, quat, v3, type Quat, type Vec3 } from './math';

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

export const neutralInput = (): PilotInput => ({
  pitch: 0, roll: 0, yaw: 0, throttle: 0.6, boost: false, brake: false, fire: false, missile: false, flare: false,
});

/** Complete kinematic state of an aircraft. Body frame: -Z forward, +Y up, +X right (three.js convention). */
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
  /** Load factor in g, for camera and vapour effects. */
  g: number;
}

export const GRAVITY = 9.81;
const FORWARD: Vec3 = [0, 0, -1];

export function createFlightState(pos: Vec3, yaw = 0, speed = 200): FlightState {
  const q = quat.fromYaw(yaw);
  return { pos: [...pos], quat: q, vel: v3.scale(v3.rotate(FORWARD, q), speed), angVel: [0, 0, 0], thrust: 0.6, boost: 0, g: 1 };
}

/**
 * Deterministic arcade flight step. The same function runs for local prediction,
 * AI aircraft and the authoritative server, so it must stay free of rendering code.
 */
export function stepFlight(s: FlightState, input: PilotInput, spec: AircraftSpec, dt: number): void {
  const speed = v3.len(s.vel);
  // Control authority falls off near stall and at extreme speed.
  const authority = clamp(speed / spec.cruiseSpeed, 0.35, 1) * (1 - 0.35 * clamp((speed - spec.maxSpeed) / (spec.boostSpeed - spec.maxSpeed), 0, 1));

  const k = damp(spec.response, dt);
  s.angVel[0] += (input.pitch * spec.pitchRate * authority - s.angVel[0]) * k;
  s.angVel[1] += (-input.yaw * spec.yawRate * authority - s.angVel[1]) * k;
  s.angVel[2] += (-input.roll * spec.rollRate * authority - s.angVel[2]) * k;
  s.quat = quat.integrate(s.quat, s.angVel[0], s.angVel[1], s.angVel[2], dt);

  s.thrust += (input.throttle - s.thrust) * damp(2.5, dt);
  s.boost += ((input.boost ? 1 : 0) - s.boost) * damp(input.boost ? 4 : 2, dt);

  const fwd = v3.rotate(FORWARD, s.quat);
  const targetSpeed = input.brake
    ? spec.minSpeed
    : spec.minSpeed + (spec.maxSpeed - spec.minSpeed) * s.thrust + (spec.boostSpeed - spec.maxSpeed) * s.boost;
  const rate = input.brake ? spec.brakeDecel : speed < targetSpeed ? spec.accel + spec.boostAccel * s.boost : spec.accel * 0.6;
  let newSpeed = speed + clamp(targetSpeed - speed, -rate * dt, rate * dt);
  // Trading height for speed: diving accelerates, climbing bleeds energy.
  newSpeed -= fwd[1] * GRAVITY * 1.6 * dt;
  newSpeed = Math.max(newSpeed, spec.minSpeed * 0.5);

  const prev = s.vel;
  const dir = speed > 1e-3 ? v3.scale(prev, 1 / speed) : fwd;
  const aligned = v3.lerp(dir, fwd, damp(spec.grip, dt));
  const al = v3.len(aligned) || 1;
  s.vel = v3.scale(aligned, newSpeed / al);
  // Below stall speed the nose can no longer hold the aircraft up.
  const stall = clamp(1 - newSpeed / spec.minSpeed, 0, 1);
  s.vel[1] -= GRAVITY * 3 * stall * dt;

  const accel = v3.scale(v3.add(s.vel, prev, -1), 1 / Math.max(dt, 1e-4));
  const up = v3.rotate([0, 1, 0], s.quat);
  s.g += ((v3.dot(accel, up) + GRAVITY * up[1]) / GRAVITY - s.g) * damp(8, dt);

  s.pos = v3.add(s.pos, s.vel, dt);
}
