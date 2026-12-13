import * as THREE from 'three';
import { BLEND_END, BLEND_START, GRID_SIZE, GRID_SPACING, OUTER_SIZE, OUTER_SPACING, STRATA_ELEVATIONS, heightAt } from '@mach/shared';
import { ATMOSPHERE_GLSL, OUTPUT_GLSL, atmosphereUniforms, registerSurfaceMaterial } from './atmosphere';
import { LEAF_SIZE, LEAVES, type TerrainData } from './terrainData';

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
  const res = await fetch(url);
  if (!res.ok) throw new Error(`failed to load ${url}`);
  const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none' });
  const canvas = new OffscreenCanvas(TEX, TEX);
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0, TEX, TEX);
  return g.getImageData(0, 0, TEX, TEX).data;
}

export interface TextureArrays { albedo: THREE.DataArrayTexture; normal: THREE.DataArrayTexture; arm: THREE.DataArrayTexture; means: THREE.Vector3[] }
export type TerrainTextures = TextureArrays;

/** Loads PBR sets from /assets/textures into 2D array textures (one layer per set) and measures each set's mean albedo. */
export async function loadTextureArrays(names: readonly string[], anisotropy: number): Promise<TextureArrays> {
  const kinds = ['color', 'normal_gl', 'arm'] as const;
  const n = names.length;
  const buffers = kinds.map(() => new Uint8Array(TEX * TEX * 4 * n));
  await Promise.all(names.flatMap((name, l) => kinds.map(async (k, ki) => {
    buffers[ki].set(await loadPixels(`/assets/textures/${name}/${name}_${k}_1k.webp`), l * TEX * TEX * 4);
  })));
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

/** Colour of the sandstone by elevation: broad formations, each split into thin beds. */
function strataTexture(): THREE.DataTexture {
  const W = 2048;
  const TOP = 1640; // metres covered
  const pale = [0.60, 0.42, 0.27];
  const red = [0.42, 0.215, 0.14];
  const dark = [0.235, 0.135, 0.095];
  const cream = [0.70, 0.56, 0.41];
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

const VERT = /* glsl */ `
uniform sampler2D uHeight;
uniform sampler2D uHeightOuter;
uniform vec3 uLodCenter; // xz of the camera, and half its height above ground
attribute vec4 aNode; // x0, z0, cell size, lod range
varying vec3 vWorld;

float spline(sampler2D t, vec2 g, int n) {
  vec2 i = floor(g);
  vec2 f = g - i;
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;
  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  ivec2 b = ivec2(i) - 1;
  ivec2 lo = ivec2(0);
  ivec2 hi = ivec2(n - 1);
  float h = 0.0;
  for (int j = 0; j < 4; j++) {
    float wz = j == 0 ? w0.y : j == 1 ? w1.y : j == 2 ? w2.y : w3.y;
    float row =
      w0.x * texelFetch(t, clamp(b + ivec2(0, j), lo, hi), 0).r +
      w1.x * texelFetch(t, clamp(b + ivec2(1, j), lo, hi), 0).r +
      w2.x * texelFetch(t, clamp(b + ivec2(2, j), lo, hi), 0).r +
      w3.x * texelFetch(t, clamp(b + ivec2(3, j), lo, hi), 0).r;
    h += wz * row;
  }
  return h;
}

// Mirrors heightAt() in shared/src/terrain.ts.
float terrainHeight(vec2 xz) {
  float edge = max(abs(xz.x), abs(xz.y));
  float w = smoothstep(${BLEND_START.toFixed(1)}, ${BLEND_END.toFixed(1)}, edge);
  float h = 0.0;
  if (w < 1.0) h = (1.0 - w) * spline(uHeight, xz / ${GRID_SPACING.toFixed(1)} + ${(GRID_SIZE / 2).toFixed(1)}, ${GRID_SIZE});
  if (w > 0.0) h += w * spline(uHeightOuter, xz / ${OUTER_SPACING.toFixed(1)} + ${(OUTER_SIZE / 2).toFixed(1)}, ${OUTER_SIZE});
  return h;
}

void main() {
  vec2 g = position.xy;
  vec2 xz = aNode.xy + g * aNode.z;
  // CDLOD: odd vertices slide onto their even neighbours as the node nears the edge of its range,
  // so it matches the next coarser level exactly where the two meet.
  float m = clamp((length(vec3(xz - uLodCenter.xy, uLodCenter.z)) - 0.80 * aNode.w) / (0.15 * aNode.w), 0.0, 1.0);
  xz -= fract(g * 0.5) * 2.0 * aNode.z * m;
  vWorld = vec3(xz.x, terrainHeight(xz), xz.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;

const FRAG = /* glsl */ `
${ATMOSPHERE_GLSL}
precision highp sampler2DArray;
uniform sampler2D uSurf;
uniform sampler2D uSurfOuter;
uniform sampler2D uMask;
uniform sampler2D uMaskOuter;
uniform sampler2D uStrata;
uniform sampler2DArray uAlbedo;
uniform sampler2DArray uNormal;
uniform sampler2DArray uArm;
uniform vec3 uMean[5];
varying vec3 vWorld;

const float OUTER_HALF = ${((OUTER_SIZE * OUTER_SPACING) / 2).toFixed(1)};
const float OUTER_N = ${OUTER_SIZE.toFixed(1)};

vec3 gAlbedo;
vec3 gBump;   // world-space normal offset
float gRough;
float gAo;
float gDist;
vec3 gDx;
vec3 gDy;

// One planar projection of a layer at two scales. 'tu'/'tv' are the world axes of u and v.
void project(float layer, vec2 uv, vec2 dx, vec2 dy, vec3 tu, vec3 tv, float near, float far, vec3 tint, float w) {
  int l = int(layer);
  vec3 a = textureGrad(uAlbedo, vec3(uv / far, layer), dx / far, dy / far).rgb / uMean[l];
  #if SIMPLE
  // Lowest tier: one colour sample per projection, lit by the baked normal.
  gAlbedo += w * tint * a;
  gRough += w * 0.9;
  gAo += w;
  #else
  vec2 n = textureGrad(uNormal, vec3(uv / far, layer), dx / far, dy / far).xy * 2.0 - 1.0;
  float rough = 0.9;
  float ao = 1.0;
  float nearW = 1.0 - smoothstep(near * 10.0, near * 34.0, gDist);
  #if DETAIL
  if (nearW > 0.0) {
    vec3 na = textureGrad(uAlbedo, vec3(uv / near, layer), dx / near, dy / near).rgb / uMean[l];
    vec2 nn = textureGrad(uNormal, vec3(uv / near, layer), dx / near, dy / near).xy * 2.0 - 1.0;
    vec3 arm = textureGrad(uArm, vec3(uv / near, layer), dx / near, dy / near).rgb;
    a *= mix(vec3(1.0), na, nearW);
    n = n * (1.0 - 0.4 * nearW) + nn * nearW;
    rough = mix(rough, arm.g, nearW);
    ao = mix(1.0, arm.r, nearW);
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
  float outer = smoothstep(${BLEND_START.toFixed(1)}, ${BLEND_END.toFixed(1)}, edge);
  vec2 uvI = P.xz / (2.0 * INNER_HALF) + 0.5 + 0.5 / GRID_N;
  vec2 uvO = P.xz / (2.0 * OUTER_HALF) + 0.5 + 0.5 / OUTER_N;
  vec4 surf = mix(texture2D(uSurf, uvI), texture2D(uSurfOuter, uvO), outer);
  vec4 mask = mix(texture2D(uMask, uvI), texture2D(uMaskOuter, uvO), outer);
  vec2 nxz = surf.rg * 2.0 - 1.0;
  vec3 N = normalize(vec3(nxz.x, sqrt(max(1.0 - dot(nxz, nxz), 0.0)), nxz.y));

  // Large-scale variation, so no material ever reads as a flat tiled colour.
  float macro = texture2D(uNoiseTex, P.xz / 5200.0).r;
  float meso = texture2D(uNoiseTex, P.xz / 640.0 + 0.37).g;
  float micro = texture2D(uNoiseTex, P.xz / 61.0 + 0.11).b;

  float slope = 1.0 - N.y;
  float rock = surf.a;
  float sandM = mask.r;
  float playa = mask.g;
  float works = mask.b;
  // Sand drifts onto ledges and gentle rock, and slides off anything steeper than repose.
  float drift = smoothstep(0.42, 0.62, meso + 0.25 * macro) * (1.0 - smoothstep(0.04, 0.16, slope)) * 0.7;
  float cliff = rock * smoothstep(0.13, 0.36, slope + 0.06 * (micro - 0.5));
  float wCliff = cliff;
  float wSand = max(sandM * (1.0 - rock), drift * rock * (1.0 - works)) * (1.0 - smoothstep(0.34, 0.5, slope)) * (1.0 - cliff);
  float wPlaya = playa * (1.0 - cliff) * (1.0 - wSand);
  float rest = max(1.0 - wCliff - wSand - wPlaya, 0.0);
  float wSlab = rest * rock * smoothstep(0.35, 0.6, meso);
  float wGravel = rest - wSlab;

  // Strata colour by elevation, beds wavering a few metres and dipping gently to the east.
  float bedY = P.y + 9.0 * (meso - 0.5) + 5.0 * (micro - 0.5) + P.x * 0.004;
  vec3 strata = texture2D(uStrata, vec2(bedY / 1640.0, 0.5)).rgb;
  strata *= 0.86 + 0.28 * macro;
  // Desert varnish: dark streaks draining down cliff faces.
  float streak = texture2D(uNoiseTex, vec2(dot(P.xz, vec2(0.7071, 0.7071)) / 90.0, P.y / 1400.0)).a;
  strata *= 1.0 - 0.35 * cliff * smoothstep(0.52, 0.8, streak);

  vec3 sandCol = mix(vec3(0.63, 0.515, 0.385), vec3(0.69, 0.60, 0.47), macro) * (0.93 + 0.14 * meso);
  vec3 gravelCol = mix(vec3(0.47, 0.375, 0.285), vec3(0.56, 0.46, 0.35), meso) * (0.9 + 0.2 * macro);
  gravelCol = mix(gravelCol, vec3(0.36, 0.32, 0.29), works * 0.75);
  vec3 slabCol = mix(strata, gravelCol, 0.35);
  vec3 playaCol = vec3(0.80, 0.745, 0.64) * (0.92 + 0.12 * macro);

  gAlbedo = vec3(0.0);
  gBump = vec3(0.0);
  gRough = 0.0;
  gAo = 0.0;
  const vec3 X = vec3(1.0, 0.0, 0.0);
  const vec3 Y = vec3(0.0, 1.0, 0.0);
  const vec3 Z = vec3(0.0, 0.0, 1.0);
  if (wSand > 0.003) project(0.0, P.xz, gDx.xz, gDy.xz, X, Z, 26.0, 310.0, sandCol, wSand);
  if (wGravel > 0.003) project(3.0, P.xz, gDx.xz, gDy.xz, X, Z, 19.0, 230.0, gravelCol, wGravel);
  if (wSlab > 0.003) project(2.0, P.xz, gDx.xz, gDy.xz, X, Z, 34.0, 390.0, slabCol, wSlab);
  if (wPlaya > 0.003) project(4.0, P.xz, gDx.xz, gDy.xz, X, Z, 14.0, 170.0, playaCol, wPlaya);
  if (wCliff > 0.003) {
    vec2 b = pow(abs(N.xz), vec2(3.0));
    b /= max(b.x + b.y, 1e-4);
    if (b.x > 0.02) project(1.0, P.zy, gDx.zy, gDy.zy, Z * sign(N.x), Y, 44.0, 370.0, strata, wCliff * b.x);
    if (b.y > 0.02) project(1.0, P.xy, gDx.xy, gDy.xy, X * sign(N.z), Y, 44.0, 370.0, strata, wCliff * b.y);
  }
  float total = wSand + wGravel + wSlab + wPlaya + wCliff;
  vec3 albedo = gAlbedo / total;
  float rough = mix(gRough / total, 0.55, wPlaya * 0.8);
  float ao = surf.b * (gAo / total);
  float bump = mix(0.85, 0.5, wSand) / (1.0 + gDist / 9000.0);
  vec3 n = normalize(N + (gBump / total) * bump);

  vec3 V = normalize(cameraPosition - P);
  float nl = dot(n, uSunDir);
  // Slight wrap so crests and rims facing the sun pick up a thin highlight.
  float wrap = clamp((nl + 0.12) / 1.12, 0.0, 1.0);
  float shadow = mix(terrainShadow(P.xz, 0.0), 1.0, outer);
  // Macro normal keeps the detail normal from lighting faces that are turned away.
  shadow *= smoothstep(-0.08, 0.06, dot(N, uSunDir));
  vec3 direct = uSunColor * wrap * shadow;
  float up = 0.5 + 0.5 * n.y;
  vec3 ambient = mix(uGroundBounce, uSkyAmbient, up) * ao;
  // Sunlit ground and walls throw warm light into shadowed faces that look away from the sun.
  ambient += uSunColor * vec3(0.5, 0.4, 0.3) * 0.085 * (0.6 + 0.4 * ao) * clamp(0.6 - dot(n, uSunDir) * 0.4, 0.0, 1.0) * (1.0 - 0.6 * up) * (1.0 + 2.0 * (1.0 - shadow));
  vec3 color = albedo / PI * (direct + ambient);

  #if !SIMPLE
  vec3 H = normalize(V + uSunDir);
  float a2 = rough * rough; a2 *= a2;
  float nh = max(dot(n, H), 0.0);
  float d = nh * nh * (a2 - 1.0) + 1.0;
  float fres = 0.04 + 0.96 * pow(1.0 - max(dot(V, H), 0.0), 5.0);
  color += uSunColor * shadow * max(nl, 0.0) * fres * a2 / (PI * d * d) * 0.25 * ao;
  #endif

  gl_FragColor = vec4(surfaceOutput(color, P), 1.0);
  ${OUTPUT_GLSL}
}
`;

export interface TerrainOptions { lodRange: number; detail: boolean; simple: boolean; drawDistance: number }

export class Terrain {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  /** Nodes and triangles submitted last frame. */
  nodes = 0;
  triangles = 0;
  private nodeAttr: THREE.InstancedBufferAttribute;
  private geometry: THREE.InstancedBufferGeometry;
  private ranges = new Float32Array(LEVELS + FINE);
  private lodHeight = 0;
  private drawDistance = Infinity;
  private frustum = new THREE.Frustum();
  private matrix = new THREE.Matrix4();
  private box = new THREE.Box3();
  private cx = 0;
  private cz = 0;

  constructor(private data: TerrainData, tex: TerrainTextures, opts: TerrainOptions) {
    const geo = new THREE.InstancedBufferGeometry();
    const n = PATCH + 1;
    const pos = new Float32Array(n * n * 3);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) pos.set([i, j, 0], (j * n + i) * 3);
    const idx = new Uint16Array(PATCH * PATCH * 6);
    let k = 0;
    for (let j = 0; j < PATCH; j++) {
      for (let i = 0; i < PATCH; i++) {
        const a = j * n + i;
        // Alternate the diagonal so the mesh has no directional grain.
        if ((i + j) & 1) { idx.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], k); } else { idx.set([a, a + n, a + n + 1, a, a + n + 1, a + 1], k); }
        k += 6;
      }
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.nodeAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_NODES * 4), 4);
    this.nodeAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aNode', this.nodeAttr);
    this.geometry = geo;

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        ...atmosphereUniforms,
        uHeight: { value: data.heightTex },
        uHeightOuter: { value: data.outerHeightTex },
        uSurf: { value: data.surfTex },
        uSurfOuter: { value: data.outerSurfTex },
        uMask: { value: data.maskTex },
        uMaskOuter: { value: data.outerMaskTex },
        uStrata: { value: strataTexture() },
        uAlbedo: { value: tex.albedo },
        uNormal: { value: tex.normal },
        uArm: { value: tex.arm },
        uMean: { value: tex.means },
        uLodCenter: { value: new THREE.Vector3() },
      },
      defines: { DETAIL: opts.detail ? 1 : 0, SIMPLE: opts.simple ? 1 : 0 },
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
    const detail = opts.detail ? 1 : 0;
    const simple = opts.simple ? 1 : 0;
    if (this.material.defines.DETAIL !== detail || this.material.defines.SIMPLE !== simple) {
      this.material.defines.DETAIL = detail;
      this.material.defines.SIMPLE = simple;
      this.material.needsUpdate = true;
    }
  }

  update(camera: THREE.Camera): void {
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
    this.triangles = this.nodes * PATCH * PATCH * 2;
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
    a[o + 2] = size / PATCH;
    a[o + 3] = this.ranges[level + FINE];
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
