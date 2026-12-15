import * as THREE from 'three';
import { AIRCRAFT, type AircraftId } from '@mach/shared';

// Palette from docs/research/visual-board.md: graphite hulls, bone upper panels, titanium engines.
export const PALETTE = {
  // Tuned in the DUST world: the board's #2B2A2C crushed to a black cut-out against pale sand and haze, so
  // the graphite is lifted to a cool slate and the bone is paler, keeping panel detail readable in shade.
  graphite: 0x474a50,
  bone: 0xddd6c8,
  titanium: 0x8c8a86,
  canopy: 0x3a2a14,
  exhaustCore: 0xeaf6ff,
  exhaustSheath: 0x7fb8ff,
  reheat: 0xff8a3c,
  /** Friendly identity band: cold, like every other light a pilot owns. */
  friendly: 0x8fd6e8,
  /** Hostile identity band: the only saturated warm paint in the sky. */
  hostile: 0xe2452a,
  navLight: 0xf3ecdc,
  tailLight: 0xbff3ea,
};

export interface HullUniforms {
  uDamage: { value: number };
  uStripe: { value: THREE.Color };
  uGraphite: { value: THREE.Color };
  uBone: { value: THREE.Color };
  uTime: { value: number };
}

const loader = new THREE.TextureLoader();
const textures = new Map<string, THREE.Texture>();
function texture(url: string, renderer?: THREE.WebGLRenderer): THREE.Texture {
  let t = textures.get(url);
  if (!t) {
    t = loader.load(url, loaded => renderer?.initTexture(loaded));
    t.flipY = false;
    t.colorSpace = THREE.NoColorSpace;
    t.anisotropy = 8;
    textures.set(url, t);
  }
  return t;
}

function hullMaps(id: AircraftId, renderer?: THREE.WebGLRenderer) {
  return {
    map: texture(`/assets/aircraft/${id}_m.webp`, renderer),
    normalMap: texture(`/assets/aircraft/${id}_n.webp`, renderer),
  };
}

export function preloadHullMaps(renderer: THREE.WebGLRenderer) {
  for (const id of Object.keys(AIRCRAFT) as AircraftId[]) hullMaps(id, renderer);
}

/** Every material that should pick up the sky: they get the fallback environment until the world provides one. */
const reflective = new Set<THREE.MeshStandardMaterial>();
let fallbackEnv: THREE.Texture | null = null;
let usingSceneEnv = false;

function track<T extends THREE.MeshStandardMaterial>(m: T): T {
  reflective.add(m);
  if (!usingSceneEnv) m.envMap = fallbackEnv;
  m.addEventListener('dispose', () => reflective.delete(m));
  return m;
}

/**
 * A small sky to reflect when the world has not set scene.environment: blue-grey zenith,
 * pale dust horizon, dark ground and a hot patch where the sun is.
 */
export function ensureEnvironment(renderer: THREE.WebGLRenderer, scene: THREE.Scene): void {
  if (scene.environment) {
    if (!usingSceneEnv) {
      usingSceneEnv = true;
      for (const m of reflective) {
        m.envMap = null;
        m.needsUpdate = true;
      }
    }
    return;
  }
  if (fallbackEnv || usingSceneEnv) return;
  const sky = new THREE.Scene();
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec3 zenith = vec3(0.23, 0.33, 0.48);
        vec3 horizon = vec3(0.78, 0.74, 0.66);
        vec3 ground = vec3(0.34, 0.28, 0.21);
        vec3 c = d.y > 0.0 ? mix(horizon, zenith, pow(d.y, 0.45)) : mix(horizon, ground, pow(-d.y, 0.3));
        float sun = max(dot(d, normalize(vec3(-0.6, 0.4, 0.35))), 0.0);
        c += vec3(1.0, 0.85, 0.65) * (pow(sun, 600.0) * 60.0 + pow(sun, 12.0) * 0.5);
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  sky.add(new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), mat));
  const pmrem = new THREE.PMREMGenerator(renderer);
  fallbackEnv = pmrem.fromScene(sky, 0.02).texture;
  pmrem.dispose();
  for (const m of reflective) {
    m.envMap = fallbackEnv;
    m.needsUpdate = true;
  }
}

/**
 * Painted hull. One packed texture drives everything: R weathering, G roughness, B bone paint, A identity band.
 * Battle damage is procedural: scorch spreads from noise as `uDamage` rises, with glowing edges.
 */
export function hullMaterial(id: AircraftId): { material: THREE.MeshStandardMaterial; uniforms: HullUniforms } {
  const uniforms: HullUniforms = {
    uDamage: { value: 0 },
    uStripe: { value: new THREE.Color(PALETTE.friendly) },
    uGraphite: { value: new THREE.Color(PALETTE.graphite) },
    uBone: { value: new THREE.Color(PALETTE.bone) },
    uTime: { value: 0 },
  };
  const material = track(new THREE.MeshStandardMaterial({
    ...hullMaps(id),
    normalScale: new THREE.Vector2(1.25, 1.25),
    metalness: 1, roughness: 1, envMapIntensity: 1.25,
  }));
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vObjPos;\nvarying vec3 vObjN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObjPos = position;\nvObjN = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', /* glsl */ `#include <common>
        varying vec3 vObjPos;
        varying vec3 vObjN;
        uniform float uDamage;
        uniform float uTime;
        uniform vec3 uStripe;
        uniform vec3 uGraphite;
        uniform vec3 uBone;
        float machHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        float machNoise(vec3 p) {
          vec3 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(machHash(i), machHash(i + vec3(1, 0, 0)), f.x), mix(machHash(i + vec3(0, 1, 0)), machHash(i + vec3(1, 1, 0)), f.x), f.y),
                     mix(mix(machHash(i + vec3(0, 0, 1)), machHash(i + vec3(1, 0, 1)), f.x), mix(machHash(i + vec3(0, 1, 1)), machHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
        }`)
      .replace('#include <map_fragment>', /* glsl */ `
        vec4 machM = texture2D(map, vMapUv);
        // Bone paint is an upper-surface colour; bellies stay graphite.
        float machBone = machM.b * smoothstep(-0.5, -0.15, normalize(vObjN).y);
        vec3 machBase = mix(uGraphite, uBone, machBone);
        machBase = mix(machBase, uStripe, machM.a);
        machBase *= machM.r;
        float machN = machNoise(vObjPos * 0.55) * 0.65 + machNoise(vObjPos * 2.3) * 0.35;
        float machScorch = smoothstep(1.0 - uDamage * 0.85, 1.08 - uDamage * 0.85, machN + 0.08);
        float machEdge = machScorch * (1.0 - machScorch) * 4.0;
        machBase = mix(machBase, vec3(0.012, 0.011, 0.01), machScorch * 0.93);
        diffuseColor.rgb = machBase;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(roughness * mix(machM.g, 0.95, machScorch), 0.04, 1.0);')
      .replace('#include <metalnessmap_fragment>', /* glsl */ `
        // Graphite is a coated composite, not bare metal: a metallic dark base would reflect nothing and read as a
        // black hole from behind. Paint is dielectric; glossy panels and polished edges lean metallic.
        float machGloss = 1.0 - smoothstep(0.3, 0.62, machM.g);
        float metalnessFactor = metalness * mix(0.22, 0.62, machGloss) * (1.0 - 0.35 * machBone) * (1.0 - 0.8 * machScorch);`)
      .replace('#include <emissivemap_fragment>', /* glsl */ `#include <emissivemap_fragment>
        // Sky sheen at grazing angles separates the dark hull from the terrain behind it.
        float machRim = pow(1.0 - saturate(dot(normalize(vNormal), normalize(vViewPosition))), 4.0);
        totalEmissiveRadiance += vec3(0.42, 0.5, 0.62) * machRim * 0.1 * (1.0 - machScorch);
        // Identity band glows faintly so it reads at dusk; scorch edges smoulder.
        totalEmissiveRadiance += uStripe * machM.a * 0.22;
        float machFlicker = 0.6 + 0.4 * machNoise(vObjPos * 3.0 + uTime * 2.5);
        totalEmissiveRadiance += vec3(1.0, 0.32, 0.06) * machEdge * machFlicker * 1.6 * smoothstep(0.15, 0.6, uDamage);`);
  };
  material.customProgramCacheKey = () => 'mach-hull-2';
  return { material, uniforms };
}

let glass: THREE.MeshStandardMaterial | null = null;
let dark: THREE.MeshStandardMaterial | null = null;
let glow: THREE.MeshStandardMaterial | null = null;

export function sharedMaterial(name: string): THREE.MeshStandardMaterial {
  if (name === 'glass') return (glass ??= track(new THREE.MeshStandardMaterial({ color: PALETTE.canopy, metalness: 1, roughness: 0.06, envMapIntensity: 1.6 })));
  if (name === 'glow') return (glow ??= new THREE.MeshStandardMaterial({ color: 0x050505, emissive: PALETTE.exhaustSheath, emissiveIntensity: 0.1, roughness: 0.9 }));
  return (dark ??= new THREE.MeshStandardMaterial({ color: 0x060606, metalness: 0.3, roughness: 0.8 }));
}

/** Engine nozzle: titanium that heats from cold blue-white to reheat orange. One per aircraft. */
export function nozzleMaterial(): THREE.MeshStandardMaterial {
  return track(new THREE.MeshStandardMaterial({ color: PALETTE.titanium, metalness: 0.95, roughness: 0.34, emissive: PALETTE.reheat, emissiveIntensity: 0, side: THREE.DoubleSide }));
}
