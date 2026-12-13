export interface LagSettings {
  /** Added round-trip latency in ms (half is applied in each direction). */
  latency: number;
  /** Random extra delay per message, 0..jitter ms each way. */
  jitter: number;
  /** Percentage of messages that are "lost". */
  loss: number;
}

/**
 * Simulates a bad connection for testing. Messages in each direction are delayed and
 * kept in order, as on a real WebSocket: TCP never drops data, so a lost packet shows
 * up as a stall (the retransmission timeout) that also holds back everything behind it.
 */
export class LagSim {
  settings: LagSettings = { latency: 0, jitter: 0, loss: 0 };
  private due = { up: 0, down: 0 };
  private armed = { up: false, down: false };
  private queues: Record<'up' | 'down', { at: number; deliver: () => void }[]> = { up: [], down: [] };
  /** Injectable for tests. */
  constructor(
    private now: () => number = () => performance.now(),
    private later: (fn: () => void, ms: number) => void = (fn, ms) => void setTimeout(fn, ms),
    private random: () => number = Math.random,
  ) {}

  get active(): boolean {
    const s = this.settings;
    return s.latency > 0 || s.jitter > 0 || s.loss > 0;
  }

  schedule(dir: 'up' | 'down', deliver: () => void): void {
    const now = this.now();
    const queue = this.queues[dir];
    if (!this.active && queue.length === 0) return deliver();
    const s = this.settings;
    let delay = s.latency / 2 + this.random() * s.jitter;
    if (this.random() * 100 < s.loss) delay += 200 + s.latency;
    const at = Math.max(this.due[dir], now + delay);
    this.due[dir] = at;
    queue.push({ at, deliver });
    this.arm(dir, at - now);
  }

  /** One timer per direction at most; it re-arms itself for the next message when it fires. */
  private arm(dir: 'up' | 'down', ms: number): void {
    if (this.armed[dir]) return;
    this.armed[dir] = true;
    this.later(() => {
      this.armed[dir] = false;
      this.pump(dir);
    }, ms);
  }

  /** Delivers everything that is due. Called every frame too, because a busy page starves timers. */
  flush(): void {
    this.pump('up', false);
    this.pump('down', false);
  }

  private pump(dir: 'up' | 'down', rearm = true): void {
    const queue = this.queues[dir];
    const now = this.now() + 0.5;
    while (queue.length && queue[0].at <= now) queue.shift()!.deliver();
    if (queue.length && rearm) this.arm(dir, Math.max(0, queue[0].at - now));
  }
}
