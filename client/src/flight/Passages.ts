import * as THREE from 'three';
import { PASSAGES, faceRelief, heightAt, passageAt, passagePoint, profile, type Passage } from '@mach/shared';
import { ATMOSPHERE_GLSL, OUTPUT_GLSL, atmosphereUniforms, registerSurfaceMaterial } from '../world/atmosphere';
import { strata, STRATA_GLSL, BEDS_GLSL } from '../world/Terrain';

const colors = {
  lime:[0xa09884,0xe4d3b8], slate:[0x727478,0xbcae9d],
  ochre:[0x915b47,0xe5ba91], ice:[0x6095a9,0xc9e2eb],
};

const sides=128;
const faces=22;
const slicesFor=(p:Passage)=>2*Math.ceil(p.depth/18);

// Sweep out from the jet so a turn past a lip can't leave the chase camera
// behind a wall even when the eye itself would be in open air.
export function clearBoom(pivot:THREE.Vector3,eye:THREE.Vector3) {
  const steps=Math.ceil(pivot.distanceTo(eye)/4);
  for (let i=1;i<=steps;i++) {
    const t=i/steps;
    if (passageAt(pivot.x+(eye.x-pivot.x)*t,pivot.y+(eye.y-pivot.y)*t,pivot.z+(eye.z-pivot.z)*t,3))
      return (i-1)/steps;
  }
  return 1;
}

function triangles(p:Passage,step:number) {
  const indices:number[]=[];
  const stride=sides+1;
  let start=0;
  for (const count of [slicesFor(p),faces,slicesFor(p),faces]) {
    for (let row=step;row<=count;row+=step) for (let j=step;j<=sides;j+=step) {
      const i=start+row*stride+j,k=i-step*stride;
      indices.push(k-step,k,i,k-step,i,i-step);
    }
    start+=(count+1)*stride;
  }
  return indices;
}

export function escarpment(p:Passage) {
  const pos:number[]=[], tint:number[]=[];
  const [shade,sun]=colors[p.rock].map(c=>new THREE.Color(c));
  const color=new THREE.Color();
  // Follow the bore, back face, ridge and front face as one closed surface.
  function band(t:number, fraction:number) {
    for (let j=0;j<=sides;j++) {
      const a=2*Math.PI*j/sides;
      const {inner,outer}=profile(p,a,t);
      const r=inner+(outer-inner)*fraction;
      const side=p.rx*r*Math.cos(a), up=p.ry*r*Math.sin(a);
      const grain=Math.sin(side*.094+p.seed+3*t)*Math.sin(up*.146+4*t);
      const crack=Math.abs(Math.sin(7*a+Math.cos(3*a)+t*.65));
      const ledge=Math.sin(.137*up+.037*side+Math.cos(5*a)+.4*grain);
      const relief=faceRelief(p,side,up,fraction);
      const along=t*(p.depth+relief);
      const y=p.y+up;
      const point=passagePoint(p,side,up,along);
      pos.push(...point);
      const above=y-heightAt(point[0],point[2]);
      const brightness=.57+.09*ledge+.1*grain+.04*Math.cos(22*a);
      color.copy(shade).lerp(sun,brightness);
      const light=THREE.MathUtils.smoothstep(Math.abs(t),.45,1);
      color.multiplyScalar(.64+.36*THREE.MathUtils.smoothstep(above,0,55));
      if (!fraction) color.multiplyScalar(.24+.58*light);
      color.multiplyScalar((.84+.16*crack)*(.45+.55*THREE.MathUtils.smoothstep(y,15,90)));
      tint.push(color.r,color.g,color.b);
    }
  }
  const slices=slicesFor(p);
  for (let i=0;i<=slices;i++) band(2*i/slices-1,0);
  for (let i=0;i<=faces;i++) band(1,i/faces);
  for (let i=0;i<=slices;i++) band(1-2*i/slices,1);
  for (let i=0;i<=faces;i++) band(-1,1-i/faces);
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  geo.setAttribute('color',new THREE.Float32BufferAttribute(tint,3));
  geo.setIndex(triangles(p,1));
  geo.computeVertexNormals();
  return geo;
}

// Reuse the full mesh's normals and colours; only the index buffer changes.
export function distantRidge(p:Passage,near:THREE.BufferGeometry) {
  const far=new THREE.BufferGeometry();
  for (const key of ['position','normal','color']) far.setAttribute(key,near.getAttribute(key));
  far.setIndex(triangles(p,2));
  return far;
}

export function cliffMaterial(map:THREE.Texture,normalMap:THREE.Texture) {
  const rock=new THREE.ShaderMaterial({
    vertexColors:true,
    uniforms:{...atmosphereUniforms,uRock:{value:map},uGrain:{value:normalMap},uStrata:{value:strata}},
    vertexShader: /* glsl */ `
      varying vec3 P, N, tint;
      void main(){
        P=(modelMatrix*vec4(position,1.)).xyz;
        N=normal;
        tint=color;
        gl_Position=projectionMatrix*viewMatrix*vec4(P,1.);
      }`,
    fragmentShader: /* glsl */ `
      ${ATMOSPHERE_GLSL}
      ${STRATA_GLSL}
      ${BEDS_GLSL}
      uniform sampler2D uRock,uGrain;
      varying vec3 P, N, tint;
      float cliff(vec3 p,vec3 w) {
        vec3 scan=texture2D(uRock,p.zy).rgb*w.x+texture2D(uRock,p.xz).rgb*w.y+texture2D(uRock,p.xy).rgb*w.z;
        return dot(scan,vec3(.3,.54,.16));
      }
      void main(){
        vec3 n=normalize(N);
        vec3 w=n*n; w*=w; w/=dot(w,vec3(1.));
        float relief=cliff(P/370.,w);
        float detail=cliff(P/44.,w);
        float bedding=texture2D(uNoiseTex,P.xz/640.+.37).g;
        float streak=texture2D(uNoiseTex,vec2(dot(P.xz,vec2(.7071))/90.,P.y/1400.)).a;
        vec3 dx=dFdx(P),dy=dFdy(P);
        vec2 bed=weathering(P,bedding,streak,max(abs(dx.y),abs(dy.y)),1.-w.y);
        vec3 formation=strataColor(P,14.*(bedding-.5));
        float light=clamp(.19+4.2*relief+2.6*detail,.24,1.82)*bed.x;
        vec3 base=tint*light*mix(vec3(1.),formation/vec3(.55,.45,.36),.68);
        float moss=smoothstep(.26,.84,n.y)*smoothstep(.2,.72,bedding)*(1.-smoothstep(430.,840.,P.y));
        base=mix(base,vec3(.12,.165,.064)*light,moss);
        float snow=smoothstep(760.,970.,P.y-490.*(1.-n.y)+140.*(bedding-.5));
        base=mix(base,vec3(.84,.90,.95)*(.79+.35*bedding),snow);
        float nearWeight=1.-smoothstep(80.,410.,distance(P,cameraPosition));
        if (nearWeight>0.) {
          vec2 a=textureGrad(uGrain,P.zy/14.,dx.zy/14.,dy.zy/14.).xy*2.-1.;
          vec2 b=textureGrad(uGrain,P.xy/14.,dx.xy/14.,dy.xy/14.).xy*2.-1.;
          vec3 grain=vec3(0.,a.y,a.x)*w.x+vec3(b,0.)*w.z;
          n=normalize(n+.67*nearWeight*(grain-n*dot(grain,n)));
        }
        n=normalize(n+vec3(0.,.34*clamp(bed.y,-1.,1.)*(1.-w.y),0.));
        float lit=smoothstep(-15.,15.,P.y-shadowCeiling(P.xz));
        vec3 ambient=mix(uGroundBounce,uSkyAmbient,.5+.5*n.y);
        ambient+=uSkyAmbient*(1.-lit)*.85;
        vec3 sun=uSunColor*max(0.,dot(n,uSunDir))*lit;
        gl_FragColor=vec4(surfaceOutput(base*(ambient+sun)/PI,P),1.);
        ${OUTPUT_GLSL}
      }`,
  });
  registerSurfaceMaterial(rock);
  return rock;
}

export function* addPassages(scene:THREE.Scene,rock:THREE.Material) {
  for (const p of PASSAGES) {
    const lod=new THREE.LOD();
    lod.name=p.name;
    lod.position.set(p.x,p.y,p.z);
    const near=escarpment(p);
    for (const geometry of [near,distantRidge(p,near)]) {
      const mesh=new THREE.Mesh(geometry,rock);
      mesh.position.copy(lod.position).negate();
      lod.addLevel(mesh,geometry===near ? 0 : 2400,.12);
    }
    scene.add(lod);
    yield;
  }
}
