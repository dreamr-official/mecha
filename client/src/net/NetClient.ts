import { Client, type Room } from '@colyseus/sdk';
import { Quaternion } from 'three';
import {
  AIRCRAFT, C2S, ERR_ROOM_FULL, ROOM_NAME, S2C, SNAPSHOT_RATE, TICK_RATE, createFlightState, decodeFire, decodeMissiles, decodePong, decodeSnapshot, encodeEcho, encodeInput, encodePing,
  deriveTelemetry, heightAt, quantizeInput, spawnState, stepFlight,
  type MissileSnapshot,
  type BotsMsg, type GameEvent, type JoinOptions, type PlayerInfo, type RosterMsg, type SnapshotMsg, type WelcomeMsg,
} from '@mach/shared';
import { createAircraftObject } from '../aircraft/createAircraft';
import { controls } from '../core/Input';
import type { AircraftEntity, GameContext, System } from '../core/types';
import { ClockSync } from './ClockSync';
import { LagSim, type LagSettings } from './LagSim';
import { NetDebugOverlay } from './NetDebugOverlay';
import { Reconciler, cloneFlight } from './Reconciler';
import { InterpolationDelay, RemoteBuffer } from './RemoteBuffer';

/** 'waking': the free host put the server to sleep and it is starting up (about a minute). */
export type ConnectionState = 'offline' | 'connecting' | 'waking' | 'connected' | 'reconnecting';

/** How long to wait for a sleeping server before giving up (ms). */
const WAKE_TIMEOUT = 120_000;

/** Resolves true once the server answers its health check. */
async function reachable(timeoutMs: number): Promise<boolean> {
  try {
    // no-cors: only whether it answers matters, and the client may be served from another origin.
    await fetch(`${serverUrl()}/healthz`, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
    return true;
  } catch {
    return false;
  }
}

export interface NetStats {
  /** Local-aircraft corrections applied since connecting, and the size of the last one in metres. */
  corrections: number;
  lastError: number;
  /** How far in the past remote aircraft are drawn, in ms. */
  interpolationDelay: number;
  /** Inputs sent but not yet acknowledged by the server. */
  pendingInputs: number;
  bytesIn: number;
  bytesOut: number;
  snapshotsPerSecond: number;
}

const DT = 1 / TICK_RATE;
const TICK_MS = 1000 / TICK_RATE;
const quatScratch = new Quaternion();
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function serverUrl(): string {
  const configured = import.meta.env.VITE_SERVER_URL;
  if (configured) return configured;
  return import.meta.env.DEV ? `${location.protocol}//${location.hostname}:2567` : location.origin;
}

const bytesOf = (m: unknown): Uint8Array | null =>
  m instanceof Uint8Array ? m : m instanceof ArrayBuffer ? new Uint8Array(m) : Array.isArray(m) ? new Uint8Array(m) : null;

/**
 * Multiplayer client. As a System it predicts the local aircraft against the server
 * (see Reconciler), draws remote aircraft from interpolated snapshots (see RemoteBuffer)
 * and relays gameplay events. As an API (see the public members) it is what menus use
 * to create and join rooms and to show connection state, ping and the pilot list.
 * The game stays fully playable offline if the server is unreachable.
 */
export class NetClient implements System {
  /** The NetClient registered with the running game, for UI code: `NetClient.current`. */
  static current: NetClient | null = null;

  // ---- Public API ------------------------------------------------------------------
  state: ConnectionState = 'offline';
  /** Why the last connection attempt failed, in words fit for a menu ('' if it did not). */
  error = '';
  /** Invite code of the current room ('' when offline). */
  roomCode = '';
  /** Server id of the local pilot ('' when offline). In ctx.entities the local pilot is ctx.player. */
  selfId = '';
  /** Everyone in the room, humans and AI, ordered by slot. */
  players: PlayerInfo[] = [];
  /** Server-owned missiles in flight, from the latest missile snapshot. */
  missiles: MissileSnapshot[] = [];
  readonly lag = new LagSim();
  readonly stats: NetStats = { corrections: 0, lastError: 0, interpolationDelay: 0, pendingInputs: 0, bytesIn: 0, bytesOut: 0, snapshotsPerSecond: 0 };

  /** Smoothed round-trip time to the server in ms. */
  get ping(): number {
    return Math.round(this.clock.rtt);
  }

  /** Link that drops a friend straight into this room. */
  get inviteLink(): string {
    if (!this.roomCode) return '';
    const url = new URL(location.href);
    url.search = '';
    url.searchParams.set('room', this.roomCode);
    if (this.options.bots !== undefined) url.searchParams.set('bots', String(this.players.filter((p) => p.ai).length));
    return url.toString();
  }

  /** Starts waking a sleeping server without joining anything. Call when the menu opens. */
  static prewarm(): void {
    void reachable(WAKE_TIMEOUT);
  }

  /** Subscribes to changes of state, roomCode or players. Returns an unsubscribe function. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Leaves the current room and creates a private one. Resolves with its invite code. */
  async createRoom(options: { bots?: number } = {}): Promise<string> {
    let code = '';
    for (let i = 0; i < 5; i++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    await this.connect({ ...this.options, code, bots: options.bots }, 'create');
    return this.roomCode;
  }

  /** Leaves the current room and joins the one with this invite code. Rejects if it does not exist or is full. */
  async joinRoom(code: string): Promise<void> {
    await this.connect({ ...this.options, code: code.trim().toUpperCase() }, 'join');
  }

  /** Joins the room with this invite code, opening it if nobody is there yet ('open' is the public sky). */
  async enterRoom(code: string): Promise<void> {
    await this.connect({ ...this.options, code: code.trim().toUpperCase() === 'OPEN' ? 'open' : code.trim().toUpperCase() }, 'joinOrCreate');
  }

  /**
   * Take-off: puts the local aircraft at its launch point, fast and level on afterburner.
   * Call it as the aircraft leaves the hangar, then join a room; the server launches the pilot
   * the same way from the slot it assigns.
   */
  launch(): void {
    this.place(this.selfSlot >= 0 ? this.selfSlot : 0);
  }

  private place(slot: number) {
    const p = this.ctx?.player;
    if (!p) return;
    p.flight = spawnState(slot, p.aircraft, true);
    deriveTelemetry(p.flight, AIRCRAFT[p.aircraft], DT);
    // Mouse-aim must not steer the aircraft back to where it was pointing before.
    controls.aim.fromArray(p.flight.quat);
    this.reconciler.reset();
  }

  /** Leaves the room; the game carries on offline. */
  async leave(): Promise<void> {
    const room = this.room;
    this.attempt++; // abandons a connection still being made
    this.detach();
    await room?.leave(true).catch(() => undefined);
  }

  /** Sets how many AI aircraft fly in the room (0..3). */
  setBots(count: number): void {
    this.sendJson(C2S.bots, { count } satisfies BotsMsg);
  }

  /** Switches the bad-connection simulator: added latency (ms round trip), jitter (ms) and loss (%). All zero turns it off. */
  simulate(settings: Partial<LagSettings>): void {
    Object.assign(this.lag.settings, settings);
  }

  /** Maps a server pilot id to the id used in ctx.entities. */
  entityId(serverId: string): string {
    return serverId === this.selfId && this.ctx?.player ? this.ctx.player.id : serverId;
  }

  // ---- Internals -------------------------------------------------------------------
  private ctx: GameContext | null = null;
  private room: Room | null = null;
  private selfSlot = -1;
  private listeners = new Set<() => void>();
  private clock = new ClockSync();
  private reconciler = new Reconciler();
  private delay = new InterpolationDelay(TICK_RATE / SNAPSHOT_RATE);
  private remotes = new Map<number, { entity: AircraftEntity; buffer: RemoteBuffer }>();
  private pendingSnapshot: SnapshotMsg | null = null;
  private renderTick = 0;
  private pingTimer = 0;
  private rate = { at: 0, in: 0, out: 0, snaps: 0 };
  private overlay: NetDebugOverlay | null = null;

  constructor(private options: JoinOptions) {
    NetClient.current = this;
  }

  async init(ctx: GameContext) {
    this.ctx = ctx;
    const params = new URLSearchParams(location.search);
    const num = (k: string) => Number(params.get(k)) || 0;
    this.simulate({ latency: num('lag'), jitter: num('jitter'), loss: num('loss') });
    if (params.has('netdebug')) this.overlay = new NetDebugOverlay(this);
    window.addEventListener('keydown', (e) => {
      if (e.code === 'F3') {
        e.preventDefault();
        this.overlay = this.overlay ? (this.overlay.dispose(), null) : new NetDebugOverlay(this);
      }
    });
    // Closing the tab is a deliberate exit: free the slot at once instead of holding it for a reconnect.
    window.addEventListener('pagehide', () => void this.room?.leave(true));
    (window as unknown as { machNet: NetClient }).machNet = this;
    // Without a code the menus decide when to join (enterRoom, createRoom, joinRoom).
    this.options = { ...this.options, bots: this.options.bots ?? (params.has('bots') ? num('bots') : undefined) };
    // Applies to the next room joined; the menus only change pilot while offline.
    ctx.events.on('pilot', (pilot) => { this.options = { ...this.options, ...pilot }; });
    if (this.options.code === undefined) return;
    // Not awaited: the game starts at once and the pilot flies solo until the server answers.
    this.connect(this.options, 'joinOrCreate')
      .catch((err) => console.warn('[net] offline:', err));
  }

  private setState(state: ConnectionState) {
    this.state = state;
    this.changed();
  }

  private changed() {
    this.listeners.forEach((fn) => fn());
  }

  private async connect(options: JoinOptions, how: 'create' | 'join' | 'joinOrCreate') {
    await this.leave();
    this.options = options;
    this.error = '';
    this.setState('connecting');
    const attempt = ++this.attempt;
    let room: Room;
    try {
      // A server that does not answer quickly is asleep, not gone: say so and wait for it.
      if (!(await reachable(2500))) {
        if (attempt !== this.attempt) throw new Error('superseded');
        this.setState('waking');
        const deadline = performance.now() + WAKE_TIMEOUT;
        let awake = false;
        while (!awake && performance.now() < deadline && attempt === this.attempt) {
          awake = await reachable(10_000);
          if (!awake) await new Promise((r) => setTimeout(r, 1500));
        }
        if (attempt !== this.attempt) throw new Error('superseded');
        if (!awake) throw new Error('unreachable');
        this.setState('connecting');
      }
      room = await new Client(serverUrl())[how](ROOM_NAME, options);
    } catch (err) {
      const code = (err as { code?: number }).code;
      this.error = code === ERR_ROOM_FULL ? 'Room is full' : how === 'join' && code !== undefined ? 'Room not found' : 'Server unreachable';
      if (attempt === this.attempt) this.setState('offline');
      throw new Error(this.error, { cause: err });
    }
    if (attempt !== this.attempt) {
      void room.leave(true);
      throw new Error('superseded');
    }
    this.room = room;
    this.clock.reset();
    this.reconciler.reset();
    const live = (fn: () => void) => () => {
      if (this.room === room) fn();
    };
    const down = <T,>(type: string, handle: (m: T) => void) =>
      room.onMessage(type, (m: T) => this.lag.schedule('down', live(() => handle(m))));

    down<WelcomeMsg>(S2C.welcome, (m) => {
      // A fresh join (not a reconnect into the same aircraft): be where the server put us at once.
      if (m.id !== this.selfId) this.place(m.slot);
      this.selfId = m.id;
      this.selfSlot = m.slot;
      this.roomCode = m.code;
      this.reconciler.reset();
      this.setState('connected');
    });
    down<RosterMsg>(S2C.roster, (m) => {
      this.players = m.players;
      this.syncRoster();
      this.changed();
    });
    down<GameEvent>(S2C.event, (e) => this.onEvent(e));
    down<unknown>(S2C.snapshot, (raw) => {
      const bytes = bytesOf(raw);
      const snap = bytes && decodeSnapshot(bytes);
      if (!bytes || !snap) return;
      this.rate.in += bytes.byteLength;
      this.rate.snaps++;
      this.onSnapshot(snap);
    });
    down<unknown>(S2C.fire, (raw) => {
      const bytes = bytesOf(raw);
      const shots = bytes && decodeFire(bytes);
      if (!bytes || !shots) return;
      this.rate.in += bytes.byteLength;
      for (const s of shots) {
        const id = this.idOfSlot(s.slot);
        if (id) this.onEvent({ type: 'fire', id, shot: s.shot, tick: s.tick, origin: s.origin, vel: s.vel, seed: s.seed });
      }
    });
    down<unknown>(S2C.missiles, (raw) => {
      const bytes = bytesOf(raw);
      const msg = bytes && decodeMissiles(bytes);
      if (!bytes || !msg) return;
      this.rate.in += bytes.byteLength;
      const id = (slot: number) => this.entityId(this.idOfSlot(slot));
      this.missiles = msg.missiles.map((m) => ({ mid: m.mid, owner: id(m.owner), target: id(m.target) || undefined, pos: m.pos, vel: m.vel }));
    });
    down<unknown>(S2C.pong, (raw) => {
      const bytes = bytesOf(raw);
      const pong = bytes && decodePong(bytes);
      if (!pong) return;
      this.clock.addSample(pong.clientTime, pong.serverTime, performance.now());
      // Straight back, so the server can time the round trip itself (it bounds lag compensation).
      this.sendBytes(C2S.echo, encodeEcho(pong.serverTime));
    });

    room.onDrop(() => {
      if (this.room === room) this.setState('reconnecting');
    });
    room.onReconnect(() => {
      if (this.room !== room) return;
      this.clock.reset();
      this.pingTimer = 0;
      // The server re-sends welcome, which flips the state back to connected.
    });
    room.onLeave(() => {
      if (this.room === room) this.detach();
    });
    room.onError((code, message) => console.warn('[net] error', code, message));
    this.pingTimer = 0;
  }

  private idOfSlot(slot: number): string {
    return this.players.find((p) => p.slot === slot)?.id ?? '';
  }

  /** Forgets the room and removes every remote aircraft. */
  private detach() {
    const ctx = this.ctx;
    this.room = null;
    this.selfId = '';
    this.selfSlot = -1;
    this.roomCode = '';
    this.players = [];
    this.missiles = [];
    this.pendingSnapshot = null;
    if (ctx) for (const slot of [...this.remotes.keys()]) this.removeRemote(ctx, slot);
    if (this.state !== 'offline') this.setState('offline');
  }

  private sendBytes(type: string, bytes: Uint8Array) {
    const room = this.room;
    if (!room || this.state !== 'connected') return;
    this.rate.out += bytes.byteLength;
    this.lag.schedule('up', () => {
      if (this.room === room && this.state === 'connected') room.sendBytes(type, bytes);
    });
  }

  private sendJson(type: string, message: unknown) {
    const room = this.room;
    if (!room || this.state !== 'connected') return;
    this.lag.schedule('up', () => {
      if (this.room === room) room.send(type, message);
    });
  }

  private onEvent(e: GameEvent) {
    const ctx = this.ctx;
    if (!ctx) return;
    // LocalFlight already raised the local pilot's own terrain crash (the server may credit it to an attacker).
    const f = ctx.player?.flight;
    const wrecked = !!f && f.pos[1] < heightAt(f.pos[0], f.pos[2]) + 3;
    if (e.id === this.selfId && e.type === 'destroyed' && (!e.by || wrecked)) return;
    const mapped = { ...e, id: this.entityId(e.id) } as GameEvent;
    if ('by' in mapped && mapped.by) mapped.by = this.entityId(mapped.by);
    if ('target' in mapped && mapped.target) mapped.target = this.entityId(mapped.target);
    if ('hit' in mapped && mapped.hit) mapped.hit = this.entityId(mapped.hit);
    ctx.events.emit('game', mapped);
  }

  private onSnapshot(snap: SnapshotMsg) {
    // Snapshots can arrive in a burst after a stall; only the newest matters for the
    // local aircraft, but every one feeds the remote interpolation buffers.
    if (!this.pendingSnapshot || snap.tick > this.pendingSnapshot.tick) this.pendingSnapshot = snap;
    if (this.clock.synced) this.delay.onSnapshot(snap.tick, this.clock.serverTime(performance.now()) / TICK_MS);
    for (const e of snap.entities) {
      if (e.slot === this.selfSlot) continue;
      const remote = this.remotes.get(e.slot);
      if (!remote) continue;
      remote.buffer.push(snap.tick, e);
      const s = remote.entity.snapshot!;
      Object.assign(s, { alive: e.alive, pos: e.pos, quat: e.quat, vel: e.vel, angVel: e.angVel, thrust: e.thrust, boost: e.boost, hp: e.hp, tick: snap.tick });
      remote.entity.hp = e.hp;
    }
  }

  /** Creates and removes remote aircraft so ctx.entities mirrors the roster. */
  private syncRoster() {
    const ctx = this.ctx;
    if (!ctx) return;
    const slots = new Set<number>();
    for (const p of this.players) {
      if (p.slot === this.selfSlot) continue;
      slots.add(p.slot);
      const existing = this.remotes.get(p.slot);
      if (existing && existing.entity.id === p.id) {
        existing.entity.name = p.name;
        continue;
      }
      if (existing) this.removeRemote(ctx, p.slot);
      const object = createAircraftObject(p.aircraft);
      object.visible = false; // until its first snapshot places it
      ctx.scene.add(object);
      const flight = createFlightState([0, 0, 0]);
      const entity: AircraftEntity = {
        id: p.id, name: p.name, aircraft: p.aircraft, local: false, ai: p.ai, flight, hp: AIRCRAFT[p.aircraft].hp, object,
        snapshot: { id: p.id, name: p.name, aircraft: p.aircraft, ai: p.ai, alive: true, pos: flight.pos, quat: flight.quat, vel: flight.vel, angVel: flight.angVel, thrust: 0, boost: 0, hp: AIRCRAFT[p.aircraft].hp, tick: 0 },
      };
      this.remotes.set(p.slot, { entity, buffer: new RemoteBuffer() });
      ctx.entities.set(entity.id, entity);
      ctx.events.emit('entityAdded', entity);
    }
    for (const slot of [...this.remotes.keys()]) if (!slots.has(slot)) this.removeRemote(ctx, slot);
  }

  private removeRemote(ctx: GameContext, slot: number) {
    const remote = this.remotes.get(slot);
    if (!remote) return;
    this.remotes.delete(slot);
    ctx.scene.remove(remote.entity.object);
    ctx.entities.delete(remote.entity.id);
    ctx.events.emit('entityRemoved', remote.entity);
  }

  /** Runs after LocalFlight has advanced the local aircraft by one tick with ctx.input. */
  fixedUpdate(ctx: GameContext) {
    const p = ctx.player;
    if (!p || this.state !== 'connected') return;
    const seq = this.reconciler.record(ctx.input, p.flight);
    this.sendBytes(C2S.input, encodeInput({ seq, viewTick: Math.round(this.renderTick), input: ctx.input }));

    const snap = this.pendingSnapshot;
    if (!snap?.self) return;
    this.pendingSnapshot = null;
    if (!snap.selfAlive) {
      // Destroyed: there is nothing to predict until the server respawns the aircraft.
      p.flight = cloneFlight(snap.self);
      this.reconciler.reset();
      return;
    }
    const spec = AIRCRAFT[p.aircraft];
    const fixed = this.reconciler.reconcile(snap.ack, snap.self, p.flight, (s, input) => stepFlight(s, input, spec, DT));
    if (fixed) p.flight = fixed;
  }

  update(ctx: GameContext, dt: number) {
    const now = performance.now();
    this.lag.flush();
    // Round the axes to what the wire carries, so prediction and server see identical inputs.
    Object.assign(ctx.input, quantizeInput(ctx.input));
    this.clock.advance(dt * 1000);
    this.reconciler.decay(dt);

    if (this.state === 'connected' && now >= this.pingTimer) {
      // A quick burst to lock the clock, then a steady trickle.
      this.pingTimer = now + (this.clock.rtt && this.clock.synced && this.pings++ > 6 ? 1000 : 150);
      this.sendBytes(C2S.ping, encodePing(now));
    }

    const p = ctx.player;
    if (p && this.state === 'connected') {
      const o = this.reconciler;
      p.object.position.x += o.offsetPos[0];
      p.object.position.y += o.offsetPos[1];
      p.object.position.z += o.offsetPos[2];
      quatScratch.fromArray(o.offsetQuat);
      p.object.quaternion.premultiply(quatScratch);
    }

    const delay = this.delay.update(dt);
    this.renderTick = this.clock.serverTime(now) / TICK_MS - delay;
    for (const { entity, buffer } of this.remotes.values()) {
      const s = this.clock.synced ? buffer.sample(this.renderTick) : null;
      if (!s) continue;
      const f = entity.flight;
      f.pos = s.pos;
      f.quat = s.quat;
      f.vel = s.vel;
      f.angVel = s.angVel;
      f.thrust = s.thrust;
      f.boost = s.boost;
      deriveTelemetry(f, AIRCRAFT[entity.aircraft], dt);
      entity.object.visible = entity.snapshot?.alive ?? true;
      entity.object.position.fromArray(s.pos);
      entity.object.quaternion.fromArray(s.quat);
    }

    if (now - this.rate.at >= 1000) {
      const k = 1000 / (now - this.rate.at);
      this.stats.bytesIn = Math.round(this.rate.in * k);
      this.stats.bytesOut = Math.round(this.rate.out * k);
      this.stats.snapshotsPerSecond = Math.round(this.rate.snaps * k);
      this.rate = { at: now, in: 0, out: 0, snaps: 0 };
    }
    this.stats.corrections = this.reconciler.corrections;
    this.stats.lastError = this.reconciler.lastError;
    this.stats.interpolationDelay = Math.round(delay * TICK_MS);
    this.stats.pendingInputs = this.reconciler.pendingCount;
    this.overlay?.update();
  }

  private pings = 0;
  /** Counts connection attempts so a newer one cancels an older one still waiting. */
  private attempt = 0;
}
