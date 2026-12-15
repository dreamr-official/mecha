import { heightAt } from '@mach/shared';

/** True when the current velocity meets the ground within about three seconds. Used by the HUD caution and the audio warning. */
export function terrainAhead(x: number, y: number, z: number, v: ArrayLike<number>): boolean {
  for (let t = 0.75; t <= 3; t += 0.75) {
    if (y + v[1] * t < heightAt(x + v[0] * t, z + v[2] * t) + 25) return true;
  }
  return false;
}

/** The flight model's stall telemetry when present, else a margin over the 1 g stall speed. */
export function isStalling(f: { stall?: number }, minSpeed: number, speed: number): boolean {
  return typeof f.stall === 'number' ? f.stall > 0.35 : speed < minSpeed * 1.15;
}
