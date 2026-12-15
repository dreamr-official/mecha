import * as THREE from 'three';
import { AIRCRAFT, NEUTRAL_THROTTLE, clamp, damp, steerToward, type Steering, type Vec3 } from '@mach/shared';
import type { GameContext, System } from './types';

export type ViewMode = 'chase' | 'cockpit';
export type InputDevice = 'keyboard' | 'mouse' | 'gamepad';

export interface ControlSettings {
  /** Radians of aim per pixel of mouse travel. */
  mouseSensitivity: number;
  /** Mouse forward raises the aim point by default; set to make mouse back raise it. */
  invertMouseY: boolean;
  /** S / stick back pulls the nose up by default (flight stick convention); set to swap. */
  invertPitch: boolean;
  gamepadDeadzone: number;
  /** 0..1 scale on camera shake, for players who dislike it. */
  cameraShake: number;
}

const SETTINGS_KEY = 'mach.controls';
const DEFAULTS: ControlSettings = { mouseSensitivity: 0.0022, invertMouseY: false, invertPitch: false, gamepadDeadzone: 0.14, cameraShake: 1 };

function loadSettings(): ControlSettings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as Partial<ControlSettings>) };
  } catch {
    return { ...DEFAULTS };
  }
}

/**
 * Control state beyond the PilotInput axes, shared with the camera and the HUD.
 * Written by InputSystem; other systems read it (and may set `view` or `settings`).
 */
export const controls = {
  /** Device that produced the most recent input. */
  device: 'keyboard' as InputDevice,
  /** True while the pointer is captured and the mouse steers an aim point the aircraft follows. */
  mouseAim: false,
  routeMap: false,
  chase: false,
  cursor: { active:false, x:0, y:0 },
  /** Orientation of the aim point in mouse-aim flight; follows the nose otherwise. Forward is -Z. */
  aim: new THREE.Quaternion(),
  view: 'chase' as ViewMode,
  /** Free-look offset from straight ahead, radians. Yaw positive looks right, pitch positive looks up. */
  look: { yaw: 0, pitch: 0, active: false },
  settings: loadSettings(),
};

export function saveControlSettings(): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(controls.settings));
  } catch {
    // Storage can be unavailable (private mode); settings then last for the session.
  }
}

/** Bindings as shown to the player. The interface workstream renders this list. */
export const CONTROL_BINDINGS: { action: string; keyboard: string; gamepad: string }[] = [
  { action: 'Pitch (pull up / push down)', keyboard: 'S / W  or  ↓ / ↑', gamepad: 'Left stick back / forward' },
  { action: 'Roll left / right', keyboard: 'A / D  or  ← / →', gamepad: 'Left stick' },
  { action: 'Yaw left / right', keyboard: 'Q / E', gamepad: 'LB / RB' },
  { action: 'Mouse-aim flight', keyboard: 'Click to capture the mouse, Esc to release', gamepad: '' },
  { action: 'Throttle up / down', keyboard: 'R / F  or  mouse wheel', gamepad: 'RT / LT' },
  { action: 'Afterburner', keyboard: 'Shift', gamepad: 'RT fully pressed' },
  { action: 'Airbrake (hold with full aft stick for post-stall turns)', keyboard: 'X', gamepad: 'LT fully pressed' },
  { action: 'Cannon', keyboard: 'Space / left mouse', gamepad: 'A' },
  { action: 'Missile', keyboard: 'M / right mouse', gamepad: 'B' },
  { action: 'Flares', keyboard: 'G', gamepad: 'X' },
  { action: 'Chase / cockpit view', keyboard: 'V', gamepad: 'Y' },
  { action: 'Free look', keyboard: 'Hold C or middle mouse, move mouse', gamepad: 'Right stick' },
  { action: 'Look behind', keyboard: 'Hold B', gamepad: 'Click right stick' },
];

const LOOK_YAW_LIMIT = 2.9;
const LOOK_PITCH_LIMIT = 1.2;
const GAMEPAD_LOOK_YAW = 2.6;
const GAMEPAD_LOOK_PITCH = 1.0;

const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const q = new THREE.Quaternion();
const v = new THREE.Vector3();
const steering: Steering = { pitch: 0, roll: 0, yaw: 0 };

/** Dead zone with rescale, then a gentle curve for fine control near the centre. */
function shape(value: number, deadzone: number): number {
  const a = Math.abs(value);
  if (a <= deadzone) return 0;
  const t = (a - deadzone) / (1 - deadzone);
  return Math.sign(value) * (0.35 * t + 0.65 * t * t);
}

/**
 * Maps keyboard, mouse and gamepad to ctx.input. Sign conventions (see PilotInput):
 * pitch +1 pulls the nose up, roll +1 rolls right, yaw +1 swings the nose right.
 *
 *   S / ↓  pull up        W / ↑  push down       (like a stick: back is up)
 *   A / ←  roll left      D / →  roll right
 *   Q      yaw left       E      yaw right
 *   R / F  throttle up / down (also mouse wheel)
 *   Shift  afterburner    X      airbrake
 *   Space  cannon         M   missile     G  flares
 *   V      chase / cockpit view    C (hold)  free look    B (hold)  look behind
 *
 * Mouse-aim: click to capture the pointer. The mouse then moves an aim point and the
 * flight computer (`steerToward`) rolls and pulls the aircraft onto it; the keys still
 * work and override it. Left / right mouse fire cannon / missile, middle mouse free-looks.
 *
 * Gamepad (standard mapping): left stick pitch and roll, LB / RB yaw, RT throttle up and
 * afterburner at full press, LT throttle down and airbrake at full press, A cannon,
 * B missile, X flares, Y view, right stick free look, click right stick to look behind.
 */
export class InputSystem implements System {
  /** The shared control state, also reachable from the debug handle. */
  readonly controls = controls;
  private keys = new Set<string>();
  private buttons = new Set<number>();
  private throttle = NEUTRAL_THROTTLE;
  private keyPitch = 0;
  private keyRoll = 0;
  private keyYaw = 0;
  private mouseDX = 0;
  private mouseDY = 0;
  private padView = false;
  private padPin = 0;
  private canvas: HTMLElement | null = null;
  private off: (() => void)[] = [];

  init(ctx: GameContext) {
    this.canvas = ctx.renderer.domElement;
    const on = <K extends keyof WindowEventMap>(target: Window | Document, type: K, fn: (e: WindowEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      target.addEventListener(type, fn as EventListener, opts);
      this.off.push(() => target.removeEventListener(type, fn as EventListener, opts));
    };
    on(window, 'keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (!e.repeat && e.code === 'KeyV') controls.view = controls.view === 'chase' ? 'cockpit' : 'chase';
      this.keys.add(e.code);
      if (!e.repeat && this.down('KeyT') && /^(Digit|Numpad)[0-8]$/.test(e.code)) {
        ctx.clash?.selectPin(Number(e.code.at(-1))-1);
      }
      if (/^(Key[WASD]|Arrow)/.test(e.code)) controls.cursor.active=false;
      controls.device = controls.mouseAim || controls.cursor.active ? 'mouse' : 'keyboard';
      if (e.code === 'Space' || e.code.startsWith('Arrow') || (controls.mouseAim && e.code !== 'Escape' && !e.code.startsWith('F'))) e.preventDefault();
    });
    on(window, 'keyup', (e) => this.keys.delete(e.code));
    on(window, 'blur', () => {
      controls.cursor.active=false;
      this.keys.clear();
      this.buttons.clear();
    });
    on(window, 'mousedown', (e) => {
      const target = e.target as Element | null;
      if (target?.closest?.('button, a, input, select, textarea, label, [data-no-capture]')) return;
      if (e.button === 1) {
        // Middle mouse free-looks whether or not the pointer is captured.
        this.buttons.add(1);
        e.preventDefault();
        return;
      }
      if (!ctx.clash && document.pointerLockElement !== this.canvas) {
        // The first click only captures the pointer, so it does not also fire the cannon.
        void Promise.resolve(this.canvas?.requestPointerLock()).catch(() => {});
        return;
      }
      this.buttons.add(e.button);
      e.preventDefault();
    });
    on(window, 'mouseup', (e) => this.buttons.delete(e.button));
    on(window, 'contextmenu', (e) => {
      if (controls.mouseAim || ctx.clash) e.preventDefault();
    });
    on(window, 'mousemove', (e) => {
      if (ctx.clash && !ctx.clash.paused && !ctx.clash.lobby && ctx.clash.frame.time>=-3 &&
          !ctx.clash.finished && !this.buttons.has(1) && !this.down('KeyC','KeyB')) {
        controls.cursor.active=true;
        controls.cursor.x=e.clientX/window.innerWidth;
        controls.cursor.y=e.clientY/window.innerHeight;
        controls.device='mouse';
        return;
      }
      if (!controls.mouseAim && !this.buttons.has(1) && !this.keys.has('KeyC')) return;
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY;
      if (controls.mouseAim) controls.device = 'mouse';
    });
    on(
      window,
      'wheel',
      (e) => {
        if (!controls.mouseAim) return;
        this.throttle = clamp(this.throttle - Math.sign(e.deltaY) * 0.1, 0, 1);
        e.preventDefault();
      },
      { passive: false },
    );
    on(document, 'pointerlockchange' as keyof WindowEventMap, () => {
      controls.mouseAim = document.pointerLockElement === this.canvas;
      this.buttons.clear();
      this.mouseDX = this.mouseDY = 0;
      if (!controls.mouseAim) controls.device = 'keyboard';
    });
  }

  dispose() {
    this.off.forEach((fn) => fn());
    this.off = [];
  }

  private down(...codes: string[]): boolean {
    return codes.some((c) => this.keys.has(c));
  }

  private axis(neg: string[], pos: string[]): number {
    return (this.down(...pos) ? 1 : 0) - (this.down(...neg) ? 1 : 0);
  }

  fixedUpdate(ctx: GameContext, dt: number) {
    const i = ctx.input;
    controls.routeMap = this.down('KeyT');
    controls.chase = this.down('KeyF');
    const set = controls.settings;
    const look = controls.look;
    const flip = ctx.canyon || ctx.clash || set.invertPitch ? -1 : 1;

    // Keyboard. Digital keys are eased into analogue axes: quick to answer, quicker to let go.
    const ease = (current: number, target: number) => current + (target - current) * damp(target === 0 ? 16 : 9, dt);
    const kp = this.axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']) * flip;
    const kr = this.axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']);
    const ky = this.axis(['KeyQ'], ['KeyE']);
    // Clash already smooths these axes in the shared formation model.
    this.keyPitch = ctx.clash ? kp : ease(this.keyPitch, kp);
    this.keyRoll = ctx.clash ? kr : ease(this.keyRoll, kr);
    this.keyYaw = ease(this.keyYaw, ky);
    if (!ctx.clash) this.throttle = clamp(this.throttle + this.axis(['KeyF'], ['KeyR']) * dt * 0.8, 0, 1);

    let pitch = this.keyPitch;
    let roll = this.keyRoll;
    let yaw = this.keyYaw;
    let throttle = this.throttle;
    let boost = this.down('ShiftLeft', 'ShiftRight');
    let brake = this.down('KeyX');
    let fire = this.down('Space') || this.buttons.has(0);
    let missile = this.down('KeyM') || this.buttons.has(2);
    let flare = this.down('KeyG');
    let lookHeld = this.down('KeyC') || this.buttons.has(1);
    let lookBack = this.down('KeyB');
    let lookYaw = 0;
    let lookPitch = 0;
    let padLook = false;

    // Gamepad.
    const pad = navigator.getGamepads?.().find((g) => g && g.connected && g.mapping === 'standard');
    let pinStep=0;
    if (pad) {
      const dz = set.gamepadDeadzone;
      const b = (n: number) => pad.buttons[n]?.value ?? 0;
      const px = shape(pad.axes[0] ?? 0, dz);
      const py = shape(pad.axes[1] ?? 0, dz);
      const rx = shape(pad.axes[2] ?? 0, dz);
      const ry = shape(pad.axes[3] ?? 0, dz);
      const rt = b(7);
      const lt = b(6);
      const pyaw = (b(5) > 0.5 ? 1 : 0) - (b(4) > 0.5 ? 1 : 0);
      const used = px || py || rx || ry || rt > 0.05 || lt > 0.05 || pyaw || pad.buttons.some((x) => x.pressed);
      if (used) {
        controls.device = 'gamepad';
        controls.cursor.active=false;
      }
      if (controls.device === 'gamepad') {
        // Stick back (positive Y axis) pulls the nose up; stick right rolls right.
        pitch = clamp(pitch + py * flip, -1, 1);
        roll = clamp(roll + px, -1, 1);
        yaw = clamp(yaw + pyaw, -1, 1);
        // Triggers push the throttle up or down from the lever set by keys or wheel, and spring back to it.
        throttle = clamp(this.throttle + rt * (1 - this.throttle) - lt * this.throttle, 0, 1);
        boost ||= rt > 0.92;
        brake ||= lt > 0.92;
        fire ||= b(0) > 0.5;
        missile ||= b(1) > 0.5;
        flare ||= b(2) > 0.5;
        lookBack ||= b(11) > 0.5;
        controls.routeMap ||= b(8) > 0.5;
        controls.chase ||= b(10) > 0.5;
        if (controls.routeMap) pinStep=Number(b(15)>.5)-Number(b(14)>.5);
        if (rx || ry) {
          padLook = true;
          lookYaw = rx * GAMEPAD_LOOK_YAW;
          lookPitch = -ry * GAMEPAD_LOOK_PITCH;
        }
        const view = b(3) > 0.5;
        if (view && !this.padView) controls.view = controls.view === 'chase' ? 'cockpit' : 'chase';
        this.padView = view;
      }
    }

    // Mouse: either free look (while held) or the aim point.
    const sens = set.mouseSensitivity;
    const dx = this.mouseDX * sens;
    const dy = this.mouseDY * sens * (set.invertMouseY ? -1 : 1);
    this.mouseDX = this.mouseDY = 0;
    const p = ctx.player;
    if (lookBack) {
      look.active = true;
      look.yaw += (Math.PI * (look.yaw < 0 ? -1 : 1) - look.yaw) * damp(14, dt);
      look.pitch += (0.1 - look.pitch) * damp(14, dt);
    } else if (padLook) {
      look.active = true;
      look.yaw += (lookYaw - look.yaw) * damp(10, dt);
      look.pitch += (lookPitch - look.pitch) * damp(10, dt);
    } else if (lookHeld) {
      look.active = true;
      // Mouse right looks right, mouse forward looks up.
      look.yaw = clamp(look.yaw + dx, -LOOK_YAW_LIMIT, LOOK_YAW_LIMIT);
      look.pitch = clamp(look.pitch - dy, -LOOK_PITCH_LIMIT, LOOK_PITCH_LIMIT);
    } else {
      look.active = false;
      look.yaw += (0 - look.yaw) * damp(9, dt);
      look.pitch += (0 - look.pitch) * damp(9, dt);
    }

    if (p) {
      const body = q.fromArray(p.flight.quat);
      const stickHeld = kp !== 0 || ky !== 0 || controls.device === 'gamepad';
      if (!controls.mouseAim) {
        controls.aim.copy(body);
      } else {
        if (!look.active) {
          // Mouse right swings the aim right (a negative turn about +Y); mouse forward raises it.
          controls.aim.multiply(q.setFromAxisAngle(Y_AXIS, -dx)).multiply(q.setFromAxisAngle(X_AXIS, -dy));
        }
        // Keep the aim frame's horizon level unless it points nearly straight up or down,
        // so the mouse always moves the aim the way the screen shows.
        const rightY = v.copy(X_AXIS).applyQuaternion(controls.aim).y;
        const upY = v.copy(Y_AXIS).applyQuaternion(controls.aim).y;
        const fwdY = -v.copy(Z_AXIS).applyQuaternion(controls.aim).y;
        const level = clamp((0.96 - Math.abs(fwdY)) * 6, 0, 1);
        controls.aim.multiply(q.setFromAxisAngle(Z_AXIS, -Math.atan2(rightY, upY) * level * damp(3, dt))).normalize();
        // Flying by hand takes over: the aim point then follows the nose so letting go does not snap back.
        if (stickHeld) controls.aim.slerp(q.fromArray(p.flight.quat), damp(8, dt));

        v.set(0, 0, -1).applyQuaternion(controls.aim);
        const dir: Vec3 = [v.x, v.y, v.z];
        steerToward(p.flight, AIRCRAFT[p.aircraft], dir, steering);
        // A gamepad flies by hand: the aim only takes over again once the mouse moves.
        if (controls.device !== 'gamepad') {
          if (kp === 0) pitch = clamp(pitch + steering.pitch, -1, 1);
          if (kr === 0) roll = clamp(roll + steering.roll, -1, 1);
          if (ky === 0) yaw = clamp(yaw + steering.yaw, -1, 1);
        }
      }
    }

    if (ctx.clash) {
      controls.chase &&= ctx.clash.arena;
      if (kp || kr || (controls.chase && !ctx.clash.cues.releaseChase) || ctx.clash.paused || ctx.clash.finished || ctx.clash.lobby) controls.cursor.active=false;
      if (controls.cursor.active) {
        const sensitivity = set.mouseSensitivity / DEFAULTS.mouseSensitivity;
        roll = clamp((controls.cursor.x-.5)*2.6*sensitivity,-1,1);
        pitch = clamp((.5-controls.cursor.y)*2.6*sensitivity*(set.invertMouseY ? -1 : 1),-1,1);
      }
    }
    i.pitch = pitch;
    i.roll = roll;
    if (pinStep && pinStep!==this.padPin) ctx.clash?.cyclePin(pinStep>0 ? 1 : -1);
    this.padPin=pinStep;
    i.yaw = ctx.clash && controls.device!=='gamepad' ? ky : yaw;
    i.throttle = throttle;
    i.boost = boost;
    i.brake = brake;
    i.fire = !ctx.canyon && fire;
    i.missile = !ctx.canyon && missile;
    i.flare = !ctx.canyon && flare;
  }
}
