import * as THREE from 'three';
import { BLEND_END, BLEND_START, GRID_SIZE, GRID_SPACING, LAKE_LEVEL, OUTER_SIZE, OUTER_SPACING, STRATA_ELEVATIONS, heightAt } from '@mach/shared';
import { ATMOSPHERE_GLSL, OUTPUT_GLSL, atmosphereUniforms, registerSurfaceMaterial } from './atmosphere';
import { LEAF_SIZE, LEAVES, type TerrainData } from './terrainData';
import { forestBounds } from './Forest';

const PATCH = 16; // quads per node edge; a 256 m leaf has one vertex per 16 m grid sample
const LEVELS = Math.log2(LEAVES) + 1;
// The surface is a spline, so between grid samples a flat triangle can sit metres off a cliff face.
// Two finer levels (8 m and 4 m vertices) close that gap around a low-flying camera.
const FINE = 2;
const ROOT_SIZE = LEAVES * LEAF_SIZE;
const MAX_NODES = 6000;

export const TERRAIN_LAYERS = ['aerial_beach_01', 'cliff_side', 'sandstone_cracks', 'sandy_gravel_02', 'mud_cracked_dry_03'] as const;
const TEX = 1024;

async function loadPixels(url: string): Promise<Uint8ClampedArray> {
  const res = await fetch(THREE.DefaultLoadingManager.resolveURL(url));
  if (!res.ok) throw new Error(`failed to load ${url}`);
  const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none' });
  const canvas = new OffscreenCanvas(TEX, TEX);
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0, TEX, TEX);
  bmp.close();
  return g.getImageData(0, 0, TEX, TEX).data;
}

export interface TextureArrays { albedo: THREE.DataArrayTexture; normal: THREE.DataArrayTexture; arm: THREE.DataArrayTexture; means: THREE.Vector3[] }
export type TerrainTextures = TextureArrays;

/** Loads PBR sets from /assets/textures into 2D array textures (one layer per set) and measures each set's mean albedo. */
export async function loadTextureArrays(names: readonly string[], anisotropy: number): Promise<TextureArrays> {
  const kinds = ['color', 'normal_gl', 'arm'] as const;
  const n = names.length;
  const buffers = kinds.map(() => new Uint8Array(TEX * TEX * 4 * n));
  // Limit simultaneous bitmap decodes while the renderer and terrain workers are starting.
  await Promise.all(kinds.map(async (k, ki) => {
    for (const [l, name] of names.entries()) {
      buffers[ki].set(await loadPixels(`/assets/textures/${name}/${name}_${k}_1k.webp`), l * TEX * TEX * 4);
    }
  }));
  const lin = (v: number) => Math.pow(v / 255, 2.2);
  const means = names.map((_, l) => {
    const m = new THREE.Vector3();
    const o = l * TEX * TEX * 4;
    for (let i = 0; i < TEX * TEX; i += 7) m.add(new THREE.Vector3(lin(buffers[0][o + i * 4]), lin(buffers[0][o + i * 4 + 1]), lin(buffers[0][o + i * 4 + 2])));
    return m.multiplyScalar(7 / (TEX * TEX));
  });
  const make = (data: Uint8Array, srgb: boolean) => {
    const t = new THREE.DataArrayTexture(data, TEX, TEX, n);
    t.format = THREE.RGBAFormat;
    t.type = THREE.UnsignedByteType;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = anisotropy;
    t.needsUpdate = true;
    return t;
  };
  return { albedo: make(buffers[0], true), normal: make(buffers[1], false), arm: make(buffers[2], false), means };
}

export const loadTerrainTextures = (anisotropy: number) => loadTextureArrays(TERRAIN_LAYERS, anisotropy);

/** Share the decoded cliff pixels with the close-range rock and ice materials. */
export function cliffMaps(textures: TerrainTextures) {
  const layer = TERRAIN_LAYERS.indexOf('cliff_side');
  const bytes = TEX * TEX * 4;
  const extract = (source: THREE.DataArrayTexture) => {
    const data = source.image.data as Uint8Array;
    const texture = new THREE.DataTexture(data.subarray(layer * bytes, (layer + 1) * bytes), TEX, TEX);
    texture.flipY = true;
    texture.colorSpace = source.colorSpace;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.setScalar(3);
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = texture.needsUpdate = true;
    return texture;
  };
  return { map: extract(textures.albedo), normalMap: extract(textures.normal) };
}

/** Colour of the sandstone by elevation: broad formations, each split into thin beds. */
function strataTexture(): THREE.DataTexture {
  const W = 2048;
  const TOP = 1640; // metres covered
  const pale = [0.66, 0.545, 0.42];
  const red = [0.56, 0.42, 0.325];
  const dark = [0.43, 0.335, 0.27];
  const cream = [0.76, 0.67, 0.545];
  const data = new Uint8Array(W * 4);
  let seed = 12345;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) >>> 0) / 4294967296;
  // Formation colour per stratum of the height table, then beds 8-25 m thick inside it.
  const formation = [pale, red, pale, red, dark, pale, cream, red, pale, cream, red, pale, cream, pale];
  const beds: Array<[number, number[]]> = [];
  for (let s = 0; s < STRATA_ELEVATIONS.length - 1; s++) {
    let y = STRATA_ELEVATIONS[s];
    const end = STRATA_ELEVATIONS[s + 1];
    while (y < end) {
      const base = formation[s % formation.length];
      const r = rnd();
      const other = r < 0.22 ? dark : r < 0.5 ? red : r < 0.72 ? pale : base;
      const k = 0.35 * rnd();
      const top = end - y < (end - STRATA_ELEVATIONS[s]) * 0.15; // rims catch the light
      const c = top ? cream : base.map((v, i) => v + (other[i] - v) * k);
      beds.push([y, c]);
      y += 8 + 17 * rnd();
    }
  }
  for (let i = 0; i < W; i++) {
    const y = (i / W) * TOP;
    let b = 0;
    while (b < beds.length - 1 && beds[b + 1][0] <= y) b++;
    const c = beds[b][1];
    for (let k = 0; k < 3; k++) data[i * 4 + k] = Math.pow(c[k], 1 / 2.2) * 255;
    data[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(data, W, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

export const strata = strataTexture();

const VERT = /* glsl */ `
uniform sampler2D uHeight;
uniform sampler2D uHeightOuter;
uniform vec3 uLodCenter; // xz of the camera, and half its height above ground
attribute vec4 aNode; // x0, z0, cell size, lod range
varying vec3 vWorld;
varying vec3 vNormal;

// Height and analytic x/z slopes share the same 16 control points.
vec3 spline(sampler2D t, vec2 g, int n, float spacing) {
  vec2 i = floor(g);
  vec2 f = g - i;
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;
  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 d0 = (-.5 + f - .5 * f2);
  vec2 d1 = -2. * f + 1.5 * f2;
  vec2 d2 = .5 + f - 1.5 * f2;
  vec2 d3 = .5 * f2;
  vec4 wx = vec4(w0.x, w1.x, w2.x, w3.x);
  vec4 dx = vec4(d0.x, d1.x, d2.x, d3.x);
  ivec2 b = ivec2(i) - 1;
  ivec2 lo = ivec2(0);
  ivec2 hi = ivec2(n - 1);
  vec3 h = vec3(0.);
  for (int j = 0; j < 4; j++) {
    float wz = j == 0 ? w0.y : j == 1 ? w1.y : j == 2 ? w2.y : w3.y;
    float dz = j == 0 ? d0.y : j == 1 ? d1.y : j == 2 ? d2.y : d3.y;
    vec4 heights = vec4(
      texelFetch(t, clamp(b + ivec2(0, j), lo, hi), 0).r,
      texelFetch(t, clamp(b + ivec2(1, j), lo, hi), 0).r,
      texelFetch(t, clamp(b + ivec2(2, j), lo, hi), 0).r,
      texelFetch(t, clamp(b + ivec2(3, j), lo, hi), 0).r);
    float row = dot(heights, wx);
    h += vec3(wz * row, wz * dot(heights, dx), dz * row);
  }
  h.yz /= spacing;
  return h;
}

// Mirrors heightAt() in shared/src/terrain.ts.
vec3 terrainHeight(vec2 xz) {
  float edge = max(abs(xz.x), abs(xz.y));
  float w = smoothstep(${BLEND_START.toFixed(1)}, ${BLEND_END.toFixed(1)}, edge);
  vec3 h = vec3(0.);
  if (w < 1.0) h = (1.0 - w) * spline(uHeight, xz / ${GRID_SPACING.toFixed(1)} + ${(GRID_SIZE / 2).toFixed(1)}, ${GRID_SIZE}, ${GRID_SPACING.toFixed(1)});
  if (w > 0.0) h += w * spline(uHeightOuter, xz / ${OUTER_SPACING.toFixed(1)} + ${(OUTER_SIZE / 2).toFixed(1)}, ${OUTER_SIZE}, ${OUTER_SPACING.toFixed(1)});
  return h;
}

void main() {
  vec2 g = position.xy;
  vec2 xz = aNode.xy + g * aNode.z;
  // CDLOD: odd vertices slide onto their even neighbours as the node nears the edge of its range,
  // so it matches the next coarser level exactly where the two meet.
  float m = clamp((length(vec3(xz - uLodCenter.xy, uLodCenter.z)) - 0.80 * aNode.w) / (0.15 * aNode.w), 0.0, 1.0);
  xz -= fract(g * 0.5) * 2.0 * aNode.z * m;
  vec3 field = terrainHeight(xz);
  vWorld = vec3(xz.x, field.x, xz.y);
  vNormal = vec3(-field.y, 1., -field.z);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;

export const STRATA_GLSL = /* glsl */ `
uniform sampler2D uStrata;
// Strata colour by elevation, beds dipping gently to the east.
vec3 strataColor(vec3 P, float waver) {
  return textureLod(uStrata, vec2((P.y + waver + P.x * 0.004) / 1640.0, 0.5), 0.0).rgb;
}
`;

export const BEDS_GLSL = /* glsl */ `
// Thin bedding: 1-D value noise in elevation. x: bed tone, y: its slope.
float bedHash(float i) { return fract(sin(i * 12.9898) * 43758.5453); }
vec2 bedNoise(float y) {
  float i = floor(y);
  float f = y - i;
  float a = bedHash(i);
  float b = bedHash(i + 1.0);
  // Hard beds overhang soft ones: the step up is sharp, not a sine.
  float t = smoothstep(0.55, 0.95, f);
  return vec2(mix(a, b, t), (b - a) * step(0.55, f) * step(f, 0.95) * 2.5);
}
vec2 weathering(vec3 P, float meso, float streak, float fy, float weight) {
  float by = P.y + 14.0 * (meso - 0.5) + P.x * 0.004 + 2.5 * (streak - 0.5);
  float fine = 1.0 - smoothstep(0.25, 0.9, fy / 2.7);
  float coarse = 1.0 - smoothstep(0.25, 0.9, fy / 9.0);
  vec2 b1 = bedNoise(by / 2.7);
  vec2 b2 = bedNoise(by / 9.0 + 17.0);
  float tone = (b1.x - 0.5) * 0.3 * fine + (b2.x - 0.5) * 0.34 * coarse;
  float slope = b1.y * 0.55 * fine + b2.y * 0.8 * coarse;
  // Soft beds weather back and sit in the shade of the hard bed above.
  float light = 1.0 - 0.14 * weight * smoothstep(0.52, 0.8, streak);
  light *= 1.0 + tone * weight;
  light *= 1.0 - 0.3 * weight * coarse * smoothstep(0.25, 1.0, -b2.y * 0.4) - 0.16 * weight * fine * smoothstep(0.25, 1.0, -b1.y * 0.4);
  return vec2(light,slope);
}
`;

// Which materials cover a point and how each is tinted. Shared by the terrain shader and the far-field bake.
const BLEND_GLSL = /* glsl */ `
${STRATA_GLSL}
struct Blend {
  float sand; float gravel; float slab; float playa; float cliff;
  vec3 sandCol; vec3 gravelCol; vec3 slabCol; vec3 playaCol; vec3 strata;
};
// 'noise' is variation at 5 km, 640 m and 60 m.
Blend surfaceBlend(vec3 P, vec4 surf, vec4 mask, float slope, vec3 noise) {
  Blend b;
  float macro = noise.x;
  float meso = noise.y;
  float micro = noise.z;
  float rock = surf.a;
  float works = mask.b;
  // Sand drifts onto ledges and gentle rock, and slides off anything steeper than repose.
  float drift = smoothstep(0.42, 0.62, meso + 0.25 * macro) * (1.0 - smoothstep(0.04, 0.16, slope)) * 0.7;
  b.cliff = rock * smoothstep(0.13, 0.36, slope + 0.06 * (micro - 0.5));
  b.sand = max(mask.r * (1.0 - rock), drift * rock * (1.0 - works)) * (1.0 - smoothstep(0.34, 0.5, slope)) * (1.0 - b.cliff);
  b.playa = mask.g * (1.0 - b.cliff) * (1.0 - b.sand);
  float rest = max(1.0 - b.cliff - b.sand - b.playa, 0.0);
  b.slab = rest * rock * smoothstep(0.35, 0.6, meso);
  b.gravel = rest - b.slab;

  b.strata = strataColor(P, 14.0 * (meso - 0.5)) * (0.86 + 0.28 * macro);
  b.sandCol = mix(vec3(0.73, 0.64, 0.51), vec3(0.79, 0.715, 0.59), macro) * (0.93 + 0.14 * meso);
  b.gravelCol = mix(vec3(0.47, 0.375, 0.285), vec3(0.56, 0.46, 0.35), meso) * (0.9 + 0.2 * macro);
  b.gravelCol = mix(b.gravelCol, vec3(0.36, 0.32, 0.29), works * 0.75);
  b.slabCol = mix(b.strata, b.gravelCol, 0.35);
  b.playaCol = vec3(0.80, 0.745, 0.64) * (0.92 + 0.12 * macro);
  return b;
}
`;

const FRAG = /* glsl */ `
${ATMOSPHERE_GLSL}
${BLEND_GLSL}
precision highp sampler2DArray;
uniform sampler2D uHeight;
uniform sampler2D uForest;
uniform vec4 uForestBounds;
uniform vec4 uSkimmer;
uniform bool uConstrained;
uniform sampler2D uSurf;
uniform sampler2D uSurfOuter;
uniform sampler2D uMask;
uniform sampler2D uMaskOuter;
uniform sampler2D uMacro;
uniform sampler2D uMacroOuter;
uniform sampler2DArray uAlbedo;
uniform sampler2DArray uNormal;
uniform sampler2DArray uArm;
uniform vec3 uMean[5];
varying vec3 vWorld;
varying vec3 vNormal;

const float OUTER_HALF = ${((OUTER_SIZE * OUTER_SPACING) / 2).toFixed(1)};
const float OUTER_N = ${OUTER_SIZE.toFixed(1)};

// ?taps counts texture samples per pixel instead of shading.
#if TAPS
float gTaps = 0.0;
#define TAP(n) gTaps += float(n);
#else
#define TAP(n)
#endif

vec3 gAlbedo;
vec3 gBump;   // world-space normal offset
float gRough;
float gAo;
float gDist;
float gBumpW; // normal maps fade out before the far field
float gSandW; // share of sand in the surface
vec3 gDx;
vec3 gDy;
float gOuter;
vec2 gUvI;
vec2 gUvO;

// The inner grid, the coarse outer grid, or both across the band where they meet.
// Explicit gradients throughout: these lookups sit inside branches.
vec4 gridSample(sampler2D inner, sampler2D outerTex) {
  vec4 v = vec4(0.0);
  if (gOuter < 1.0) {
    v = textureGrad(inner, gUvI, gDx.xz / (2.0 * INNER_HALF), gDy.xz / (2.0 * INNER_HALF));
    TAP(1)
  }
  if (gOuter > 0.0) {
    v = mix(v, textureGrad(outerTex, gUvO, gDx.xz / (2.0 * OUTER_HALF), gDy.xz / (2.0 * OUTER_HALF)), gOuter);
    TAP(1)
  }
  return v;
}

vec4 noiseSample(vec2 uv, float scale) {
  TAP(1)
  return textureGrad(uNoiseTex, uv, gDx.xz / scale, gDy.xz / scale);
}

// Fall back to explicit interpolation on devices without filtered float textures.
float reflectedHeight(vec2 xz) {
  vec2 grid = xz / ${GRID_SPACING.toFixed(1)} + .5 * GRID_N;
  #if FILTERED_HEIGHT
  return textureLod(uHeight, (grid + .5) / GRID_N, 0.).r;
  #else
  ivec2 p = ivec2(floor(grid));
  vec2 f = fract(grid);
  return mix(
    mix(texelFetch(uHeight, p, 0).r, texelFetch(uHeight, p + ivec2(1,0), 0).r, f.x),
    mix(texelFetch(uHeight, p + ivec2(0,1), 0).r, texelFetch(uHeight, p + ivec2(1,1), 0).r, f.x),
    f.y);
  #endif
}

// Trace the skyline against the existing height field, not a second render of the scene.
vec3 lakeColor(vec3 P, vec3 V, float coverage, float sun) {
  float river = smoothstep(16800., 17700., -P.z);
  vec2 flow = vec2(.002, .005 - .026*river) * uTime;
  vec4 swell = noiseSample(P.xz / vec2(310., 115.) + flow, 130.) - .5;
  vec2 waves = swell.rg + .45 * (noiseSample(P.zx / 64. - uTime * vec2(.009, .003), 64.).ba - .5);
  if (uFront.x>.01 && gDist<650.) {
    vec2 rain = noiseSample(P.xz/12.+vec2(.11,-.27)*uTime,12.).rg-.5;
    waves += rain*uFront.x*(1.-smoothstep(180.,650.,gDist));
  }
  float wash = 0.;
  if (uSkimmer.w > 0.) {
    vec2 delta = P.xz - uSkimmer.xy;
    vec2 forward = vec2(sin(uSkimmer.z), -cos(uSkimmer.z));
    float aft = -dot(delta, forward);
    float across = abs(dot(delta, vec2(-forward.y, forward.x)));
    float rim = abs(across - 3. - aft * .24 + swell.a * 2.);
    wash = uSkimmer.w * smoothstep(-4.,5.,aft) * (1. - smoothstep(12.,70.,aft))
      * (1. - smoothstep(.25, 3. + max(aft,0.) * .09, rim));
  }
  vec3 N = normalize(vec3(.078 * waves.x, 1., .125 * waves.y) + vec3(swell.b,0.,swell.a) * (.4*wash + .08*river));
  vec3 R = reflect(-V, N);
  float sky = 1.;
  vec3 ridge = vec3(.075, .145, .16);
  #if SIMPLE
  int samples = uConstrained ? 3 : 6;
  #else
  const int samples = 9;
  #endif
  for (int i = 1; i <= samples; i++) {
    float stepIndex = 9. * float(i) / float(samples);
    vec3 q = P + R * (stepIndex * stepIndex * 31.);
    float ground = reflectedHeight(q.xz);
    float clear = smoothstep(-68., 44., q.y - ground);
    if (clear < sky) {
      vec3 rock = mix(vec3(.033,.086,.068), vec3(.23,.255,.265), smoothstep(80., 630., q.y));
      ridge = mix(rock, vec3(.18,.27,.34), stepIndex * .052);
      sky = clear;
    }
    if (sky < .01) break;
  }
  vec3 reflection = mix(ridge, skyRadiance(R), .055 + .945 * sky);
  // A coarser water mask gives a shallow shelf at the foot of islands and cliffs.
  float depth = textureLod(uMask, gUvI, 1.7).a;
  float shelf = 1. - smoothstep(.47, .99, depth + .045*swell.b);
  vec3 body = mix(vec3(.012,.214,.25), vec3(.124,.49,.369), shelf);
  body *= 1. + .25 * waves.y + .18 * waves.x;
  body += vec3(.18,.24,.21) * (1. - smoothstep(.55,.95,coverage + waves.x * .22));
  body *= (.63 + .37 * sun)*(1.-.48*uFront.x);
  float glint = pow(max(dot(R, uSunDir), 0.), 480.);
  float fresnel = .045 + .9 * pow(1. - clamp(dot(N, V), 0., 1.), 4.);
  float foam = wash * smoothstep(-.44,.29,swell.b) +
    (1. - smoothstep(.56,.88,coverage + .24*swell.a)) * smoothstep(-.3,.36,swell.b) * (.44+.36*river);
  vec3 color = mix(body, reflection, fresnel) + sun * glint * uSunColor * .45;
  return mix(color, vec3(.71,.93,.98) * (.48+.52*sun), min(.8,foam));
}

${BEDS_GLSL}
float gBedSlope = 0.0;

vec3 paleRock(vec3 a) {
  float y = dot(a, vec3(0.2126, 0.7152, 0.0722));
  return mix(vec3(1.0), mix(vec3(y), a, 0.3), 0.75);
}
// One planar projection of a layer at two scales. 'tu'/'tv' are the world axes of u and v.
void project(float layer, vec2 uv, vec2 dx, vec2 dy, vec3 tu, vec3 tv, float near, float far, vec3 tint, float w) {
  int l = int(layer);
  vec3 a = textureGrad(uAlbedo, vec3(uv / far, layer), dx / far, dy / far).rgb / uMean[l];
  TAP(1)
  // The cliff scan is strongly stained; the beds carry the colour, the scan only its relief.
  if (l == 1) {
    a = paleRock(a);
    if (gDist < 380.) {
      vec3 grain = textureGrad(uAlbedo, vec3(uv / 27., 2.), dx / 27., dy / 27.).rgb / uMean[2];
      a *= mix(vec3(1.), clamp(grain, .42, 1.58), .62 * (1. - smoothstep(155.,380.,gDist)));
      TAP(1)
    }
  }
  #if SIMPLE
  // Lowest tier: one colour sample per projection, lit by the baked normal.
  if (l == 1 && gDist < 220.0) {
    // The wall beside the wing gets the scan again at 11 m, or it is a blur at speed.
    float cw = 1.0 - smoothstep(70.0, 220.0, gDist);
    a *= mix(vec3(1.0), paleRock(textureGrad(uAlbedo, vec3(uv / 11.0, layer), dx / 11.0, dy / 11.0).rgb / uMean[l]) * 1.04, 0.85 * cw);
    TAP(1)
  }
  gAlbedo += w * tint * a;
  gRough += w * 0.9;
  gAo += w;
  #else
  vec2 n = vec2(0.0);
  if (gBumpW > 0.0) {
    n = textureGrad(uNormal, vec3(uv / far, layer), dx / far, dy / far).xy * 2.0 - 1.0;
    TAP(1)
  }
  float rough = 0.9;
  float ao = 1.0;
  #if DETAIL
  float nearW = 1.0 - smoothstep(near * 10.0, near * 34.0, gDist);
  if (nearW > 0.0) {
    vec3 na = textureGrad(uAlbedo, vec3(uv / near, layer), dx / near, dy / near).rgb / uMean[l];
    vec2 nn = textureGrad(uNormal, vec3(uv / near, layer), dx / near, dy / near).xy * 2.0 - 1.0;
    TAP(2)
    if (l == 1) na = paleRock(na);
    a *= mix(vec3(1.0), na, nearW);
    n = n * (1.0 - 0.4 * nearW) + nn * nearW;
    #if DETAIL > 1
    vec3 arm = textureGrad(uArm, vec3(uv / near, layer), dx / near, dy / near).rgb;
    TAP(1)
    rough = mix(rough, arm.g, nearW);
    ao = mix(1.0, arm.r, nearW);
    #endif
  }
  // Close range: the cliff scan again at 7 m, so a wall beside the wing has grain instead of a blur.
  float closeW = l == 1 ? 1.0 - smoothstep(50.0, 160.0, gDist) : 0.0;
  if (closeW > 0.0) {
    vec3 ca = paleRock(textureGrad(uAlbedo, vec3(uv / 7.0, layer), dx / 7.0, dy / 7.0).rgb / uMean[l]);
    vec2 cn = textureGrad(uNormal, vec3(uv / 7.0, layer), dx / 7.0, dy / 7.0).xy * 2.0 - 1.0;
    TAP(2)
    a *= mix(vec3(1.0), ca * 1.05, 0.8 * closeW);
    n += cn * 0.9 * closeW;
  }
  #endif
  gAlbedo += w * tint * a;
  gBump += w * (tu * n.x + tv * n.y);
  gRough += w * rough;
  gAo += w * ao;
  #endif
}

void main() {
  vec3 P = vWorld;
  gDist = distance(P, cameraPosition);
  gDx = dFdx(P);
  gDy = dFdy(P);
  float edge = max(abs(P.x), abs(P.z));
  gOuter = smoothstep(${BLEND_START.toFixed(1)}, ${BLEND_END.toFixed(1)}, edge);
  gUvI = P.xz / (2.0 * INNER_HALF) + 0.5 + 0.5 / GRID_N;
  gUvO = P.xz / (2.0 * OUTER_HALF) + 0.5 + 0.5 / OUTER_N;
  vec3 V = normalize(cameraPosition - P);
  float wet = valleyWeight(P.xz);
  float water = 0.;
  if (abs(P.y - ${LAKE_LEVEL.toFixed(1)}) < 1.0 && wet > 0.) {
    water = textureLod(uMask, gUvI, 0.).a;
    // Open water needs no strata, ground textures or terrain BRDF.
    if (water >= .81) {
      gl_FragColor = vec4(surfaceOutput(lakeColor(P, V, water, terrainShadow(P.xz, 0.)), P), 1.);
      ${OUTPUT_GLSL}
      return;
    }
  }
  vec4 surf = gridSample(uSurf, uSurfOuter);
  vec2 nxz = surf.rg * 2.0 - 1.0;
  vec3 N = normalize(vec3(nxz.x, sqrt(max(1.0 - dot(nxz, nxz), 0.0)), nxz.y));
  N = normalize(mix(N, normalize(vNormal), smoothstep(0.3, 0.55, 1.0 - N.y)));
  float slope = 1.0 - N.y;

  // Beyond FAR the ground is one baked colour sample; the layered material fades into it over the last 30%.
  float farW = smoothstep(0.7 * FAR, FAR, gDist);
  gBumpW = 1.0 - smoothstep(0.4 * FAR, 0.7 * FAR, gDist);
  gSandW = 0.0;

  vec3 albedo = vec3(0.0);
  vec3 n = N;
  float rough = 0.9;
  float ao = surf.b;

  if (farW > 0.0) {
    // rgb: blend of the flat-lying materials, a: cliff, whose colour depends on height and cannot be baked.
    vec4 m = gridSample(uMacro, uMacroOuter);
    TAP(1)
    vec3 cliffCol = strataColor(P, 0.0);
    if (m.a > 0.05) {
      // One sample of the rock at its coarse scale, on the face's dominant axis: distant walls keep their relief.
      bool alongX = abs(N.x) > abs(N.z);
      bool plan = N.y > max(abs(N.x), abs(N.z));
      vec2 cu = plan ? P.xz : alongX ? P.zy : P.xy;
      vec2 cdx = plan ? gDx.xz : alongX ? gDx.zy : gDx.xy;
      vec2 cdy = plan ? gDy.xz : alongX ? gDy.zy : gDy.xy;
      vec3 rock = paleRock(textureGrad(uAlbedo, vec3(cu / 370.0, 1.0), cdx / 370.0, cdy / 370.0).rgb / uMean[1]);
      TAP(1)
      cliffCol *= rock;
      // Dark rock is rock in a crevice.
      ao *= mix(1.0, smoothstep(0.5, 1.0, dot(rock, vec3(0.3333))), m.a * farW * 0.6);
    }
    albedo = mix(m.rgb, cliffCol, m.a) * farW;
  }
  if (farW < 1.0) {
    vec4 mask = gridSample(uMask, uMaskOuter);
    // Large-scale variation, so no material ever reads as a flat tiled colour.
    vec3 noise = vec3(noiseSample(P.xz / 5200.0, 5200.0).r, noiseSample(P.xz / 640.0 + 0.37, 640.0).g, 0.5);
    #if !SIMPLE
    noise.z = noiseSample(P.xz / 61.0 + 0.11, 61.0).b;
    #endif
    Blend b = surfaceBlend(P, surf, mask, slope, noise);
    TAP(1)
    if (b.cliff > 0.0) {
      // Desert varnish: dark streaks draining down cliff faces.
      vec2 su = vec2(dot(P.xz, vec2(0.7071, 0.7071)) / 90.0, P.y / 1400.0);
      float streak = textureGrad(uNoiseTex, su, vec2(dot(gDx.xz, vec2(0.7071, 0.7071)) / 90.0, gDx.y / 1400.0), vec2(dot(gDy.xz, vec2(0.7071, 0.7071)) / 90.0, gDy.y / 1400.0)).a;
      TAP(1)
      float fy = max(abs(gDx.y), abs(gDy.y));
      vec2 bed = weathering(P, noise.y, streak, fy, b.cliff);
      b.strata *= bed.x;
      gBedSlope = bed.y;
    }
    // A material under 4% is not worth its samples; the rest are renormalised, so nothing pops.
    const float CUT = 0.04;
    float wSand = max(b.sand - CUT, 0.0);
    float wGravel = max(b.gravel - CUT, 0.0);
    float wSlab = max(b.slab - CUT, 0.0);
    float wPlaya = max(b.playa - CUT, 0.0);
    float wCliff = max(b.cliff - CUT, 0.0);

    gAlbedo = vec3(0.0);
    gBump = vec3(0.0);
    gRough = 0.0;
    gAo = 0.0;
    const vec3 X = vec3(1.0, 0.0, 0.0);
    const vec3 Y = vec3(0.0, 1.0, 0.0);
    const vec3 Z = vec3(0.0, 0.0, 1.0);
    if (wSand > 0.0) {
      project(0.0, P.xz, gDx.xz, gDy.xz, X, Z, 26.0, 310.0, b.sandCol, wSand);
      // Wind ripples: ridges square to the wind, bending with the slope they climb, fading before they alias.
      const vec2 WIND = vec2(0.9205, 0.3907);
      float ph = (dot(P.xz, WIND) + 0.9 * P.y + 1.2 * noise.y) / 1.3;
      float fw = length(vec2(dot(gDx.xz, WIND) + 0.9 * gDx.y, dot(gDy.xz, WIND) + 0.9 * gDy.y)) / 1.3;
      float amp = (1.0 - smoothstep(0.12, 0.4, fw)) * (0.5 + 0.5 * noise.z);
      // Asymmetric: long stoss, short lee.
      float r = cos(6.2832 * ph + 0.8 * sin(6.2832 * ph));
      gBump += vec3(WIND.x, 0.0, WIND.y) * r * 0.2 * amp * wSand;
      // Coarse grains gather in the troughs, and drifts differ in tone: the floor is not one colour.
      gAlbedo *= 1.0 - 0.07 * amp * (0.5 - 0.5 * r) - 0.16 * smoothstep(0.35, 0.75, noise.y) * (1.0 - smoothstep(0.0, 0.12, slope)) + 0.06 * (noise.z - 0.5);
      // Big ripples at 40 m hold the pattern from the air.
      float ph2 = (dot(P.xz, WIND) + 0.9 * P.y) / 38.0 + 2.0 * noise.y;
      gBump += vec3(WIND.x, 0.0, WIND.y) * cos(6.2832 * ph2) * 0.06 * wSand * (1.0 - smoothstep(0.1, 0.4, fw * 1.3 / 38.0));
    }
    if (wGravel > 0.0) project(3.0, P.xz, gDx.xz, gDy.xz, X, Z, 19.0, 230.0, b.gravelCol, wGravel);
    if (wSlab > 0.0) project(2.0, P.xz, gDx.xz, gDy.xz, X, Z, 34.0, 390.0, b.slabCol, wSlab);
    if (wPlaya > 0.0) project(4.0, P.xz, gDx.xz, gDy.xz, X, Z, 14.0, 170.0, b.playaCol, wPlaya);
    if (wCliff > 0.0) {
      // Two side projections only where the face runs diagonally; most of a wall needs one.
      // Sloping rock takes the plan projection as well, or the side ones smear down it.
      vec3 t = pow(abs(N), vec3(4.0));
      t = max(t / (t.x + t.y + t.z) - 0.15, 0.0);
      t /= t.x + t.y + t.z;
      if (t.x > 0.0) project(1.0, P.zy, gDx.zy, gDy.zy, Z * sign(N.x), Y, 44.0, 370.0, b.strata, wCliff * t.x);
      if (t.z > 0.0) project(1.0, P.xy, gDx.xy, gDy.xy, X * sign(N.z), Y, 44.0, 370.0, b.strata, wCliff * t.z);
      if (t.y > 0.0) project(1.0, P.xz, gDx.xz, gDy.xz, X, Z, 44.0, 370.0, b.strata, wCliff * t.y);
      // Bed edges tip the normal up or down, so ledges catch sun and sky and undercuts go dark.
      gBump += Y * gBedSlope * wCliff * 1.6;
    }
    float total = wSand + wGravel + wSlab + wPlaya + wCliff;
    gSandW = wSand / total * (1.0 - farW);
    float nearW = 1.0 - farW;
    albedo += gAlbedo / total * nearW;
    rough = mix(rough, mix(gRough / total, 0.55, wPlaya / total * 0.8), nearW);
    ao *= mix(1.0, gAo / total, nearW);
    float bump = mix(0.85, 0.26, wSand / total) / (1.0 + gDist / 9000.0) * gBumpW;
    n = normalize(N + (gBump / total) * bump);
  }

  float dNorth = -P.z;
  if (wet > 0.) {
    float mottling = noiseSample(P.xz / 36000., 36000.).r * .62 + noiseSample(P.xz / 5400., 5400.).g * .38;
    float granite = .48*smoothstep(11100.,12600.,dNorth)+.52*smoothstep(13300., 17300., dNorth);
    vec3 stone = mix(albedo, dot(albedo, vec3(.3,.54,.16)) * vec3(.62,.66,.68), granite);
    float growth = (1. - smoothstep(.18, .58, slope)) * (1. - smoothstep(580., 920., P.y + 175. * mottling));
    growth *= smoothstep(23., 32., P.y) * smoothstep(.12, .44, mottling);
    vec3 meadow = mix(vec3(.023,.064,.043), vec3(.19,.32,.103), mottling);
    vec3 bed = mix(stone, meadow * (.5 + albedo), growth);
    float pass = smoothstep(19400., 20400., dNorth) * (1. - smoothstep(21000., 22100., dNorth));
    float grain = noiseSample(P.xz / 850., 850.).r;
    float snow = smoothstep(760., 970., P.y + pass * 907. + 330. * (mottling - .5) - 490. * slope + 85.*(grain-.5));
    bed *= .83 + .34 * grain;
    float cloudShadow = noiseSample(P.xz/3400.+uTime*vec2(.006,-.003),3400.).g;
    bed *= 1.-(.16+.26*uFront.x)*smoothstep(.41,.65,cloudShadow);
    bed *= 1.-uFront.x*.17;
    bed *= mix(vec3(1.), vec3(.42,.59,.63), (1.-smoothstep(22.,27.,P.y)) * (1.-slope));
    bed = mix(bed, vec3(.84, .9, .95) * (.79 + .35 * mottling), snow * granite);
    vec2 groveUv = (P.xz - uForestBounds.xy) / uForestBounds.zw;
    float shade = textureGrad(uForest, groveUv, gDx.xz / uForestBounds.zw, gDy.xz / uForestBounds.zw).r;
    bed *= 1. - .68 * shade;
    albedo = mix(albedo, bed, wet);
    gSandW *= 1. - wet;
  }
  float nl = dot(n, uSunDir);
  // Slight wrap so crests and rims facing the sun pick up a thin highlight.
  float wrap = clamp((nl + 0.12) / 1.12, 0.0, 1.0);
  float shadow = 1.0;
  if (gOuter < 1.0) {
    shadow = mix(terrainShadow(P.xz, 0.0), 1.0, gOuter);
    TAP(1)
  }
  // Macro normal keeps the detail normal from lighting faces that are turned away.
  shadow *= smoothstep(-0.08, 0.06, dot(N, uSunDir));
  vec3 direct = uSunColor * wrap * shadow;
  float up = 0.5 + 0.5 * n.y;
  vec3 ambient = mix(uGroundBounce, uSkyAmbient, up) * ao;
  // Sunlit ground and walls throw warm light into shadowed faces that look away from the sun.
  ambient += uSunColor * vec3(0.5, 0.4, 0.3) * 0.085 * (0.6 + 0.4 * ao) * clamp(0.6 - dot(n, uSunDir) * 0.4, 0.0, 1.0) * (1.0 - 0.6 * up) * (1.0 + 2.0 * (1.0 - shadow));
  // Out of the sun the fill is the open sky and the light off the far wall and the sand floor.
  ambient += (uSkyAmbient * 1.0 + uSunColor * vec3(0.55, 0.47, 0.38) * 0.17) * (1.0 - shadow) * (0.5 + 0.5 * ao);
  // Shaded sand is lit by the sky and the bright sand around it; it never goes brown.
  ambient *= 1.0 + 0.7 * gSandW * (1.0 - shadow);
  vec3 color = albedo / PI * (direct + ambient);

  #if !SIMPLE
  vec3 H = normalize(V + uSunDir);
  float a2 = rough * rough; a2 *= a2;
  float nh = max(dot(n, H), 0.0);
  float d = nh * nh * (a2 - 1.0) + 1.0;
  float fres = 0.04 + 0.96 * pow(1.0 - max(dot(V, H), 0.0), 5.0);
  color += uSunColor * shadow * max(nl, 0.0) * fres * a2 / (PI * d * d) * 0.25 * ao;
  #endif

  if (water > .45) color = mix(color, lakeColor(P, V, water, shadow), smoothstep(.45, .81, water));
  gl_FragColor = vec4(surfaceOutput(color, P), 1.0);
  ${OUTPUT_GLSL}
  #if TAPS
  #ifdef FORWARD_HAZE
  TAP(1)
  #endif
  gl_FragColor = vec4(gTaps / 64.0, 0.0, 0.0, 1.0);
  #endif
}
`;

const BAKE_FRAG = /* glsl */ `
${BLEND_GLSL}
uniform sampler2D uSurf;
uniform sampler2D uMask;
uniform sampler2D uHeight;
uniform sampler2D uNoiseTex;
uniform float uHalf;
uniform float uCells;
varying vec2 vUv;
void main() {
  vec2 xz = (vUv - 0.5 - 0.5 / uCells) * 2.0 * uHalf;
  vec3 P = vec3(xz.x, texture2D(uHeight, vUv).r, xz.y);
  vec4 surf = texture2D(uSurf, vUv);
  vec2 nxz = surf.rg * 2.0 - 1.0;
  float slope = 1.0 - sqrt(max(1.0 - dot(nxz, nxz), 0.0));
  vec3 noise = vec3(texture2D(uNoiseTex, xz / 5200.0).r, texture2D(uNoiseTex, xz / 640.0 + 0.37).g, 0.5);
  Blend b = surfaceBlend(P, surf, texture2D(uMask, vUv), slope, noise);
  float low = b.sand + b.gravel + b.slab + b.playa;
  vec3 c = b.sand * b.sandCol + b.gravel * b.gravelCol + b.slab * b.slabCol + b.playa * b.playaCol;
  gl_FragColor = vec4(low > 1e-3 ? c / low : b.gravelCol, b.cliff);
}
`;

/** Renders the far-field ground colour of one height grid, once, and keeps it as an ordinary texture. */
function bakeMacro(renderer: THREE.WebGLRenderer, size: number, surf: THREE.Texture, mask: THREE.Texture, height: THREE.Texture, half: number, cells: number, strata: THREE.Texture): THREE.DataTexture {
  const target = new THREE.WebGLRenderTarget(size, size, { depthBuffer: false });
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uSurf: { value: surf },
      uMask: { value: mask },
      uHeight: { value: height },
      uNoiseTex: atmosphereUniforms.uNoiseTex,
      uStrata: { value: strata },
      uHalf: { value: half },
      uCells: { value: cells },
    },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: BAKE_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const pixels = new Uint8Array(size * size * 4);
  renderer.setRenderTarget(target);
  renderer.render(quad, new THREE.Camera());
  renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
  renderer.setRenderTarget(null);
  target.dispose();
  material.dispose();
  quad.geometry.dispose();
  // Read back so that a restored context re-uploads it like every other terrain map.
  const tex = new THREE.DataTexture(pixels, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export interface TerrainOptions {
  lodRange: number;
  detail: 0 | 1 | 2;
  simple: boolean;
  /** Distance in metres beyond which the ground is shaded from the baked colour map alone. */
  far: number;
  drawDistance: number;
}

export class Terrain {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  /** Nodes and triangles submitted last frame. */
  nodes = 0;
  triangles = 0;
  private nodeAttr: THREE.InstancedBufferAttribute;
  private patch = PATCH;
  private geometry: THREE.InstancedBufferGeometry;
  private ranges = new Float32Array(LEVELS + FINE);
  private lodHeight = 0;
  private drawDistance = Infinity;
  private frustum = new THREE.Frustum();
  private matrix = new THREE.Matrix4();
  private box = new THREE.Box3();
  private cx = 0;
  private cz = 0;

  constructor(renderer: THREE.WebGLRenderer, private data: TerrainData, tex: TerrainTextures, shade: THREE.Texture, opts: TerrainOptions) {
    const geo = new THREE.InstancedBufferGeometry();
    const n = PATCH + 1;
    const pos = new Float32Array(n * n * 3);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) pos.set([i, j, 0], (j * n + i) * 3);
    const idx = new Uint16Array(PATCH * PATCH * 6);
    // Put the smaller grid first so overloaded devices can draw a quarter
    // of the triangles per node without rebuilding geometry or shaders.
    const halfPatch = PATCH / 2;
    let first = 0, rest = halfPatch * halfPatch * 6;
    for (let j = 0; j < PATCH; j++) {
      for (let i = 0; i < PATCH; i++) {
        const a = j * n + i;
        const small = i < halfPatch && j < halfPatch;
        const k = small ? first : rest;
        // Alternate the diagonal so the mesh has no directional grain.
        if ((i + j) & 1) { idx.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], k); } else { idx.set([a, a + n, a + n + 1, a, a + n + 1, a + 1], k); }
        if (small) first += 6;
        else rest += 6;
      }
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.nodeAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_NODES * 4), 4);
    this.nodeAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aNode', this.nodeAttr);
    this.geometry = geo;

    const filtered = renderer.extensions.has('OES_texture_float_linear');
    if (filtered) data.heightTex.minFilter = data.heightTex.magFilter = THREE.LinearFilter;
    const half = (GRID_SIZE * GRID_SPACING) / 2;
    const outerHalf = (OUTER_SIZE * OUTER_SPACING) / 2;
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        ...atmosphereUniforms,
        uHeight: { value: data.heightTex },
        uForest: { value: shade },
        uForestBounds: { value: forestBounds },
        uSkimmer: { value: new THREE.Vector4(0,0,0,0) },
        uConstrained: { value: false },
        uHeightOuter: { value: data.outerHeightTex },
        uSurf: { value: data.surfTex },
        uSurfOuter: { value: data.outerSurfTex },
        uMask: { value: data.maskTex },
        uMaskOuter: { value: data.outerMaskTex },
        uMacro: { value: bakeMacro(renderer, GRID_SIZE / 2, data.surfTex, data.maskTex, data.heightTex, half, GRID_SIZE, strata) },
        uMacroOuter: { value: bakeMacro(renderer, OUTER_SIZE, data.outerSurfTex, data.outerMaskTex, data.outerHeightTex, outerHalf, OUTER_SIZE, strata) },
        uStrata: { value: strata },
        uAlbedo: { value: tex.albedo },
        uNormal: { value: tex.normal },
        uArm: { value: tex.arm },
        uMean: { value: tex.means },
        uLodCenter: { value: new THREE.Vector3() },
      },
      defines: { FILTERED_HEIGHT: filtered ? 1 : 0, TAPS: new URLSearchParams(location.search).has('taps') ? 1 : 0, DETAIL: opts.detail, SIMPLE: opts.simple ? 1 : 0, FAR: opts.far.toFixed(1) },
      vertexShader: VERT,
      fragmentShader: FRAG,
    });
    registerSurfaceMaterial(this.material);
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.setOptions(opts);
  }

  setOptions(opts: TerrainOptions): void {
    // Level 0 must reach beyond 4.71 leaves for neighbouring levels to meet without cracks.
    const r0 = Math.max(opts.lodRange, 4.8 * LEAF_SIZE);
    for (let l = -FINE; l < LEVELS; l++) this.ranges[l + FINE] = r0 * 2 ** l;
    this.drawDistance = opts.drawDistance;
    const defines = { DETAIL: opts.detail, SIMPLE: opts.simple ? 1 : 0, FAR: opts.far.toFixed(1) };
    for (const [k, v] of Object.entries(defines)) {
      if (this.material.defines[k] === v) continue;
      this.material.defines[k] = v;
      this.material.needsUpdate = true;
    }
  }

  update(camera: THREE.Camera, constrained = false): void {
    this.material.uniforms.uConstrained.value = constrained;
    this.patch = constrained ? PATCH / 2 : PATCH;
    this.geometry.setDrawRange(0, this.patch * this.patch * 6);
    this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.matrix);
    this.cx = camera.matrixWorld.elements[12];
    this.cz = camera.matrixWorld.elements[14];
    // Height above the ground counts towards LOD distance, in the shader's morph as well.
    const cy = camera.matrixWorld.elements[13];
    this.lodHeight = Math.max(0, cy - heightAt(this.cx, this.cz)) * 0.5;
    (this.material.uniforms.uLodCenter.value as THREE.Vector3).set(this.cx, this.cz, this.lodHeight);
    this.nodes = 0;
    this.select(-ROOT_SIZE / 2, -ROOT_SIZE / 2, LEVELS - 1);
    this.geometry.instanceCount = this.nodes;
    this.nodeAttr.clearUpdateRanges();
    this.nodeAttr.addUpdateRange(0, this.nodes * 4);
    this.nodeAttr.needsUpdate = true;
    this.triangles = this.nodes * this.patch * this.patch * 2;
  }

  private select(x0: number, z0: number, level: number): void {
    const size = LEAF_SIZE * 2 ** level;
    // Nodes below leaf size borrow the bounds of the leaf they lie in.
    const bl = Math.max(level, 0);
    const bs = LEAF_SIZE << bl;
    const per = LEAVES >> bl;
    const p = (Math.floor((z0 + ROOT_SIZE / 2) / bs) * per + Math.floor((x0 + ROOT_SIZE / 2) / bs)) * 2;
    const mm = this.data.minMax[bl];
    this.box.min.set(x0, mm[p] - 2, z0);
    this.box.max.set(x0 + size, mm[p + 1] + 2, z0 + size);
    if (!this.frustum.intersectsBox(this.box)) return;
    const dx = Math.max(x0 - this.cx, 0, this.cx - (x0 + size));
    const dz = Math.max(z0 - this.cz, 0, this.cz - (z0 + size));
    if (dx * dx + dz * dz > this.drawDistance * this.drawDistance) return;
    if (level > -FINE) {
      const r = this.ranges[level - 1 + FINE];
      if (dx * dx + dz * dz + this.lodHeight * this.lodHeight < r * r) {
        const h = size / 2;
        // Nearest child first: drawn front to back, the depth test rejects most hidden fragments unshaded.
        const nx = this.cx < x0 + h ? 0 : h;
        const nz = this.cz < z0 + h ? 0 : h;
        this.select(x0 + nx, z0 + nz, level - 1);
        this.select(x0 + h - nx, z0 + nz, level - 1);
        this.select(x0 + nx, z0 + h - nz, level - 1);
        this.select(x0 + h - nx, z0 + h - nz, level - 1);
        return;
      }
    }
    if (this.nodes >= MAX_NODES) return;
    const a = this.nodeAttr.array as Float32Array;
    const o = this.nodes++ * 4;
    a[o] = x0;
    a[o + 1] = z0;
    a[o + 2] = size / this.patch;
    a[o + 3] = this.ranges[level + FINE];
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
