import { Room, ServerError, type Client } from 'colyseus';
import {
  encodeFire, encodeMissiles,
  AIRCRAFT, C2S, ERR_ROOM_FULL, RECONNECT_WINDOW, S2C, SNAPSHOT_RATE, TICK_RATE, decodeEcho, decodeInput, encodePong,
  type AircraftId, type BotsMsg, type JoinOptions, type RosterMsg, type WelcomeMsg,
} from '@mach/shared';
import { CombatSystem } from './CombatSystem';
import { World } from './World';

const TICK_MS = 1000 / TICK_RATE;
const SNAPSHOT_EVERY = Math.round(TICK_RATE / SNAPSHOT_RATE);
/** Never run more than this many catch-up ticks in one timer callback. */
const MAX_CATCH_UP = 6;

const bytesOf = (m: unknown): Uint8Array | null => (m instanceof Uint8Array ? m : null);

/**
 * One authoritative room. The simulation lives in World; this class is the network
 * edge: joins, drops, reconnects, input intake, snapshot and event fan-out, clock pongs.
 */
export class MachRoom extends Room {
  /** Live rooms, for the /stats endpoint. */
  static readonly live = new Set<MachRoom>();
  /** Tick cost over the current and the last full 10 s window. */
  private load = { ticks: 0, ms: 0, max: 0, skipped: 0, since: performance.now() };
  private lastLoad = { tickMs: 0, maxTickMs: 0, ticksPerSecond: 0, skippedTicks: 0 };

  /** Aircraft state travels in hand-packed snapshots, not Colyseus schema patches. */
  override patchRate = null;
  readonly world = new World();
  private code = '';
  private combat = new CombatSystem();
  /** Pongs awaiting their echo, by session: the server's own round-trip measurement. */
  private probes = new Map<string, { time: number; at: number }[]>();
  private acc = 0;
  private lastUpdate = 0;
  /** performance.now() at which the current world tick began. */
  private tickStart = performance.now();

  override onCreate(options: Partial<JoinOptions>) {
    this.code = String(options.code ?? this.roomId).slice(0, 16);
    this.world.systems.push(this.combat);
    this.world.setBots(Number(options.bots) || 0);

    this.onMessageBytes(C2S.input, (client, raw) => {
      const bytes = bytesOf(raw);
      const msg = bytes && decodeInput(bytes, this.world.tick);
      if (msg) this.world.pushInput(client.sessionId, msg);
    });
    this.onMessageBytes(C2S.ping, (client, raw) => {
      const bytes = bytesOf(raw);
      const sent = this.serverTime();
      const pong = bytes && encodePong(bytes, sent);
      if (!pong) return;
      client.sendBytes(S2C.pong, pong);
      const open = this.probes.get(client.sessionId) ?? [];
      open.push({ time: sent, at: performance.now() });
      if (open.length > 8) open.shift();
      this.probes.set(client.sessionId, open);
    });
    this.onMessageBytes(C2S.echo, (client, raw) => {
      // Each pong counts once, timed by the server's clock: a client cannot report a shorter trip than it had.
      const bytes = bytesOf(raw);
      const open = this.probes.get(client.sessionId);
      const time = bytes && decodeEcho(bytes);
      const i = open && time !== null ? open.findIndex((p) => p.time === time) : -1;
      if (!open || i < 0) return;
      const [probe] = open.splice(i, 1);
      this.world.setLatency(client.sessionId, performance.now() - probe.at);
    });
    this.onMessage(C2S.bots, (client, m: BotsMsg) => {
      const host = [...this.world.pilots.values()].find((p) => !p.ai);
      if (host?.id === client.sessionId) this.world.setBots(Number(m?.count) || 0);
    });

    MachRoom.live.add(this);
    this.lastUpdate = performance.now();
    this.setSimulationInterval(() => this.update(), TICK_MS);
  }

  override onDispose() {
    MachRoom.live.delete(this);
  }

  /** Simulation cost over the last full 10 s: mean and worst ms per tick (budget 16.7), ticks run per second, ticks dropped. */
  stats() {
    const pilots = [...this.world.pilots.values()];
    const r = (v: number) => Math.round(v * 1000) / 1000;
    return {
      humans: pilots.filter((p) => !p.ai).length, bots: pilots.filter((p) => p.ai).length,
      tickMs: r(this.lastLoad.tickMs), maxTickMs: r(this.lastLoad.maxTickMs), ticksPerSecond: r(this.lastLoad.ticksPerSecond), skippedTicks: this.lastLoad.skippedTicks,
    };
  }

  /** Milliseconds on the simulation clock: tick N begins at N × 1000 / TICK_RATE. */
  private serverTime(): number {
    return this.world.tick * TICK_MS + Math.min(TICK_MS, performance.now() - this.tickStart);
  }

  override onJoin(client: Client, options: Partial<JoinOptions>) {
    const aircraft: AircraftId = options?.aircraft && options.aircraft in AIRCRAFT ? options.aircraft : 'phantom';
    const name = String(options?.name ?? 'PILOT').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 16) || 'PILOT';
    // The room is deliberately not capped with maxClients: a full room must refuse the
    // join outright, not send the pilot off to a second room with the same invite code.
    if (!this.world.addPilot(client.sessionId, name, aircraft)) throw new ServerError(ERR_ROOM_FULL, 'room full');
    this.welcome(client);
  }

  private welcome(client: Client) {
    const pilot = this.world.pilots.get(client.sessionId);
    if (!pilot) return;
    client.send(S2C.welcome, {
      id: pilot.id, slot: pilot.slot, code: this.code, tickRate: TICK_RATE, snapshotRate: SNAPSHOT_RATE, tick: this.world.tick,
    } satisfies WelcomeMsg);
    client.send(S2C.roster, { players: this.world.roster() } satisfies RosterMsg);
  }

  /** Connection lost without consent: keep the aircraft flying while the pilot reconnects. */
  override onDrop(client: Client) {
    if (!this.world.pilots.has(client.sessionId)) return; // refused in onJoin
    this.world.setConnected(client.sessionId, false);
    this.allowReconnection(client, RECONNECT_WINDOW);
  }

  override onReconnect(client: Client) {
    this.world.setConnected(client.sessionId, true);
    this.welcome(client);
  }

  override onLeave(client: Client) {
    this.world.removePilot(client.sessionId);
    this.probes.delete(client.sessionId);
  }

  private update() {
    // Measured here: the delta Colyseus passes in was observed to read 0 on most frames.
    const now = performance.now();
    this.acc += now - this.lastUpdate;
    this.lastUpdate = now;
    let steps = Math.floor(this.acc / TICK_MS);
    this.acc -= steps * TICK_MS;
    if (steps > MAX_CATCH_UP) {
      this.load.skipped += steps - MAX_CATCH_UP;
      steps = MAX_CATCH_UP;
    }
    for (let i = 0; i < steps; i++) {
      const t0 = performance.now();
      this.world.step();
      this.tickStart = performance.now();
      if (this.world.tick % SNAPSHOT_EVERY === 0) this.sendSnapshots();
      const ms = performance.now() - t0;
      this.load.ticks++;
      this.load.ms += ms;
      if (ms > this.load.max) this.load.max = ms;
    }
    this.flush();
    if (now - this.load.since >= 10_000) {
      const l = this.load;
      this.lastLoad = { tickMs: l.ticks ? l.ms / l.ticks : 0, maxTickMs: l.max, ticksPerSecond: (l.ticks * 1000) / (now - l.since), skippedTicks: l.skipped };
      this.load = { ticks: 0, ms: 0, max: 0, skipped: 0, since: now };
    }
  }

  private sendSnapshots() {
    const body = this.world.snapshotBody();
    for (const client of this.clients) client.sendBytes(S2C.snapshot, this.world.snapshotFor(client.sessionId, body));
    const missiles = this.combat.missileRecords();
    if (missiles) this.broadcastBytes(S2C.missiles, encodeMissiles(this.world.tick, missiles), {});
  }

  private flush() {
    if (this.world.rosterDirty) {
      this.world.rosterDirty = false;
      this.broadcast(S2C.roster, { players: this.world.roster() } satisfies RosterMsg);
    }
    const shots = this.combat.drainShots();
    for (let i = 0; i < shots.length; i += 255) this.broadcastBytes(S2C.fire, encodeFire(shots.slice(i, i + 255)), {});
    for (const e of this.world.drainEvents()) this.broadcast(S2C.event, e);
  }
}
