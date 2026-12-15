import { Room, ServerError, type Client } from 'colyseus';
import { AIRCRAFT, ARENA_ROOM, Clash, clamp, ERR_ROOM_FULL, MAX_PLAYERS, RECONNECT_WINDOW, TICK_RATE, type AircraftId, type Stick } from '@mach/shared';

const axis = (v: number) => Number.isFinite(v) ? clamp(v, -1, 1) : 0;

export class ClashRoom extends Room {
  static live = new Set<ClashRoom>();
  override maxClients = MAX_PLAYERS;
  override patchRate = null;
  private match = new Clash();
  private seats = new Map<string, number>();
  private sticks = new Map<number, Stick>();
  private interval = 0;
  private ticks = 0;
  private intermission = 0;
  private waiting = false;
  private countdown = 0;
  private connected = new Set<number>();
  private results = new Map<string, ReturnType<Clash['frame']>>();
  private load = { since: performance.now(), ticks: 0, ms: 0, max: 0, skipped: 0 };
  private lastLoad = { tickMs: 0, maxTickMs: 0, ticksPerSecond: 0, skippedTicks: 0 };

  override onDispose() { ClashRoom.live.delete(this); }

  stats() {
    return { mode: this.match.arena ? ARENA_ROOM : 'clash', humans: this.connected.size, bots: this.match.pack.length - this.seats.size,
      waiting: this.waiting, ...this.lastLoad };
  }

  override onCreate(options?: { friends?: boolean }) {
    ClashRoom.live.add(this);
    this.match = new Clash(this.roomName===ARENA_ROOM);
    this.match.beginBriefing();
    this.waiting = options?.friends === true;
    if (this.waiting) void this.setPrivate();
    this.onMessage('start', client => {
      if (this.waiting && !this.countdown && this.seats.get(client.sessionId) === this.host) {
        this.countdown = 3 * TICK_RATE;
      }
    });
    this.onMessage('skip', client => {
      if (!this.waiting && this.seats.get(client.sessionId)===this.host) this.match.skipBriefing();
    });
    this.onMessage('stick', (client, data: Stick & { inputTick?: number }) => {
      const slot = this.seats.get(client.sessionId);
      if (slot === undefined || !data || this.waiting || this.match.time < 0 || this.match.finished) return;
      this.match.pack[slot].inputTick = Number.isSafeInteger(data.inputTick) ? data.inputTick! : 0;
      const focus=data.focus ?? -1;
      this.sticks.set(slot, {
        focus: Number.isInteger(focus) && focus!==slot && this.match.pack[focus] ? focus : -1,
        roll: axis(data.roll), pitch: axis(data.pitch), cursor:data.cursor===true, dodge:axis(data.dodge ?? 0),
        boost: data.boost === true, brake: data.brake === true,
        fire: data.fire === true, missile: data.missile === true, flare: data.flare === true,
      });
    });
    let last = performance.now();
    this.setSimulationInterval(() => {
      const now = performance.now();
      this.interval += Math.min(100, now - last);
      const load = this.load;
      load.skipped += Math.floor(Math.max(0, now - last - 100) * TICK_RATE / 1000);
      if (now - load.since >= 10000) {
        this.lastLoad = {
          tickMs: +(load.ms / Math.max(1, load.ticks)).toFixed(3), maxTickMs: +load.max.toFixed(3),
          ticksPerSecond: +(load.ticks * 1000 / (now - load.since)).toFixed(1), skippedTicks: load.skipped,
        };
        Object.assign(load, { since: now, ticks: 0, ms: 0, max: 0, skipped: 0 });
      }
      last = now;
      while (this.interval >= 1000 / TICK_RATE) {
        this.interval -= 1000 / TICK_RATE;
        if (!this.seats.size) continue;
        const start = performance.now();
        this.tick();
        const cost = performance.now() - start;
        load.ms += cost;
        load.max = Math.max(load.max, cost);
        load.ticks++;
      }
    }, 1000 / TICK_RATE);
  }

  private tick() {
    if (this.waiting) {
      if (this.countdown && --this.countdown === 0) this.waiting = false;
      else {
        if (++this.ticks % 12 === 0) this.broadcast('frame', this.lobby());
        return;
      }
    }
    if (this.match.finished) {
      // The final frame already went out. Seat changes now belong to the next heat.
      if (++this.intermission < 6 * TICK_RATE) return;
      this.intermission = 0;
      this.results.clear();
      this.sticks.clear();
      this.match.restart();
    } else this.match.step(this.sticks, 1 / TICK_RATE);
    if (this.match.finished) {
      const result = this.match.frame();
      this.broadcast('frame', result);
      const replay = { ...result, events: [] };
      for (const id of this.seats.keys()) this.results.set(id, replay);
    } else if (++this.ticks % 3 === 0) {
      const frame = this.match.frame();
      if (frame.time<0) frame.director=this.host;
      this.broadcast('frame',frame);
    }
  }

  private get host() { return this.connected.values().next().value ?? -1; }

  private lobby() {
    return { ...this.match.frame(), lobby: { host: this.host, countdown: Math.ceil(this.countdown / TICK_RATE) } };
  }

  private welcome(client: Client, slot: number) {
    this.connected.add(slot);
    client.send('seat', slot);
    if (this.waiting) client.send('frame', this.lobby());
  }

  override onJoin(client: Client, options: { name?: string; aircraft?: AircraftId }) {
    const f = this.match.pack.find(p => !p.human);
    if (!f || f.slot >= MAX_PLAYERS) throw new ServerError(ERR_ROOM_FULL, 'Room full');
    const name = String(options?.name ?? '').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 14) || 'PILOT';
    this.seats.set(client.sessionId, f.slot);
    const aircraft = typeof options?.aircraft === 'string' && Object.hasOwn(AIRCRAFT, options.aircraft) ? options.aircraft : 'phantom';
    this.match.seat(f.slot, name === 'PILOT' ? `PILOT ${f.slot + 1}` : name, aircraft);
    this.welcome(client, f.slot);
  }

  override onDrop(client: Client) {
    const slot = this.seats.get(client.sessionId);
    if (slot === undefined) return;
    this.connected.delete(slot);
    this.sticks.delete(slot);
    this.allowReconnection(client, RECONNECT_WINDOW);
  }
  override onReconnect(client: Client) {
    this.welcome(client, this.seats.get(client.sessionId)!);
    const result = this.results.get(client.sessionId);
    if (result) client.send('frame', result);
  }
  override onLeave(client: Client) {
    const slot = this.seats.get(client.sessionId);
    if (slot === undefined) return;
    this.connected.delete(slot);
    this.sticks.delete(slot);
    this.seats.delete(client.sessionId);
    this.results.delete(client.sessionId);
    this.match.seat(slot);
  }
}
