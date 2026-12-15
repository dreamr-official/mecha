import { Mesh, MeshBasicMaterial, Raycaster, Scene, Texture, Vector3 } from 'three';
import { LAKE_LEVEL, OUTCROPS, clearance, trenchLine } from '@mach/shared';
import { expect, it, vi } from 'vitest';
import { Outcrops } from './Outcrops';

vi.mock('../combat/Particles',()=>({fx:{},style:(s:unknown)=>s}));

it('keeps the rock relief inside wing clearance and the foam on the waterline',()=>{
  const scene=new Scene();
  const stone=new MeshBasicMaterial();
  const cliffs=new Outcrops();
  expect([...cliffs.build(scene,new Texture(),stone)]).toHaveLength(OUTCROPS.length);
  scene.updateMatrixWorld();
  for (const section of OUTCROPS.filter(o=>o.rock!=='ice')) {
    cliffs.update(section.d,0);
    const parts=scene.children.filter(m=>m.position.z===-section.d) as Mesh[];
    const wall=parts.find(m=>m.material===stone)!;
    const pos=wall.geometry.getAttribute('position');
    const dist=(x:number,y:number,z:number)=>clearance(section,x+wall.position.x,y,z-section.d,0);
    let max=-Infinity;
    for (let i=0;i<pos.count;i++) max=Math.max(max,dist(pos.getX(i),pos.getY(i),pos.getZ(i)));
    expect(max).toBeLessThan(4);
    const water=parts.find(m=>m.geometry.hasAttribute('shore'));
    expect(!!water).toBe(section.rock==='karst');
    if (!water) continue;
    const {position,shore}=water.geometry.attributes;
    for (let i=0;i<position.count;i+=61) {
      expect(shore.getX(i)).toBeCloseTo(dist(position.getX(i),LAKE_LEVEL,position.getZ(i)),3);
    }
    if (section.name==='WATER ARCH') {
      const eye=new Vector3(trenchLine(section.d),80,-section.d+100);
      const ray=new Raycaster(eye,new Vector3(0,0,-1));
      expect(ray.intersectObject(wall)).toHaveLength(0);
      ray.ray.origin.y=160;
      expect(ray.intersectObject(wall)[0].distance).toBeLessThan(100);
    }
  }
});
