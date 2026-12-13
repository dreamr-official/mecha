import * as THREE from 'three';
import { TRANSPARENT_HAZE_GLSL, hazeUniforms } from '../world/atmosphere';
import { EXPOSURE } from '../fx/PostFX';
import type { QualityTier } from '../fx/quality';

/**
 * The scene is lit in physical units and the post chain multiplies it by EXPOSURE. Effects are authored
 * in display units, so they are scaled up to land where they were authored; emitters go further so they bloom.
 */
export const HDR_GAIN = 1 / EXPOSURE;
export const GLOW_GAIN = HDR_GAIN * 1.4;

/** How one particle looks and moves. All fields are read at spawn time; nothing is updated per frame on the CPU. */
export interface ParticleStyle {
  life: number;
  /** Radius at birth and at death (m). */
  size0: number;
  size1: number;
  r: number;
  g: number;
  b: number;
  alpha: number;
  /** Velocity damping (1/s). */
  drag: number;
  /** Vertical acceleration (m/s²): negative falls, positive rises like hot smoke. */
  lift: number;
  /** 0 = lit smoke that hides what is behind it, 1 = pure light. */
  glow: number;
  /** Seconds of motion streak, for sparks. 0 = round billboard. */
  streak: number;
  /** 0 soft puff, 1 ring (shock wave), 2 hard dot. */
  shape: number;
}

export const style = (s: Partial<ParticleStyle>): ParticleStyle => ({
  life: 1, size0: 1, size1: 1, r: 1, g: 1, b: 1, alpha: 1, drag: 0, lift: 0, glow: 0, streak: 0, shape: 0, ...s,
});

const STRIDE = 20;

const vertex = /* glsl */ `
${TRANSPARENT_HAZE_GLSL}
attribute vec4 aStart;
attribute vec4 aVel;
attribute vec4 aShape;
attribute vec4 aColor;
attribute vec4 aMisc;
uniform float uTime;
varying vec2 vUv;
varying vec4 vColor;
varying vec4 vInfo; // age 0..1, glow, shape, seed
varying float vDepth;
varying float vSize;
varying vec4 vHaze;

void main() {
  float age = uTime - aStart.w;
  float life = aVel.w;
  float t = age / max(life, 1e-4);
  if (life <= 0.0 || t < 0.0 || t >= 1.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float k = aShape.z;
  float e = k > 1e-3 ? (1.0 - exp(-k * age)) / k : age;
  float lift = aShape.w;
  vec3 p = aStart.xyz + aVel.xyz * e + vec3(0.0, 0.5 * lift * age * age, 0.0);
  vec3 vel = aVel.xyz * exp(-k * age) + vec3(0.0, lift * age, 0.0);
  float grow = 1.0 - (1.0 - t) * (1.0 - t);
  float size = mix(aShape.x, aShape.y, grow);
  float seed = fract(aMisc.x);
  float streak = aMisc.z;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  vec2 c = position.xy;
  vec2 offset;
  if (streak > 0.0) {
    vec3 vv = (viewMatrix * vec4(vel, 0.0)).xyz;
    vec2 d = normalize(vv.xy + vec2(1e-5, 0.0));
    float len = size + length(vv) * streak * 0.5;
    offset = d * c.y * len + vec2(-d.y, d.x) * c.x * size;
  } else {
    float a = seed * 6.2831 + (seed - 0.5) * age * 0.8;
    float cs = cos(a), sn = sin(a);
    offset = vec2(c.x * cs - c.y * sn, c.x * sn + c.y * cs) * size;
  }
  mv.xy += offset;
  vSize = size;
  gl_Position = projectionMatrix * mv;
  vUv = c;
  vColor = aColor;
  vInfo = vec4(t, aMisc.y, aMisc.w, seed);
  vDepth = -mv.z;
  // Smoke is drawn after the world's haze pass, so it takes the haze of its own distance here.
  vHaze = transparentHaze(p, cameraPosition);
}`;

const fragment = /* glsl */ `
uniform sampler2D uNoise;
uniform vec3 uSunView;
uniform vec3 uSunColor;
uniform vec3 uAmbient;
uniform vec3 uFogColor;
uniform float uFogDensity;
varying vec2 vUv;
varying vec4 vColor;
varying vec4 vInfo;
varying float vDepth;
varying float vSize;
varying vec4 vHaze;

void main() {
  float t = vInfo.x;
  float glow = vInfo.y;
  float shape = vInfo.z;
  float r = length(vUv);
  if (r > 1.0) discard;
  float mask;
  float fade;
  if (shape < 0.5) {
    // Billowing puff: noise eats into the edge, more as it ages.
    float n = texture2D(uNoise, vUv * 0.33 + vInfo.w * 7.31).r;
    float n2 = texture2D(uNoise, vUv * 0.9 + vInfo.w * 3.17).r;
    float edge = r + (n - 0.5) * (0.55 + 0.5 * t) + (n2 - 0.5) * 0.25;
    mask = smoothstep(1.0, 0.25, edge);
    fade = smoothstep(0.0, 0.07, t) * pow(1.0 - t, mix(1.3, 1.9, glow));
  } else if (shape < 1.5) {
    mask = smoothstep(0.16, 0.0, abs(r - 0.82)) * (0.6 + 0.4 * texture2D(uNoise, vUv * 0.5 + vInfo.w).r);
    fade = pow(1.0 - t, 2.0);
  } else {
    mask = pow(1.0 - r, 2.0);
    fade = 1.0 - t * t;
  }
  float a = vColor.a * mask * fade;
  // Puffs thin out as the camera nears them and vanish before it is inside, so smoke never blanks the view.
  if (shape < 0.5) a *= smoothstep(vSize * 0.8, vSize * 4.0 + 20.0, vDepth) * mix(0.55, 1.0, smoothstep(60.0, 400.0, vDepth));
  if (a < 0.003) discard;
  // Smoke is shaded like a ball lit by the sun, so plumes read as volumes.
  vec3 n3 = normalize(vec3(vUv, sqrt(max(0.0, 1.0 - r * r)) + 0.35));
  float sun = clamp(dot(n3, uSunView) * 0.6 + 0.4, 0.0, 1.0);
  vec3 lit = vColor.rgb * (uAmbient + uSunColor * sun);
  // Fire starts white-hot, settles to its colour, then cools to a dull ember.
  vec3 hot = mix(vec3(1.0, 0.96, 0.86) * max(max(vColor.r, vColor.g), vColor.b), vColor.rgb, smoothstep(0.0, 0.22, t));
  hot = mix(hot, vColor.rgb * vec3(0.55, 0.2, 0.08), smoothstep(0.45, 1.0, t));
  vec3 col = mix(lit * ${HDR_GAIN.toFixed(3)}, hot * ${GLOW_GAIN.toFixed(3)}, glow);
  float fog = 1.0 - exp(-uFogDensity * uFogDensity * vDepth * vDepth);
  // Fire puffs keep some cover so they stay orange against the pale sky; flashes and sparks are pure light.
  float cover = a * (1.0 - glow * (shape < 0.5 ? 0.45 : 1.0));
  vec3 rgb = col * a;
  rgb = mix(rgb, uFogColor * cover, fog);
  rgb = rgb * vHaze.a + vHaze.rgb * cover;
  gl_FragColor = vec4(rgb, cover);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function noiseTexture(size = 128): THREE.DataTexture {
  // Tiling value noise, three octaves.
  const data = new Uint8Array(size * size * 4);
  let seed = 1234567;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const octave = (cells: number) => {
    const g = new Float32Array(cells * cells);
    for (let i = 0; i < g.length; i++) g[i] = rnd();
    return (x: number, y: number) => {
      const fx = (x / size) * cells, fy = (y / size) * cells;
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      const tx = fx - x0, ty = fy - y0;
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const at = (i: number, j: number) => g[(j % cells) * cells + (i % cells)]!;
      return (at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx) * (1 - sy) + (at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx) * sy;
    };
  };
  const o = [octave(4), octave(8), octave(16), octave(32)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = o[0]!(x, y) * 0.5 + o[1]!(x, y) * 0.27 + o[2]!(x, y) * 0.15 + o[3]!(x, y) * 0.08;
      const i = (y * size + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = Math.round(v * 255);
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

let sharedNoise: THREE.DataTexture | null = null;
export const getNoise = () => (sharedNoise ??= noiseTexture());

/**
 * Every smoke puff, fireball, spark and flash in the game: one instanced draw call.
 * Particles are written once into a ring buffer and animated entirely in the vertex shader.
 * Smoke and fire share the buffer through premultiplied blending (alpha 0 = additive light).
 */
export class Particles {
  readonly mesh: THREE.Mesh;
  private data: Float32Array;
  private buffer: THREE.InstancedInterleavedBuffer;
  /** Time each slot's particle dies; slots at or above `count` are never drawn. */
  private expire: Float32Array;
  private head = 0;
  private count = 0;
  private limit: number;
  private dirtyFrom = -1;
  private dirtyTo = -1;
  private time = 0;
  private material: THREE.ShaderMaterial;
  private sun = new THREE.Vector3(-0.6, 0.4, 0.35).normalize();

  constructor(readonly capacity: number) {
    this.data = new Float32Array(capacity * STRIDE);
    this.expire = new Float32Array(capacity);
    this.limit = capacity;
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.buffer = new THREE.InstancedInterleavedBuffer(this.data, STRIDE);
    this.buffer.setUsage(THREE.DynamicDrawUsage);
    // The dirty range is only forgotten once the GPU has it, so frames that are simulated but not drawn lose nothing.
    this.buffer.onUpload(() => { this.dirtyFrom = this.dirtyTo = -1; });
    ['aStart', 'aVel', 'aShape', 'aColor', 'aMisc'].forEach((name, i) => geo.setAttribute(name, new THREE.InterleavedBufferAttribute(this.buffer, 4, i * 4)));
    geo.instanceCount = 0;
    this.material = new THREE.ShaderMaterial({
      vertexShader: vertex, fragmentShader: fragment,
      uniforms: {
        ...hazeUniforms, uTime: { value: 0 }, uNoise: { value: getNoise() },
        uSunView: { value: new THREE.Vector3(0, 1, 0) }, uSunColor: { value: new THREE.Color(1.25, 1.12, 0.95) },
        uAmbient: { value: new THREE.Color(0.42, 0.45, 0.5) },
        uFogColor: { value: new THREE.Color(0.8, 0.8, 0.8) }, uFogDensity: { value: 0 },
      },
      transparent: true, depthWrite: false, premultipliedAlpha: true,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 20;
    this.mesh.name = 'particles';
    this.mesh.visible = false;
  }

  spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, s: ParticleStyle, scale = 1): void {
    // Reuse the next slot if its particle is dead; otherwise grow, and only at the limit overwrite a live one.
    if (this.head >= this.count && this.count > 0 && this.expire[0]! <= this.time) this.head = 0;
    let i = this.head;
    if (i < this.count && this.expire[i]! > this.time && this.count < this.limit) i = this.count;
    if (i >= this.limit) i = 0;
    if (i >= this.count) this.count = i + 1;
    this.expire[i] = this.time + s.life;
    const d = this.data;
    let o = i * STRIDE;
    d[o++] = x; d[o++] = y; d[o++] = z; d[o++] = this.time;
    d[o++] = vx; d[o++] = vy; d[o++] = vz; d[o++] = s.life;
    d[o++] = s.size0 * scale; d[o++] = s.size1 * scale; d[o++] = s.drag; d[o++] = s.lift;
    d[o++] = s.r; d[o++] = s.g; d[o++] = s.b; d[o++] = s.alpha;
    d[o++] = Math.random(); d[o++] = s.glow; d[o++] = s.streak; d[o++] = s.shape;
    if (this.dirtyFrom < 0 || i < this.dirtyFrom) this.dirtyFrom = i;
    if (i > this.dirtyTo) this.dirtyTo = i;
    this.head = i + 1;
  }

  /** Most particles alive at once; lower tiers get fewer. Live particles above a lowered limit are dropped. */
  setLimit(limit: number): void {
    this.limit = Math.min(Math.max(limit, 1), this.capacity);
    this.count = Math.min(this.count, this.limit);
    this.head = Math.min(this.head, this.count);
  }

  /** Slots submitted to the GPU this frame. */
  get drawn(): number {
    return this.count;
  }

  /** Call once per frame before rendering. */
  update(time: number, scene: THREE.Scene, camera: THREE.Camera): void {
    this.time = time;
    const u = this.material.uniforms;
    u.uTime!.value = time;
    (u.uSunView!.value as THREE.Vector3).copy(this.sun).transformDirection(camera.matrixWorldInverse);
    const fog = scene.fog;
    if (fog) {
      (u.uFogColor!.value as THREE.Color).copy(fog.color);
      u.uFogDensity!.value = fog instanceof THREE.FogExp2 ? fog.density : 1.2 / (fog as THREE.Fog).far;
    }
    // Draw only up to the last live particle.
    while (this.count > 0 && this.expire[this.count - 1]! <= time) this.count--;
    if (this.head > this.count) this.head = this.count;
    (this.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = this.count;
    this.mesh.visible = this.count > 0;
    if (this.dirtyFrom >= 0) {
      this.buffer.clearUpdateRanges();
      this.buffer.addUpdateRange(this.dirtyFrom * STRIDE, (this.dirtyTo - this.dirtyFrom + 1) * STRIDE);
      this.buffer.needsUpdate = true;
    }
  }

  setSun(dir: THREE.Vector3, color?: THREE.Color): void {
    this.sun.copy(dir).normalize();
    if (color) (this.material.uniforms.uSunColor!.value as THREE.Color).copy(color).multiplyScalar(1.2);
  }

  /** Current particle clock, so callers can pre-age particles if they wish. */
  get now(): number {
    return this.time;
  }
}

/** Shared between the aircraft and combat systems so everything lands in one draw call. */
export const fx: { particles: Particles | null; quality: Quality } = { particles: null, quality: 'high' };
export type Quality = 'low' | 'medium' | 'high';

/** Most live particles per graphics tier. */
export const PARTICLE_LIMIT: Record<QualityTier, number> = { low: 2500, medium: 8000, high: 16000, ultra: 28000 };

/** Effects detail follows the graphics tier (settings.graphics.quality or ?quality=); ?fx= overrides it for testing. */
export function fxQuality(tier: QualityTier): Quality {
  const q = new URLSearchParams(location.search).get('fx');
  return q === 'low' || q === 'medium' || q === 'high' ? q : tier === 'ultra' ? 'high' : tier;
}
