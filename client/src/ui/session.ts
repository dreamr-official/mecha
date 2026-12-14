import { AIRCRAFT, type AircraftId } from '@mach/shared';

/** What a pilot chooses before take-off. */
export interface FlightPlan {
  name: string;
  aircraft: AircraftId;
  bots: number;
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
  /** Commits a plan: the running game takes on its callsign and aircraft, and `connect` will join its room. */
  commit(plan: FlightPlan): void;
  /**
   * Take-off: puts the aircraft at its launch point and joins the committed plan's room, where
   * the server launches it the same way. Never rejects: the pilot flies solo until, or unless, it succeeds.
   */
  connect(): void;
  /** Starts waking a sleeping server; call when the menus open. */
  prewarm(): void;
  status(): LinkStatus;
  /** Subscribes to status changes; returns an unsubscribe function. */
  onChange(fn: () => void): () => void;
  /** Shareable link that drops a friend into the same room. */
  inviteUrl(room: string): string;
  /** Back to the hangar. */
  leave(): void;
}

export interface LinkStatus {
  state: 'offline' | 'connecting' | 'waking' | 'connected' | 'reconnecting';
  /** Why the last attempt failed, in words fit for a menu; '' if it did not. */
  error: string;
  room: string;
  ping: number;
  pilots: string[];
}

/** The part of the multiplayer client the menus use (NetClient satisfies it). */
export interface NetLink {
  state: LinkStatus['state'];
  error: string;
  roomCode: string;
  ping: number;
  players: { name: string; ai: boolean; connected: boolean }[];
  inviteLink: string;
  launch(): void;
  enterRoom(code: string): Promise<void>;
  leave(): Promise<void>;
  onChange(fn: () => void): () => void;
}

/** Where the multiplayer client is found (the NetClient class satisfies it). */
export interface NetSource {
  current: NetLink | null;
  prewarm(): void;
}

export const OPEN_ROOM = 'open';
export const OFFLINE = import.meta.env.MODE === 'offline';
const CODE_ALPHABET = 'ACDEFGHJKLMNPQRTUVWXY34679'; // no look-alikes (0/O, 1/I, 5/S, 8/B, 2/Z)
const PLAN_KEY = 'mach.pilot.v1';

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

const isAircraft = (v: unknown): v is AircraftId => typeof v === 'string' && Object.hasOwn(AIRCRAFT, v);

/** Reads a plan from a query string, falling back to `fallback` for anything missing or invalid. */
export function planFromQuery(search: string, fallback: FlightPlan): FlightPlan {
  const q = new URLSearchParams(search);
  const aircraft = q.get('aircraft');
  const room = q.get('room');
  const bots = q.get('bots');
  const code = room === null ? '' : room.toLowerCase() === OPEN_ROOM ? OPEN_ROOM : normalizeRoomCode(room);
  return {
    name: normalizeCallsign(q.get('name') ?? '') || fallback.name,
    aircraft: isAircraft(aircraft) ? aircraft : fallback.aircraft,
    bots: bots !== null && /^[0-3]$/.test(bots) ? Number(bots) : fallback.bots,
    room: code || fallback.room,
  };
}

/** Keep unrelated options (netdebug, lag) across launches. */
export function planToQuery(plan: FlightPlan, search = ''): string {
  const q = new URLSearchParams(search);
  if (plan.room !== OPEN_ROOM) q.set('room', plan.room);
  else q.delete('room');
  q.set('name', plan.name);
  q.set('aircraft', plan.aircraft);
  q.set('bots', String(plan.bots));
  return `?${q}`;
}

/**
 * Live implementation on the multiplayer client. The room is joined at launch, never at page load;
 * `?room&name&aircraft` only pre-fill the menus.
 */
export class NetSession implements SessionAdapter {
  private readonly plan: FlightPlan;
  private readonly wasInvited: boolean;

  /** `apply` hands a changed callsign or aircraft to the running game. */
  constructor(private source: NetSource, private apply: (pilot: Omit<FlightPlan, 'room'>) => void, private loc: Location = window.location) {
    this.plan = planFromQuery(loc.search, { name: 'PILOT', aircraft: 'phantom', bots: 2, room: OPEN_ROOM });
    if (OFFLINE) this.plan.room = OPEN_ROOM;
    this.wasInvited = !OFFLINE && (this.plan.room !== OPEN_ROOM || new URLSearchParams(loc.search).get('room')?.toLowerCase() === OPEN_ROOM);
  }

  private net() { return this.source.current; }

  active() { return { ...this.plan }; }
  invited() { return this.wasInvited; }

  commit(plan: FlightPlan) {
    rememberPilot(plan);
    this.apply({ name: plan.name, aircraft: plan.aircraft, bots: plan.bots });
    Object.assign(this.plan, plan);
    if (OFFLINE) return;
    // Keep the address in step, so a refresh comes back as the same pilot.
    try { history.replaceState(null, '', `${this.loc.pathname}${planToQuery(plan, this.loc.search)}`); } catch { /* not essential */ }
  }

  connect() {
    // A failure leaves the pilot flying solo; status() carries the reason.
    this.net()?.launch();
    if (OFFLINE) return;
    this.net()?.enterRoom(this.plan.room).catch(() => undefined);
  }

  prewarm() { if (!OFFLINE) this.source.prewarm(); }

  status(): LinkStatus {
    const n = this.net();
    if (!n) return { state: 'offline', error: '', room: '', ping: 0, pilots: [] };
    return { state: n.state, error: n.error, room: n.roomCode, ping: n.ping, pilots: n.players.map((p) => p.name) };
  }

  onChange(fn: () => void) { return this.net()?.onChange(fn) ?? (() => undefined); }

  inviteUrl(room: string) {
    return this.net()?.inviteLink || `${this.loc.origin}${this.loc.pathname}?room=${encodeURIComponent(room)}&bots=${this.plan.bots}`;
  }

  leave() {
    if (OFFLINE) return this.loc.reload();
    const q = new URLSearchParams(this.loc.search);
    q.delete('clash');
    const home = `${this.loc.pathname}${planToQuery({ ...this.plan, room: OPEN_ROOM }, q.toString())}`;
    const go = () => this.loc.assign(home);
    const n = this.net();
    if (n) void Promise.race([n.leave().catch(() => undefined), new Promise((r) => setTimeout(r, 800))]).then(go);
    else go();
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
