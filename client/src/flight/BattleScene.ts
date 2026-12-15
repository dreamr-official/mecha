import * as THREE from 'three';
import { courseDistance, heightAt, rockfall, ROCKS_PER_SLIDE } from '@mach/shared';
import { fx, style } from '../combat/Particles';
import type { GameContext } from '../core/types';
import { MissionRoute } from './MissionRoute';
import { Outcrops } from './Outcrops';
import { addPassages } from './Passages';

const dust = style({ life: 1.6, size0: 4, size1: 18, r: 0.69, g: 0.52, b: 0.35, alpha: 0.28, drag: 2, lift: 5 });

function stone() {
  const geo = new THREE.IcosahedronGeometry(1, 3);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const a = 0.94 + 0.12 * Math.sin(x * 7 + y * 5) * Math.cos(z * 8) + 0.04 * Math.cos(x * 18 - y * 15);
    p.setXYZ(i, x * a, Math.min(0.72, y * a), z * a);
  }
  geo.computeVertexNormals();
  return geo;
}

export class BattleScene {
  private route: MissionRoute;
  private outcrops: Outcrops;
  private rocks: THREE.InstancedMesh;
  private pose = new THREE.Object3D();
  private last = -1;
  private impacted = new Set<number>();
  private passages?: ReturnType<typeof addPassages>;

  constructor(private ctx: GameContext, readonly arena:boolean) {
    this.route = new MissionRoute(ctx.scene,arena);
    const load = (kind: string) => {
      const map = new THREE.TextureLoader().load(`/assets/textures/cliff_side/cliff_side_${kind}_1k.webp`,
        texture => ctx.renderer.initTexture(texture));
      map.wrapS = map.wrapT = THREE.RepeatWrapping;
      map.repeat.setScalar(3);
      return map;
    };
    const map = load('color');
    map.colorSpace = THREE.SRGBColorSpace;
    const normalMap = load('normal_gl');
    this.outcrops = new Outcrops(ctx.scene,normalMap);
    if (arena) this.passages=addPassages(ctx.scene,map,normalMap);
    const material = new THREE.MeshStandardMaterial({ map, normalMap, roughness: 0.9 });
    this.rocks = new THREE.InstancedMesh(stone(), material, ROCKS_PER_SLIDE);
    this.rocks.count = 0;
    this.rocks.frustumCulled = false;
    ctx.scene.add(this.rocks);
  }

  // Build one mountain per hangar frame. Don't spawn until all collision surfaces are visible.
  prepare() {
    if (this.passages?.next().done) this.passages=undefined;
    return !this.passages;
  }

  update(time: number, round: number, claimed:number) {
    if (time === this.last) return;
    if (time < this.last) this.impacted.clear();
    this.last = time;
    const distance = this.arena ? -this.ctx.player!.flight.pos[2] : courseDistance(time);
    this.route.update(time,round,distance,claimed);
    this.outcrops.update(distance,this.arena ? courseDistance(time) : undefined);
    if (this.arena) return;
    const p = this.pose;
    let n = 0;
    for (const { id, pos: [x,y,z], size } of rockfall(time)) {
      if (this.impacted.has(id)) continue;
      const floor = heightAt(x,z);
      if (y <= floor + size * 0.7 && floor < 70) {
        this.impacted.add(id);
        for (let i = 0; i < 6; i++) fx.particles?.spawn(x, floor + 4, z, Math.cos(i) * 39, 14, Math.sin(i) * 39, dust);
        continue;
      }
      p.position.set(x,y,z);
      p.rotation.set(id + time * 1.8, time + id * 3, time * 1.6);
      p.scale.set(size, size * 0.91, size * 1.08);
      p.updateMatrix();
      this.rocks.setMatrixAt(n++, p.matrix);
    }
    this.rocks.count = n;
    this.rocks.instanceMatrix.needsUpdate = n > 0;
  }
}
