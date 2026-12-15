import * as THREE from 'three';
import {
  BlendFunction, BloomEffect, Effect, EffectAttribute, EffectComposer, EffectPass, Pass, SMAAEffect, SMAAPreset,
  ToneMappingEffect, ToneMappingMode,
} from 'postprocessing';
import type { GameContext, System } from '../core/types';
import { ATMOSPHERE_GLSL, atmosphere, setForwardHaze } from '../world/atmosphere';
import { quality, type QualitySettings } from './quality';

/** Aerial perspective: height fog tinted by the sky in the view direction, with terrain-shadowed light shafts. */
class HazeEffect extends Effect {
  constructor(shaftSteps: number) {
    const uniforms = new Map<string, THREE.Uniform>(Object.entries(atmosphere).map(([k, v]) => [k, v as unknown as THREE.Uniform]));
    uniforms.set('uInvProjection', new THREE.Uniform(new THREE.Matrix4()));
    uniforms.set('uCameraWorld', new THREE.Uniform(new THREE.Matrix4()));
    uniforms.set('uCameraPos', new THREE.Uniform(new THREE.Vector3()));
    super('HazeEffect', /* glsl */ `
      ${ATMOSPHERE_GLSL}
      uniform mat4 uInvProjection;
      uniform mat4 uCameraWorld;
      uniform vec3 uCameraPos;

      float hash12(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }

      // Fraction of the haze along the ray that is in sunlight. Only the part of the ray low enough
      // to be shadowed by terrain is marched.
      float sunlitFraction(vec3 cam, vec3 dir, float dist, vec2 px) {
        #if SHAFT_STEPS > 0
        const float TOP = 1250.0;
        float t0 = 0.0;
        float t1 = min(dist, 16000.0);
        if (dir.y < -1e-4) t0 = max((cam.y - TOP) / -dir.y, 0.0);
        else if (cam.y > TOP) return 1.0;
        if (dir.y > 1e-4) t1 = min(t1, max((TOP - cam.y) / dir.y, 0.0));
        if (t1 <= t0) return 1.0;
        float jitter = fract(52.9829189 * fract(dot(px, vec2(0.06711056, 0.00583715))));
        float lit = 0.0;
        float wsum = 0.0;
        for (int i = 0; i < SHAFT_STEPS; i++) {
          float f = (float(i) + jitter) / float(SHAFT_STEPS);
          float t = mix(t0, t1, f * (0.4 + 0.6 * f));
          vec3 p = cam + dir * t;
          float w = (0.4 + 1.2 * f) * exp(-max(p.y, 0.0) / 700.0) * exp(-t / 9000.0);
          float inside = step(max(abs(p.x), abs(p.z)), INNER_HALF);
          lit += w * mix(1.0, smoothstep(-25.0, 25.0, p.y - shadowCeiling(p.xz)), inside);
          wsum += w;
        }
        // The marched part stands in for the whole ray in proportion to the dust it holds.
        float part = clamp((t1 - t0) / max(dist, 1.0), 0.0, 1.0);
        return mix(1.0, lit / max(wsum, 1e-5), mix(part, 1.0, 0.5));
        #else
        return 1.0;
        #endif
      }

      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        vec3 color = inputColor.rgb;
        if (depth < 0.9999999) {
          vec4 v = uInvProjection * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
          vec3 dv = v.xyz / v.w;
          float viewZ = getViewZ(depth);
          vec3 viewPos = dv * (viewZ / dv.z);
          float dist = length(viewPos);
          vec3 dir = mat3(uCameraWorld) * (viewPos / dist);
          float lit = mix(0.45, 1.0, sunlitFraction(uCameraPos, dir, dist, uv * resolution));
          color = applyHaze(color, uCameraPos, dir, dist, lit);
        }
        outputColor = vec4(color, inputColor.a);
      }
    `, { attributes: EffectAttribute.DEPTH, uniforms, defines: new Map([['SHAFT_STEPS', String(shaftSteps)]]) });
  }

  setCamera(camera: THREE.PerspectiveCamera): void {
    (this.uniforms.get('uInvProjection')!.value as THREE.Matrix4).copy(camera.projectionMatrixInverse);
    (this.uniforms.get('uCameraWorld')!.value as THREE.Matrix4).copy(camera.matrixWorld);
    (this.uniforms.get('uCameraPos')!.value as THREE.Vector3).setFromMatrixPosition(camera.matrixWorld);
  }
}

/**
 * Ray-marched cumulus in a slab well above the mesas, lit by the sun with a short shadow march.
 * Top tier only: the cost is STEPS density samples per pixel that looks at the slab.
 */
class CloudEffect extends Effect {
  constructor(steps: number) {
    const uniforms = new Map<string, THREE.Uniform>(Object.entries(atmosphere).map(([k, v]) => [k, v as unknown as THREE.Uniform]));
    uniforms.set('uInvProjection', new THREE.Uniform(new THREE.Matrix4()));
    uniforms.set('uCameraWorld', new THREE.Uniform(new THREE.Matrix4()));
    uniforms.set('uCameraPos', new THREE.Uniform(new THREE.Vector3()));
    super('CloudEffect', /* glsl */ `
      ${ATMOSPHERE_GLSL}
      uniform mat4 uInvProjection;
      uniform mat4 uCameraWorld;
      uniform vec3 uCameraPos;
      const float BASE = 3300.0;
      const float TOP = 4700.0;
      const vec2 WIND = vec2(9.0, 5.0);

      // Value noise in 3D from the tiling 2D texture: two slices, offset per integer height.
      float noise3(vec3 p) {
        float i = floor(p.y);
        float f = p.y - i;
        f = f * f * (3.0 - 2.0 * f);
        vec2 a = textureLod(uNoiseTex, (p.xz + i * vec2(37.0, 17.0)) / 256.0, 0.0).rg;
        vec2 b = textureLod(uNoiseTex, (p.xz + (i + 1.0) * vec2(37.0, 17.0)) / 256.0, 0.0).rg;
        return mix(a.x, b.x, f);
      }
      float density(vec3 p, bool cheap) {
        float h = (p.y - BASE) / (TOP - BASE);
        if (h < 0.0 || h > 1.0) return 0.0;
        vec2 q = p.xz + WIND * uTime;
        // Fields of cumulus with clear lanes between them.
        // One noise texel spans 7 km and 2.6 km here.
        vec2 c0 = q / (256.0 * 7000.0);
        vec2 c1 = q / (256.0 * 2600.0) + 0.31;
        float cover = textureLod(uNoiseTex, c0, 0.0).b * 0.6 + textureLod(uNoiseTex, c1, 0.0).g * 0.4;
        float shape = noise3(vec3(q.x, p.y * 1.6, q.y) / 950.0);
        // Flat bases, domed tops.
        float profile = smoothstep(0.0, 0.08, h) * (1.0 - smoothstep(0.25, 1.0, h));
        float d = shape * 0.75 + cover * 0.9 - 1.02 + 0.32 * profile - 0.3 * h;
        if (d <= -0.12) return 0.0;
        if (!cheap) d -= 0.16 * (1.0 - noise3(vec3(q.x, p.y, q.y) / 210.0)) + 0.07 * (1.0 - noise3(vec3(q.x, p.y, q.y) / 67.0));
        return clamp(d, 0.0, 1.0) * 0.008;
      }

      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        vec3 color = inputColor.rgb;
        {
          vec4 v = uInvProjection * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
          vec3 dv = v.xyz / v.w;
          vec3 dir = normalize(mat3(uCameraWorld) * dv);
          float sceneDist = depth < 0.9999999 ? length(dv * (getViewZ(depth) / dv.z)) : 1.0e9;
          // Where the ray is inside the slab.
          float tb = (BASE - uCameraPos.y) / dir.y;
          float tt = (TOP - uCameraPos.y) / dir.y;
          float t0 = max(min(tb, tt), 0.0);
          float t1 = min(min(max(tb, tt), sceneDist), 70000.0);
          if (abs(dir.y) > 1e-4 && t1 > t0) {
            float jitter = fract(52.9829189 * fract(dot(uv * resolution, vec2(0.06711056, 0.00583715))));
            float stepLen = (t1 - t0) / float(CLOUD_STEPS);
            float trans = 1.0;
            vec3 light = vec3(0.0);
            float tHit = 0.0;
            float wHit = 0.0;
            float mu = dot(dir, uSunDir);
            // Forward peak plus a broad lobe, so cloud edges towards the sun glow.
            float phase = 0.17 + 0.45 * pow(max(mu, 0.0), 8.0);
            for (int i = 0; i < CLOUD_STEPS; i++) {
              float t = t0 + (float(i) + jitter) * stepLen;
              vec3 p = uCameraPos + dir * t;
              float d = density(p, false);
              if (d > 0.0) {
                // Optical depth towards the sun.
                float od = 0.0;
                for (int j = 1; j <= 4; j++) od += density(p + uSunDir * (float(j) * float(j) * 45.0), true) * float(2 * j - 1) * 45.0;
                float h = (p.y - BASE) / (TOP - BASE);
                // The second term stands in for light scattered many times, which keeps thick cloud white.
                vec3 sun = uSunColor * (exp(-od) + 0.55 * exp(-0.12 * od)) * phase;
                vec3 amb = mix(uGroundBounce * 0.45, uSkyAmbient, h) / PI;
                float a = 1.0 - exp(-d * stepLen);
                light += trans * a * (sun + amb);
                tHit += t * trans * a;
                wHit += trans * a;
                trans *= 1.0 - a;
                if (trans < 0.02) break;
              }
            }
            if (wHit > 0.0) {
              // The haze between the camera and the cloud.
              float tc = tHit / wHit;
              vec3 c = applyHaze(light / wHit, uCameraPos, dir, tc, 1.0);
              color = mix(color, c, 1.0 - trans);
            }
          }
        }
        outputColor = vec4(color, inputColor.a);
      }
    `, { attributes: EffectAttribute.DEPTH, uniforms, defines: new Map([['CLOUD_STEPS', String(steps)]]) });
  }

  setCamera(camera: THREE.PerspectiveCamera): void {
    (this.uniforms.get('uInvProjection')!.value as THREE.Matrix4).copy(camera.projectionMatrixInverse);
    (this.uniforms.get('uCameraWorld')!.value as THREE.Matrix4).copy(camera.matrixWorld);
    (this.uniforms.get('uCameraPos')!.value as THREE.Vector3).setFromMatrixPosition(camera.matrixWorld);
  }
}

/** Camera motion blur: each pixel is smeared along the path its world point took since the last frame. */
class MotionBlurEffect extends Effect {
  private previous = new THREE.Matrix4();
  private current = new THREE.Matrix4();
  private lastPos = new THREE.Vector3();
  private pos = new THREE.Vector3();

  constructor() {
    super('MotionBlurEffect', /* glsl */ `
      uniform mat4 uInvViewProjection;
      uniform mat4 uPrevViewProjection;
      uniform float uStrength;
      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        // Left homogeneous: the sky sits at infinity, where dividing by w would overflow.
        vec4 prev = uPrevViewProjection * (uInvViewProjection * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0));
        prev *= sign(prev.w);
        if (uStrength <= 0.0 || abs(prev.w) < 1e-12) { outputColor = inputColor; return; }
        vec2 vel = (uv - (prev.xy / prev.w * 0.5 + 0.5)) * uStrength;
        // The aircraft in front of a chase camera moves with it: leave everything close alone.
        vel *= smoothstep(60.0, 220.0, -getViewZ(depth));
        float len = length(vel);
        if (!(len >= 0.0008)) { outputColor = inputColor; return; }
        vel *= min(1.0, 0.028 / len);
        float jitter = fract(52.9829189 * fract(dot(uv * resolution, vec2(0.06711056, 0.00583715)))) - 0.5;
        vec3 sum = inputColor.rgb;
        for (int i = 1; i < 8; i++) {
          vec2 o = vel * ((float(i) + jitter) / 8.0 - 0.5);
          sum += texture2D(inputBuffer, uv + o).rgb;
        }
        outputColor = vec4(sum / 8.0, inputColor.a);
      }
    `, {
      attributes: EffectAttribute.CONVOLUTION | EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>([
        ['uInvViewProjection', new THREE.Uniform(new THREE.Matrix4())],
        ['uPrevViewProjection', new THREE.Uniform(new THREE.Matrix4())],
        ['uStrength', new THREE.Uniform(0)],
      ]),
    });
  }

  /** `dt` scales the smear to a 1/120 s shutter whatever the frame rate. */
  setCamera(camera: THREE.PerspectiveCamera, dt: number): void {
    this.pos.setFromMatrixPosition(camera.matrixWorld);
    // A cut (respawn, menu) must not smear across the whole frame.
    const cut = this.pos.distanceTo(this.lastPos) > 400 || dt <= 0;
    (this.uniforms.get('uPrevViewProjection')!.value as THREE.Matrix4).copy(this.previous);
    this.current.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    (this.uniforms.get('uInvViewProjection')!.value as THREE.Matrix4).copy(this.current).invert();
    this.uniforms.get('uStrength')!.value = cut ? 0 : Math.min(1, 1 / 120 / dt);
    this.previous.copy(this.current);
    this.lastPos.copy(this.pos);
  }
}

/** Display-referred finish: grade, vignette, a trace of chromatic fringe and grain. */
class FinishEffect extends Effect {
  constructor(lens: boolean) {
    super('FinishEffect', /* glsl */ `
      uniform float uTimeSeed;
      float hash12(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec3 c = inputColor.rgb;
        vec2 q = uv - 0.5;
        #if LENS
        // Lateral chromatic fringe, growing with the square of the distance from centre.
        float r2 = dot(q, q);
        vec2 off = q * r2 * 0.006;
        c.r = texture2D(inputBuffer, uv - off).r;
        c.b = texture2D(inputBuffer, uv + off).b;
        #endif
        c = sRGBTransferOETF(vec4(clamp(c, 0.0, 1.0), 1.0)).rgb;
        // Grade: lifted cool shadows, warm highlights, restrained saturation.
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(vec3(l), c, 0.94);
        c *= mix(vec3(0.95, 0.99, 1.06), vec3(1.03, 1.0, 0.95), smoothstep(0.08, 0.7, l));
        c = c * c * (3.0 - 2.0 * c) * 0.22 + c * 0.78;
        c = c * 0.985 + 0.012;
        float vig = smoothstep(1.05, 0.25, length(q * vec2(1.0, 0.82)) * 1.25);
        c *= mix(0.80, 1.0, vig);
        c += (hash12(uv * resolution + uTimeSeed) - 0.5) * 0.022 * (1.0 - 0.5 * l);
        outputColor = vec4(c, inputColor.a);
      }
    `, {
      blendFunction: BlendFunction.NORMAL,
      attributes: lens ? EffectAttribute.CONVOLUTION : EffectAttribute.NONE,
      uniforms: new Map([['uTimeSeed', new THREE.Uniform(0)]]),
      defines: new Map([['LENS', lens ? '1' : '0']]),
    });
    this.outputColorSpace = THREE.SRGBColorSpace;
  }
}

/** Target exposure; world materials are lit in absolute-ish units and brought to display range here. */
export const EXPOSURE = 0.30;

class ExposureEffect extends Effect {
  constructor() {
    super('ExposureEffect', /* glsl */ `
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        outputColor = vec4(inputColor.rgb * ${EXPOSURE.toFixed(4)}, inputColor.a);
      }
    `, { blendFunction: BlendFunction.SRC });
  }
}

/** The frame's materials, split by whether they blend. */
interface MaterialSplit { opaque: THREE.Material[]; blended: THREE.Material[] }

/**
 * Draws the opaque scene into its own target, multisampled on the tiers that ask for it.
 * Everything after it works on single-sample buffers.
 */
class OpaquePass extends Pass {
  readonly target: THREE.WebGLRenderTarget;
  readonly split: MaterialSplit = { opaque: [], blended: [] };

  constructor(scene: THREE.Scene, camera: THREE.Camera, type: THREE.TextureDataType, samples: number) {
    super('OpaquePass', scene, camera);
    this.needsSwap = false;
    // The depth format matches the composer's own buffers, which BlendedPass copies it into.
    this.target = new THREE.WebGLRenderTarget(1, 1, { type, samples, depthTexture: new THREE.DepthTexture(1, 1, THREE.FloatType) });
  }

  override setSize(width: number, height: number): void {
    this.target.setSize(width, height);
  }

  override render(renderer: THREE.WebGLRenderer): void {
    const { opaque, blended } = this.split;
    opaque.length = blended.length = 0;
    this.scene.traverseVisible((o) => {
      const m = (o as THREE.Mesh).material;
      if (!m) return;
      for (const one of Array.isArray(m) ? m : [m]) if (one.visible) (one.transparent ? blended : opaque).push(one);
    });
    for (const m of blended) m.visible = false;
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(this.scene, this.camera);
    for (const m of blended) m.visible = true;
  }

  override dispose(): void {
    this.target.depthTexture?.dispose();
    this.target.dispose();
  }
}

/** An effect pass that reads the opaque target and leaves its result where the next pass will draw. */
class HazePass extends EffectPass {
  constructor(camera: THREE.Camera, private source: THREE.WebGLRenderTarget, effect: Effect) {
    super(camera, effect);
  }

  override render(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget, _out: THREE.WebGLRenderTarget, dt?: number, stencil?: boolean): void {
    super.render(renderer, this.source, inputBuffer, dt, stencil);
    // EffectPass turns this back on whenever it rebuilds its material.
    this.needsSwap = false;
  }
}

/**
 * Smoke, exhaust, particles and dust, drawn over the hazed scene: fogging them in the haze pass
 * would use the depth of the ground behind them.
 */
class BlendedPass extends Pass {
  constructor(scene: THREE.Scene, camera: THREE.Camera, private opaquePass: OpaquePass) {
    super('BlendedPass', scene, camera);
    this.needsSwap = false;
  }

  override render(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget): void {
    const { opaque, blended } = this.opaquePass.split;
    if (blended.length === 0) return;
    // They are depth-tested against the opaque scene, so its (resolved) depth is copied under them first.
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const fbo = (t: THREE.WebGLRenderTarget) => (renderer.properties.get(t) as { __webglFramebuffer: WebGLFramebuffer }).__webglFramebuffer;
    renderer.setRenderTarget(inputBuffer);
    const { width, height } = inputBuffer;
    // Bound behind three's back (its cache does not track the read binding), then put back as it was.
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo(this.opaquePass.target));
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo(inputBuffer));
    for (const m of opaque) m.visible = false;
    renderer.autoClear = false;
    renderer.render(this.scene, this.camera);
    renderer.autoClear = true;
    for (const m of opaque) m.visible = true;
  }
}

/**
 * HDR render -> haze -> bloom -> ACES -> grade, with dynamic resolution.
 * Takes over frame rendering through ctx.renderFrame.
 */
export class PostFX implements System {
  /** Null on tiers without a post chain. */
  private composer: EffectComposer | null = null;
  private haze!: HazeEffect;
  private finish!: FinishEffect;
  private clouds: CloudEffect | null = null;
  private blur: MotionBlurEffect | null = null;
  /** Full-screen passes in the chain, for the performance overlay. */
  passes = 0;
  private ctx!: GameContext;
  private width = 1;
  private height = 1;
  private frameAvg = 1 / 60;
  private cooldown = 2;
  private lastFrame = performance.now();
  private starved = 0;
  private pendingDraw: WebGLSync | null = null;
  private worldLayer = new THREE.Layers();
  private prep?: Generator<void>;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    ctx.renderer.info.autoReset = false;
    this.build(quality.settings);
    quality.onChange((s) => this.build(s));
    ctx.events.on('settings', (s) => { if (quality.apply(s)) this.applySize(); });
    ctx.events.on('resize', ({ width, height }) => {
      this.width = width;
      this.height = height;
      this.applySize();
    });
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.applySize();
    ctx.renderFrame = (dt) => this.render(dt);
    ctx.prepareFlight = (world,camera) => { this.prep=this.prepare(world,camera); };
  }

  private build(s: QualitySettings): void {
    const { renderer, scene, camera } = this.ctx;
    this.prep=undefined;
    this.composer?.dispose();
    renderer.autoClear=true;
    this.composer = null;
    this.clouds = null;
    this.blur = null;
    setForwardHaze(!s.post);
    quality.scale = this.starved ? s.minScale : 1;
    if (!s.post) {
      this.passes = 0;
      this.applySize();
      return;
    }
    const maxSamples = renderer.capabilities.maxSamples;
    // Without renderable half-float targets the chain runs in 8 bits rather than not at all.
    const hdr = renderer.extensions.has('EXT_color_buffer_half_float') || renderer.extensions.has('EXT_color_buffer_float');
    const type = hdr ? THREE.HalfFloatType : THREE.UnsignedByteType;
    this.composer = new EffectComposer(renderer, { frameBufferType: type });
    const opaque = new OpaquePass(scene, camera, type, Math.min(s.msaa, maxSamples));
    this.composer.addPass(opaque);
    this.haze = new HazeEffect(s.lightShafts);
    this.composer.addPass(new HazePass(camera, opaque.target, this.haze));
    this.composer.addPass(new BlendedPass(scene, camera, opaque));
    this.clouds = s.clouds === 2 ? new CloudEffect(s.tier === 'ultra' ? 40 : 24) : null;
    if (this.clouds) this.composer.addPass(new EffectPass(camera, this.clouds));
    this.blur = s.motionBlur ? new MotionBlurEffect() : null;
    if (this.blur) this.composer.addPass(new EffectPass(camera, this.blur));
    this.finish = new FinishEffect(s.lens);
    // Bloom reads the buffer before exposure, so its threshold and strength are given in scene units.
    const effects: Effect[] = [new ExposureEffect()];
    if (s.bloom) effects.push(new BloomEffect({ mipmapBlur: true, luminanceThreshold: 1.0 / EXPOSURE, luminanceSmoothing: 0.25 / EXPOSURE, intensity: 0.4 * EXPOSURE, radius: 0.72, levels: 7 }));
    effects.push(new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC }));
    if (s.msaa === 0) effects.push(new SMAAEffect({ preset: s.tier === 'high' ? SMAAPreset.HIGH : SMAAPreset.MEDIUM }));
    this.composer.addPass(new EffectPass(camera, ...effects));
    this.composer.addPass(new EffectPass(camera, this.finish));
    // Depth-reading effects look at the opaque scene's own depth; the composer's copy is never filled.
    for (const pass of this.composer.passes) if (pass !== opaque) pass.setDepthTexture(opaque.target.depthTexture!);
    this.passes = this.composer.passes.length - 2;
    this.applySize();
  }

  // Some drivers compile synchronously even with compileAsync. Submit a few
  // materials per frame, with the same target format and lights as the flight.
  private *prepare(world:THREE.Scene,camera:THREE.Camera) {
    const {renderer}=this.ctx;
    const composer=this.composer;
    const opaque=composer?.passes[0] as OpaquePass|undefined;
    const objects:THREE.Object3D[]=[];
    const seen=new Set<THREE.Material>();
    world.traverse(o=>{
      const material=(o as THREE.Mesh).material;
      if (!material || !o.layers.test(camera.layers)) return;
      const items=Array.isArray(material) ? material : [material];
      if (items.every(m=>seen.has(m))) return;
      items.forEach(m=>seen.add(m));
      objects.push(o);
    });
    const batch=new THREE.Group();
    for (let i=0;i<objects.length;i+=2) {
      batch.children=objects.slice(i,i+2);
      if (opaque) {
        renderer.toneMapping=THREE.NoToneMapping;
        renderer.setRenderTarget(opaque.target);
      }
      renderer.compile(batch,camera,world);
      if (opaque) renderer.setRenderTarget(null);
      yield;
    }
    if (!composer || !opaque) return;
    renderer.setRenderTarget(opaque.target);
    renderer.clear();
    renderer.setRenderTarget(null);
    for (const pass of composer.passes) {
      if (!(pass instanceof EffectPass)) continue;
      renderer.toneMapping=THREE.NoToneMapping;
      pass.render(renderer,composer.inputBuffer,composer.outputBuffer,0,false);
      renderer.setRenderTarget(null);
      yield;
    }
  }

  private applySize(): void {
    const { renderer } = this.ctx;
    const requested = Math.min(window.devicePixelRatio, quality.settings.maxPixelRatio) * quality.renderScale * quality.scale;
    const budget = quality.constrained ? 320 * 480 : Infinity;
    const ratio = Math.min(requested, Math.sqrt(budget / Math.max(1, this.width * this.height)));
    renderer.setPixelRatio(ratio);
    this.composer?.setSize(this.width, this.height);
  }

  /** Keep the shader set stable through a heat. Scale pixels before switching tiers. */
  private adapt(world: boolean): void {
    // Wall-clock frame time: the simulation's dt is clamped, which would hide how far over budget a frame is.
    const now = performance.now();
    const dt = Math.min((now - this.lastFrame) / 1000, 1);
    this.lastFrame = now;
    if (document.hidden) return;
    // A single shader compile or resize should not permanently drop two tiers.
    this.frameAvg += (Math.min(dt,.25) - this.frameAvg) * .12;
    this.cooldown -= dt;
    if (!quality.dynamicResolution || this.cooldown > 0) return;
    this.cooldown = 0.5;
    const s = quality.settings;
    const ms = this.frameAvg * 1000;
    if (s.tier === 'low' && ms > 115 && quality.scale <= s.minScale && !quality.constrained) {
      // On large displays even minimum scale can starve socket and input callbacks.
      quality.constrained = true;
      this.applySize();
    } else if (quality.constrained && (s.tier !== 'low' || (world && ms < 16))) {
      quality.constrained = false;
      this.applySize();
    }
    let scale = quality.scale;
    // Fill cost goes with the square of the scale, so aim straight for the budget instead of stepping.
    const floor = ms < 46 && !quality.constrained ? .75 : s.minScale;
    if (ms > 23 && scale > floor) scale = Math.max(floor, scale * Math.max(0.6, Math.sqrt(19 / ms)));
    else if (ms < 17.6 || (ms < 33 && scale < floor)) scale = Math.min(1, scale + 0.125);
    // Shader and texture changes can block a frame. Reserve in-flight switches
    // for sustained overload, not a momentary dip as a landmark comes into view.
    const playing = this.ctx.clash && !this.ctx.clash.finished && this.ctx.clash.frame.time >= 0;
    const threshold = !world ? 80 : playing ? 75 : 50;
    this.starved = ms > threshold && quality.scale <= s.minScale ? this.starved + 1 : 0;
    if (this.starved >= (ms > 80 ? 2 : 5) && quality.degrade()) {
      this.starved = 0;
      this.frameAvg = 1 / 60;
      return;
    }
    if (scale !== quality.scale) {
      quality.scale = scale;
      this.applySize();
      // Start the average again at the new size, or the old frames trigger a second drop.
      this.frameAvg = 1 / 60;
      this.cooldown = ms > 19.5 ? 0.5 : 2.5;
    }
  }

  private render(dt: number): void {
    const { renderer, scene, camera, time } = this.ctx;
    // Menus draw their own set on another layer, lit for a plain exposure of 1 and without outdoor haze.
    const world = camera.layers.test(this.worldLayer);
    // Poll rather than queueing more work behind a slow frame. Input and room updates
    // keep running, and adaptation measures time between submitted frames.
    const gl = renderer.getContext() as WebGL2RenderingContext;
    if (this.pendingDraw) {
      if (world && quality.constrained && gl.clientWaitSync(this.pendingDraw, 0, 0) === gl.TIMEOUT_EXPIRED) return;
      gl.deleteSync(this.pendingDraw);
      this.pendingDraw = null;
    }
    this.adapt(world);
    if (world || this.prep?.next().done) this.prep=undefined;
    atmosphere.uTime.value = time;
    renderer.info.reset();
    if (!world || !this.composer) {
      // One draw of the scene straight to the canvas: materials tone map and encode themselves.
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = world ? EXPOSURE : 1;
      renderer.autoClear = true;
      renderer.render(scene, camera);
      if (world && quality.constrained) this.pendingDraw = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      this.blur?.setCamera(camera, 0);
      return;
    }
    renderer.toneMapping = THREE.NoToneMapping;
    camera.updateMatrixWorld();
    this.haze.setCamera(camera);
    this.clouds?.setCamera(camera);
    this.blur?.setCamera(camera, dt);
    (this.finish.uniforms.get('uTimeSeed') as THREE.Uniform).value = (time * 60) % 1000;
    this.composer.render(dt);
  }

  dispose(): void {
    if (this.pendingDraw) (this.ctx.renderer.getContext() as WebGL2RenderingContext).deleteSync(this.pendingDraw);
    this.composer?.dispose();
  }
}
