import * as THREE from 'three';
import { WORLD_SIZE, heightAt } from '@mach/shared';
import type { GameContext, System } from '../core/types';

/**
 * Baseline DUST: one static height-field mesh, a sun and distance haze.
 * The world workstream replaces the internals (LOD terrain, sky, structures);
 * the surface must keep matching heightAt() from @mach/shared.
 */
export class DustWorld implements System {
  init(ctx: GameContext) {
    const haze = new THREE.Color(0xd9b98f);
    ctx.scene.background = haze;
    ctx.scene.fog = new THREE.FogExp2(haze, 0.000045);

    const sun = new THREE.DirectionalLight(0xffe2bd, 3.2);
    sun.position.set(-0.6, 0.45, 0.35);
    ctx.scene.add(sun, new THREE.HemisphereLight(0xbfd4ff, 0x8a5a36, 0.9));

    const segments = 512;
    const geo = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, segments, segments);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) pos.setY(i, heightAt(pos.getX(i), pos.getZ(i)));
    geo.computeVertexNormals();
    const terrain = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xb98556, roughness: 0.95 }));
    ctx.scene.add(terrain);
  }
}
