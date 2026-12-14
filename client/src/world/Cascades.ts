import * as THREE from 'three';
import { CASCADES, cliffEdge, LAKE_LEVEL } from '@mach/shared';
import { atmosphereUniforms, OUTPUT_GLSL, TRANSPARENT_HAZE_GLSL } from './atmosphere';
import { fx, style } from '../combat/Particles';

const spray = style({ life: 2.1, size0: 10, size1: 37, r: .74, g: .87, b: .91, alpha: .34, drag: 1, lift: 3 });

function curtain(fall: typeof CASCADES[number]) {
  const geo = new THREE.PlaneGeometry(1, 1, 32, 24);
  const { position, uv } = geo.attributes;
  for (let i = 0; i < position.count; i++) {
    const u = uv.getX(i), t = 1 - uv.getY(i);
    const d = fall.d + (u - .5) * fall.width * (1 + .23 * t * t);
    const inland = 45 * Math.exp(-14 * t) - 49 * t + 2 * Math.sin(u * 23);
    const y = LAKE_LEVEL + fall.drop * (1 - t * t) + 4 - 9 * t;
    position.setXYZ(i, cliffEdge(fall, d) + fall.side * inland, y, -d);
  }
  return geo;
}

const fragment = /* glsl */ `
  ${TRANSPARENT_HAZE_GLSL}
  uniform sampler2D uNoiseTex;
  uniform float uTime;
  varying vec2 vUv;
  varying vec3 vWorld;
  void main() {
    float t = 1. - vUv.y;
    float s = vUv.x + .009 * sin(23.*t + uTime*2.) * t;
    float flow = t - uTime * .15;
    float ribbons = texture2D(uNoiseTex, vec2(s*.073, .25)).r;
    float threads = texture2D(uNoiseTex, vec2(s*.55, flow*.051)).g;
    float spume = texture2D(uNoiseTex, vec2(s*.14, flow*.18)).b;
    float density = ribbons*.6 + threads*.25 + spume*.15;
    float edge = smoothstep(0., .18, min(s,1.-s));
    float a = smoothstep(.21,.56,density + .13*t*t) * edge;
    vec3 water = mix(vec3(.14,.38,.41), vec3(.95,1.1,1.2), smoothstep(.12,.89,density+t*.28));
    vec4 haze = transparentHaze(vWorld,cameraPosition);
    gl_FragColor = vec4(water*haze.a + haze.rgb, a);
    ${OUTPUT_GLSL}
  }
`;

export class Cascades {
  private material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    uniforms: atmosphereUniforms,
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorld;
      void main() {
        vUv = uv;
        vWorld = position;
        gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: fragment,
  });
  readonly meshes = CASCADES.map(f => new THREE.Mesh(curtain(f), this.material));
  private last = 0;

  update(camera: THREE.Camera, time: number) {
    if (time - this.last < .05) return;
    this.last = time;
    for (const fall of CASCADES) {
      if (Math.hypot(camera.position.x - fall.x, camera.position.z + fall.d) > 1200) continue;
      const d = fall.d + (Math.random() - .5) * fall.width;
      fx.particles?.spawn(cliffEdge(fall, d) - fall.side * 51, LAKE_LEVEL + 4, -d, -fall.side * 17, 13, 6, spray);
    }
  }

  dispose() {
    for (const mesh of this.meshes) mesh.geometry.dispose();
    this.material.dispose();
  }
}
