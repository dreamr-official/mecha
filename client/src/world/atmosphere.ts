// State and GLSL shared by everything that lights or fogs the world: terrain, structures, sky,
// dust and the post-processing haze. One set of uniform objects, referenced by every material.
import * as THREE from 'three';
import { GRID_SIZE, GRID_SPACING, SUN_DIR } from '@mach/shared';

export const atmosphere = {
  uSunDir: { value: new THREE.Vector3(...SUN_DIR) },
  /** Sun irradiance at ground level (after atmospheric extinction), linear. */
  uSunColor: { value: new THREE.Color(11, 9, 6) },
  /** Sky irradiance on an upward-facing surface. */
  uSkyAmbient: { value: new THREE.Color(0.6, 0.9, 1.3) },
  /** Irradiance reflected up from sunlit ground onto downward-facing surfaces. */
  uGroundBounce: { value: new THREE.Color(0.9, 0.7, 0.5) },
  /** Baked sky radiance, see skyUv(). */
  uSkyTex: { value: null as THREE.Texture | null },
  uShadowTex: { value: null as THREE.Texture | null },
  uShaftTex: { value: null as THREE.Texture | null },
  uNoiseTex: { value: null as THREE.Texture | null },
  /** x: dust extinction per metre at y = 0, y: dust scale height, z: rayleigh multiplier, w: ground dust layer strength. */
  uHaze: { value: new THREE.Vector4(4.8e-5, 1200, 1, 1) },
  uTime: { value: 0 },
  uFront: { value: new THREE.Vector2() },
  uStorm: { value: new THREE.Vector4() },
};

export const INNER_HALF = (GRID_SIZE * GRID_SPACING) / 2;

const SKY_LOOKUP_GLSL = /* glsl */ `
// The baked sky spends most of its rows near the horizon, where the gradients are.
vec2 skyUv(vec3 d) {
  float el = asin(clamp(d.y, -1.0, 1.0));
  float v = 0.5 + 0.5 * sign(el) * sqrt(abs(el) / (0.5 * PI));
  return vec2(atan(d.z, d.x) / (2.0 * PI) + 0.5, v);
}
uniform vec2 uFront;
vec3 skyRadiance(vec3 d) {
  vec3 c = textureLod(uSkyTex, skyUv(d), 0.0).rgb;
  c *= mix(vec3(1.), vec3(.35,.52,.76), uFront.x);
  return c * mix(vec3(1.),vec3(1.54,.77,.52),uFront.y);
}
`;

const HAZE_CORE_GLSL = /* glsl */ `
// Optical depth of an exponential layer (density exp(-y/h)) along a ray of length d.
float layerDepth(float y0, float dy, float d, float h) {
  float k = dy / h;
  float a = max(y0, -200.0) / h;
  // Written as a difference of two bounded exponentials: exp(-k) alone overflows on a long descent.
  return d * (abs(k) < 1e-3 ? exp(-a) * (1.0 - 0.5 * k) : (exp(-a) - exp(-max(a + k, -8.0))) / k);
}

// Fog colour for a view direction: the sky at the horizon in that direction, so distance melts
// into the sky and brightens towards the sun.
vec3 hazeColor(vec3 dir) {
  vec3 h = normalize(vec3(dir.x, 0.035 + 0.25 * max(dir.y, 0.0), dir.z));
  return skyRadiance(h);
}

// rgb: transmittance, a: dust-only opacity.
vec4 hazeTransmittance(vec3 cam, vec3 dir, float dist) {
  float dy = dir.y * dist;
  float dust = uHaze.x * layerDepth(cam.y, dy, dist, uHaze.y);
  // A thin layer hugging the ground: canyon floors and low passes go soft.
  // Measured from the surface the ray ends on, so it follows the ground at any elevation.
  dust += uHaze.w * 1.0e-4 * layerDepth(max(-dy, 0.0), dy, dist, 45.0);
  float ray = uHaze.z * layerDepth(cam.y, dy, dist, 8500.0);
  vec3 tau = dust * vec3(0.94, 1.0, 1.1) + ray * vec3(5.8e-6, 13.6e-6, 33.1e-6);
  return vec4(exp(-tau)*(1.-smoothstep(15500.,26500.,dist)), 1.0 - exp(-dust));
}
`;

/**
 * Haze for blended effects (smoke, particles, dust), which are drawn after the screen-space haze
 * pass and so fog themselves. Self-contained: it declares only uSkyTex and uHaze, supplied by
 * spreading \`hazeUniforms\` into the material. Works in a vertex or a fragment shader:
 *
 *   vec4 h = transparentHaze(worldPosition, cameraPosition);
 *   rgb = rgb * h.a + h.rgb * alpha;   // alpha = the fragment's coverage; rgb premultiplied or not
 *
 * Colours are scene-referred, the units the world is lit in.
 */
export const TRANSPARENT_HAZE_GLSL = /* glsl */ `
#ifndef PI
#define PI 3.14159265359
#endif
uniform sampler2D uSkyTex;
uniform vec4 uHaze;
${SKY_LOOKUP_GLSL}
${HAZE_CORE_GLSL}
// rgb: in-scattered light for a fully covering fragment, a: transmittance of the fragment's own colour.
vec4 transparentHaze(vec3 P, vec3 cam) {
  vec3 d = P - cam;
  float dist = max(length(d), 1e-3);
  vec3 dir = d / dist;
  vec3 t = hazeTransmittance(cam, dir, dist).rgb;
  return vec4(hazeColor(dir) * (1.0 - t), dot(t, vec3(1.0 / 3.0)));
}
`;

/** Sky lookup, haze and terrain shadow. Needs the uniforms declared by ATMOSPHERE_UNIFORMS_GLSL. */
export const ATMOSPHERE_GLSL = /* glsl */ `
#ifndef PI
#define PI 3.14159265359
#endif
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyAmbient;
uniform vec3 uGroundBounce;
uniform sampler2D uSkyTex;
uniform sampler2D uShadowTex;
uniform sampler2D uShaftTex;
uniform sampler2D uNoiseTex;
uniform vec4 uHaze;
uniform float uTime;

const float INNER_HALF = ${INNER_HALF.toFixed(1)};
const float GRID_N = ${GRID_SIZE.toFixed(1)};

float valleyWeight(vec2 xz) {
  float d = -xz.y;
  return smoothstep(10500., 12400., d) * (1. - smoothstep(22100., 24800., d))
       * (1. - smoothstep(3100., 5150., abs(xz.x - max(0., d - 18000.) * .66)));
}

${SKY_LOOKUP_GLSL}
// Height of the terrain's sun-shadow volume above the terrain surface at xz. 0 where sunlit.
float shadowDepth(vec2 xz) {
  vec2 uv = (xz + INNER_HALF) / (2.0 * INNER_HALF) + 0.5 / GRID_N;
  return textureLod(uShadowTex, uv, 0.0).r;
}
// Absolute height of the shadow volume (coarse); points below it are in terrain shadow.
float shadowCeiling(vec2 xz) {
  vec2 uv = (xz + INNER_HALF) / (2.0 * INNER_HALF);
  return textureLod(uShaftTex, uv, 0.0).r;
}
// Sun visibility for a point 'above' metres over the terrain surface.
float terrainShadow(vec2 xz, float above) {
  float d = shadowDepth(xz) - above;
  return 1.0 - smoothstep(0.4, 5.0, d);
}

${HAZE_CORE_GLSL}
// For blended effects: rgb in-scattered light at full coverage, a transmittance. See TRANSPARENT_HAZE_GLSL.
vec4 transparentHaze(vec3 P, vec3 cam) {
  vec3 d = P - cam;
  float dist = max(length(d), 1e-3);
  vec3 dir = d / dist;
  vec3 t = hazeTransmittance(cam, dir, dist).rgb;
  return vec4(hazeColor(dir) * (1.0 - t), dot(t, vec3(1.0 / 3.0)));
}
vec3 applyHaze(vec3 color, vec3 cam, vec3 dir, float dist, float lit) {
  vec4 t = hazeTransmittance(cam, dir, dist);
  return color * t.rgb + hazeColor(dir) * (1.0 - t.rgb) * lit;
}

// Opaque world surfaces end with this. The haze is normally a screen pass; without one it is applied here.
vec3 surfaceOutput(vec3 color, vec3 P) {
  #ifdef FORWARD_HAZE
  vec3 d = P - cameraPosition;
  float dist = length(d);
  color = applyHaze(color, cameraPosition, d / dist, dist, 1.0);
  #endif
  return color;
}
`;

/** Ends a world fragment shader: tone maps and encodes when drawing straight to the canvas, no-ops into a render target. */
export const OUTPUT_GLSL = /* glsl */ `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

const forwardMaterials = new Set<THREE.ShaderMaterial>();
let forwardHaze = false;

/** Registers an opaque world material whose shader ends in surfaceOutput(). */
export function registerSurfaceMaterial(m: THREE.ShaderMaterial): void {
  forwardMaterials.add(m);
  if (forwardHaze) m.defines.FORWARD_HAZE = 1;
}

/** Moves the haze between the screen pass (off) and the surface shaders (on). */
export function setForwardHaze(on: boolean): void {
  if (on === forwardHaze) return;
  forwardHaze = on;
  for (const m of forwardMaterials) {
    if (on) m.defines.FORWARD_HAZE = 1;
    else delete m.defines.FORWARD_HAZE;
    m.needsUpdate = true;
  }
}

/** Uniform entries every material using ATMOSPHERE_GLSL must spread into its uniforms. */
export const atmosphereUniforms = atmosphere as unknown as Record<string, THREE.IUniform>;

/** The uniforms TRANSPARENT_HAZE_GLSL needs; the same objects every world material shares. */
export const hazeUniforms: Record<string, THREE.IUniform> = {
  uSkyTex: atmosphere.uSkyTex, uHaze: atmosphere.uHaze, uFront: atmosphere.uFront,
};

/** Tiling RGBA noise, four independent channels of smooth value noise. */
export function makeNoiseTexture(size = 256): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  let s = 0x9e3779b9;
  const rnd = () => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
  for (let i = 0; i < data.length; i++) data[i] = rnd() * 256;
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}
