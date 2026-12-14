import * as THREE from 'three';
import { heightAt, SUN_DIR, trenchX } from '@mach/shared';
import { ATMOSPHERE_GLSL, atmosphereUniforms, OUTPUT_GLSL, registerSurfaceMaterial } from './atmosphere';

const WIDTH = 1024, HEIGHT = 2048, STEP = 6;
export const forestBounds = new THREE.Vector4(-1700, -23000, WIDTH * STEP, HEIGHT * STEP);

// Four spruce silhouettes. Each bough has its own droop, gaps and sunlit tips.
function canopy(random: () => number) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const g = canvas.getContext('2d')!;
  for (let tree = 0; tree < 4; tree++) {
    const x = tree * 128 + 64;
    g.fillStyle = '#49382d';
    g.fillRect(x - 2, 18, 4, 238);
    for (let i = 0; i < 175; i++) {
      const t = random();
      const y = 5 + t * (190 + tree * 9);
      const lean = random() < .5 ? -1 : 1;
      const length = (3 + 49 * t ** .83) * (.4 + .6 * random());
      const droop = 2 + random() * 16;
      const light = .55 + .42 * random() + .2 * (1 - t);
      g.strokeStyle = `rgb(${100 * light},${130 * light},${88 * light})`;
      g.lineWidth = 1.1 + t * 1.8;
      g.beginPath();
      for (let k = 0; k < 24; k++) {
        const u = k / 24;
        const px = x + lean * length * u, py = y + droop * u;
        g.moveTo(px, py);
        g.lineTo(px + lean * (2 + 6 * random()), py - random() * (4 + 12 * t));
      }
      g.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const vertex = /* glsl */ `
  attribute vec4 aTree;
  varying vec2 vUv;
  varying vec3 vWorld;
  varying float vShade;
  void main() {
    vec3 base = aTree.xyz;
    float seed = fract(aTree.w * 41.);
    vUv = vec2((uv.x + floor(seed * 4.)) * .25, uv.y);
    vShade = (.65 + .8 * fract(seed * 7.)) * (.36 + .9 * uv.y);
    vec3 toEye = cameraPosition - base;
    vec3 side = normalize(vec3(toEye.z, 0., -toEye.x) + vec3(.0001,0.,0.));
    float size = aTree.w * (1. - smoothstep(1700., 2650., length(toEye)));
    vWorld = base + size * (side * position.x * (.32 + .17 * seed) + vec3(0., uv.y, 0.));
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.);
  }
`;

const fragment = /* glsl */ `
  ${ATMOSPHERE_GLSL}
  uniform sampler2D uTree;
  varying vec2 vUv;
  varying vec3 vWorld;
  varying float vShade;
  void main() {
    vec4 leaf = texture2D(uTree, vUv);
    if (leaf.a < .43) discard;
    float lit = terrainShadow(vWorld.xz, 10.);
    vec3 light = uSkyAmbient + uSunColor * (.11 + lit * .37);
    vec3 color = leaf.rgb * light * vShade / PI;
    gl_FragColor = vec4(surfaceOutput(color, vWorld), 1.);
    ${OUTPUT_GLSL}
  }
`;

export class Forest {
  readonly group = new THREE.Group();
  readonly shade: THREE.DataTexture;
  private material: THREE.ShaderMaterial;
  private cells: THREE.Mesh<THREE.InstancedBufferGeometry>[] = [];

  constructor() {
    let seed = 582;
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    this.material = new THREE.ShaderMaterial({
      vertexShader: vertex, fragmentShader: fragment,
      uniforms: { ...atmosphereUniforms, uTree: { value: canopy(random) } },
    });
    registerSurfaceMaterial(this.material);

    const shadows = new Uint8Array(WIDTH * HEIGHT);
    const batches = new Map<number, number[]>();
    for (let grove = 0; grove < 1250; grove++) {
      const z0 = -11600 - random() * 10400;
      const x0 = trenchX(z0) + (random() < .5 ? 1 : -1) * (95 + 770 * random() ** 1.6);
      const scale = 12 + 19 * random();
      for (let i = 0; i < 80; i++) {
        const x = x0 + (random() - .5) * 165, z = z0 + (random() - .5) * 255;
        const y = heightAt(x, z);
        if (y < 27 || y > 550 || Math.abs(x - trenchX(z)) < 85) continue;
        const slope = Math.hypot(heightAt(x + 5, z) - y, heightAt(x, z + 5) - y);
        if (slope > 4.3) continue;
        const h = scale * (.58 + .68 * random());
        const cell = Math.floor(x / 600) + 100 * Math.floor(z / 600);
        const batch = batches.get(cell) ?? [];
        batch.push(x, y - 1.6, z, h);
        batches.set(cell, batch);
        // Bake contact and the elongated shadow along the fixed afternoon sun.
        for (let k = 0; k < h; k += 2) {
          const u = Math.floor((x - forestBounds.x - SUN_DIR[0] * k / SUN_DIR[1]) / STEP);
          const v = Math.floor((z - forestBounds.y - SUN_DIR[2] * k / SUN_DIR[1]) / STEP);
          const index = v * WIDTH + u;
          shadows[index] = Math.max(shadows[index], 250 - 170 * k / h);
        }
      }
    }
    this.shade = new THREE.DataTexture(shadows, WIDTH, HEIGHT, THREE.RedFormat);
    this.shade.magFilter = THREE.LinearFilter;
    this.shade.minFilter = THREE.LinearMipmapLinearFilter;
    this.shade.generateMipmaps = this.shade.needsUpdate = true;
    const plane = new THREE.PlaneGeometry();
    for (const batch of batches.values()) {
      const geo = new THREE.InstancedBufferGeometry();
      geo.setIndex(plane.index);
      geo.setAttribute('position', plane.attributes.position);
      geo.setAttribute('uv', plane.attributes.uv);
      geo.setAttribute('aTree', new THREE.InstancedBufferAttribute(new Float32Array(batch), 4));
      geo.instanceCount = batch.length / 4;
      const box = new THREE.Box3();
      const p = new THREE.Vector3();
      for (let i = 0; i < batch.length; i += 4) box.expandByPoint(p.fromArray(batch, i));
      geo.boundingSphere = box.expandByScalar(42).getBoundingSphere(new THREE.Sphere());
      const mesh = new THREE.Mesh(geo, this.material);
      this.cells.push(mesh);
      this.group.add(mesh);
    }
  }

  update(camera: THREE.Camera) {
    for (const cell of this.cells) cell.visible = cell.geometry.boundingSphere!.distanceToPoint(camera.position) < 2650;
  }

  dispose() {
    for (const cell of this.cells) cell.geometry.dispose();
    this.material.uniforms.uTree.value.dispose();
    this.material.dispose();
    this.shade.dispose();
  }
}
