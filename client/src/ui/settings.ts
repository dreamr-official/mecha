/**
 * Player settings: persisted in localStorage, published on the EventBus as `settings`.
 * Other workstreams read them from that event (or `getSettings()`); they never write them.
 */
export type QualityLevel = 'low' | 'medium' | 'high' | 'ultra';
export type SpeedUnit = 'kmh' | 'kts' | 'mach';

export interface Settings {
  graphics: {
    /** Preset consumed by the world/fx systems (shadows, particles, post-processing). */
    quality: QualityLevel;
    /** Internal render resolution as a fraction of the display, 0.5..1. */
    renderScale: number;
  };
  audio: {
    master: number;
    engine: number;
    effects: number;
    music: number;
    interface: number;
    /** Head-related (binaural) panning for other aircraft and weapons. */
    spatial: boolean;
  };
  controls: {
    /** false: W pushes the nose down (flight stick). true: W pulls the nose up. */
    invertPitch: boolean;
  };
  hud: {
    speedUnit: SpeedUnit;
    /** 0.5..1 line and text opacity of the flight symbology. */
    brightness: number;
    radar: boolean;
    names: boolean;
  };
}

export const DEFAULT_SETTINGS: Settings = {
  graphics: { quality: 'high', renderScale: 1 },
  audio: { master: 0.8, engine: 0.8, effects: 0.9, music: 0.6, interface: 0.7, spatial: true },
  controls: { invertPitch: false },
  hud: { speedUnit: 'kmh', brightness: 0.9, radar: true, names: true },
};

const KEY = 'mach.settings.v1';
type Listener = (s: Settings) => void;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Deep-merges stored values over the defaults, dropping anything of the wrong type. */
export function mergeSettings(stored: unknown, defaults: Settings = DEFAULT_SETTINGS): Settings {
  const out = structuredClone(defaults) as unknown as Record<string, Record<string, unknown>>;
  if (!isObject(stored)) return out as unknown as Settings;
  for (const group of Object.keys(out)) {
    const src = stored[group];
    if (!isObject(src)) continue;
    for (const key of Object.keys(out[group])) {
      const def = out[group][key];
      const val = src[key];
      if (typeof val !== typeof def) continue;
      if (typeof def === 'number') {
        if (Number.isFinite(val)) out[group][key] = Math.min(1, Math.max(0, val as number));
      } else out[group][key] = val;
    }
  }
  const s = out as unknown as Settings;
  if (!['low', 'medium', 'high', 'ultra'].includes(s.graphics.quality)) s.graphics.quality = defaults.graphics.quality;
  if (!['kmh', 'kts', 'mach'].includes(s.hud.speedUnit)) s.hud.speedUnit = defaults.hud.speedUnit;
  s.graphics.renderScale = Math.max(0.5, s.graphics.renderScale);
  s.hud.brightness = Math.max(0.5, s.hud.brightness);
  return s;
}

function load(): Settings {
  try {
    return mergeSettings(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return mergeSettings(null);
  }
}

let current: Settings | null = null;
const listeners = new Set<Listener>();

export function getSettings(): Settings {
  return (current ??= load());
}

/** Applies a change, persists it and notifies listeners. */
export function updateSettings(mutate: (draft: Settings) => void): Settings {
  const next = structuredClone(getSettings());
  mutate(next);
  current = mergeSettings(next);
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // Storage can be unavailable (private mode); settings then last for the session only.
  }
  listeners.forEach((fn) => fn(current!));
  return current;
}

export function onSettings(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
