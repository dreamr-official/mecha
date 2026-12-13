import { LOADOUT, leadPoint, type GameEvent, type Vec3 } from '@mach/shared';
import type { AircraftEntity, GameContext, System } from '../core/types';
import type { CombatStatus as Status } from '../ui/combat';
import { NetClient } from '../net';
import { CombatEffects } from './Effects';

/**
 * Publishes the local pilot's weapon state as `entity.combat` for the HUD and audio
 * (contract in ui/combat.ts). It is rebuilt from `GameEvent`s with the reload and cooling
 * rules of shared/src/combat.ts, so it reads the same offline and in a room.
 */
export class CombatStatus implements System {
  private status: Required<Pick<Status, 'cannon' | 'missiles' | 'flares'>> & Status = {
    cannon: { ammo: 100, max: 100, ready: 1 },
    missiles: { ammo: 0, max: 0, ready: 1 },
    flares: { ammo: 0, max: 0, ready: 1 },
    targetId: null, lock: 0, lockedBy: null, incoming: [],
  };
  private last = performance.now();
  /** Simulated time since the last frame. */
  private stepped = 0;
  private heat = 0;
  private overheated = false;
  private sinceShot = 9;
  private missileReload = 0;
  private flareReload = 0;
  private lockState: 'tracking' | 'locked' | 'lost' = 'lost';
  private lockers = new Set<string>();

  init(ctx: GameContext) {
    ctx.events.on('game', (e) => this.onEvent(ctx, e));
    ctx.events.on('entityRemoved', (e) => {
      this.lockers.delete(e.id);
      if (this.status.targetId === e.id) this.dropLock();
    });
    this.rearm(ctx);
  }

  private dropLock() {
    this.status.targetId = null;
    this.status.lock = 0;
    this.lockState = 'lost';
  }

  private rearm(ctx: GameContext) {
    const load = LOADOUT[ctx.player?.aircraft ?? 'phantom'];
    const s = this.status;
    s.missiles = { ammo: load.missile.capacity, max: load.missile.capacity, ready: 1 };
    s.flares = { ammo: load.flare.capacity, max: load.flare.capacity, ready: 1 };
    this.heat = 0;
    this.overheated = false;
    this.missileReload = this.flareReload = 0;
    this.lockers.clear();
    this.dropLock();
  }

  private onEvent(ctx: GameContext, e: GameEvent) {
    const me = ctx.player?.id;
    const s = this.status;
    const load = LOADOUT[ctx.player?.aircraft ?? 'phantom'];
    switch (e.type) {
      case 'fire':
        if (e.id !== me) break;
        this.heat = Math.min(1, this.heat + load.cannon.heatPerShot);
        if (this.heat >= 1) this.overheated = true;
        this.sinceShot = 0;
        break;
      case 'missile':
        if (e.id === me) s.missiles.ammo = Math.max(0, s.missiles.ammo - 1);
        break;
      case 'flare':
        if (e.id === me) s.flares.ammo = Math.max(0, s.flares.ammo - 1);
        break;
      case 'lock':
        if (e.by === me) {
          if (e.state === 'lost') this.dropLock();
          else {
            if (s.targetId !== e.id) s.lock = 0;
            s.targetId = e.id;
            this.lockState = e.state;
          }
        } else if (e.id === me) {
          if (e.state === 'locked') this.lockers.add(e.by);
          else this.lockers.delete(e.by);
        }
        break;
      case 'destroyed':
        this.lockers.delete(e.id);
        if (s.targetId === e.id) this.dropLock();
        if (e.id === me) {
          this.lockers.clear();
          this.dropLock();
        }
        break;
      case 'spawn':
        if (e.id === me) this.rearm(ctx);
        break;
    }
  }

  fixedUpdate(_ctx: GameContext, dt: number) {
    this.stepped += dt;
  }

  update(ctx: GameContext) {
    const p = ctx.player as (AircraftEntity & { combat?: Status }) | null;
    const now = performance.now();
    // Mirror whichever clock runs the weapons: the server's (real time) online, the local sim's
    // fixed steps offline. The two part ways on slow frames, where the frame step is capped.
    const dt = NetClient.current?.state === 'connected' ? (now - this.last) / 1000 : this.stepped;
    this.last = now;
    this.stepped = 0;
    if (!p) return;
    const s = this.status;
    const load = LOADOUT[p.aircraft];

    this.sinceShot += dt;
    if (this.sinceShot > 1.5 / load.cannon.rate) {
      this.heat = Math.max(0, this.heat - load.cannon.coolRate * dt);
      if (this.overheated && this.heat < 0.45) this.overheated = false;
    }
    s.cannon.ammo = Math.round((1 - this.heat) * 100);
    // While overheated the bar refills toward the point the gun comes back.
    s.cannon.ready = this.overheated ? Math.min(0.99, (1 - this.heat) / 0.55) : 1;

    if (s.missiles.ammo < s.missiles.max) {
      this.missileReload += dt;
      const n = Math.min(Math.floor(this.missileReload / load.missile.reload), s.missiles.max - s.missiles.ammo);
      if (n > 0) {
        s.missiles.ammo += n;
        // The sim restarts the timer from zero on each round; only a long gap carries a remainder.
        this.missileReload = n > 1 && s.missiles.ammo < s.missiles.max ? this.missileReload - n * load.missile.reload : 0;
      }
      s.missiles.ready = s.missiles.ammo > 0 ? 1 : this.missileReload / load.missile.reload;
    } else s.missiles.ready = 1;
    if (s.flares.ammo < s.flares.max) {
      this.flareReload += dt;
      const n = Math.min(Math.floor(this.flareReload / load.flare.reload), s.flares.max - s.flares.ammo);
      if (n > 0) {
        s.flares.ammo += n;
        // The sim restarts the timer from zero on each round; only a long gap carries a remainder.
        this.flareReload = n > 1 && s.flares.ammo < s.flares.max ? this.flareReload - n * load.flare.reload : 0;
      }
      s.flares.ready = s.flares.ammo > 0 ? 1 : this.flareReload / load.flare.reload;
    } else s.flares.ready = 1;

    if (this.lockState === 'locked') s.lock = 1;
    else if (this.lockState === 'tracking') s.lock = Math.min(0.97, (s.lock ?? 0) + dt / load.missile.lockTime);
    const target = s.targetId ? ctx.entities.get(s.targetId) : undefined;
    s.lead = target ? leadPoint(p.flight.pos, p.flight.vel, target.flight.pos, target.flight.vel, load.cannon.muzzleSpeed) : undefined;

    s.lockedBy = this.lockers.values().next().value ?? null;
    const incoming: Vec3[] = [];
    for (const m of CombatEffects.current?.missiles ?? []) if (m.target === p.id) incoming.push(m.pos);
    s.incoming = incoming;
    p.combat = s;
  }
}
