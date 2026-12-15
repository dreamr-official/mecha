import * as THREE from 'three';
import { clamp, heightAt, trenchLine } from '@mach/shared';

// Spaced between the slides. Gulls lift from the lake, dark birds wheel above the ravines.
const roosts = [
  [9280, 1, 7, 148], [12170, -1, 16, 31], [14030, 1, 20, 35],
  [16600, -1, 9, 151], [18620, 1, 12, 88], [20950, -1, 5, 317],
].map(([d, side, count, y]) => ({ d, side, count, y, x: trenchLine(d) }));

export class Flocks {
  private vertices = new THREE.BufferAttribute(new Float32Array(20 * 24 * 3), 3).setUsage(THREE.DynamicDrawUsage);
  readonly mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));

  constructor() {
    this.mesh.geometry.setAttribute('position', this.vertices);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  update(time: number, distance: number) {
    const flock = roosts.find(f => f.d - distance < 900 && f.d - distance > -110);
    this.mesh.visible = !!flock;
    if (!flock) return;
    const { d, side, count, y, x } = flock;
    this.mesh.material.color.setHex(y < 50 ? 0xfff3dd : 0x332f2a);
    let n = 0;
    for (let i = 0; i < count; i++) {
      const phase = i * 17.3;
      const flee = clamp(1 - (d - distance + 50 * Math.sin(phase)) / 565, 0, 1);
      const bank = Math.sin(phase + time * 1.6) * .34;
      const cx = x + side * (8 + i * 2.3 + flee * flee * 44) + 12 * bank;
      const cz = -d + 36 * Math.sin(phase) - flee * 21;
      const cy = Math.max(heightAt(cx,cz) + 8, y + 6 * Math.cos(phase) + flee * (31 + i * .8));
      const flap = .2 + .61 * Math.sin(time * (12 + i % 5) + phase) * (y < 50 ? 1 : .6);
      const size = 1.15 + .26 * Math.sin(i);
      const point = (a: number, b: number, c: number) => {
        this.vertices.setXYZ(n++, cx + size * (a - side*.48*c), cy + size * (b + a*bank), cz + size * (c + side*.48*a));
      };
      for (const sign of [-1, 1]) {
        point(0,0,-.57); point(sign*.14,.12,.12); point(sign*.15,0,.68);
        point(0,0,-.21); point(sign*.68,flap*.54,-.12); point(0,0,.29);
        point(0,0,.29); point(sign*.68,flap*.54,-.12); point(sign*.64,flap*.54,.23);
        point(sign*.68,flap*.54,-.12); point(sign*1.42,flap,.38); point(sign*.64,flap*.54,.23);
      }
    }
    this.vertices.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0,n);
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
