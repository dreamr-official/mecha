import * as THREE from 'three';
import { LAKE_LEVEL, OUTCROPS, clearance, iceDrop, trenchLine } from '@mach/shared';
import { fx, style } from '../combat/Particles';
import { atmosphereUniforms, OUTPUT_GLSL, TRANSPARENT_HAZE_GLSL } from '../world/atmosphere';

const powder = style({ life: 1.3, size0: 4, size1: 31, drag: .6, alpha: .41, r: .69, g: .87, b: 1, lift: -8 });
const palettes = {
  sandstone: [0x9b5132,0xffbc7d], karst: [0x686965,0xe8d8bd],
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
  const sides = basalt ? 6 : ice ? 11 : 36;
  for (const r of section.ribs) {
    if (r.breaks !== falling) continue;
    const length = Math.hypot(r.dx,r.dy), nx = r.dy/length, ny = -r.dx/length;
    const bands = Math.ceil(length/(basalt ? 22 : ice ? 14 : 4));
    for (let j=-4; j<=bands+4; j++) {
      const cap = (j-THREE.MathUtils.clamp(j,0,bands))*Math.PI/8;
      const along = THREE.MathUtils.clamp(j/bands,0,1);
      const offset = Math.sin(cap)*r.radius;
      const layer = Math.sin(j*2.5+r.x);
      for (let k=0; k<=sides; k++) {
        const a = (k%sides)*Math.PI*2/sides+r.x;
        const groove = Math.sin(a*5+r.z+.06*j)*Math.cos(a*3-r.x);
        const detail = Math.sin(7*a+j*3.2);
        const ridge = Math.sin(4*a+.6*Math.sin(3*a)+r.y+.13*j);
        const relief = basalt ? .4*layer : ice ? 2.2*groove+.8*layer+.9*detail :
          1.8*ridge+1.2*groove+.5*layer+.5*detail;
        const radius = Math.cos(cap)*(r.radius+relief);
        const x = r.x+r.dx*along-ny*offset+nx*radius*Math.cos(a);
        const y = r.y+r.dy*along+nx*offset+ny*radius*Math.cos(a);
        positions.push(x,y,r.z+radius*Math.sin(a));
        const seam = Math.sin(y*.34+x*.06+groove);
        const snow = THREE.MathUtils.smoothstep(cap*nx+.23*ny*Math.cos(a),.04,.67);
        const blend = ice ? .34+.22*groove+.13*seam+snow : .51+.17*seam+.12*layer+.15*groove;
        color.copy(dark).lerp(light,THREE.MathUtils.clamp(blend,0,1));
        if (ice) color.multiplyScalar(1.65+snow);
        else color.multiplyScalar(.42+.68*THREE.MathUtils.smoothstep(y,LAKE_LEVEL,LAKE_LEVEL+9+2*seam));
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

// Sample the union of the ribs once, so there is one waterline even where the rocks overlap.
function shoal(section:Section) {
  const geo=new THREE.PlaneGeometry(440,200,88,40).rotateX(-Math.PI/2);
  const pos=geo.getAttribute('position');
  const shore=new Float32Array(pos.count);
  const center=trenchLine(section.d);
  for (let i=0;i<pos.count;i++) {
    shore[i]=clearance(section,center+pos.getX(i),LAKE_LEVEL,pos.getZ(i)-section.d,section.d);
  }
  geo.setAttribute('shore',new THREE.BufferAttribute(shore,1));
  return geo;
}

function breakerMaterial() {
  return new THREE.ShaderMaterial({
    transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetUnits:-2,
    uniforms:atmosphereUniforms,
    vertexShader: /* glsl */ `
      attribute float shore;
      varying float gap;
      varying vec3 P;
      void main() {
        gap=shore;
        P=(modelMatrix*vec4(position,1.)).xyz;
        gl_Position=projectionMatrix*viewMatrix*vec4(P,1.);
      }`,
    fragmentShader: /* glsl */ `
      ${TRANSPARENT_HAZE_GLSL}
      uniform sampler2D uNoiseTex;
      uniform float uTime;
      varying float gap;
      varying vec3 P;
      void main() {
        vec3 surf=texture2D(uNoiseTex,P.xz/78.+uTime*vec2(.013,-.009)).rgb;
        float edge=gap+4.*(surf.g-.5)+1.3*sin(uTime*1.6+P.x*.29);
        float crest=1.-smoothstep(.3,7.,edge);
        float swell=texture2D(uNoiseTex,P.xz/480.+uTime*vec2(.003,-.001)).a;
        float foam=crest*smoothstep(.34,.83,surf.r+.23*surf.b)*smoothstep(.26,.69,swell);
        float shelf=(1.-smoothstep(2.,24.,edge))*.32;
        float fade=1.-smoothstep(650.,1550.,distance(P,cameraPosition));
        vec4 haze=transparentHaze(P,cameraPosition);
        vec3 color=mix(vec3(.018,.33,.29),vec3(1.45,1.83,1.9),foam);
        gl_FragColor=vec4(color*haze.a+haze.rgb,fade*(shelf+.55*foam));
        ${OUTPUT_GLSL}
      }`,
  });
}

export class Outcrops {
  private meshes: { mesh: THREE.Mesh; d: number; falling: boolean; range: number }[] = [];
  private lastDrop = 0;

  *build(scene: THREE.Scene, normalMap: THREE.Texture, stone: THREE.Material) {
    const breakers=breakerMaterial();
    const ice = new THREE.MeshStandardMaterial({ vertexColors:true, normalMap, flatShading:true,
      normalScale:new THREE.Vector2(.35,.35), roughness:.34, emissive:0x0b3445 });
    for (const section of OUTCROPS) {
      if (section.rock==='karst') {
        const water=new THREE.Mesh(shoal(section),breakers);
        water.position.set(trenchLine(section.d),LAKE_LEVEL+.08,-section.d);
        this.meshes.push({mesh:water,d:section.d,falling:false,range:1800});
        scene.add(water);
      }
      for (const falling of [false,true]) {
        if (!section.ribs.some(r => r.breaks===falling)) continue;
        const mesh = new THREE.Mesh(sculpt(section,falling),section.rock==='ice' ? ice : stone);
        mesh.position.set(trenchLine(section.d),0,-section.d);
        this.meshes.push({ mesh, d:section.d, falling, range:4500 });
        scene.add(mesh);
      }
      yield;
    }
  }

  update(distance: number, arenaClock?:number) {
    for (const {mesh,d,falling,range} of this.meshes) {
      const gap = d-distance;
      mesh.visible = gap<range && gap>(arenaClock===undefined ? -320 : -range);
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
