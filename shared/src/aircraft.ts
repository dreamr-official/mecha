export type AircraftId = 'phantom' | 'viper' | 'titan' | 'ghost';

/** Tunable flight and combat characteristics. Units: metres, seconds, radians. */
export interface AircraftSpec {
  id: AircraftId;
  name: string;
  role: string;
  minSpeed: number;
  cruiseSpeed: number;
  maxSpeed: number;
  boostSpeed: number;
  accel: number;
  boostAccel: number;
  brakeDecel: number;
  pitchRate: number;
  rollRate: number;
  yawRate: number;
  /** How quickly angular rates reach their target (1/s). Lower feels heavier. */
  response: number;
  /** How quickly velocity realigns with the nose (1/s). Lower drifts more. */
  grip: number;
  hp: number;
}

export const AIRCRAFT: Record<AircraftId, AircraftSpec> = {
  phantom: {
    id: 'phantom', name: 'PHANTOM', role: 'Air superiority',
    minSpeed: 70, cruiseSpeed: 220, maxSpeed: 340, boostSpeed: 620, accel: 60, boostAccel: 170, brakeDecel: 110,
    pitchRate: 1.5, rollRate: 3.4, yawRate: 0.45, response: 5.5, grip: 2.6, hp: 100,
  },
  viper: {
    id: 'viper', name: 'VIPER', role: 'Interceptor',
    minSpeed: 80, cruiseSpeed: 250, maxSpeed: 380, boostSpeed: 720, accel: 75, boostAccel: 210, brakeDecel: 95,
    pitchRate: 1.35, rollRate: 4.0, yawRate: 0.4, response: 6.5, grip: 2.2, hp: 80,
  },
  titan: {
    id: 'titan', name: 'TITAN', role: 'Heavy strike',
    minSpeed: 65, cruiseSpeed: 190, maxSpeed: 290, boostSpeed: 520, accel: 45, boostAccel: 130, brakeDecel: 90,
    pitchRate: 1.1, rollRate: 2.3, yawRate: 0.35, response: 3.8, grip: 3.0, hp: 160,
  },
  ghost: {
    id: 'ghost', name: 'GHOST', role: 'Recon',
    minSpeed: 60, cruiseSpeed: 230, maxSpeed: 350, boostSpeed: 660, accel: 65, boostAccel: 185, brakeDecel: 130,
    pitchRate: 1.7, rollRate: 3.8, yawRate: 0.55, response: 7.0, grip: 3.2, hp: 70,
  },
};
