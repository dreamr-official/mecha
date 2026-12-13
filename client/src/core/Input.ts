import { clamp, damp } from '@mach/shared';
import type { GameContext, System } from './types';

/**
 * Keyboard mapping → ctx.input.
 *   W / ↑  nose down      S / ↓  nose up
 *   A / ←  roll left      D / →  roll right
 *   Q      yaw left       E      yaw right
 *   R / F  throttle up / down
 *   Shift  afterburner    X      airbrake
 *   Space  cannon         Ctrl   missile     G  flares
 */
export class InputSystem implements System {
  private keys = new Set<string>();
  private throttle = 0.6;

  init() {
    window.addEventListener('keydown', (e) => {
      this.keys.add(e.code);
      if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  private axis(neg: string[], pos: string[]): number {
    const down = (codes: string[]) => codes.some((c) => this.keys.has(c));
    return (down(pos) ? 1 : 0) - (down(neg) ? 1 : 0);
  }

  update(ctx: GameContext, dt: number) {
    const i = ctx.input;
    const k = damp(12, dt);
    // Smooth digital keys into analogue axes so the aircraft does not snap.
    i.pitch += (this.axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']) - i.pitch) * k;
    i.roll += (this.axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']) - i.roll) * k;
    i.yaw += (this.axis(['KeyQ'], ['KeyE']) - i.yaw) * k;
    this.throttle = clamp(this.throttle + this.axis(['KeyF'], ['KeyR']) * dt * 0.8, 0, 1);
    i.throttle = this.throttle;
    i.boost = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    i.brake = this.keys.has('KeyX');
    i.fire = this.keys.has('Space');
    i.missile = this.keys.has('ControlLeft') || this.keys.has('ControlRight');
    i.flare = this.keys.has('KeyG');
  }
}
