import { Room, ServerError, type Client } from 'colyseus';
import { Clash, clamp, ERR_ROOM_FULL, MAX_PLAYERS, RECONNECT_WINDOW, TICK_RATE, type Stick } from '@mach/shared';

const axis = (v: number) => Number.isFinite(v) ? clamp(v, -1, 1) : 0;

export class ClashRoom extends Room {
  override maxClients = MAX_PLAYERS;
  override patchRate = null;
  private match = new Clash();
  private seats = new Map<string, number>();
  private sticks = new Map<number, Stick>();
  private interval = 0;
  private ticks = 0;
  private intermission = 0;

  override onCreate() {
    this.onMessage('stick', (client, data: Stick) => {
      const slot = this.seats.get(client.sessionId);
      if (slot === undefined || !data) return;
      this.sticks.set(slot, {
        roll: axis(data.roll), pitch: axis(data.pitch), boost: data.boost === true, brake: data.brake === true,
        fire: data.fire === true, missile: data.missile === true, flare: data.flare === true,
      });
    });
    let last = performance.now();
    this.setSimulationInterval(() => {
      const now = performance.now();
      this.interval += Math.min(100, now - last);
      last = now;
      while (this.interval >= 1000 / TICK_RATE) {
        this.interval -= 1000 / TICK_RATE;
        if (!this.seats.size) continue;
        if (this.match.finished) {
          // The final frame already went out. Seat changes now belong to the next heat.
          if (++this.intermission < 6 * TICK_RATE) continue;
          this.intermission = 0;
          this.match.restart();
        } else this.match.step(this.sticks, 1 / TICK_RATE);
        if (++this.ticks % 3 === 0 || this.match.finished) this.broadcast('frame', this.match.frame());
      }
    }, 1000 / TICK_RATE);
  }

  override onJoin(client: Client, options: { name?: string }) {
    const f = this.match.pack.find(p => !p.human);
    if (!f || f.slot >= MAX_PLAYERS) throw new ServerError(ERR_ROOM_FULL, 'Room full');
    const name = String(options?.name ?? '').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 14) || 'PILOT';
    this.seats.set(client.sessionId, f.slot);
    this.match.seat(f.slot, name === 'PILOT' ? `PILOT ${f.slot + 1}` : name);
    client.send('seat', f.slot);
  }

  override onDrop(client: Client) {
    const slot = this.seats.get(client.sessionId);
    if (slot === undefined) return;
    this.sticks.delete(slot);
    this.allowReconnection(client, RECONNECT_WINDOW);
  }
  override onReconnect(client: Client) {
    client.send('seat', this.seats.get(client.sessionId));
  }
  override onLeave(client: Client) {
    const slot = this.seats.get(client.sessionId);
    if (slot === undefined) return;
    this.sticks.delete(slot);
    this.seats.delete(client.sessionId);
    this.match.seat(slot);
  }
}
