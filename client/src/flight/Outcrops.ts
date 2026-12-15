import * as THREE from 'three';
import { OUTCROPS, iceDrop, trenchLine } from '@mach/shared';
import { fx, style } from '../combat/Particles';

const powder = style({ life: 1.3, size0: 4, size1: 31, drag: .6, alpha: .41, r: .69, g: .87, b: 1, lift: -8 });
const palettes = {
  sandstone: [0x9b5132,0xffbc7d], karst: [0x525b46,0xe7d5b1],
  basalt: [0x343543,0x858785], ice: [0x0b91b1,0xddffff],
};
type Section = typeof OUTCROPS[number];

// Sweep broken rings along the same axes as the collision capsules. Keep
// ridges shallow relative to wing clearance and bake strata into vertex colours.
function sculpt(section: Section, falling: boolean) {
  const positions: number[] = [], colors: number[] = [], uv: number[] = [], indices: number[] = [];
  const [dark,light] = palettes[section.rock].map(c => new THREE.Color(c));
  const color = new THREE.Color();
  const basalt = section.rock === 'basalt', ice = section.rock === 'ice';
  const sides = basalt ? 6 : ice ? 11 : 22;
  for (const r of section.ribs) {
    if (r.breaks !== falling) continue;
    const length = Math.hypot(r.dx,r.dy), nx = r.dy/length, ny = -r.dx/length;
    const bands = Math.ceil(length/(basalt ? 22 : ice ? 14 : 6));
    for (let j=-4; j<=bands+4; j++) {
      const cap = (j-THREE.MathUtils.clamp(j,0,bands))*Math.PI/8;
      const along = THREE.MathUtils.clamp(j/bands,0,1);
      const offset = Math.sin(cap)*r.radius;
      const layer = Math.sin(j*2.5+r.x);
      for (let k=0; k<=sides; k++) {
        const a = (k%sides)*Math.PI*2/sides+r.x;
        const groove = Math.sin(a*5+r.z+.06*j)*Math.cos(a*3-r.x);
        const detail = Math.sin(7*a+j*3.2);
        const radius = Math.cos(cap)*(r.radius + (basalt ? .4*layer : 2.2*groove+.8*layer+.9*detail));
        const x = r.x+r.dx*along-ny*offset+nx*radius*Math.cos(a);
        const y = r.y+r.dy*along+nx*offset+ny*radius*Math.cos(a);
        positions.push(x,y,r.z+radius*Math.sin(a));
        const seam = Math.sin(y*.34+x*.06+groove);
        const snow = THREE.MathUtils.smoothstep(cap*nx+.23*ny*Math.cos(a),.04,.67);
        const blend = ice ? .34+.22*groove+.13*seam+snow : .51+.17*seam+.12*layer+.15*groove;
        color.copy(dark).lerp(light,THREE.MathUtils.clamp(blend,0,1));
        if (ice) color.multiplyScalar(1.65+snow);
        else color.multiplyScalar(.57+.55*THREE.MathUtils.smoothstep(y,20,85));
        colors.push(color.r,color.g,color.b);
        uv.push(k/sides*r.radius*.04,(length*along+offset)*.009);
        if (j===-4 || !k) continue;
        const i = positions.length/3-1, prev = i-sides-1;
        indices.push(prev-1,i-1,i,prev-1,i,prev);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export class Outcrops {
  private meshes: { mesh: THREE.Mesh; d: number; falling: boolean }[] = [];
  private lastDrop = 0;

  constructor(scene: THREE.Scene, normalMap: THREE.Texture) {
    const stone = new THREE.MeshStandardMaterial({ vertexColors:true, normalMap, roughness:.91 });
    const ice = new THREE.MeshStandardMaterial({ vertexColors:true, normalMap, flatShading:true,
      normalScale:new THREE.Vector2(.35,.35), roughness:.34, emissive:0x0b3445 });
    for (const section of OUTCROPS) {
      for (const falling of [false,true]) {
        if (!section.ribs.some(r => r.breaks===falling)) continue;
        const mesh = new THREE.Mesh(sculpt(section,falling),section.rock==='ice' ? ice : stone);
        mesh.position.set(trenchLine(section.d),0,-section.d);
        this.meshes.push({ mesh, d:section.d, falling });
        scene.add(mesh);
      }
    }
  }

  update(distance: number, arenaClock?:number) {
    for (const {mesh,d,falling} of this.meshes) {
      const gap = d-distance;
      mesh.visible = gap<2200 && gap>(arenaClock===undefined ? -320 : -2200);
      if (!falling) continue;
      const drop = iceDrop(d-(arenaClock ?? distance));
      mesh.position.y = -drop;
      if (drop>this.lastDrop && drop<324) {
        for (let i=0; i<2; i++) {
          const angle = drop*1.7+i*3;
          fx.particles?.spawn(mesh.position.x-34+34*Math.cos(angle),393-drop,-d+34*Math.sin(angle),
            Math.cos(angle)*22,-10-Math.sqrt(drop)*2,Math.sin(angle)*22,powder);
        }
      }
      this.lastDrop = drop;
    }
  }
}
