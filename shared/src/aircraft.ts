import type { Vec3 } from './math';

export type AircraftId = 'phantom' | 'viper' | 'titan' | 'ghost';

/** Hand-tuned handling numbers. Units: metres, seconds, radians. */
interface AircraftTuning {
  id: AircraftId;
  name: string;
  role: string;
  /** 1 g stall speed at low altitude. Lift scales with (speed / minSpeed)². */
  minSpeed: number;
  /** Level speed at the neutral throttle setting (0.6). */
  cruiseSpeed: number;
  /** Level top speed at full dry thrust. */
  maxSpeed: number;
  /** Level top speed in full afterburner. */
  boostSpeed: number;
  /** Dry thrust acceleration at full throttle (m/s²). Drag is derived from it. */
  accel: number;
  /** Extra thrust acceleration at full afterburner (m/s²): the kick in the back. */
  boostAccel: number;
  /** Deceleration with the airbrake open at maxSpeed (m/s²). */
  brakeDecel: number;
  /** Maximum nose slew rates. Sustained turn rate is set by lift, not by these. */
  pitchRate: number;
  rollRate: number;
  yawRate: number;
  /** How quickly angular rates reach their target (1/s). Lower feels heavier. */
  response: number;
  /** Structural limit the flight computer holds the aircraft to, in g. */
  maxG: number;
  /** Angle of attack where the wing stalls. */
  stallAoa: number;
  /** Angle of attack available with the airbrake open (post-stall manoeuvring). */
  maxAoa: number;
  /** Drag rise with angle of attack: how much speed a hard turn costs. */
  turnDrag: number;
  /** Pilot eye point in the body frame, for the cockpit camera. */
  eye: Vec3;
  /** Chase camera distance behind the aircraft and height above it. */
  chase: [distance: number, height: number];
  hp: number;
}

export interface AircraftSpec extends AircraftTuning {
  /** Quadratic drag coefficient (1/m), derived from accel and maxSpeed. */
  drag: number;
  /** Extra drag coefficient on speed above maxSpeed, derived so afterburner tops out at boostSpeed. */
  waveDrag: number;
  /** Speed of the tightest turn: the slowest speed that can still pull maxG. */
  cornerSpeed: number;
  /** Rough rate at which velocity realigns with the nose at cruise (1/s). */
  grip: number;
}

function define(t: AircraftTuning): AircraftSpec {
  const drag = t.accel / (t.maxSpeed * t.maxSpeed);
  return {
    ...t,
    drag,
    waveDrag: (t.accel + t.boostAccel - drag * t.boostSpeed * t.boostSpeed) / ((t.boostSpeed - t.maxSpeed) * (t.boostSpeed - t.maxSpeed)),
    cornerSpeed: t.minSpeed * Math.sqrt(t.maxG),
    grip: (9.81 * t.cruiseSpeed) / (t.minSpeed * t.minSpeed * t.stallAoa),
  };
}

export const AIRCRAFT: Record<AircraftId, AircraftSpec> = {
  // The all-rounder: strong everywhere, exceptional nowhere.
  phantom: define({
    id: 'phantom', name: 'PHANTOM', role: 'Air superiority',
    minSpeed: 55, cruiseSpeed: 220, maxSpeed: 340, boostSpeed: 620, accel: 24, boostAccel: 85, brakeDecel: 110,
    pitchRate: 1.5, rollRate: 3.4, yawRate: 0.45, response: 5.5,
    maxG: 12, stallAoa: 0.38, maxAoa: 0.8, turnDrag: 40,
    eye: [0, 1.15, -3.6], chase: [21, 5.5], hp: 100,
  }),
  // Fastest in a straight line and in the roll; wide turns, keeps its energy.
  viper: define({
    id: 'viper', name: 'VIPER', role: 'Interceptor',
    minSpeed: 68, cruiseSpeed: 250, maxSpeed: 380, boostSpeed: 720, accel: 28, boostAccel: 105, brakeDecel: 95,
    pitchRate: 1.3, rollRate: 4.2, yawRate: 0.4, response: 6.5,
    maxG: 10, stallAoa: 0.34, maxAoa: 0.6, turnDrag: 30,
    eye: [0, 1.05, -4.2], chase: [22, 5.2], hp: 80,
  }),
  // Heavy: slow to answer the stick, carries momentum, bleeds speed in turns.
  titan: define({
    id: 'titan', name: 'TITAN', role: 'Heavy strike',
    minSpeed: 62, cruiseSpeed: 190, maxSpeed: 290, boostSpeed: 520, accel: 18, boostAccel: 60, brakeDecel: 80,
    pitchRate: 1.05, rollRate: 2.2, yawRate: 0.35, response: 3.4,
    maxG: 8.5, stallAoa: 0.36, maxAoa: 0.55, turnDrag: 55,
    eye: [0, 1.5, -4.6], chase: [26, 6.6], hp: 160,
  }),
  // Light and twitchy: tightest turn, best post-stall nose authority, fragile.
  ghost: define({
    id: 'ghost', name: 'GHOST', role: 'Recon',
    minSpeed: 46, cruiseSpeed: 230, maxSpeed: 350, boostSpeed: 660, accel: 26, boostAccel: 90, brakeDecel: 130,
    pitchRate: 1.8, rollRate: 3.8, yawRate: 0.55, response: 7.0,
    maxG: 13, stallAoa: 0.4, maxAoa: 1.0, turnDrag: 46,
    eye: [0, 0.95, -3.2], chase: [19.5, 5], hp: 70,
  }),
};
