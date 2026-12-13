import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { cutZ, heightAt, trenchX } from '@mach/shared';
import { ATMOSPHERE_GLSL, OUTPUT_GLSL, atmosphereUniforms, registerSurfaceMaterial } from './atmosphere';

/**
 * Fallen blocks: one photoscanned boulder cluster instanced over talus slopes and canyon floors.
 * Dressing only: nothing here collides, so every block is under 6 m, less than the terrain clearance a pilot must keep anyway.
 */

const CELL = 500;
const RANGE = 1500;
const URL = '/assets/models/terrain/namaqualand_boulders_01_lod1.glb';

const VERT = /* glsl */ `
varying vec3 vWorld;
varying vec3 vNormal;
varying vec2 vUv;
void main() {
  vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  vNormal = normalize(mat3(modelMatrix * instanceMatrix) * normal);
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const FRAG = /* glsl */ `
${ATMOSPHERE_GLSL}
uniform sampler2D uMap;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec2 vUv;
void main() {
  vec3 n = normalize(vNormal);
  vec3 tex = texture2D(uMap, vUv).rgb;
  // The scan gives relief; the colour is the pale sandstone it fell from.
  float l = dot(tex, vec3(0.3333));
  vec3 albedo = mix(vec3(0.6, 0.48, 0.37), vec3(0.7, 0.6, 0.47), smoothstep(0.1, 0.5, l)) * (0.45 + 1.6 * l);
  float shadow = terrainShadow(vWorld.xz, 4.0);
  shadow = mix(shadow, 1.0, step(INNER_HALF, max(abs(vWorld.x), abs(vWorld.z))));
  float nl = max(dot(n, uSunDir), 0.0);
  float up = 0.5 + 0.5 * n.y;
  vec3 ambient = mix(uGroundBounce, uSkyAmbient, up) * (0.7 + 0.5 * up);
  ambient += (uSkyAmbient * 0.65 + uSunColor * vec3(0.5, 0.42, 0.33) * 0.085) * (1.0 - shadow) * 1.3;
  vec3 color = albedo / PI * (uSunColor * nl * shadow + ambient);
  gl_FragColor = vec4(surfaceOutput(color, vWorld), 1.0);
  ${OUTPUT_GLSL}
}
`;

function rng(seed: number): () => number {
  let s = seed | 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) | 0) >>> 0) / 4294967296;
}

interface Spot { x: number; y: number; z: number; size: number; yaw: number; tilt: number }

/** Deterministic placements: canyon floors, then talus slopes found by rejection sampling. */
function placements(density: number): Spot[] {
  const r = rng(4242);
  const spots: Spot[] = [];
  const add = (x: number, z: number, size: number): void => {
    // Nothing rests on a face steeper than talus.
    if (Math.hypot(heightAt(x + 16, z) - heightAt(x - 16, z), heightAt(x, z + 16) - heightAt(x, z - 16)) / 32 > 0.6) return;
    spots.push({ x, y: heightAt(x, z) - size * 0.22, z, size, yaw: r() * 6.283, tilt: (r() - 0.5) * 0.5 });
  };
  const floor = (n: number, at: (t: number) => [number, number], nx: (t: number) => [number, number]): void => {
    for (let i = 0; i < n; i++) {
      const t = r();
      const [cx, cz] = at(t);
      const [ox, oz] = nx(t);
      // Most blocks lie against the wall feet; a few have rolled to the middle.
      const side = r() < 0.5 ? -1 : 1;
      const off = side * (r() < 0.75 ? 55 + 90 * r() : 60 * r());
      const size = 2.5 + 3.5 * Math.pow(r(), 2);
      add(cx + ox * off, cz + oz * off, size);
    }
  };
  floor(Math.round(3200 * density), (t) => { const z = -27000 + 26000 * t; return [trenchX(z), z]; }, () => [1, 0]);
  floor(Math.round(2400 * density), (t) => { const x = -14000 + 34000 * t; return [x, cutZ(x)]; }, () => [0, 1]);
  const want = spots.length + Math.round(7000 * density);
  for (let tries = 0; tries < 400000 && spots.length < want; tries++) {
    const x = (r() - 0.5) * 56000;
    const z = (r() - 0.5) * 56000;
    const h = heightAt(x, z);
    const g = Math.hypot(heightAt(x + 24, z) - heightAt(x - 24, z), heightAt(x, z + 24) - heightAt(x, z - 24)) / 48;
    // Talus: steeper than sand lies, gentler than a cliff.
    if (g < 0.3 || g > 0.6 || h > 520) continue;
    const n = 2 + Math.floor(r() * 6);
    for (let k = 0; k < n; k++) add(x + (r() - 0.5) * 120, z + (r() - 0.5) * 120, 2 + 4 * Math.pow(r(), 2));
  }
  return spots;
}

export class Boulders {
  readonly group = new THREE.Group();
  private cells: Array<{ mesh: THREE.InstancedMesh; x: number; z: number }> = [];
  private material: THREE.ShaderMaterial | null = null;
  private density = -1;
  private geometry: THREE.BufferGeometry | null = null;
  private base = 1;

  constructor(density: number) {
    this.group.name = 'boulders';
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    void loader.loadAsync(URL).then((gltf) => {
      let src: THREE.Mesh | null = null;
      gltf.scene.updateMatrixWorld(true);
      gltf.scene.traverse((o) => { if (!src && (o as THREE.Mesh).isMesh) src = o as THREE.Mesh; });
      if (!src) return;
      const mesh = src as THREE.Mesh;
      const g = mesh.geometry.clone();
      // The scan is quantised to 16-bit integers; bake the node transform into floats.
      const pos = g.getAttribute('position');
      const flat = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) flat.set([pos.getX(i), pos.getY(i), pos.getZ(i)], i * 3);
      g.setAttribute('position', new THREE.BufferAttribute(flat, 3));
      g.applyMatrix4(mesh.matrixWorld);
      g.computeBoundingBox();
      const box = g.boundingBox!;
      const c = box.getCenter(new THREE.Vector3());
      g.translate(-c.x, -box.min.y, -c.z);
      // Unit: one metre of 'size' is the cluster's height.
      this.base = 1 / Math.max(box.max.y - box.min.y, 1e-3);
      this.geometry = g;
      const map = (mesh.material as THREE.MeshStandardMaterial).map;
      this.material = new THREE.ShaderMaterial({
        uniforms: { ...atmosphereUniforms, uMap: { value: map } },
        vertexShader: VERT,
        fragmentShader: FRAG,
        defines: {},
      });
      registerSurfaceMaterial(this.material);
      const d = this.density;
      this.density = -1;
      this.setDensity(d);
    });
    this.density = density;
  }

  setDensity(density: number): void {
    if (!this.geometry || !this.material) { this.density = density; return; }
    if (density === this.density) return;
    this.density = density;
    for (const c of this.cells) { this.group.remove(c.mesh); c.mesh.dispose(); }
    this.cells = [];
    if (density <= 0) return;
    const buckets = new Map<string, Spot[]>();
    for (const s of placements(density)) {
      const key = `${Math.floor(s.x / CELL)},${Math.floor(s.z / CELL)}`;
      let b = buckets.get(key);
      if (!b) buckets.set(key, (b = []));
      b.push(s);
    }
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const v = new THREE.Vector3();
    const sc = new THREE.Vector3();
    for (const [key, list] of buckets) {
      const [ix, iz] = key.split(',').map(Number);
      const mesh = new THREE.InstancedMesh(this.geometry, this.material, list.length);
      let y0 = Infinity, y1 = -Infinity;
      list.forEach((s, i) => {
        e.set(s.tilt, s.yaw, s.tilt * 0.6, 'YXZ');
        q.setFromEuler(e);
        const k = s.size * this.base;
        m.compose(v.set(s.x, s.y, s.z), q, sc.set(k, k, k));
        mesh.setMatrixAt(i, m);
        y0 = Math.min(y0, s.y); y1 = Math.max(y1, s.y + s.size);
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3((ix + 0.5) * CELL, (y0 + y1) / 2, (iz + 0.5) * CELL), Math.hypot(CELL * 0.75, (y1 - y0) / 2) + 60);
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      this.cells.push({ mesh, x: (ix + 0.5) * CELL, z: (iz + 0.5) * CELL });
    }
  }

  /** Shows only the cells near the camera. */
  update(camera: THREE.Camera): void {
    const p = camera.position;
    for (const c of this.cells) c.mesh.visible = Math.hypot(c.x - p.x, c.z - p.z) < RANGE;
  }

  dispose(): void {
    for (const c of this.cells) c.mesh.dispose();
    this.geometry?.dispose();
    this.material?.dispose();
  }
}
