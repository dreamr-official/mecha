import * as THREE from 'three';
import {
  BlendFunction, BloomEffect, Effect, EffectAttribute, EffectComposer, EffectPass, RenderPass, SMAAEffect, SMAAPreset,
  ToneMappingEffect, ToneMappingMode,
} from 'postprocessing';
import type { GameContext, System } from '../core/types';
import { ATMOSPHERE_GLSL, atmosphere } from '../world/atmosphere';
import { quality, type QualitySettings } from './quality';

/** Aerial perspective: height fog tinted by the sky in the view direction, with terrain-shadowed light shafts. */
class HazeEffect extends Effect {
  constructor(shaftSteps: number) {
    const uniforms = new Map<string, THREE.Uniform>(Object.entries(atmosphere).map(([k, v]) => [k, v as unknown as THREE.Uniform]));
    uniforms.set('uInvProjection', new THREE.Uniform(new THREE.Matrix4()));
    uniforms.set('uCameraWorld', new THREE.Uniform(new THREE.Matrix4()));
    uniforms.set('uCameraPos', new THREE.Uniform(new THREE.Vector3()));
    uniforms.set('uExposure', new THREE.Uniform(1));
    uniforms.set('uWorld', new THREE.Uniform(1));
    super('HazeEffect', /* glsl */ `
      ${ATMOSPHERE_GLSL}
      uniform mat4 uInvProjection;
      uniform mat4 uCameraWorld;
      uniform vec3 uCameraPos;
      uniform float uExposure;
      uniform float uWorld;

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
        if (uWorld > 0.5 && depth < 0.9999999) {
          vec4 v = uInvProjection * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
          vec3 dv = v.xyz / v.w;
          float viewZ = getViewZ(depth);
          vec3 viewPos = dv * (viewZ / dv.z);
          float dist = length(viewPos);
          vec3 dir = mat3(uCameraWorld) * (viewPos / dist);
          float lit = mix(0.45, 1.0, sunlitFraction(uCameraPos, dir, dist, uv * resolution));
          color = applyHaze(color, uCameraPos, dir, dist, lit);
        }
        outputColor = vec4(color * mix(1.0, uExposure, uWorld), inputColor.a);
      }
    `, { attributes: EffectAttribute.DEPTH, uniforms, defines: new Map([['SHAFT_STEPS', String(shaftSteps)]]) });
  }

  setCamera(camera: THREE.PerspectiveCamera): void {
    (this.uniforms.get('uInvProjection')!.value as THREE.Matrix4).copy(camera.projectionMatrixInverse);
    (this.uniforms.get('uCameraWorld')!.value as THREE.Matrix4).copy(camera.matrixWorld);
    (this.uniforms.get('uCameraPos')!.value as THREE.Vector3).setFromMatrixPosition(camera.matrixWorld);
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

/**
 * HDR render -> haze -> bloom -> ACES -> grade, with dynamic resolution.
 * Takes over frame rendering through ctx.renderFrame.
 */
export class PostFX implements System {
  private composer!: EffectComposer;
  private haze!: HazeEffect;
  private finish!: FinishEffect;
  private ctx!: GameContext;
  private width = 1;
  private height = 1;
  private frameAvg = 1 / 60;
  private cooldown = 2;
  private worldLayer = new THREE.Layers();

  init(ctx: GameContext): void {
    this.ctx = ctx;
    ctx.renderer.toneMapping = THREE.NoToneMapping;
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
  }

  private build(s: QualitySettings): void {
    const { renderer, scene, camera } = this.ctx;
    this.composer?.dispose();
    const maxSamples = renderer.capabilities.maxSamples;
    // Without renderable half-float targets the chain runs in 8 bits rather than not at all.
    const hdr = renderer.extensions.has('EXT_color_buffer_half_float') || renderer.extensions.has('EXT_color_buffer_float');
    this.composer = new EffectComposer(renderer, { frameBufferType: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType, multisampling: Math.min(s.msaa, maxSamples) });
    this.composer.addPass(new RenderPass(scene, camera));
    this.haze = new HazeEffect(s.lightShafts);
    (this.haze.uniforms.get('uExposure') as THREE.Uniform).value = EXPOSURE;
    this.composer.addPass(new EffectPass(camera, this.haze));
    this.finish = new FinishEffect(s.lens);
    const effects: Effect[] = [];
    if (s.bloom) effects.push(new BloomEffect({ mipmapBlur: true, luminanceThreshold: 1.0, luminanceSmoothing: 0.25, intensity: 0.4, radius: 0.72, levels: 7 }));
    effects.push(new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC }));
    if (s.msaa === 0) effects.push(new SMAAEffect({ preset: s.tier === 'low' ? SMAAPreset.LOW : SMAAPreset.MEDIUM }));
    this.composer.addPass(new EffectPass(camera, ...effects));
    this.composer.addPass(new EffectPass(camera, this.finish));
    quality.scale = 1;
    this.applySize();
  }

  private applySize(): void {
    const { renderer } = this.ctx;
    const ratio = Math.min(window.devicePixelRatio, quality.settings.maxPixelRatio) * quality.renderScale * quality.scale;
    renderer.setPixelRatio(ratio);
    this.composer?.setSize(this.width, this.height);
  }

  /** Step the render scale to hold 60 FPS: drop quickly, recover slowly. */
  private adapt(dt: number): void {
    this.frameAvg += (dt - this.frameAvg) * 0.05;
    this.cooldown -= dt;
    if (!quality.dynamicResolution || this.cooldown > 0) return;
    const s = quality.settings;
    const ms = this.frameAvg * 1000;
    let scale = quality.scale;
    if (ms > 19.5) scale = Math.max(s.minScale, scale - (ms > 26 ? 0.15 : 0.08));
    else if (ms < 15.2) scale = Math.min(1, scale + 0.05);
    if (scale !== quality.scale) {
      quality.scale = scale;
      this.applySize();
      this.cooldown = scale < 1 && ms > 19.5 ? 0.75 : 2.5;
    }
  }

  private render(dt: number): void {
    const { renderer, camera, time } = this.ctx;
    this.adapt(dt);
    camera.updateMatrixWorld();
    this.haze.setCamera(camera);
    // Menus draw their own set on another layer, lit for a plain exposure of 1 and without outdoor haze.
    (this.haze.uniforms.get('uWorld') as THREE.Uniform).value = camera.layers.test(this.worldLayer) ? 1 : 0;
    atmosphere.uTime.value = time;
    (this.finish.uniforms.get('uTimeSeed') as THREE.Uniform).value = (time * 60) % 1000;
    renderer.info.reset();
    this.composer.render(dt);
  }

  dispose(): void {
    this.composer.dispose();
  }
}
