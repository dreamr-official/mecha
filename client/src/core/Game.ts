import * as THREE from 'three';
import { TICK_RATE, neutralInput } from '@mach/shared';
import { EventBus, type GameContext, type System } from './types';

const DT = 1 / TICK_RATE;

/** Owns the renderer and the frame loop; everything else is a System. */
export class Game {
  readonly ctx: GameContext;
  private systems: System[] = [];
  private acc = 0;
  private last = 0;

  constructor(canvas: HTMLCanvasElement) {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Far plane is large: the world is tens of kilometres across.
    const camera = new THREE.PerspectiveCamera(65, 1, 1, 90000);
    this.ctx = {
      renderer, scene: new THREE.Scene(), camera, time: 0,
      input: neutralInput(), player: null, entities: new Map(), events: new EventBus(),
    };
    window.addEventListener('resize', this.resize);
    this.resize();
  }

  add(...systems: System[]): this {
    this.systems.push(...systems);
    return this;
  }

  async start(): Promise<void> {
    for (const s of this.systems) await s.init?.(this.ctx);
    this.last = performance.now();
    this.ctx.renderer.setAnimationLoop(this.frame);
  }

  private resize = () => {
    const { renderer, camera, events } = this.ctx;
    const width = window.innerWidth;
    const height = window.innerHeight;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    events.emit('resize', { width, height });
  };

  private frame = (now: number) => {
    const ctx = this.ctx;
    // A frame queued before a long load can carry a timestamp older than `last`.
    const dt = Math.min(Math.max((now - this.last) / 1000, 0), 0.1);
    this.last = now;
    this.acc += dt;
    while (this.acc >= DT) {
      this.acc -= DT;
      for (const s of this.systems) s.fixedUpdate?.(ctx, DT);
    }
    ctx.time += dt;
    const alpha = this.acc / DT;
    const clash = ctx.clash;
    for (const s of this.systems) s.update?.(ctx, dt, alpha);
    // The hangar hands off after the camera update. Wait for a chase pose before drawing.
    if (clash !== ctx.clash || clash?.holdFrame()) return;
    if (ctx.renderFrame) ctx.renderFrame(dt);
    else ctx.renderer.render(ctx.scene, ctx.camera);
  };
}
