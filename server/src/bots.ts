import { AIRCRAFT, CEILING, heightAt, neutralInput, v3, type AircraftId, type FlightState, type PilotInput, type Quat, type Vec3 } from '@mach/shared';

const conj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
const clamp1 = (x: number) => Math.max(-1, Math.min(1, x));

/**
 * Bank-and-pull steering toward a world-space point. Also used as the autopilot that
 * keeps a disconnected pilot's aircraft in the air.
 */
export function steerToward(s: FlightState, target: Vec3, throttle = 0.6): PilotInput {
  const inv = conj(s.quat);
  const to = v3.add(target, s.pos, -1);
  const len = v3.len(to) || 1;
  const local = v3.rotate(v3.scale(to, 1 / len), inv);
  const upB = v3.rotate([0, 1, 0], inv);
  // Off-axis error in the body frame: +x is right of the nose, +y above it.
  const off = Math.hypot(local[0], local[1]);
  const behind = local[2] > 0;
  const w = behind ? 1 : Math.min(1, off / 0.25);
  // Roll so the target sits "above" the canopy, then pull; wings level when on target.
  const rollToTarget = Math.atan2(local[0], local[1]);
  const rollLevel = Math.atan2(upB[0], upB[1]);
  const input = neutralInput();
  input.roll = clamp1((w * rollToTarget + (1 - w) * rollLevel) * 1.6);
  input.pitch = clamp1(behind ? 1 : local[1] * 4);
  input.yaw = clamp1(local[0] * 2);
  input.throttle = throttle;
  return input;
}

/**
 * Placeholder AI until shared/src/ai.ts lands: patrols a wide circuit over the map,
 * holding height above the terrain ahead. Deterministic in (state, tick, slot).
 */
export function botInput(s: FlightState, aircraft: AircraftId, tick: number, slot: number): PilotInput {
  const spec = AIRCRAFT[aircraft];
  const t = tick / 60;
  const phase = slot * 2.1 + t * 0.045 * (slot % 2 ? -1 : 1);
  const radius = 5000 + 1800 * Math.sin(t * 0.07 + slot);
  const tx = Math.cos(phase) * radius;
  const tz = Math.sin(phase) * radius;
  const speed = v3.len(s.vel);
  // Look ahead along the flight path for rising ground.
  let ground = heightAt(s.pos[0], s.pos[2]);
  for (const k of [1.5, 3, 5]) ground = Math.max(ground, heightAt(s.pos[0] + s.vel[0] * k, s.pos[2] + s.vel[2] * k));
  const floor = ground + 500;
  let ty = Math.min(CEILING - 1500, Math.max(floor + 400, heightAt(tx, tz) + 900 + 300 * Math.sin(t * 0.2 + slot)));
  let target: Vec3 = [tx, ty, tz];
  if (s.pos[1] < floor) {
    // Terrain avoidance wins: aim well above the ground ahead.
    const k = 3;
    target = [s.pos[0] + s.vel[0] * k, floor + 900, s.pos[2] + s.vel[2] * k];
  }
  return steerToward(s, target, speed < spec.cruiseSpeed ? 0.9 : 0.65);
}
