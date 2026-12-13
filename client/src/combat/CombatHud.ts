import * as THREE from 'three';
import { LOADOUT, type GameEvent } from '@mach/shared';
import type { GameContext, System } from '../core/types';
import { CombatEffects, isHostile } from './Effects';

/**
 * What the HUD needs to know about the local pilot's weapons, rebuilt from `GameEvent`s
 * so it reads the same offline and online. The interface workstream can render from this.
 */
export const combatState = {
  alive: true,
  /** Seconds until respawn while destroyed. */
  respawn: 0,
  heat: 0,
  overheated: false,
  missiles: 0,
  flares: 0,
  /** The local pilot's seeker. */
  lock: { target: '', state: 'lost' as 'tracking' | 'locked' | 'lost' },
  /** Hostile seekers on the local pilot. */
  lockedBy: new Set<string>(),
  /** Missiles in the air guiding on the local pilot. */
  inbound: 0,
  kills: 0,
  deaths: 0,
  /** Seconds since the local pilot last landed a hit (for a hit marker). */
  hitAge: 99,
  feed: [] as { text: string; at: number }[],
};

const CSS = `
.chud{position:absolute;inset:0;pointer-events:none;font:600 12px/1.25 'B612 Mono',ui-monospace,monospace;color:#bff3ea;text-shadow:0 0 2px #000,0 0 2px #000,0 1px 3px #000;letter-spacing:.06em}
.chud .box{position:absolute;width:44px;height:44px;margin:-22px 0 0 -22px;border:1.5px solid #ff8a3c;box-shadow:0 0 0 1px #0008,inset 0 0 0 1px #0008;border-radius:2px;color:#ffb27a;white-space:nowrap}
.chud .box.friend{border-color:#bff3ea;color:#bff3ea;opacity:.7}
.chud .box span{position:absolute;top:100%;left:50%;transform:translateX(-50%);padding-top:3px;text-align:center}
.chud .box.tracking{border-style:dashed;border-color:#ffd9a0}
.chud .box.locked{border-color:#ff3b2f;border-width:2.5px;border-radius:50%;color:#ff6a5a}
.chud .box.off{border:none;box-shadow:none;width:0;height:0;margin:0}
.chud .box.off:before{content:'';position:absolute;left:-7px;top:-7px;border:7px solid transparent;border-bottom-color:#ff8a3c;transform:rotate(var(--a))}
.chud .wpn{position:absolute;right:24px;bottom:24px;text-align:right;white-space:pre}
.chud .warn{position:absolute;left:50%;top:22%;transform:translateX(-50%);color:#ff3b2f;font-size:16px}
.chud .dead{position:absolute;left:50%;top:40%;transform:translateX(-50%);font-size:18px;text-align:center}
.chud .feed{position:absolute;right:24px;top:20px;text-align:right;white-space:pre}
.chud .hit{position:absolute;left:50%;top:50%;width:26px;height:26px;margin:-13px;background:linear-gradient(45deg,transparent 46%,#fff 46% 54%,transparent 54%),linear-gradient(-45deg,transparent 46%,#fff 46% 54%,transparent 54%);-webkit-mask:radial-gradient(circle,transparent 5px,#000 6px);mask:radial-gradient(circle,transparent 5px,#000 6px)}
.chud .bar{display:inline-block;width:90px;height:6px;border:1px solid currentColor;vertical-align:middle;box-shadow:0 0 0 1px #0008}
.chud .bar i{display:block;height:100%;background:currentColor}
`;

const v = new THREE.Vector3();

/** Tracks weapon state for the HUD and draws a compact combat overlay: target boxes, lock, warnings, ammunition, kill feed. */
export class CombatHud implements System {
  private root = document.createElement('div');
  private boxes = new Map<string, HTMLDivElement>();
  private wpn = document.createElement('div');
  private warn = document.createElement('div');
  private dead = document.createElement('div');
  private feed = document.createElement('div');
  private hit = document.createElement('div');
  private sinceShot = 9;
  private missileReload = 0;
  private flareReload = 0;
  private time = 0;

  /** Pass `false` to keep the state updated but draw nothing (when another HUD renders `combatState`). */
  constructor(private draw = true) {}

  init(ctx: GameContext) {
    this.root.className = 'chud';
    const css = document.createElement('style');
    css.textContent = CSS;
    this.wpn.className = 'wpn';
    this.warn.className = 'warn';
    this.dead.className = 'dead';
    this.feed.className = 'feed';
    this.hit.className = 'hit';
    this.root.append(css, this.wpn, this.warn, this.dead, this.feed, this.hit);
    if (this.draw) (document.getElementById('ui') ?? document.body).append(this.root);
    ctx.events.on('game', (e) => this.onEvent(ctx, e));
    ctx.events.on('entityRemoved', (e) => {
      this.boxes.get(e.id)?.remove();
      this.boxes.delete(e.id);
      combatState.lockedBy.delete(e.id);
    });
    this.rearm(ctx);
  }

  private rearm(ctx: GameContext) {
    const load = LOADOUT[ctx.player?.aircraft ?? 'phantom'];
    Object.assign(combatState, { alive: true, respawn: 0, heat: 0, overheated: false, missiles: load.missile.capacity, flares: load.flare.capacity, inbound: 0 });
    combatState.lock = { target: '', state: 'lost' };
    combatState.lockedBy.clear();
  }

  private name(ctx: GameContext, id?: string): string {
    return (id && ctx.entities.get(id)?.name) || 'TERRAIN';
  }

  private onEvent(ctx: GameContext, e: GameEvent) {
    const me = ctx.player?.id;
    const s = combatState;
    const load = LOADOUT[ctx.player?.aircraft ?? 'phantom'];
    switch (e.type) {
      case 'fire':
        if (e.id !== me) break;
        s.heat = Math.min(1, s.heat + load.cannon.heatPerShot);
        if (s.heat >= 1) s.overheated = true;
        this.sinceShot = 0;
        break;
      case 'missile':
        if (e.id === me) s.missiles = Math.max(0, s.missiles - 1);
        break;
      case 'flare':
        if (e.id === me) s.flares = Math.max(0, s.flares - 1);
        break;
      case 'lock':
        if (e.by === me) s.lock = e.state === 'lost' ? { target: '', state: 'lost' } : { target: e.id, state: e.state };
        else if (e.id === me) {
          if (e.state === 'locked') s.lockedBy.add(e.by);
          else s.lockedBy.delete(e.by);
        }
        break;
      case 'hit':
        if (e.by === me && e.id !== me) s.hitAge = 0;
        break;
      case 'destroyed':
        s.lockedBy.delete(e.id);
        if (e.id === me) {
          s.alive = false;
          s.deaths++;
          s.respawn = 4;
        } else if (e.by === me) s.kills++;
        s.feed.push({ text: e.by ? `${this.name(ctx, e.by)}  ›  ${this.name(ctx, e.id)}` : `${this.name(ctx, e.id)}  CRASHED`, at: this.time });
        if (s.feed.length > 5) s.feed.shift();
        break;
      case 'spawn':
        if (e.id === me) this.rearm(ctx);
        break;
    }
  }

  update(ctx: GameContext, dt: number) {
    const s = combatState;
    const p = ctx.player;
    if (!p) return;
    this.time = ctx.time;
    const load = LOADOUT[p.aircraft];
    // Mirror the reload and cooling rules in shared/src/combat.ts.
    this.sinceShot += dt;
    if (this.sinceShot > 1.5 / load.cannon.rate) {
      s.heat = Math.max(0, s.heat - load.cannon.coolRate * dt);
      if (s.overheated && s.heat < 0.45) s.overheated = false;
    }
    if (s.missiles < load.missile.capacity && (this.missileReload += dt) >= load.missile.reload) {
      this.missileReload = 0;
      s.missiles++;
    }
    if (s.flares < load.flare.capacity && (this.flareReload += dt) >= load.flare.reload) {
      this.flareReload = 0;
      s.flares++;
    }
    s.hitAge += dt;
    s.respawn = Math.max(0, s.respawn - dt);
    s.inbound = CombatEffects.current?.missiles.filter((m) => m.target === p.id).length ?? 0;
    if (!this.draw) return;

    const w = window.innerWidth, h = window.innerHeight;
    for (const e of ctx.entities.values()) {
      if (e.local) continue;
      let box = this.boxes.get(e.id);
      if (!box) {
        box = document.createElement('div');
        box.append(document.createElement('span'));
        this.root.append(box);
        this.boxes.set(e.id, box);
      }
      const shown = e.hp > 0 && s.alive;
      box.style.display = shown ? '' : 'none';
      if (!shown) continue;
      v.copy(e.object.position).project(ctx.camera);
      const behind = v.z > 1;
      const on = !behind && Math.abs(v.x) < 0.96 && Math.abs(v.y) < 0.94;
      const hostile = isHostile(e);
      const lock = s.lock.target === e.id ? s.lock.state : '';
      box.className = `box ${hostile ? '' : 'friend'} ${on ? lock : 'off'}`;
      const label = box.firstChild as HTMLSpanElement;
      if (on) {
        box.style.left = `${(v.x * 0.5 + 0.5) * w}px`;
        box.style.top = `${(-v.y * 0.5 + 0.5) * h}px`;
        const d = e.object.position.distanceTo(p.object.position);
        label.textContent = `${e.name} ${d >= 1000 ? (d / 1000).toFixed(1) + 'K' : d.toFixed(0)}${lock === 'locked' ? '\nLOCK' : ''}`;
      } else if (hostile) {
        // Edge arrow pointing at an off-screen hostile.
        let x = behind ? -v.x : v.x, y = behind ? -v.y : v.y;
        const m = Math.max(Math.abs(x) / 0.94, Math.abs(y) / 0.9, 1e-3);
        x /= m; y /= m;
        box.style.left = `${(x * 0.5 + 0.5) * w}px`;
        box.style.top = `${(-y * 0.5 + 0.5) * h}px`;
        box.style.setProperty('--a', `${Math.atan2(x * w, y * h)}rad`);
        label.textContent = '';
      } else box.style.display = 'none';
    }

    const heat = Math.round(s.heat * 100);
    this.wpn.innerHTML =
      `${s.overheated ? 'OVERHEAT' : 'GUN'} <span class="bar" style="color:${s.overheated ? '#ff3b2f' : s.heat > 0.7 ? '#ffb27a' : '#bff3ea'}"><i style="width:${heat}%"></i></span>\n` +
      `MSL ${'▮'.repeat(s.missiles)}${'▯'.repeat(Math.max(0, load.missile.capacity - s.missiles))}\nFLR ${String(s.flares).padStart(2)}\n` +
      `HULL ${Math.max(0, Math.round(p.hp)).toString().padStart(3)}\nKILLS ${s.kills}  LOSSES ${s.deaths}`;
    const blink = Math.sin(ctx.time * 18) > 0;
    this.warn.textContent = !s.alive ? '' : s.inbound > 0 ? (blink ? 'MISSILE  —  FLARES [G]' : '') : s.lockedBy.size ? 'LOCK WARNING' : '';
    this.dead.textContent = s.alive ? '' : `DESTROYED\nRELAUNCH IN ${Math.ceil(s.respawn)}`;
    this.dead.style.whiteSpace = 'pre';
    this.feed.textContent = s.feed.filter((f) => ctx.time - f.at < 7).map((f) => f.text).join('\n');
    this.hit.style.opacity = String(Math.max(0, 1 - s.hitAge / 0.25));
  }

  dispose() {
    this.root.remove();
  }
}
