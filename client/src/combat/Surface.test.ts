import { expect, it } from 'vitest';
import { Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';
import { escarpment } from '../flight/Passages';
import { CASCADES, cliffEdge, heightAt, LAKE_LEVEL, PASSAGES, passagePoint, trenchLine, VIADUCT, type Vec3 } from '@mach/shared';
import { advanceTracer, contact, Ripples, surfaceKind } from './Surface';

it('finds the near edge of a tunnel above water without blocking the opening',()=>{
  const p=PASSAGES[3];
  const shot=(side:number)=>({pos:passagePoint(p,side,0,-p.depth-90),
    vel:[3600*p.sin,0,-3600*p.cos] as Vec3,life:.19});
  expect(advanceTracer(shot(0),.19,13000,true)).toBeUndefined();
  const hit=advanceTracer(shot(-1.45*p.rx),.19,13000,true)!;
  expect(hit).toBeDefined();
  expect(surfaceKind(hit)).toBe('stone');
  const mesh=new Mesh(escarpment(p),new MeshBasicMaterial());
  const {pos,vel}=shot(-1.45*p.rx);
  const ray=new Raycaster(new Vector3(...pos),new Vector3(...vel).normalize());
  const face=ray.intersectObject(mesh)[0];
  expect(new Vector3(...hit).distanceTo(face.point)).toBeLessThan(2);
  mesh.geometry.dispose();
  mesh.material.dispose();
});

it('shows a splash during the last partial frame but not for a miss above the lake', () => {
  const make = (y: number) => ({pos: [trenchLine(13100),y,-13100] as Vec3, vel: [0,-400,-1500] as Vec3, life: .19});
  const diving = make(90), high = make(110);
  expect(advanceTracer(diving,.1)).toBeUndefined();
  expect(surfaceKind(advanceTracer(diving,.1)!)).toBe('water');
  expect(advanceTracer(high,.1)).toBeUndefined();
  expect(advanceTracer(high,.1)).toBeUndefined();
  expect(high.life).toBe(0);
  expect(surfaceKind([471,heightAt(471,-12940),-12940])).toBe('forest');
});

it('locates the visible waterline, cascade wall and steel deck across long render steps', () => {
  const x = trenchLine(13100);
  const wet = contact([x,-15,-13100],[0,-540,0],.1);
  expect(wet[1]).toBeCloseTo(LAKE_LEVEL + .3, 0);
  expect(surfaceKind(wet)).toBe('water');
  for (const f of CASCADES) {
    const wall = contact([cliffEdge(f,f.d)+f.side*24,100,-f.d],[f.side*900,0,0],.1);
    expect(Math.abs(heightAt(wall[0],wall[2])-wall[1])).toBeLessThan(1);
    expect(surfaceKind(wall)).toBe('stone');
  }
  const deck = contact([VIADUCT.x, VIADUCT.y, VIADUCT.z - 50],[0,0,-1050],.1);
  expect(surfaceKind(deck)).toBe('metal');
  expect(deck[2]).toBeCloseTo(VIADUCT.z + 12.3, 0);
});

it('recycles splash rings and removes them after the last wave', () => {
  const pool = new Ripples();
  for (let i = 0; i < 80; i++) pool.add(1,2,1);
  pool.update(.3);
  expect(pool.mesh.count).toBe(32);
  pool.update(2);
  expect(pool.mesh.count).toBe(0);
});
