import * as THREE from 'three';
import { GLOW_GAIN, getNoise } from '../combat/Particles';
import { TRANSPARENT_HAZE_GLSL, hazeUniforms } from '../world/atmosphere';
import { PALETTE } from './materials';

export interface EngineMount {
  pos: THREE.Vector3;
  radius: number;
  /** Half width and half height for a slot nozzle; equal to radius for round ones. */
  width: number;
  height: number;
}

/** Three nested shells along +Z: white core, blue sheath, and the orange reheat cone that only shows in afterburner. */
function plumeGeometry(): THREE.BufferGeometry {
  const radial = 14, rows = 14;
  const pos: number[] = [], layer: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let l = 0; l < 3; l++) {
    const base = pos.length / 3;
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= radial; i++) {
        const a = (i / radial) * Math.PI * 2;
        pos.push(Math.cos(a), Math.sin(a), j / rows);
        uv.push(i / radial, j / rows);
        layer.push(l);
      }
    }
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < radial; i++) {
        const a = base + j * (radial + 1) + i, b = a + radial + 1;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aLayer', new THREE.Float32BufferAttribute(layer, 1));
  g.setIndex(idx);
  return g;
}

let plumeGeo: THREE.BufferGeometry | null = null;
const warm = new THREE.Color(0xffd9b0);
let halo: THREE.Texture | null = null;

function haloTexture(): THREE.Texture {
  if (halo) return halo;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.1, 'rgba(255,255,255,0.8)');
  grad.addColorStop(0.22, 'rgba(255,255,255,0.22)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.06)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  halo = new THREE.CanvasTexture(c);
  halo.colorSpace = THREE.SRGBColorSpace;
  return halo;
}

const plumeVertex = /* glsl */ `
${TRANSPARENT_HAZE_GLSL}
attribute float aLayer;
uniform float uThrust;
uniform float uBoost;
uniform float uTime;
uniform vec2 uNozzle; // half width, half height
varying float vT;
varying float vLayer;
varying float vRim;
varying float vClear;
void main() {
  float t = uv.y;
  // Layer sizes relative to the nozzle, and how far each reaches.
  float radius = aLayer < 0.5 ? 0.42 : aLayer < 1.5 ? 0.8 : 1.05;
  float reach = aLayer < 0.5 ? mix(1.6, 3.2, uThrust) + 9.0 * uBoost
              : aLayer < 1.5 ? mix(2.6, 6.0, uThrust) + 13.0 * uBoost
              : 4.0 + 18.0 * uBoost;
  // The jet necks down just behind the lip, then spreads and fades.
  float taper = aLayer < 1.5 ? mix(1.0, 0.12, pow(t, 0.8)) * (1.0 - 0.18 * sin(min(t * 6.0, 1.0) * 3.14159)) : mix(1.0, 0.3, t) * (1.0 + 0.22 * sin(t * 3.14159));
  // Shock diamonds pinch the jet in afterburner.
  float pinch = 1.0 - 0.07 * uBoost * (0.5 + 0.5 * cos(t * 38.0)) * (1.0 - t);
  float wobble = 1.0 + 0.015 * sin(uTime * 47.0 + t * 21.0 + aLayer * 2.0);
  vec3 p = vec3(position.xy * radius * taper * pinch * wobble * uNozzle, t * reach * max(uNozzle.x, uNozzle.y));
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vec3 n = normalize(normalMatrix * vec3(position.xy / uNozzle.yx, 0.0));
  vRim = abs(dot(n, normalize(-mv.xyz)));
  vT = t;
  vLayer = aLayer;
  gl_Position = projectionMatrix * mv;
  // Drawn after the world's haze pass: emitted light is dimmed by the haze over its own distance.
  vClear = transparentHaze((modelMatrix * vec4(p, 1.0)).xyz, cameraPosition).a;
}`;

const plumeFragment = /* glsl */ `
uniform float uThrust;
uniform float uBoost;
uniform float uTime;
uniform vec3 uCore;
uniform vec3 uSheath;
uniform vec3 uReheat;
varying float vT;
varying float vLayer;
varying float vRim;
varying float vClear;
void main() {
  float flicker = 0.9 + 0.1 * sin(uTime * 61.0 + vT * 33.0);
  float power = 0.25 + 0.75 * uThrust;
  vec3 col;
  float a;
  if (vLayer < 0.5) {
    float diamonds = 1.0 + (0.35 * uThrust + 1.6 * uBoost) * pow(0.5 + 0.5 * cos(vT * 38.0), 5.0) * (1.0 - vT);
    col = mix(uSheath, uCore, 0.8) * (1.0 + 0.9 * uBoost) * diamonds;
    a = pow(1.0 - vT, 2.2) * pow(vRim, 2.0) * power;
  } else if (vLayer < 1.5) {
    // Looking up the jet the sheath is thin; it thickens to a soft edge seen side-on.
    col = uSheath * (0.6 + 0.5 * uBoost);
    a = pow(1.0 - vT, 1.5) * pow(vRim, 2.6) * power * 0.55 * smoothstep(0.0, 0.05, vT);
  } else {
    col = uReheat * 0.8;
    a = pow(1.0 - vT, 1.3) * pow(vRim, 2.2) * uBoost * 0.3 * smoothstep(0.0, 0.1, vT);
  }
  gl_FragColor = vec4(col * a * flicker * vClear * ${GLOW_GAIN.toFixed(3)}, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** The jets of one aircraft: one draw call per engine, shaped and animated in the shader. */
export class Exhaust {
  readonly group = new THREE.Group();
  private mats: THREE.ShaderMaterial[] = [];
  private halos: { sprite: THREE.Sprite; size: number }[] = [];

  constructor(engines: EngineMount[]) {
    plumeGeo ??= plumeGeometry();
    for (const e of engines) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: plumeVertex, fragmentShader: plumeFragment,
        uniforms: {
          ...hazeUniforms,
          uThrust: { value: 0.6 }, uBoost: { value: 0 }, uTime: { value: 0 },
          uNozzle: { value: new THREE.Vector2(e.width, e.height) },
          uCore: { value: new THREE.Color(PALETTE.exhaustCore) }, uSheath: { value: new THREE.Color(PALETTE.exhaustSheath) },
          uReheat: { value: new THREE.Color(PALETTE.reheat) },
        },
        transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      });
      const mesh = new THREE.Mesh(plumeGeo, mat);
      mesh.position.copy(e.pos);
      mesh.frustumCulled = false;
      mesh.renderOrder = 10;
      this.mats.push(mat);
      this.group.add(mesh);
      // Soft bloom around each jet: there is no post-process bloom in flight, so the engines carry their own.
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: haloTexture(), color: PALETTE.exhaustSheath, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.3,
      }));
      sprite.position.copy(e.pos).add(new THREE.Vector3(0, 0, 0.4 * e.height));
      sprite.renderOrder = 11;
      this.halos.push({ sprite, size: Math.max(e.width, e.height) });
      this.group.add(sprite);
    }
  }

  update(time: number, thrust: number, boost: number): void {
    for (const m of this.mats) {
      m.uniforms.uTime!.value = time;
      m.uniforms.uThrust!.value = thrust;
      m.uniforms.uBoost!.value = boost;
    }
    const flicker = 1 + 0.05 * Math.sin(time * 53) * boost;
    for (const h of this.halos) {
      const mat = h.sprite.material;
      h.sprite.scale.setScalar(h.size * (2.4 + 1.4 * thrust + 3 * boost) * flicker);
      mat.opacity = 0.16 + 0.3 * thrust + 0.3 * boost;
      // Reheat warms the core of the glow.
      mat.color.set(PALETTE.exhaustSheath).lerp(warm, boost * 0.35).multiplyScalar(GLOW_GAIN);
    }
  }

  dispose(): void {
    for (const m of this.mats) m.dispose();
    for (const h of this.halos) h.sprite.material.dispose();
  }
}

// ---------------------------------------------------------------------------------------------
// Heat shimmer: the air behind the engines refracts whatever is behind it. The frame so far is
// copied once per frame into a texture, and each wake samples it with a rippling offset.

const sceneCopy = {
  tex: null as THREE.Texture | null, frame: -1, ok: false, size: new THREE.Vector2(),
  /** Resolve target used when the frame is multisampled. */
  resolve: null as THREE.WebGLRenderTarget | null,
};
const tmpSize = new THREE.Vector2();

function grabScene(renderer: THREE.WebGLRenderer): void {
  const frame = renderer.info.render.frame;
  if (sceneCopy.frame === frame) return;
  sceneCopy.frame = frame;
  const target = renderer.getRenderTarget();
  if (target) tmpSize.set(target.width, target.height);
  else renderer.getDrawingBufferSize(tmpSize);
  // A multisampled target cannot be copied from directly: resolve it into a plain one with a blit.
  if (target && target.samples > 0) {
    sceneCopy.ok = false;
    let rt = sceneCopy.resolve;
    if (!rt || rt.width !== tmpSize.x || rt.height !== tmpSize.y || rt.texture.type !== target.texture.type) {
      rt?.dispose();
      rt = sceneCopy.resolve = new THREE.WebGLRenderTarget(tmpSize.x, tmpSize.y, { type: target.texture.type, depthBuffer: false });
      rt.texture.colorSpace = target.texture.colorSpace;
      renderer.initRenderTarget(rt);
    }
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const src = (renderer.properties.get(target) as { __webglMultisampledFramebuffer?: WebGLFramebuffer }).__webglMultisampledFramebuffer;
    const dst = (renderer.properties.get(rt) as { __webglFramebuffer?: WebGLFramebuffer }).__webglFramebuffer;
    if (!src || !dst) return;
    renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, src);
    renderer.state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dst);
    gl.blitFramebuffer(0, 0, tmpSize.x, tmpSize.y, 0, 0, tmpSize.x, tmpSize.y, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    renderer.state.bindFramebuffer(gl.FRAMEBUFFER, src);
    sceneCopy.tex = rt.texture;
    sceneCopy.size.copy(tmpSize);
    sceneCopy.ok = true;
    return;
  }
  // The copy must match what is bound: half-float in the post chain, 8-bit (without alpha, if the canvas has none)
  // when a menu or the Low tier draws straight to the canvas. A mismatch is a GL_INVALID_OPERATION.
  const type = target ? target.texture.type : THREE.UnsignedByteType;
  const format = target || renderer.getContextAttributes().alpha ? THREE.RGBAFormat : THREE.RGBFormat;
  const old = sceneCopy.tex;
  if (!(old instanceof THREE.FramebufferTexture) || !sceneCopy.size.equals(tmpSize) || old.type !== type || old.format !== format) {
    if (old instanceof THREE.FramebufferTexture) old.dispose();
    sceneCopy.tex = new THREE.FramebufferTexture(tmpSize.x, tmpSize.y);
    sceneCopy.tex.type = type;
    sceneCopy.tex.format = format;
    sceneCopy.tex.minFilter = sceneCopy.tex.magFilter = THREE.LinearFilter;
    sceneCopy.size.copy(tmpSize);
  }
  renderer.copyFramebufferToTexture(sceneCopy.tex as THREE.FramebufferTexture);
  sceneCopy.ok = true;
}

const shimmerVertex = /* glsl */ `
uniform float uPower;
varying float vT;
varying float vRim;
varying float vScale;
void main() {
  float t = uv.y;
  vec3 p = vec3(position.xy * mix(1.0, 2.4, t), t);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vec3 n = normalize(normalMatrix * vec3(position.xy, 0.0));
  vRim = abs(dot(n, normalize(-mv.xyz)));
  vT = t;
  // Offsets are in screen space, so shrink them with distance.
  vScale = projectionMatrix[1][1] / max(-mv.z, 1.0);
  gl_Position = projectionMatrix * mv;
}`;

const shimmerFragment = /* glsl */ `
uniform sampler2D uScene;
uniform sampler2D uNoise;
uniform vec2 uResolution;
uniform float uTime;
uniform float uPower;
varying float vT;
varying float vRim;
varying float vScale;
void main() {
  // No copy of the frame this time: draw nothing rather than a stale or empty texture.
  if (uPower <= 0.0) discard;
  vec2 uv = gl_FragCoord.xy / uResolution;
  vec2 q = vec2(vT * 2.5 - uTime * 3.0, gl_FragCoord.x * 0.004 + uTime * 0.7);
  vec2 n = vec2(texture2D(uNoise, q).r, texture2D(uNoise, q.yx + 0.37).r) - 0.5;
  float strength = uPower * pow(vRim, 1.5) * smoothstep(0.0, 0.08, vT) * pow(1.0 - vT, 1.4);
  gl_FragColor = vec4(texture2D(uScene, uv + n * strength * vScale * 0.09).rgb, 1.0);
}`;

let shimmerGeo: THREE.BufferGeometry | null = null;

export class HeatShimmer {
  readonly mesh: THREE.Mesh;
  private material: THREE.ShaderMaterial;

  constructor(engines: EngineMount[]) {
    shimmerGeo ??= new THREE.CylinderGeometry(1, 1, 1, 12, 8, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
    // CylinderGeometry's v runs along its axis; remap so uv.y is 0 at the nozzle.
    const centre = new THREE.Vector3();
    let spread = 0, radius = 0;
    for (const e of engines) centre.add(e.pos);
    centre.divideScalar(Math.max(engines.length, 1));
    for (const e of engines) {
      spread = Math.max(spread, Math.abs(e.pos.x - centre.x) + e.width);
      radius = Math.max(radius, e.height);
    }
    this.material = new THREE.ShaderMaterial({
      vertexShader: shimmerVertex, fragmentShader: shimmerFragment,
      uniforms: {
        uScene: { value: null }, uNoise: { value: getNoise() }, uResolution: { value: new THREE.Vector2(1, 1) },
        uTime: { value: 0 }, uPower: { value: 0 },
      },
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.NoBlending,
    });
    this.mesh = new THREE.Mesh(shimmerGeo, this.material);
    this.mesh.position.copy(centre);
    this.mesh.scale.set(spread * 1.5, radius * 2.6, 34);
    this.mesh.renderOrder = 30;
    this.mesh.frustumCulled = false;
    this.mesh.onBeforeRender = (renderer) => {
      grabScene(renderer);
      this.material.uniforms.uScene!.value = sceneCopy.tex;
      (this.material.uniforms.uResolution!.value as THREE.Vector2).copy(sceneCopy.size);
      if (!sceneCopy.ok) this.material.uniforms.uPower!.value = 0;
    };
  }

  update(time: number, thrust: number, boost: number): void {
    this.material.uniforms.uTime!.value = time;
    this.material.uniforms.uPower!.value = 0.35 + 0.5 * thrust + 0.9 * boost;
  }

  dispose(): void {
    this.material.dispose();
  }
}
