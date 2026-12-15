import {
  clamp, damp, flyFormation, formationFlow, HEAT_SECONDS, lerp,
  type ClashFrame, type Fighter, type Stick,
} from '@mach/shared';

const motion = ['side', 'lift', 'ahead', 'dx', 'dy', 'thrust', 'brakeTime', 'reserve','x','y','z','az','el'] as const;

/** Smooth the pack a snapshot behind the server. Only predict the local jet's motion;
 * hits, targets, health, score and respawns always come from the room. */
export class ClashPlayback {
  private queue: ClashFrame[] = [];
  private base?: ClashFrame;
  private clock = 0;
  private predicted?: Fighter;
  private correction?: Fighter;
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
    this.base = this.predicted = this.correction = undefined;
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
    if (this.silence > .2) this.predicted = this.correction = undefined;
    const cut = !this.base || this.base.round !== latest.round || latest.time - this.clock > .32;
    if (cut) {
      this.queue = this.queue.filter(f => f.round === latest.round);
      this.history = [];
      this.predicted = this.correction = undefined;
    }
    const previous = this.history.at(-1)?.stick;
    const changed = !previous || previous.focus !== stick.focus || previous.fire !== stick.fire || previous.flare !== stick.flare ||
      previous.missile !== stick.missile || previous.boost !== stick.boost || previous.brake !== stick.brake ||
      previous.dodge !== stick.dodge || previous.cursor !== stick.cursor || previous.roll !== stick.roll || previous.pitch !== stick.pitch;
    this.history.push({ tick: ++this.tick, stick });
    if (this.history.length > 30) this.history.shift();
    if (latest.time >= 0 && (changed || this.tick % 2 === 0)) send(this.tick);

    const buffered = latest.time - this.clock;
    // Keep two snapshots in reserve. Avoid a speed change every packet.
    const drift = buffered - .125;
    const rate = 1 + clamp(Math.sign(drift)*Math.max(0,Math.abs(drift)-.026)*2, -.09, .09);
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
          if (b.spin<f.spin) f.spin=lerp(f.spin,b.spin,fraction);
        }
      }
    }
    const me = pack[slot];
    if (this.clock < 0) this.history = [];
    if (this.clock < 0 || me.dead || me.extracted || this.clock >= HEAT_SECONDS || this.silence > .2) {
      this.predicted = this.correction = undefined;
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
        this.correction = corrected;
      } else if (this.correction) {
        flyFormation(this.correction,stick,dt,this.clock,formationFlow(this.correction,pack,this.clock));
      }
      // Reconcile over simulation ticks, never in one visible jump per packet.
      const target = this.correction;
      if (target) {
        const error = p.arena ? Math.hypot(p.x-target.x,p.y-target.y,p.z-target.z)
          : Math.hypot(p.side-target.side,p.ahead-target.ahead,p.lift-target.lift);
        const blend = error > (p.arena ? 180 : 45) ? 1 : damp(10,dt);
        for (const k of motion) p[k] = lerp(p[k],target[k],blend);
      }
      for (const k of motion) me[k] = p[k];
      me.spin=p.spin;
      me.spinDir=p.spinDir;
    }
    return { pack, events, round: base.round, claimed: base.claimed, time: this.clock, director:base.director };
  }
}
