import type { AircraftId } from './aircraft';
import type { PilotInput } from './flight';
import type { Quat, Vec3 } from './math';

export const ROOM_NAME = 'mach';
export const MAX_PLAYERS = 3;
/** Server simulation rate (Hz). */
export const TICK_RATE = 60;
/** Snapshot broadcast rate (Hz). */
export const SNAPSHOT_RATE = 20;

export interface JoinOptions {
  name: string;
  aircraft: AircraftId;
  /** Short invite code; players with the same code share a room. */
  code?: string;
}

/** Client → server message types. */
export const C2S = { input: 'i' } as const;
/** Server → client message types. */
export const S2C = { welcome: 'w', snapshot: 's', event: 'e' } as const;

export interface InputMsg {
  seq: number;
  input: PilotInput;
}

export interface EntitySnapshot {
  id: string;
  name: string;
  aircraft: AircraftId;
  ai: boolean;
  pos: Vec3;
  quat: Quat;
  vel: Vec3;
  angVel: Vec3;
  thrust: number;
  boost: number;
  hp: number;
  /** Last input sequence the server applied for this entity (for reconciliation). */
  ack: number;
}

export interface SnapshotMsg {
  tick: number;
  time: number;
  entities: EntitySnapshot[];
}

export interface WelcomeMsg {
  id: string;
  code: string;
  tickRate: number;
}

/** Discrete gameplay events; combat owns extending this union. */
export type GameEvent =
  | { type: 'spawn'; id: string }
  | { type: 'destroyed'; id: string; by?: string; pos: Vec3 }
  | { type: 'left'; id: string };
