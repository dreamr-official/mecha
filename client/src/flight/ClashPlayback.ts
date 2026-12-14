import {
  clamp, damp, flyFormation, formationFlow, HEAT_SECONDS, lerp,
  type ClashFrame, type Fighter, type Stick,
} from '@mach/shared';

const motion = ['side', 'lift', 'ahead', 'dx', 'dy', 'thrust', 'brakeTime', 'reserve'] as const;

/** Smooth the pack a snapshot behind the server. Only predict the local jet's motion;
 * hits, targets, health, score and respawns always come from the room. */
export class ClashPlayback {
  private queue: ClashFrame[] = [];
  private base?: ClashFrame;
  private clock = 0;
  private predicted?: Fighter;
  private history: { tick: number; stick: Stick }[] = [];
  private tick = 0;
  private silence = 0;
  private drawnAt = 0;
  private drawnTime = 0;
  private yieldUntil = 0;

  push(frame: ClashFrame) {
    this.silence = 0;
    if (this.queue.length >= 8) this.queue.shift();
    this.queue.push(frame);
  }

  reset() {
    this.queue = [];
    this.base = this.predicted = undefined;
    this.history = [];
    this.drawnAt = this.yieldUntil = 0;
  }

  /** A slow WebGL draw can leave a backlog of socket tasks. Give them a few
   * animation frames to drain rather than rendering each stale snapshot. */
  deferDraw(now: number) {
    if (!this.base || this.clock >= HEAT_SECONDS) return false;
    const elapsed = now - this.drawnAt;
    const progress = (this.clock - this.drawnTime) * 1000;
    if (this.drawnAt && progress >= 0 && elapsed - progress > 180) {
      if (!this.yieldUntil) this.yieldUntil = now + 100;
      if (now < this.yieldUntil) return true;
    }
    this.yieldUntil = 0;
    this.drawnAt = now;
    this.drawnTime = this.clock;
    return false;
  }

  advance(slot: number, stick: Stick, dt: number, send: (tick: number) => void) {
    const latest = this.queue.at(-1) ?? this.base;
    if (!latest) return;
    this.silence += dt;
    if (this.silence > .2) this.predicted = undefined;
    const cut = !this.base || this.base.round !== latest.round || latest.time - this.clock > .32;
    if (cut) {
      this.queue = this.queue.filter(f => f.round === latest.round);
      this.history = [];
      this.predicted = undefined;
    }
    const previous = this.history.at(-1)?.stick;
    const changed = !previous || previous.fire !== stick.fire || previous.flare !== stick.flare ||
      previous.missile !== stick.missile || previous.boost !== stick.boost || previous.brake !== stick.brake ||
      previous.roll !== stick.roll || previous.pitch !== stick.pitch;
    this.history.push({ tick: ++this.tick, stick });
    if (this.history.length > 12) this.history.shift();
    if (changed || this.tick % 2 === 0) send(this.tick);

    const buffered = latest.time - this.clock;
    const rate = clamp(1 + (buffered - .075) * 1.5, .93, 1.15);
    this.clock = cut ? Math.max(this.queue[0].time, latest.time - .05)
      : Math.min(this.clock + dt * rate, latest.time);
    const events: ClashFrame['events'] = [];
    let received = false;
    while (this.queue.length && this.queue[0].time <= this.clock + 1e-6) {
      this.base = this.queue.shift()!;
      events.push(...this.base.events);
      received = true;
    }
    const base = this.base!;
    const pack = base.pack.map(f => ({ ...f }));
    const next = this.queue[0];
    if (next && next.time > base.time) {
      const fraction = (this.clock - base.time) / (next.time - base.time);
      for (const f of pack) {
        const b = next.pack[f.slot];
        if (!!f.dead === !!b.dead && f.human === b.human) {
          for (const k of motion) f[k] = lerp(f[k], b[k], fraction);
        }
      }
    }
    const me = pack[slot];
    if (me.dead || this.clock >= HEAT_SECONDS || this.silence > .2) {
      this.predicted = undefined;
    } else {
      const p = this.predicted ??= { ...me };
      flyFormation(p, stick, dt, this.clock, formationFlow(p, pack, this.clock));
      if (received) {
        const corrected = { ...base.pack[slot] };
        let replayTime = base.time;
        for (const input of this.history) {
          if (input.tick <= corrected.inputTick) continue;
          replayTime += dt;
          flyFormation(corrected, input.stick, dt, replayTime, formationFlow(corrected, pack, replayTime));
        }
        const error = Math.hypot(p.side - corrected.side, p.ahead - corrected.ahead, p.lift - corrected.lift);
        const blend = error > 30 ? 1 : damp(9, .05);
        for (const k of motion) p[k] = lerp(p[k], corrected[k], blend);
      }
      for (const k of motion) me[k] = p[k];
    }
    return { pack, events, round: base.round, time: this.clock };
  }
}
