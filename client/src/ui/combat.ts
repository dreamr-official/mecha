import type { GameEvent, Vec3 } from '@mach/shared';
import type { AircraftEntity } from '../core/types';

/**
 * What the HUD and audio read from the combat workstream. Every field is optional: whatever is
 * missing is hidden or estimated locally, so the interface works before combat lands.
 *
 * Contract: combat sets `entity.combat` on aircraft (at least the local player) and emits the
 * events below as `game` events on the EventBus.
 */
export interface WeaponStatus {
  ammo: number;
  max: number;
  /** 0..1, 1 = ready to fire (reload, cooldown or heat folded into one figure). */
  ready?: number;
}

export interface CombatStatus {
  cannon?: WeaponStatus;
  missiles?: WeaponStatus;
  flares?: WeaponStatus;
  /** Entity the weapons system is tracking. */
  targetId?: string | null;
  /** Missile lock progress on `targetId`: 0 none, 1 locked. */
  lock?: number;
  /** World-space point to aim the cannon at to hit `targetId`. */
  lead?: Vec3;
  /** Someone has a lock on this aircraft. */
  lockedBy?: string | null;
  /** World positions of missiles homing on this aircraft. */
  incoming?: Vec3[];
}

export function combatOf(e: AircraftEntity | null | undefined): CombatStatus | undefined {
  return (e as (AircraftEntity & { combat?: CombatStatus }) | null | undefined)?.combat;
}

/** Gameplay events the interface reacts to, including ones combat is expected to add. */
export type CombatEventType = 'spawn' | 'destroyed' | 'left' | 'fire' | 'missile' | 'flare' | 'hit' | 'explosion';

export interface CombatEvent {
  type: CombatEventType | string;
  /** Subject: who fired, who was hit, who was destroyed. */
  id?: string;
  /** Who caused it. */
  by?: string;
  target?: string;
  pos?: Vec3;
  weapon?: string;
  damage?: number;
}

/** Reads a game event loosely, so new event types from combat need no change here. */
export function readEvent(e: GameEvent): CombatEvent {
  return e as unknown as CombatEvent;
}
