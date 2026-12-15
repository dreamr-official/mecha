/**
 * Estimates the server's simulation clock from ping/pong round trips.
 * The sample with the lowest round-trip time in a sliding window is trusted most (it
 * had the least queueing), and the estimate slews toward it so time never jumps.
 */
export class ClockSync {
  /** Smoothed round-trip time in ms. */
  rtt = 0;
  /** Mean deviation of the round-trip time in ms. */
  jitter = 0;
  synced = false;
  private offset = 0;
  private target = 0;
  private samples: { rtt: number; offset: number }[] = [];

  /** `sent`/`received` are local clock readings (ms); `serverTime` is the server clock in the pong. */
  addSample(sent: number, serverTime: number, received: number): void {
    const rtt = Math.max(0, received - sent);
    this.jitter = this.synced ? this.jitter + (Math.abs(rtt - this.rtt) - this.jitter) * 0.2 : 0;
    this.rtt = this.synced ? this.rtt + (rtt - this.rtt) * 0.2 : rtt;
    this.samples.push({ rtt, offset: serverTime + rtt / 2 - received });
    if (this.samples.length > 12) this.samples.shift();
    this.target = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).offset;
    if (!this.synced || Math.abs(this.target - this.offset) > 250) this.offset = this.target;
    this.synced = true;
  }

  /** Call once per frame with the frame time in ms: slews at up to 5% of real time. */
  advance(dtMs: number): void {
    const max = dtMs * 0.05;
    this.offset += Math.max(-max, Math.min(max, this.target - this.offset));
  }

  /** Server simulation time (ms) for a local clock reading. */
  serverTime(localNow: number): number {
    return localNow + this.offset;
  }

  reset(): void {
    this.samples.length = 0;
    this.synced = false;
  }
}
