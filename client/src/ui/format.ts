import type { SpeedUnit } from './settings';

export const SPEED_OF_SOUND = 340; // m/s, the figure the game treats as Mach 1

/** Groups thousands with a thin space: 12 480. */
export function group(n: number): string {
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '\u2009');
}

export function speedIn(ms: number, unit: SpeedUnit): { value: string; unit: string } {
  if (unit === 'kts') return { value: group(ms * 1.943844), unit: 'KT' };
  if (unit === 'mach') return { value: (ms / SPEED_OF_SOUND).toFixed(2), unit: 'MACH' };
  return { value: group(ms * 3.6), unit: 'KM/H' };
}

/** Compass heading in whole degrees, 001..360, as pilots read it. */
export function heading3(deg: number): string {
  let d = Math.round(((deg % 360) + 360) % 360);
  if (d === 0) d = 360;
  return d.toString().padStart(3, '0');
}

/** Range for target labels: metres below 1 km, then kilometres with one decimal. */
export function range(m: number): string {
  return m < 1000 ? `${Math.round(m / 10) * 10} M` : `${(m / 1000).toFixed(1)} KM`;
}
