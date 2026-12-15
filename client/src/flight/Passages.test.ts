import { Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';
import { PASSAGES, passageAt, passagePoint } from '@mach/shared';
import { expect, it } from 'vitest';
import { clearBoom, distantRidge, escarpment } from './Passages';

for (const p of PASSAGES) {
  it(`${p.name} draws the near face from either direction and the wall from inside`,()=>{
    const mesh=new Mesh(escarpment(p),new MeshBasicMaterial());
    const far=distantRidge(p,mesh.geometry);
    expect(far.index!.count).toBe(mesh.geometry.index!.count/4);
    expect(far.attributes.normal).toBe(mesh.geometry.attributes.normal);
    expect(Math.max(...far.index!.array)).toBe(far.attributes.position.count-1);
    const at=(side:number,d:number)=>new Vector3(...passagePoint(p,side,0,d));
    expect(clearBoom(at(0,0),at(0,40))).toBe(1);
    const pivot=at(.75*p.rx,0), eye=at(1.3*p.rx,0);
    const boom=clearBoom(pivot,eye);
    expect(boom).toBeLessThan(1);
    expect(boom).toBeGreaterThan(0);
    const view=pivot.lerp(eye,boom);
    expect(passageAt(view.x,view.y,view.z,3)).toBeUndefined();
    for (const sign of [-1,1]) {
      const forward=new Vector3(p.sin,0,-p.cos).multiplyScalar(sign);
      const start=-sign*(p.depth+100);
      const eye=new Raycaster(at(0,start),forward);
      expect(eye.intersectObject(mesh)).toHaveLength(0);
      eye.ray.origin.copy(at(sign*p.rx*1.3,start));
      const near=eye.intersectObject(mesh)[0];
      const distant=eye.intersectObject(new Mesh(far,mesh.material))[0];
      expect(Math.abs(distant.distance-near.distance)).toBeLessThan(3);
      expect(near.distance).toBeGreaterThan(70);
      expect(near.distance).toBeLessThan(101);
      const outside=eye.ray.at(near.distance-5,new Vector3());
      const inside=eye.ray.at(near.distance+5,new Vector3());
      expect(passageAt(outside.x,outside.y,outside.z)).not.toBe(p);
      expect(passageAt(inside.x,inside.y,inside.z)).toBe(p);
      eye.set(at(0,0),new Vector3(p.cos,0,p.sin).multiplyScalar(sign));
      const wall=eye.intersectObject(mesh)[0];
      expect(wall.distance/p.rx).toBeGreaterThan(.84);
      expect(wall.distance/p.rx).toBeLessThan(1.16);
    }
    mesh.geometry.dispose();
    far.dispose();
    mesh.material.dispose();
  });
}
