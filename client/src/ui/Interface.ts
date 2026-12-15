import { neutralInput } from '@mach/shared';
import { CanyonRun } from '../flight/CanyonRun';
import { CanyonClash } from '../flight/CanyonClash';
import { BattleScene } from '../flight/BattleScene';
import type { GameContext, GamePhase, System, UiCue } from '../core/types';
import { h } from './dom';
import { Hangar } from './Hangar';
import { Hud } from './hud/Hud';
import { Menu, type FlightMode, type MenuHost } from './Menu';
import { NetClient } from '../net';
import { NetSession, type FlightPlan, type SessionAdapter } from './session';
import { getSettings, onSettings, type Settings } from './settings';
import './base.css';
import './menu.css';

const WHITE = '#fff4e2';

/**
 * The whole front end as one system: hangar, menus, launch sequence, flight symbology, pause.
 * It publishes `phase`, `settings` and `ui` events and otherwise only reads the game context.
 */
export class Interface implements System {
  private ctx!: GameContext;
  private session: SessionAdapter = new NetSession(NetClient, (pilot) => this.ctx.events.emit('pilot', pilot));
  private hangar!: Hangar;
  private battleScene?: BattleScene;
  private menu!: Menu;
  private hud!: Hud;
  private veil = h('div.veil');
  private phase: GamePhase = 'menu';
  private announced = false;
  private paused = false;
  /** Veil opacity animation: current value, target, and rate (1/s). */
  private fade = { value: 1, target: 0, rate: 0.9, color: '#000' };
  private revealingFlight = false;
  private pendingLaunch = false;
  private mode: FlightMode = 'sandbox';
  private tabbing = false;

  async init(ctx: GameContext) {
    this.ctx = ctx;
    const ui = document.getElementById('ui')!;
    // Symbology is drawn on a canvas, which cannot wait for a late font the way DOM text does.
    await Promise.race([
      Promise.all([document.fonts.load('400 12px "B612 Mono"'), document.fonts.load('700 12px "B612 Mono"'), document.fonts.load('500 12px "Archivo"'), document.fonts.load('500 condensed 12px "Saira"').catch(() => [])]),
      new Promise((r) => setTimeout(r, 2500)),
    ]);

    this.hud = new Hud(ui);
    this.hangar = new Hangar(ctx.renderer);
    this.hangar.onCue = (cue) => this.cue(cue);
    const host: MenuHost = {
      session: this.session,
      cue: (c) => this.cue(c),
      stage: (screen, index) => {
        this.hangar.select(index);
        this.hangar.setView(screen === 'title' ? 'title' : 'select');
        if (screen === 'hangar') this.session.prewarm();
      },
      launch: (plan, mode, friends) => this.launch(plan, mode, friends),
      clashInvite: () => ctx.clash?.invite ?? '',
      inLobby: () => !!ctx.clash?.lobby,
      resume: () => this.setPaused(false),
      leave: () => {
        this.fadeTo(1, 4, '#000');
        window.setTimeout(() => this.session.leave(), 280);
      },
    };
    this.menu = new Menu(ui, host);
    ui.append(this.veil);

    this.hangar.select(this.menu.aircraftIndex);
    this.hangar.enter(ctx);
    this.menu.show('title');

    this.installKeys();
    onSettings((s) => this.applySettings(s, true));
    this.applySettings(getSettings(), false);
  }

  private cue(cue: UiCue, value?: number) {
    this.ctx.events.emit('ui', { cue, value });
  }

  private setPhase(phase: GamePhase) {
    if (phase === this.phase) return;
    const previous = this.phase;
    this.phase = phase;
    this.ctx.events.emit('phase', { phase, previous });
  }

  private applySettings(s: Settings, announce: boolean) {
    // The renderer's pixel ratio belongs to PostFX, which reads renderScale from the settings event.
    this.hud.configure(s);
    if (announce) this.ctx.events.emit('settings', s);
  }

  private fadeTo(target: number, rate: number, color?: string) {
    this.fade.target = target;
    this.fade.rate = rate;
    if (color) this.fade.color = color;
  }

  // ---------------------------------------------------------------- launch

  private friends = false;
  private launch(plan: FlightPlan, mode: FlightMode, friends: boolean) {
    if (this.pendingLaunch || this.phase !== 'menu') return;
    this.pendingLaunch = true;
    this.mode = mode;
    this.friends = friends;
    if (mode === 'practice') this.ctx.canyon = new CanyonRun();
    this.cue('select');
    this.session.commit(plan);
    this.menu.show('launch');
    this.beginLaunch();
  }

  private beginLaunch() {
    this.hangar.startLaunch();
    // Wake the server while the catapult charges.
    if (!this.ctx.canyon && this.mode!=='warmup') this.session.prewarm();
    this.setPhase('launch');
    this.cue('power');
  }

  private updateLaunch() {
    const hg = this.hangar;
    if (this.mode==='clash' || this.mode==='arena' || this.mode==='warmup') {
      if (!this.battleScene) this.battleScene=new BattleScene(this.ctx,this.mode!=='clash');
    }
    const ready = this.battleScene?.prepare() ?? true;
    if (ready) hg.prepareFlight(this.ctx);
    const w = hg.whiteout;
    if (w > 0) {
      // Eyes adjusting to desert daylight: the frame burns out as the aircraft clears the mouth.
      this.fade.color = WHITE;
      this.fade.value = this.fade.target = Math.pow(w, 1.4);
    }
    const t = hg.launchTime;
    this.menu.setLaunch(t < 1.3 ? 0 : t < hg.catapultAt ? 1 : 2, Math.min(1, t / (hg.catapultAt + 1.9)));
    if (hg.launched && ready) this.takeOff();
  }

  /** The cut: the hangar goes away behind white and the player is flying. */
  private takeOff() {
    const ctx = this.ctx;
    this.hangar.exit(ctx);
    this.hangar.dispose();
    // The session places the aircraft at its launch point (fast, level, afterburner) and joins as it
    // leaves the hangar, so the server spawns it now and not mid-sequence.
    // The pilot flies solo until, or unless, the room answers.
    if (this.battleScene)
      ctx.clash = new CanyonClash(ctx, this.battleScene, this.friends, this.mode==='warmup');
    else if (ctx.canyon) ctx.canyon.place(ctx.player!.flight);
    else this.session.connect();
    this.fade.color = WHITE;
    this.fade.value = this.fade.target = 1;
    this.revealingFlight = true;
    this.menu.show('flight');
    this.setPhase('flight');
    this.cue('airborne');
    this.hud.boot();
  }

  // ---------------------------------------------------------------- pause and keys

  private setPaused(on: boolean) {
    if (this.phase !== 'flight' || this.paused === on) return;
    this.paused = on;
    if (this.ctx.canyon) this.ctx.canyon.paused = on;
    if (this.ctx.clash) this.ctx.clash.paused = on;
    this.cue(on ? 'open' : 'close');
    this.menu.show(on ? 'pause' : 'flight');
    // Releases any held flight keys in the input system, which clears its state on blur.
    if (on) {
      window.dispatchEvent(new Event('blur'));
      document.exitPointerLock?.();
    }
  }

  private hadPointer = false;

  private installKeys() {
    const gate = (e: KeyboardEvent) => {
      const flying = this.phase === 'flight' && !this.paused;
      if (e.type === 'keydown') {
        const run = this.ctx.canyon;
        if (flying && this.ctx.clash?.warmup && ['KeyR','KeyH','Enter','NumpadEnter'].includes(e.code)) {
          if (!e.repeat) {
            const action=e.code==='KeyR' ? 'retry' : e.code==='KeyH' ? 'toggle' : 'play';
            if (action==='play') {
              this.mode='arena';
              this.menu.enterBreakaway();
            }
            this.ctx.clash.leaveWarmup(action);
          }
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (flying && this.ctx.clash?.lobby && (e.code === 'Enter' || e.code === 'NumpadEnter')) {
          if (!e.repeat) this.ctx.clash.startHeat();
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (flying && this.ctx.clash?.canSkip && (e.code==='Enter' || e.code==='NumpadEnter')) {
          if (!e.repeat) this.ctx.clash.skip();
          e.preventDefault();
          return;
        }
        if (flying && this.ctx.clash?.finished && e.code === 'Enter') {
          this.ctx.clash.restart();
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (flying && run && (e.code === 'KeyR' || (run.finished && e.code === 'Enter'))) {
          if (!e.repeat) run.restart(this.ctx.player!.flight);
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (flying && run?.finished && e.code === 'Escape') {
          this.session.leave();
          e.stopPropagation();
          return;
        }
        if (flying && e.code === 'Escape') {
          this.setPaused(true);
          e.stopPropagation();
          return;
        }
        if (!flying) {
          // Menus own the keyboard; nothing reaches the aircraft.
          // Keys the menu does not use carry on to the focused control (Tab, slider arrows, Enter on a button).
          const t = e.target;
          if (e.code === 'Tab') this.tabbing = true;
          // Only a control the pilot tabbed to takes Enter and arrows; otherwise Enter stays the screen's main action.
          const reachable = t instanceof HTMLElement && (!this.menu.settingsOpen || t.closest('.sheet') !== null);
          const onControl = this.tabbing && reachable && t.matches('button, a, input[type="range"], [role="slider"]');
          if (onControl && /^(Enter|NumpadEnter|Space|Arrow)/.test(e.code)) return;
          if (!this.menu.key(e)) return;
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }
    };
    window.addEventListener('keydown', gate, true);
    window.addEventListener('pointerdown', () => { this.tabbing = false; }, true);
    window.addEventListener('keyup', gate, true);
    // Stop them at the document on the way back up, before the input system's window listener.
    document.addEventListener('keydown', (e) => {
      if (this.phase !== 'flight' || this.paused) e.stopPropagation();
    });
    // The input system captures the pointer on any click outside a control; only let it while flying.
    window.addEventListener('mousedown', (e) => {
      if (this.phase !== 'flight' || this.paused || this.ctx.canyon) e.stopPropagation();
    }, true);
    // Esc with the pointer captured releases it without a key event: treat that as the pause key.
    document.addEventListener('pointerlockchange', () => {
      if (this.hadPointer && !document.pointerLockElement) this.setPaused(true);
      this.hadPointer = !!document.pointerLockElement;
    });
  }

  // ---------------------------------------------------------------- frame

  update(ctx: GameContext, dt: number) {
    // Keys are released on pause; a held gamepad stick is not, so centre the controls here (throttle stays).
    if (this.paused) Object.assign(ctx.input, neutralInput(), { throttle: ctx.input.throttle });
    if (!this.announced) {
      // First frame: every system has subscribed by now.
      this.announced = true;
      ctx.events.emit('settings', getSettings());
      ctx.events.emit('phase', { phase: this.phase, previous: this.phase });
    }
    if (this.phase !== 'flight') {
      this.hangar.update(ctx, dt);
      if (this.phase === 'launch') this.updateLaunch();
    } else if (this.revealingFlight) {
      // Game skips the handoff frame. Leave the veil solid through the first outdoor draw.
      this.revealingFlight = false;
      this.fadeTo(0, 4);
      this.hud.update(ctx, dt, true);
      return;
    }

    const f = this.fade;
    if (f.value !== f.target) {
      const step = f.rate * dt;
      f.value = Math.abs(f.target - f.value) <= step ? f.target : f.value + Math.sign(f.target - f.value) * step;
    }
    this.veil.style.background = f.color;
    // Ease the linear ramp so fades do not start or end abruptly.
    this.veil.style.opacity = (f.value * f.value * (3 - 2 * f.value)).toFixed(3);

    this.hud.update(ctx, dt, this.phase === 'flight' && !this.revealingFlight);
  }

  dispose() {
    this.menu.dispose();
    this.hud.dispose();
  }
}
