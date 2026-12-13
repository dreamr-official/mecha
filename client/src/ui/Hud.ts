import type { GameContext, System } from '../core/types';

/** Baseline readout. The interface workstream replaces this with the real HUD and menus. */
export class Hud implements System {
  private el = document.createElement('div');
  private frames = 0;
  private since = 0;
  private fps = 0;

  init() {
    this.el.className = 'hud-readout';
    document.getElementById('ui')!.append(this.el);
  }

  update(ctx: GameContext, dt: number) {
    this.frames++;
    this.since += dt;
    if (this.since < 0.2) return;
    this.fps = this.frames / this.since;
    this.frames = this.since = 0;
    const p = ctx.player;
    if (!p) return;
    const speed = Math.hypot(...p.flight.vel);
    this.el.textContent =
      `SPD ${(speed * 3.6).toFixed(0).padStart(4)} KM/H\nALT ${p.flight.pos[1].toFixed(0).padStart(4)} M\n` +
      `G   ${p.flight.g.toFixed(1).padStart(4)}\nAIR ${ctx.entities.size}\nFPS ${this.fps.toFixed(0).padStart(4)}`;
  }
}
