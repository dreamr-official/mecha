import { AIRCRAFT, type AircraftId } from '@mach/shared';

/** What a pilot chooses before take-off. */
export interface FlightPlan {
  name: string;
  aircraft: AircraftId;
  /** Invite code; pilots with the same code share a sky. `open` is the public one. */
  room: string;
}

/**
 * The interface's only view of matchmaking. The menus talk to this, never to the network code,
 * so the multiplayer workstream can swap the implementation for a live join without touching UI.
 */
export interface SessionAdapter {
  /** The plan the running game was started with. */
  active(): FlightPlan;
  /** Whether the pilot arrived through an invite link (a private room in the URL). */
  invited(): boolean;
  /** True when this page load is the second half of a launch that needed a restart. */
  resuming(): boolean;
  /**
   * Commits a plan. Resolves `ready` when the running game already matches it;
   * resolves `restarting` when the page is about to reload into it.
   */
  commit(plan: FlightPlan): Promise<'ready' | 'restarting'>;
  /** Shareable link that drops a friend into the same room. */
  inviteUrl(room: string): string;
  /** Back to the hangar. */
  leave(): void;
}

export const OPEN_ROOM = 'open';
const CODE_ALPHABET = 'ACDEFGHJKLMNPQRTUVWXY34679'; // no look-alikes (0/O, 1/I, 5/S, 8/B, 2/Z)
const PLAN_KEY = 'mach.pilot.v1';
const RESUME_KEY = 'mach.launch';

export function generateRoomCode(random: () => number = Math.random): string {
  let code = '';
  for (let i = 0; i < 5; i++) code += CODE_ALPHABET[Math.floor(random() * CODE_ALPHABET.length) % CODE_ALPHABET.length];
  return code;
}

/** Upper-cases and strips anything that cannot be part of an invite code. */
export function normalizeRoomCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

export function normalizeCallsign(raw: string): string {
  return raw.replace(/[^\p{L}\p{N} _.\-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 14).toUpperCase();
}

const isAircraft = (v: unknown): v is AircraftId => typeof v === 'string' && v in AIRCRAFT;

/** Reads a plan from a query string, falling back to `fallback` for anything missing or invalid. */
export function planFromQuery(search: string, fallback: FlightPlan): FlightPlan {
  const q = new URLSearchParams(search);
  const aircraft = q.get('aircraft');
  const room = q.get('room');
  const code = room === null ? '' : room.toLowerCase() === OPEN_ROOM ? OPEN_ROOM : normalizeRoomCode(room);
  return {
    name: normalizeCallsign(q.get('name') ?? '') || fallback.name,
    aircraft: isAircraft(aircraft) ? aircraft : fallback.aircraft,
    room: code || fallback.room,
  };
}

export function planToQuery(plan: FlightPlan): string {
  const q = new URLSearchParams();
  if (plan.room !== OPEN_ROOM) q.set('room', plan.room);
  q.set('name', plan.name);
  q.set('aircraft', plan.aircraft);
  return `?${q}`;
}

export const samePlan = (a: FlightPlan, b: FlightPlan) => a.name === b.name && a.aircraft === b.aircraft && a.room === b.room;

/**
 * Scaffold implementation: the game reads its plan from `?room&name&aircraft` at start-up,
 * so a changed plan means reloading into the new URL. A flag in sessionStorage tells the next
 * page load to skip the menus and go straight to the launch sequence.
 */
export class UrlSession implements SessionAdapter {
  private readonly plan: FlightPlan;
  private readonly wasResuming: boolean;
  private readonly wasInvited: boolean;

  constructor(private loc: Location = window.location) {
    // Must mirror main.ts: these are the values the running game actually used.
    const q = new URLSearchParams(loc.search);
    const aircraft = q.get('aircraft');
    this.plan = { name: q.get('name') ?? 'PILOT', aircraft: isAircraft(aircraft) ? aircraft : 'phantom', room: q.get('room') ?? OPEN_ROOM };
    this.wasInvited = q.has('room') && this.plan.room !== OPEN_ROOM;
    let flag = false;
    try {
      flag = sessionStorage.getItem(RESUME_KEY) === '1';
      sessionStorage.removeItem(RESUME_KEY);
    } catch { /* storage unavailable */ }
    this.wasResuming = flag;
  }

  active() { return { ...this.plan }; }
  invited() { return this.wasInvited; }
  resuming() { return this.wasResuming; }

  commit(plan: FlightPlan): Promise<'ready' | 'restarting'> {
    rememberPilot(plan);
    if (samePlan(plan, this.plan)) return Promise.resolve('ready');
    try { sessionStorage.setItem(RESUME_KEY, '1'); } catch { /* the menus simply show again */ }
    this.loc.assign(`${this.loc.pathname}${planToQuery(plan)}`);
    return Promise.resolve('restarting');
  }

  inviteUrl(room: string) {
    return `${this.loc.origin}${this.loc.pathname}?room=${encodeURIComponent(room)}`;
  }

  leave() {
    this.loc.assign(`${this.loc.pathname}${this.loc.search}`);
  }
}

/** Callsign and aircraft from the last flight, so returning pilots do not retype them. */
export function recallPilot(): Partial<FlightPlan> {
  try {
    const v = JSON.parse(localStorage.getItem(PLAN_KEY) ?? 'null') as Partial<FlightPlan> | null;
    if (!v || typeof v !== 'object') return {};
    return {
      name: typeof v.name === 'string' ? normalizeCallsign(v.name) || undefined : undefined,
      aircraft: isAircraft(v.aircraft) ? v.aircraft : undefined,
    };
  } catch {
    return {};
  }
}

function rememberPilot(plan: FlightPlan) {
  try { localStorage.setItem(PLAN_KEY, JSON.stringify({ name: plan.name, aircraft: plan.aircraft })); } catch { /* ignore */ }
}
