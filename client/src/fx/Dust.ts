import * as THREE from 'three';
import { GRID_SIZE, GRID_SPACING, heightAt } from '@mach/shared';
import type { GameContext, System } from '../core/types';
import { ATMOSPHERE_GLSL, OUTPUT_GLSL, atmosphereUniforms } from '../world/atmosphere';
import { quality, type QualitySettings } from './quality';

/** Prevailing wind, m/s. The dunes were shaped by it, so their slip faces look down-wind. */
export const WIND = new THREE.Vector3(9, 0, 5);

const STREAK_BOX = 220;
const SHEET_BOX = 3200;
const INNER = GRID_SIZE * GRID_SPACING;

const COMMON = /* glsl */ `
${ATMOSPHERE_GLSL}
// Sunlit dust seen from any side: mostly forward-scattered sunlight plus the sky.
vec3 dustRadiance(vec3 p, vec3 viewDir) {
  float sun = smoothstep(-20.0, 20.0, p.y - shadowCeiling(p.xz));
  float forward = 0.55 + 0.9 * pow(max(dot(viewDir, uSunDir), 0.0), 6.0);
  return vec3(0.80, 0.68, 0.52) / PI * (uSunColor * sun * forward + uSkyAmbient * 0.9);
}
`;

/** Grains streaking past a low, fast camera: the cue for speed and height that an empty desert lacks. */
function streakMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...atmosphereUniforms, uCamVel: { value: new THREE.Vector3() }, uWind: { value: WIND }, uGround: { value: 0 }, uAmount: { value: 1 } },
    // The quad is built facing along the view ray, in either winding.
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      ${COMMON}
      attribute vec4 aSeed;
      uniform vec3 uCamVel;
      uniform vec3 uWind;
      uniform float uGround;
      uniform float uAmount;
      varying vec4 vColor;
      varying float vAcross;
      void main() {
        const float B = ${STREAK_BOX.toFixed(1)};
        vec3 gust = uWind * (0.6 + 0.8 * aSeed.w);
        vec3 base = aSeed.xyz * B + gust * uTime;
        vec3 centre = cameraPosition + mod(base - cameraPosition, B) - 0.5 * B;
        vec3 rel = gust - uCamVel;
        float speed = length(rel);
        vec3 along = rel / max(speed, 1e-3);
        float len = clamp(speed / 30.0, 0.25, 22.0);
        vec3 toCam = cameraPosition - centre;
        float dist = length(toCam);
        vec3 side = normalize(cross(along, toCam));
        // Never thinner than about two pixels, or the streak dissolves into aliasing.
        float width = max(0.04, dist * 0.0028);
        vec3 p = centre + along * position.x * len + side * position.y * width;
        float above = centre.y - uGround;
        float a = uAmount * (1.0 - smoothstep(25.0, 190.0, above)) * step(0.0, above);
        a *= 1. - valleyWeight(centre.xz);
        a *= smoothstep(2.0, 9.0, dist) * (1.0 - smoothstep(0.35 * B, 0.5 * B, dist));
        // A streak spreads the same grain over its length.
        a *= 0.8 / (1.0 + 0.08 * len);
        vec4 hz = transparentHaze(centre, cameraPosition);
        vColor = vec4(dustRadiance(centre, -toCam / dist) * hz.a + hz.rgb, a);
        vAcross = position.y;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec4 vColor;
      varying float vAcross;
      void main() {
        float a = vColor.a * (1.0 - abs(vAcross) * 2.0);
        if (a < 0.003) discard;
        gl_FragColor = vec4(vColor.rgb, a);
        ${OUTPUT_GLSL}
      }`,
  });
}

/** Sheets of dust lifted off the ground by gusts, drifting down-wind. */
function sheetMaterial(heightTex: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...atmosphereUniforms, uWind: { value: WIND }, uHeightTex: { value: heightTex } },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      ${COMMON}
      attribute vec4 aSeed;
      uniform vec3 uWind;
      uniform sampler2D uHeightTex;
      varying vec3 vColor;
      varying vec2 vUv;
      varying vec3 vParams; // opacity, noise offset, age
      void main() {
        const float B = ${SHEET_BOX.toFixed(1)};
        vec2 base = aSeed.xy * B + uWind.xz * uTime * (0.7 + 0.6 * aSeed.z);
        vec2 xz = cameraPosition.xz + mod(base - cameraPosition.xz, B) - 0.5 * B;
        float ground = texture2D(uHeightTex, xz / ${INNER.toFixed(1)} + 0.5).r;
        // Gusts come and go: each sheet swells, drifts and thins out again.
        float age = fract(uTime * (0.02 + 0.02 * aSeed.w) + aSeed.z);
        float w = (110.0 + 260.0 * aSeed.w) * (0.7 + 0.6 * age);
        float h = (22.0 + 50.0 * aSeed.z) * (0.5 + age);
        vec3 centre = vec3(xz.x, ground, xz.y);
        vec3 toCam = cameraPosition - centre;
        float dist = length(toCam);
        vec3 right = normalize(vec3(toCam.z, 0.0, -toCam.x));
        vec3 p = centre + right * position.x * w + vec3(0.0, (position.y + 0.5) * h - 1.0, 0.0);
        float a = sin(age * PI) * 0.34;
        a *= 1. - valleyWeight(xz);
        a *= smoothstep(140.0, 420.0, dist) * (1.0 - smoothstep(0.36 * B, 0.5 * B, dist));
        // Patches of calm air between gust fronts.
        a *= smoothstep(0.42, 0.62, texture2D(uNoiseTex, xz / 5200.0 + uTime * 0.0006).r);
        a *= step(max(abs(xz.x), abs(xz.y)), INNER_HALF - 200.0);
        vec4 hz = transparentHaze(centre + vec3(0.0, h * 0.5, 0.0), cameraPosition);
        vColor = dustRadiance(centre + vec3(0.0, h * 0.5, 0.0), -toCam / dist) * hz.a + hz.rgb;
        vUv = position.xy + 0.5;
        vParams = vec3(a, aSeed.x * 7.0 + aSeed.y * 3.0, age);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uNoiseTex;
      uniform float uTime;
      varying vec3 vColor;
      varying vec2 vUv;
      varying vec3 vParams;
      void main() {
        vec2 q = vUv * vec2(1.6, 0.6) + vParams.y;
        float n = texture2D(uNoiseTex, q * 0.11 + vec2(uTime * 0.004, 0.0)).g * 0.65 + texture2D(uNoiseTex, q * 0.37 - vec2(uTime * 0.007, 0.0)).b * 0.35;
        float edge = smoothstep(0.0, 0.3, vUv.x) * smoothstep(1.0, 0.7, vUv.x);
        // Densest at the ground, torn at the top.
        float profile = smoothstep(0.0, 0.06, vUv.y) * (1.0 - smoothstep(0.15 + 0.6 * n, 1.0, vUv.y));
        float a = vParams.x * edge * profile * smoothstep(0.25, 0.7, n + 0.25 * (1.0 - vUv.y));
        if (a < 0.003) discard;
        gl_FragColor = vec4(vColor, a);
        ${OUTPUT_GLSL}
      }`,
  });
}

function quads(count: number, seed: number): THREE.InstancedBufferGeometry {
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  const seeds = new Float32Array(count * 4);
  let s = seed;
  for (let i = 0; i < seeds.length; i++) {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    seeds[i] = (s >>> 0) / 4294967296;
  }
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  geo.instanceCount = count;
  return geo;
}

/**
 * Wind-borne dust: streaks around a low camera and drifting sheets near the ground.
 * Two instanced draw calls; counts follow the quality tier.
 */
export class Dust implements System {
  /** Particles submitted last frame, for the performance overlay. */
  particles = 0;
  private streaks: THREE.Mesh | null = null;
  private sheets: THREE.Mesh | null = null;
  private last = new THREE.Vector3();
  private velocity = new THREE.Vector3();
  private scene!: THREE.Scene;
  private off: (() => void) | null = null;

  init(ctx: GameContext): void {
    this.scene = ctx.scene;
    this.last.copy(ctx.camera.position);
    this.build(quality.settings);
    this.off = quality.onChange((s) => this.build(s));
  }

  private build(s: QualitySettings): void {
    this.clear();
    const make = (count: number, material: THREE.ShaderMaterial, seed: number, order: number) => {
      const mesh = new THREE.Mesh(quads(count, seed), material);
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.renderOrder = order;
      this.scene.add(mesh);
      return mesh;
    };
    if (s.dustStreaks > 0) this.streaks = make(s.dustStreaks, streakMaterial(), 0x2545f491, 2001);
    if (s.dustSheets > 0) {
      const heightTex = this.scene.userData.terrainHeightTex as THREE.Texture | undefined;
      if (heightTex) this.sheets = make(s.dustSheets, sheetMaterial(heightTex), 0x9e3779b9, 2000);
    }
  }

  update(ctx: GameContext, dt: number): void {
    const cam = ctx.camera.position;
    if (!this.sheets && quality.settings.dustSheets > 0 && this.scene.userData.terrainHeightTex) this.build(quality.settings);
    if (dt > 0) {
      this.velocity.subVectors(cam, this.last).divideScalar(dt);
      // A camera cut is not motion.
      if (this.velocity.lengthSq() > 1500 * 1500) this.velocity.set(0, 0, 0);
    }
    this.last.copy(cam);
    const ground = heightAt(cam.x, cam.z);
    const agl = cam.y - ground;
    this.particles = 0;
    if (this.streaks) {
      const u = (this.streaks.material as THREE.ShaderMaterial).uniforms;
      this.streaks.visible = agl < 320;
      (u.uCamVel.value as THREE.Vector3).copy(this.velocity);
      u.uGround.value = ground;
      if (this.streaks.visible) this.particles += quality.settings.dustStreaks;
    }
    if (this.sheets) {
      this.sheets.visible = agl < 2500;
      if (this.sheets.visible) this.particles += quality.settings.dustSheets;
    }
  }

  private clear(): void {
    for (const m of [this.streaks, this.sheets]) {
      if (!m) continue;
      this.scene.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.streaks = this.sheets = null;
  }

  dispose(): void {
    this.off?.();
    this.clear();
  }
}
