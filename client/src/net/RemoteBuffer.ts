import { TICK_RATE, quat, type Quat, type SnapshotEntity, type Vec3 } from '@mach/shared';

export interface RemoteSample {
  tick: number;
  pos: Vec3;
  quat: Quat;
  vel: Vec3;
  angVel: Vec3;
  thrust: number;
  boost: number;
}

/** How far past the newest snapshot an aircraft is dead-reckoned before it holds (ticks). */
const MAX_EXTRAPOLATION = TICK_RATE * 0.25;
const CAPACITY = 32;

function slerp(a: Quat, b: Quat, t: number): Quat {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const s = dot < 0 ? -1 : 1;
  dot *= s;
  if (dot > 0.9995) return quat.normalize([a[0] + (b[0] * s - a[0]) * t, a[1] + (b[1] * s - a[1]) * t, a[2] + (b[2] * s - a[2]) * t, a[3] + (b[3] * s - a[3]) * t]);
  const th = Math.acos(dot);
  const wa = Math.sin((1 - t) * th) / Math.sin(th);
  const wb = (Math.sin(t * th) / Math.sin(th)) * s;
  return [a[0] * wa + b[0] * wb, a[1] * wa + b[1] * wb, a[2] * wa + b[2] * wb, a[3] * wa + b[3] * wb];
}

/**
 * Snapshot history of one remote aircraft. Rendering samples it slightly in the past:
 * between two snapshots the path is a cubic Hermite curve through both positions and
 * velocities (so turns stay curved at 30 Hz); past the newest snapshot the aircraft is
 * dead-reckoned from its last velocity and turn rate for a short while.
 */
export class RemoteBuffer {
  private samples: RemoteSample[] = [];

  push(tick: number, e: SnapshotEntity): void {
    const last = this.samples[this.samples.length - 1];
    if (last && tick <= last.tick) return;
    this.samples.push({ tick, pos: e.pos, quat: e.quat, vel: e.vel, angVel: e.angVel, thrust: e.thrust, boost: e.boost });
    if (this.samples.length > CAPACITY) this.samples.shift();
  }

  get newestTick(): number {
    return this.samples.length ? this.samples[this.samples.length - 1].tick : -1;
  }

  /** State at a (fractional) server tick, or null when nothing has arrived yet. */
  sample(tick: number): RemoteSample | null {
    const s = this.samples;
    if (!s.length) return null;
    const newest = s[s.length - 1];
    if (tick >= newest.tick) {
      const dt = Math.min(tick - newest.tick, MAX_EXTRAPOLATION) / TICK_RATE;
      if (dt <= 0) return newest;
      return {
        ...newest, tick,
        pos: [newest.pos[0] + newest.vel[0] * dt, newest.pos[1] + newest.vel[1] * dt, newest.pos[2] + newest.vel[2] * dt],
        quat: quat.integrate(newest.quat, newest.angVel[0], newest.angVel[1], newest.angVel[2], dt),
      };
    }
    if (s.length === 1) return newest;
    let i = s.length - 2;
    while (i > 0 && s[i].tick > tick) i--;
    const a = s[i];
    const b = s[i + 1];
    if (tick <= a.tick) return a;
    const span = (b.tick - a.tick) / TICK_RATE;
    const t = (tick - a.tick) / (b.tick - a.tick);
    // A gap no flight could cover is a respawn: hold, then cut, rather than streak across the sky.
    const gap = Math.hypot(b.pos[0] - a.pos[0], b.pos[1] - a.pos[1], b.pos[2] - a.pos[2]);
    const reach = (Math.hypot(...a.vel) + Math.hypot(...b.vel)) * span + 30;
    if (gap > reach) return t < 0.5 ? a : b;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = (t3 - 2 * t2 + t) * span;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = (t3 - t2) * span;
    const lerp = (x: number, y: number) => x + (y - x) * t;
    return {
      tick,
      pos: [0, 1, 2].map((k) => h00 * a.pos[k] + h10 * a.vel[k] + h01 * b.pos[k] + h11 * b.vel[k]) as Vec3,
      quat: slerp(a.quat, b.quat, t),
      vel: [lerp(a.vel[0], b.vel[0]), lerp(a.vel[1], b.vel[1]), lerp(a.vel[2], b.vel[2])],
      angVel: [lerp(a.angVel[0], b.angVel[0]), lerp(a.angVel[1], b.angVel[1]), lerp(a.angVel[2], b.angVel[2])],
      thrust: lerp(a.thrust, b.thrust),
      boost: lerp(a.boost, b.boost),
    };
  }
}

/**
 * Chooses how far in the past remote aircraft are rendered: just enough to always have
 * a snapshot on both sides. Tracks how late snapshots arrive against the synced clock,
 * grows quickly when they start arriving late and shrinks slowly when the link calms.
 */
export class InterpolationDelay {
  /** Current delay in ticks. */
  ticks: number;
  private lateness: number[] = [];

  constructor(private snapshotInterval: number) {
    this.ticks = snapshotInterval * 2 + 2;
  }

  /** `serverTick` is the estimated current server tick when snapshot `tick` arrived. */
  onSnapshot(tick: number, serverTick: number): void {
    this.lateness.push(serverTick - tick);
    if (this.lateness.length > 45) this.lateness.shift();
  }

  update(dt: number): number {
    if (this.lateness.length) {
      const worst = Math.max(...this.lateness);
      const target = Math.max(this.snapshotInterval + 1, Math.min(TICK_RATE * 0.5, worst + this.snapshotInterval + 1));
      const rate = target > this.ticks ? 30 : 3; // ticks per second
      this.ticks += Math.max(-rate * dt, Math.min(rate * dt, target - this.ticks));
    }
    return this.ticks;
  }
}
