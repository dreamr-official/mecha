import * as THREE from 'three';
import { AIRCRAFT } from '@mach/shared';
import { fx, fxQuality, PARTICLE_LIMIT, Particles } from '../combat/Particles';
import { quality } from '../fx/quality';
import type { GameContext, System } from '../core/types';
import { preloadAircraft, viewOf } from './createAircraft';
import { DistantMarkers } from './DistantMarkers';
import { ensureEnvironment } from './materials';

const sun = new THREE.Vector3();

/** Animates every aircraft from its flight state and owns the shared particle buffer. */
export class AircraftSystem implements System {
  private off: (() => void)[] = [];
  private markers = new DistantMarkers();

  init(ctx: GameContext) {
    const particles = fx.particles = new Particles(PARTICLE_LIMIT.ultra);
    const apply = () => {
      fx.quality = fxQuality(quality.settings.tier);
      particles.setLimit(PARTICLE_LIMIT[quality.settings.tier]);
    };
    apply();
    this.off.push(quality.onChange(apply));
    ctx.scene.add(fx.particles.mesh);
    ctx.scene.add(this.markers.points);
    void preloadAircraft();
    // In a room every other aircraft is an opponent: warm paint, lights and marker.
    this.off.push(ctx.events.on('entityAdded', (e) => { if (e.snapshot) viewOf(e.object)?.setHostile(true); }));
    this.off.push(ctx.events.on('entityRemoved', (e) => viewOf(e.object)?.dispose()));
    this.off.push(ctx.events.on('game', (e) => {
      if (e.type === 'spawn') {
        const ent = ctx.entities.get(e.id);
        if (ent) viewOf(ent.object)?.reset();
      }
    }));
  }

  update(ctx: GameContext, dt: number) {
    ensureEnvironment(ctx.renderer, ctx.scene);
    for (const e of ctx.entities.values()) {
      const view = viewOf(e.object);
      if (!view) continue;
      view.damage = 1 - Math.max(0, e.hp) / AIRCRAFT[e.aircraft].hp;
      view.update(e.flight, ctx.time, dt);
    }
    this.markers.update(ctx);
    // Light smoke from whatever the world uses as its sun.
    ctx.scene.traverseVisible((o) => {
      const light = o as THREE.DirectionalLight;
      if (light.isDirectionalLight) fx.particles!.setSun(sun.copy(light.position).sub(light.target.position), light.color);
    });
    fx.particles!.update(ctx.time, ctx.scene, ctx.camera);
  }

  /** Triangles and draw calls per aircraft, for the performance overlay. */
  stats(ctx: GameContext) {
    return [...ctx.entities.values()].map((e) => ({ id: e.id, aircraft: e.aircraft, ...viewOf(e.object)?.stats }));
  }

  dispose() {
    this.off.forEach((f) => f());
    this.markers.dispose();
  }
}
