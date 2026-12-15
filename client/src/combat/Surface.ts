import * as THREE from 'three';
import { clearance, heightAt, hitsWorld, LAKE_LEVEL, OUTCROPS, overWater, passageAt, stepBullet, STRUCTURES, StructMaterial, structureAt, sweepBlocked, type Vec3 } from '@mach/shared';
import type { ClientEvents } from '../core/types';

export function rockAt(x:number,y:number,z:number, distance:number, arena:boolean) {
  if (arena && passageAt(x,y,z,1)) return true;
  return OUTCROPS.some(o=>Math.abs(z+o.d)<100 && clearance(o,x,y,z,distance)<1);
}

export function advanceTracer(t: { pos: Vec3; vel: Vec3; life: number }, dt: number, distance?:number, arena=false) {
  const travel = Math.min(dt, t.life);
  if (travel <= 0) return;
  const active=stepBullet(t,travel);
  // The simulation skips collision checks on expiry; still draw impacts in that final partial frame.
  const world=!active && (t.life>0 || sweepBlocked(t.pos,t.vel,-travel));
  if (distance===undefined) return world ? contact(t.pos,t.vel,travel) : undefined;
  const steps=Math.ceil(Math.hypot(...t.vel)*travel/8);
  for (let i=1;i<=steps;i++) {
    const s=travel*(i/steps-1);
    if (rockAt(t.pos[0]+t.vel[0]*s,t.pos[1]+t.vel[1]*s,t.pos[2]+t.vel[2]*s,distance,arena))
      return contact(t.pos,t.vel,travel,distance,arena);
  }
  if (world) return contact(t.pos,t.vel,travel);
}

/** Back up to the visible surface, not the end of a long render frame inside the cliff. */
export function contact(pos: Vec3, vel: Vec3, dt: number, distance?:number, arena=false): Vec3 {
  const steps = Math.ceil(Math.hypot(...vel) * dt / 4);
  const at = (t: number): Vec3 => [pos[0] + vel[0]*t, pos[1] + vel[1]*t, pos[2] + vel[2]*t];
  const solid=(p:Vec3)=>hitsWorld(...p,.3) || (distance!==undefined && rockAt(...p,distance,arena));
  let lo = -dt;
  for (let i = 1; i <= steps; i++) {
    let hi = dt * (i / steps - 1);
    if (solid(at(hi))) {
      for (let j = 0; j < 6; j++) {
        const mid = (lo + hi) / 2;
        if (solid(at(mid))) hi = mid;
        else lo = mid;
      }
      return at(lo);
    }
    lo = hi;
  }
  return pos;
}

export function surfaceKind([x,y,z]: Vec3): ClientEvents['surface']['kind'] {
  const part = STRUCTURES[structureAt(x,y,z,5)];
  if (part) return [StructMaterial.Ivory, StructMaterial.Steel, StructMaterial.Rust, StructMaterial.Soot].includes(part.material) ? 'metal' : 'stone';
  if (y<LAKE_LEVEL+2 && overWater(x,z)) return 'water';
  if (z < -11600 && z > -22000 && y < 550 && y > 27 &&
    Math.hypot(heightAt(x+5,z)-y, heightAt(x,z+5)-y) < 6) return 'forest';
  return 'stone';
}

/** A fixed pool shared by splashes, wrecks and wakes. */
export class Ripples {
  private rings = Array.from({length: 32}, () => ({x: 0, z: 0, age: 2, scale: 1}));
  private next = 0;
  private pose = new THREE.Matrix4();
  private color = new THREE.Color();
  readonly mesh = new THREE.InstancedMesh(new THREE.RingGeometry(.93, 1, 48).rotateX(-Math.PI/2),
    new THREE.MeshBasicMaterial({ color: 0xd2faff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: .55 }), this.rings.length);

  constructor() {
    this.mesh.frustumCulled = false;
    this.mesh.setColorAt(0, this.color);
    this.mesh.count = 0;
  }

  add(x: number, z: number, scale: number) {
    for (const age of [0, -.21]) {
      Object.assign(this.rings[this.next], {x, z, scale, age});
      this.next = (this.next + 1) % this.rings.length;
    }
  }

  update(dt: number) {
    let count = 0;
    for (const r of this.rings) {
      if (r.age >= 1.6) continue;
      r.age += dt;
      if (r.age <= 0 || r.age >= 1.6) continue;
      const radius = (2 + 20 * r.age) * r.scale;
      this.pose.makeScale(radius,1,radius).setPosition(r.x, LAKE_LEVEL + .32, r.z);
      this.mesh.setMatrixAt(count, this.pose);
      this.mesh.setColorAt(count++, this.color.setScalar(3 * (1 - r.age/1.6)**2));
    }
    this.mesh.count = count;
    if (count) this.mesh.instanceMatrix.needsUpdate = this.mesh.instanceColor!.needsUpdate = true;
  }
}
