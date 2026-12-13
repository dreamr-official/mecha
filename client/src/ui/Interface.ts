import { AIRCRAFT, createFlightState, deriveTelemetry, heightAt, neutralInput } from '@mach/shared';
import { controls } from '../core/Input';
import type { GameContext, GamePhase, System, UiCue } from '../core/types';
import { h } from './dom';
import { Hangar } from './Hangar';
import { Hud } from './hud/Hud';
import { Menu, type MenuHost } from './Menu';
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
  private session: SessionAdapter = new NetSession(NetClient);
  private hangar!: Hangar;
  private menu!: Menu;
  private hud!: Hud;
  private veil = h('div.veil');
  private phase: GamePhase = 'menu';
  private announced = false;
  private paused = false;
  /** Veil opacity animation: current value, target, and rate (1/s). */
  private fade = { value: 1, target: 0, rate: 0.9, color: '#000' };
  private airborneAt = -1;
  private pendingLaunch = false;
  private tabbing = false;
  private pixelRatio = 0;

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
      },
      launch: (plan) => this.launch(plan),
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
    if (this.session.resuming()) {
      // Second half of a launch that had to restart the page: straight to the catapult.
      this.menu.show('launch');
      this.beginLaunch(true);
    } else {
      this.menu.show('title');
      this.session.prewarm();
    }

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
    const ratio = Math.min(window.devicePixelRatio, 2) * s.graphics.renderScale;
    if (Math.abs(ratio - this.pixelRatio) > 1e-3) {
      this.pixelRatio = ratio;
      this.ctx.renderer.setPixelRatio(ratio);
      // Let the game (and any post-processing) resize its buffers through the normal path.
      window.dispatchEvent(new Event('resize'));
    }
    this.hud.configure(s);
    if (announce) this.ctx.events.emit('settings', s);
  }

  private fadeTo(target: number, rate: number, color?: string) {
    this.fade.target = target;
    this.fade.rate = rate;
    if (color) this.fade.color = color;
  }

  // ---------------------------------------------------------------- launch

  private launch(plan: FlightPlan) {
    if (this.pendingLaunch || this.phase !== 'menu') return;
    this.pendingLaunch = true;
    this.cue('select');
    const active = this.session.active();
    this.menu.show('launch');
    if (plan.name === active.name && plan.aircraft === active.aircraft) {
      void this.session.commit(plan);
      this.beginLaunch(false);
      return;
    }
    // The running game was started as another pilot or aircraft; restart into this one behind black.
    this.fadeTo(1, 5, '#000');
    window.setTimeout(() => void this.session.commit(plan), 260);
  }

  private beginLaunch(fromBlack: boolean) {
    this.hangar.startLaunch(fromBlack);
    // Wake the server while the catapult charges.
    this.session.prewarm();
    this.setPhase('launch');
    this.cue('power');
    if (fromBlack) {
      this.fade.value = 1;
      this.fadeTo(0, 1.6, '#000');
    }
  }

  private updateLaunch() {
    const hg = this.hangar;
    const w = hg.whiteout;
    if (w > 0) {
      // Eyes adjusting to desert daylight: the frame burns out as the aircraft clears the mouth.
      this.fade.color = WHITE;
      this.fade.value = this.fade.target = Math.pow(w, 1.4);
    }
    const t = hg.launchTime;
    this.menu.setLaunch(t < 1.3 ? 0 : t < hg.catapultAt ? 1 : 2, Math.min(1, t / (hg.catapultAt + 1.9)));
    if (hg.launched) this.takeOff();
  }

  /** The cut: the hangar goes away behind white and the player is flying. */
  private takeOff() {
    const ctx = this.ctx;
    this.hangar.exit(ctx);
    this.hangar.dispose();
    const p = ctx.player;
    if (p) {
      // Start the flight fresh, fast and level, whatever the idle aircraft did during the menus.
      const spec = AIRCRAFT[p.aircraft];
      p.flight = createFlightState([0, heightAt(0, 0) + 1200, 0], 0, spec.maxSpeed);
      p.flight.thrust = 1;
      p.flight.boost = 1;
      deriveTelemetry(p.flight, spec, 1 / 60);
      controls.aim.fromArray(p.flight.quat);
    }
    // Join as the aircraft leaves the hangar, so the server spawns it now and not mid-sequence.
    // The pilot flies solo until, or unless, the room answers.
    this.session.connect();
    this.fade.color = WHITE;
    this.fade.value = this.fade.target = 1;
    this.airborneAt = ctx.time;
    this.menu.show('flight');
    this.setPhase('flight');
    this.cue('airborne');
    this.hud.boot();
  }

  // ---------------------------------------------------------------- pause and keys

  private setPaused(on: boolean) {
    if (this.phase !== 'flight' || this.paused === on) return;
    this.paused = on;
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
      if (this.phase !== 'flight' || this.paused) e.stopPropagation();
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
    } else if (this.airborneAt >= 0 && ctx.time - this.airborneAt > 0.45) {
      // Hold the white for a beat so the chase camera has settled, then let the sky in.
      this.airborneAt = -1;
      this.fadeTo(0, 1.1);
    }

    const f = this.fade;
    if (f.value !== f.target) {
      const step = f.rate * dt;
      f.value = Math.abs(f.target - f.value) <= step ? f.target : f.value + Math.sign(f.target - f.value) * step;
    }
    this.veil.style.background = f.color;
    // Ease the linear ramp so fades do not start or end abruptly.
    this.veil.style.opacity = (f.value * f.value * (3 - 2 * f.value)).toFixed(3);

    this.hud.update(ctx, dt, this.phase === 'flight');
  }

  dispose() {
    this.menu.dispose();
    this.hud.dispose();
  }
}
