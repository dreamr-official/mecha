import * as THREE from 'three';
import { GRID_SIZE, GRID_SPACING, STRUCTURES, STRUCTURE_SITES, SUN_DIR, heightAt, StructMaterial, structureAt, type StructPrim } from '@mach/shared';
import { ATMOSPHERE_GLSL, OUTPUT_GLSL, atmosphereUniforms, registerSurfaceMaterial } from './atmosphere';
import { loadTextureArrays, type TextureArrays } from './Terrain';
import { sunShadow } from './terrainData';

export const STRUCTURE_LAYERS = ['concrete_wall_008', 'metal_plate_02', 'rusty_metal_04'] as const;
export const loadStructureTextures = (anisotropy: number) => loadTextureArrays(STRUCTURE_LAYERS, anisotropy);

/**
 * Shadows of the structures on the ground: for every terrain sample down-sun of a site, march
 * towards the sun through the shared collision primitives.
 */
export function castStructureShadows(shadow: Float32Array, surface: Float32Array): void {
  const [sx, sy, sz] = SUN_DIR;
  const horiz = Math.hypot(sx, sz);
  const half = GRID_SIZE / 2;
  const STEP = 9;
  for (const site of STRUCTURE_SITES) {
    // Height range of the site's primitives.
    let top = -Infinity;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const p of STRUCTURES) {
      if (Math.hypot(p.x - site.x, p.z - site.z) > site.radius + 200) continue;
      top = Math.max(top, p.y + p.hy);
      const r = Math.hypot(p.hx, p.hz);
      x0 = Math.min(x0, p.x - r); x1 = Math.max(x1, p.x + r);
      z0 = Math.min(z0, p.z - r); z1 = Math.max(z1, p.z + r);
    }
    if (top === -Infinity) continue;
    // Shadows reach down-sun by height / tan(elevation).
    const reach = (top / sy) * horiz;
    const ex = (-sx / horiz) * reach;
    const ez = (-sz / horiz) * reach;
    const i0 = Math.max(0, Math.floor((Math.min(x0, x0 + ex)) / GRID_SPACING) + half);
    const i1 = Math.min(GRID_SIZE - 1, Math.ceil((Math.max(x1, x1 + ex)) / GRID_SPACING) + half);
    const j0 = Math.max(0, Math.floor((Math.min(z0, z0 + ez)) / GRID_SPACING) + half);
    const j1 = Math.min(GRID_SIZE - 1, Math.ceil((Math.max(z1, z1 + ez)) / GRID_SPACING) + half);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = j * GRID_SIZE + i;
        if (shadow[k] > 20) continue;
        let x = (i - half) * GRID_SPACING;
        let z = (j - half) * GRID_SPACING;
        let y = surface[k] + 3;
        // Skip the part of the ray before it can reach the site's bounds.
        let hit = false;
        for (let t = 0; y < top; t++) {
          x += sx * STEP; y += sy * STEP; z += sz * STEP;
          if (x < x0 - 20 && sx < 0) break;
          if (x > x1 + 20 && sx > 0) break;
          if (z < z0 - 20 && sz < 0) break;
          if (z > z1 + 20 && sz > 0) break;
          if (x < x0 || x > x1 || z < z0 || z > z1) continue;
          if (structureAt(x, y, z, 3) >= 0) { hit = true; break; }
        }
        if (hit) shadow[k] = Math.max(shadow[k], 40);
      }
    }
  }
}

const VERT = /* glsl */ `
attribute vec4 aCentre;  // xyz, yaw
attribute vec4 aSize;    // half extents, taper
attribute vec2 aMaterial; // material id, per-primitive seed
uniform float uPixelAngle; // radians per pixel
varying vec3 vWorld;
varying vec3 vLocal;
varying vec3 vNormal;
varying vec3 vFace;
varying vec4 vSize;
varying vec2 vMaterial;
void main() {
  float f = position.y * 0.5 + 0.5;
  float scale = 1.0 + (aSize.w - 1.0) * f;
  // Members thinner than a pixel are widened to one, so masts and pipes hold as lines instead of breaking into dashes.
  float px = distance(aCentre.xyz, cameraPosition) * uPixelAngle;
  vec3 wide = aMaterial.x > 8.5 ? vec3(1.0) : clamp(0.75 * px / aSize.xyz, 1.0, 12.0);
  vec3 local = vec3(position.x * aSize.x * scale, position.y * aSize.y, position.z * aSize.z * scale) * wide;
  float c = cos(aCentre.w);
  float s = sin(aCentre.w);
  vec3 n = normal;
  // Tapered sides lean inwards.
  if (abs(n.y) < 0.5) n.y = (1.0 - aSize.w) * (abs(n.x) * aSize.x + abs(n.z) * aSize.z) / (2.0 * aSize.y);
  n = normalize(n);
  vFace = normal;
  vNormal = vec3(c * n.x + s * n.z, n.y, -s * n.x + c * n.z);
  vWorld = aCentre.xyz + vec3(c * local.x + s * local.z, local.y, -s * local.x + c * local.z);
  vLocal = local;
  vSize = aSize;
  vMaterial = aMaterial;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;

const FRAG = /* glsl */ `
${ATMOSPHERE_GLSL}
precision highp sampler2DArray;
uniform sampler2DArray uAlbedo;
uniform sampler2DArray uNormal;
uniform sampler2DArray uArm;
uniform vec3 uMean[3];
varying vec3 vWorld;
varying vec3 vLocal;
varying vec3 vNormal;
varying vec3 vFace;
varying vec4 vSize;
varying vec2 vMaterial;

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
// Antialiased grid line: 1 on a line of the given width (metres), with distance fade handled by fwidth.
float gridLine(vec2 uv, float cell, float width) {
  vec2 g = abs(fract(uv / cell - 0.5) - 0.5) * cell;
  vec2 w = fwidth(uv);
  vec2 l = 1.0 - smoothstep(vec2(width) * 0.5, vec2(width) * 0.5 + w, g);
  // Lines thinner than a pixel fade rather than alias.
  l *= clamp(vec2(width) / max(w, vec2(1e-4)), 0.0, 1.0);
  return max(l.x, l.y);
}

void main() {
  int mat = int(vMaterial.x + 0.5);
  float seed = vMaterial.y;
  vec3 N = normalize(vNormal);
  bool cyl = CYLINDER == 1;
  bool topFace = abs(vFace.y) > 0.5;
  // Surface coordinates in metres: across the face and up it.
  vec2 uv;
  if (topFace) uv = vLocal.xz;
  else if (cyl) uv = vec2(atan(vLocal.z, vLocal.x) * vSize.x, vWorld.y);
  else uv = vec2(abs(vFace.x) > 0.5 ? vLocal.z : vLocal.x, vWorld.y);
  uv += seed * 977.0 * vec2(1.0, 0.0) * (topFace ? 0.0 : 1.0);
  float dist = distance(vWorld, cameraPosition);

  // Palette (linear).
  vec3 base;
  float rough = 0.8;
  float layer = 0.0;
  float panelDepth = 1.0;
  if (mat == 0) { base = vec3(0.62, 0.565, 0.435); rough = 0.62; }
  else if (mat == 1) { base = vec3(0.33, 0.265, 0.175); rough = 0.9; }
  else if (mat == 2) { base = vec3(0.16, 0.145, 0.125); rough = 0.55; layer = 1.0; }
  else if (mat == 3) { base = vec3(0.255, 0.07, 0.025); rough = 0.85; layer = 2.0; }
  else if (mat == 4) { base = vec3(0.105, 0.088, 0.074); rough = 0.82; panelDepth = 0.0; }
  else if (mat == 8) { base = vec3(0.47, 0.34, 0.25); rough = 0.95; panelDepth = 0.0; }
  else if (mat == 9) { base = vec3(0.2, 0.175, 0.15); rough = 0.7; panelDepth = 0.0; }
  else if (mat == 5) { base = vec3(0.02, 0.0155, 0.013); rough = 0.9; layer = 1.0; }
  else if (mat == 6) { base = vec3(0.50, 0.41, 0.31); rough = 0.97; layer = 0.0; panelDepth = 0.0; }
  else { base = vec3(0.0); panelDepth = 0.0; }

  // Texture at two scales so it holds from 30 m to 3 km.
  float t0 = 14.0, t1 = 96.0;
  vec3 texA = texture(uAlbedo, vec3(uv / t0, layer)).rgb / uMean[int(layer)];
  vec3 texB = texture(uAlbedo, vec3(uv / t1 + 0.37, layer)).rgb / uMean[int(layer)];
  float nearW = 1.0 - smoothstep(250.0, 900.0, dist);
  vec3 tex = mix(vec3(1.0), texA, nearW) * mix(vec3(1.0), texB, 0.75);
  vec3 arm = texture(uArm, vec3(uv / t0, layer)).rgb;
  vec2 nt = (texture(uNormal, vec3(uv / t0, layer)).xy * 2.0 - 1.0) * nearW;
  if (mat == 4) { tex = mix(vec3(1.0), tex, 0.6); nt *= 0.5; }

  // Panels on the 30 m module, each a slightly different age, with 7.5 m sub-seams.
  vec2 pid = floor(uv / 30.0);
  float pv = hash21(pid + seed * 31.0);
  float seam = gridLine(uv, 30.0, 0.55) * panelDepth;
  float sub = gridLine(uv, 7.5, 0.18) * panelDepth * (mat <= 1 ? 1.0 : 0.4);
  vec3 albedo = base * tex * (0.86 + 0.28 * pv * panelDepth);
  // Louvred recesses and dark service bays break up the big ivory faces.
  float recess = 0.0;
  if (mat == 0 && !topFace) {
    vec2 q = fract(uv / 30.0);
    float pick = step(0.86, hash21(pid * 1.7 + 4.2 + seed));
    float inside = step(0.2, q.x) * step(q.x, 0.8) * step(0.25, q.y) * step(q.y, 0.75);
    float slat = 0.55 + 0.45 * step(0.5, fract(uv.y / 1.5));
    recess = pick * inside;
    albedo = mix(albedo, vec3(0.035, 0.032, 0.03) * slat, recess * clamp(30.0 / max(fwidth(uv.y) * 30.0, 1e-3), 0.0, 1.0) * 0.9);
  }
  // Rows of small deep-set openings on some panels: the only thing on these faces at human scale.
  if (mat <= 1 && !topFace && !cyl) {
    float pick = step(0.62, hash21(pid * 2.3 + 9.1 + seed)) * (1.0 - recess);
    vec2 cell = vec2(3.75, 3.75);
    vec2 q = fract(uv / cell) * cell;
    vec2 pq = fract(uv / 30.0) * 30.0;
    vec2 fw = fwidth(uv);
    vec2 lo = smoothstep(vec2(1.25, 1.0) - fw, vec2(1.25, 1.0) + fw, q);
    vec2 hi = 1.0 - smoothstep(vec2(2.5, 2.7) - fw, vec2(2.5, 2.7) + fw, q);
    // Keep clear of the panel seams, and fade out once an opening is under a pixel.
    float margin = step(3.0, pq.x) * step(pq.x, 27.0) * step(3.0, pq.y) * step(pq.y, 27.0);
    float open = pick * margin * lo.x * lo.y * hi.x * hi.y * clamp(1.2 / max(fw.x, fw.y), 0.0, 1.0);
    // The sill catches light, the head is in shade.
    albedo = mix(albedo, vec3(0.03, 0.03, 0.032) + 0.05 * smoothstep(2.2, 1.0, q.y), open * 0.92);
    recess = max(recess, open * 0.6);
  }
  albedo *= 1.0 - 0.55 * seam - 0.2 * sub;
  // Ancient stone: thick beds of differing colour, worn by sand; one great niche carved in each tall face, a seam of light inlaid down it.
  float glow = 0.0;
  if (mat == 3 && vSize.x > 900. && abs(vFace.z) > .5) {
    float web = abs(abs(fract(vLocal.x / 26.) - .5) * 20. - 5. - vLocal.y);
    float rim = abs(vLocal.y) - 4.7;
    float steel = max(smoothstep(-.25,.25,rim), 1. - smoothstep(.5,1.5,web));
    albedo = mix(vec3(.035,.026,.022), albedo * 2.3, steel);
    glow = (1. - smoothstep(.4,1.3,abs(mod(vLocal.x+40.,80.)-40.))) * smoothstep(4.,5.,vLocal.y);
  }
  if (mat == 4 || mat == 8) {
    float bed = texture2D(uNoiseTex, vec2(0.37, vWorld.y / (mat == 8 ? 700.0 : 2600.0) + (mat == 8 ? 0.0 : seed))).r;
    float fine = texture2D(uNoiseTex, vec2(uv.x / 4000.0, vWorld.y / 260.0)).g;
    albedo *= 0.62 + 0.5 * bed + 0.34 * fine;
    float worn = texture2D(uNoiseTex, uv / 170.0 + seed).b;
    float pit = texture2D(uNoiseTex, uv / 23.0 + seed * 2.0).r;
    albedo = mix(albedo, albedo * 1.5 + 0.012, smoothstep(0.5, 0.8, worn) * 0.7);
    albedo *= 1.0 - 0.45 * smoothstep(0.62, 0.8, pit) * nearW;
    if (mat == 8) albedo = mix(albedo, albedo * vec3(0.55, 0.36, 0.27), smoothstep(0.45, 0.7, bed) * 0.6);
  }
  if (mat == 4 && !topFace && vSize.y > 100.0) {
    float across = abs(vFace.x) > 0.5 ? vLocal.z : vLocal.x;
    float halfW = (abs(vFace.x) > 0.5 ? vSize.z : vSize.x) * (1.0 + (vSize.w - 1.0) * (vLocal.y / vSize.y * 0.5 + 0.5));
    float upF = vLocal.y / vSize.y * 0.5 + 0.5;
    if (halfW > 30.0) {
      float fwu = max(fwidth(across), fwidth(vLocal.y));
      float a = abs(across) / halfW;
      float lo = 0.14 + 0.1 * hash21(vec2(seed * 31.0, 3.0));
      float hi = 0.62 + 0.22 * hash21(vec2(seed * 17.0, 5.0));
      float inX = 1.0 - smoothstep(0.36, 0.36 + fwu / halfW, a);
      float inY = smoothstep(lo, lo + fwu / (2.0 * vSize.y), upF) * (1.0 - smoothstep(hi, hi + fwu / (2.0 * vSize.y), upF));
      float niche = inX * inY;
      // Stepped reveal: a second, deeper panel inside the first.
      float inner = (1.0 - smoothstep(0.2, 0.2 + fwu / halfW, a)) * smoothstep(lo + 0.04, lo + 0.045, upF) * (1.0 - smoothstep(hi - 0.05, hi - 0.045, upF));
      albedo *= 1.0 - 0.38 * niche - 0.3 * inner;
      recess = max(recess, 0.5 * niche + 0.4 * inner);
      // The head of the niche is in shade, as a deep cut would be.
      albedo *= 1.0 - 0.5 * niche * smoothstep(hi - 0.1, hi, upF);
      float w = max(1.6, 0.9 * fwu);
      glow = (1.0 - smoothstep(w * 0.5, w, abs(across))) * min(1.0, 1.6 / w) * smoothstep(lo + 0.06, lo + 0.08, upF) * (1.0 - smoothstep(hi - 0.1, hi - 0.07, upF));
      // The seam is broken where the stone has failed.
      glow *= step(0.3, texture2D(uNoiseTex, vec2(seed, vLocal.y / 900.0)).g);
    }
  }

  // Weathering: rust and grime run down from seams and tops; sand piles against the base.
  float n1 = texture2D(uNoiseTex, vec2(uv.x / 37.0, uv.y / 900.0) + seed).r;
  float n2 = texture2D(uNoiseTex, uv / 210.0 + seed * 3.1).g;
  float n3 = texture2D(uNoiseTex, vec2(uv.x / 9.0, uv.y / 260.0) + seed * 1.3).b;
  float fromTop = topFace ? 0.0 : clamp((vSize.y - vLocal.y) / 140.0, 0.0, 1.0);
  float streak = smoothstep(0.55, 0.85, n1 * 0.6 + n3 * 0.5) * (1.0 - 0.75 * fromTop) * (topFace ? 0.0 : 1.0);
  if (mat <= 1) albedo = mix(albedo, albedo * vec3(0.45, 0.26, 0.15), streak * 0.75);
  else if (mat == 2 || mat == 3) albedo = mix(albedo, vec3(0.19, 0.06, 0.025) * tex, smoothstep(0.35, 0.8, n2 + 0.35 * n3) * 0.7);
  albedo *= 0.8 + 0.4 * n2;
  if (mat == 6) {
    // Drifted sand: wind ripples, no grime.
    albedo = base * mix(vec3(1.0), texB, 0.5) * (0.9 + 0.2 * n2);
    nt = vec2(sin(uv.x * 2.1 + n2 * 9.0), 0.0) * 0.25 * nearW;
  } else if (mat != 4 && mat != 7) {
    float ground = shadowCeilingGround(vWorld.xz);
    float above = vWorld.y - ground;
    float sandUp = 1.0 - smoothstep(4.0, 26.0 + 30.0 * n2, above);
    // A tide mark of grime and scour above the sand line, ragged along the wall.
    float tide = (1.0 - smoothstep(18.0, 50.0 + 60.0 * n1, above)) * (topFace ? 0.0 : 1.0);
    albedo *= 1.0 - 0.38 * tide * (0.5 + 0.5 * n3);
    albedo = mix(albedo, vec3(0.50, 0.41, 0.31), sandUp * 0.85);
    // Wind-blown dust lies on every upward face.
    albedo = mix(albedo, vec3(0.48, 0.40, 0.30), smoothstep(0.6, 1.0, N.y) * (0.35 + 0.35 * n2));
    rough = mix(rough, 0.95, max(sandUp, streak));
  }

  // Perturb the normal with the texture, in the face's tangent frame.
  vec3 T = topFace ? vec3(1.0, 0.0, 0.0) : normalize(cross(vec3(0.0, 1.0, 0.0), N));
  vec3 B = cross(N, T);
  // Shells are stiffened by vertical ribs every few metres, plating by its seams.
  float rib = 0.0;
  if (cyl && !topFace) {
    float ru = fract(uv.x / 5.0) - 0.5;
    rib = clamp(0.35 / max(fwidth(uv.x), 1e-3), 0.0, 1.0);
    nt.x += rib * 1.4 * ru * (1.0 - smoothstep(0.06, 0.12, abs(ru)));
  }
  vec3 n = normalize(N + (T * nt.x + B * nt.y) * 0.5);

  vec3 V = normalize(cameraPosition - vWorld);
  float nl = dot(n, uSunDir);
  // Terrain shadow from the baked shadow volume; structures do not shadow each other.
  float shadow = smoothstep(-10.0, 10.0, vWorld.y - shadowCeiling(vWorld.xz));
  shadow = mix(shadow, 1.0, step(INNER_HALF, max(abs(vWorld.x), abs(vWorld.z))));
  shadow *= smoothstep(-0.05, 0.05, dot(N, uSunDir));
  shadow *= structureShadow(vWorld, N);
  float up = 0.5 + 0.5 * n.y;
  // Occlusion: undersides, recesses, seams, and the first metres above the ground.
  float ao = mix(1.0, arm.r, nearW) * (1.0 - 0.6 * recess) * (1.0 - 0.3 * seam);
  ao *= mix(0.55, 1.0, smoothstep(-1.0, -0.2, N.y));
  // Walls darken into the ground they stand on.
  if (!topFace && mat != 6) ao *= mix(0.55, 1.0, smoothstep(0.0, 14.0, vWorld.y - shadowCeilingGround(vWorld.xz)));
  vec3 ambient = mix(uGroundBounce, uSkyAmbient, up) * ao;
  ambient += uSunColor * vec3(0.5, 0.4, 0.3) * 0.07 * clamp(0.6 - nl * 0.4, 0.0, 1.0) * (1.0 - 0.5 * up);
  float strip = 0.0;
  if (mat == 9) {
    // Hall lining: no daylight reaches it. Inlaid strips run its length and light the stone around them.
    float along = abs(vFace.x) > 0.5 ? vLocal.z : vLocal.x;
    float across = topFace ? abs(vLocal.z) - 0.62 * vSize.z : abs(vLocal.y) - 0.5 * vSize.y;
    float fw = max(fwidth(across), 1e-3);
    float w = max(1.1, 0.8 * fw);
    // Strips are cut every 60 m by a rib, and some segments are dead.
    float seg = floor(along / 60.0);
    float live = step(0.22, hash21(vec2(seg, seed * 91.0 + (topFace ? 3.0 : 7.0) + sign(vLocal.y + vLocal.z))));
    float gap = smoothstep(2.0, 3.5, abs(fract(along / 60.0) - 0.5) * 60.0);
    strip = (1.0 - smoothstep(w * 0.5, w, abs(across))) * min(1.0, 1.1 / w) * live * gap;
    float rib = 1.0 - smoothstep(1.5, 2.5, abs(fract(along / 60.0) - 0.5) * 60.0);
    albedo *= 1.0 - 0.45 * rib;
    float spill = exp(-abs(across) / 16.0) * mix(0.35, 1.0, live);
    // A little daylight creeps in from each mouth.
    float mouth = exp(-(vSize.x - abs(along)) / 120.0);
    shadow = 0.0;
    ambient = vec3(1.0, 0.62, 0.3) * (0.05 + 1.6 * spill) + uSkyAmbient * mouth * 0.8;
  }
  vec3 color = albedo / PI * (uSunColor * max(nl, 0.0) * shadow + ambient);

  // Specular: sun lobe plus the sky reflected at grazing angles.
  vec3 H = normalize(V + uSunDir);
  float a2 = rough * rough; a2 *= a2;
  float nh = max(dot(n, H), 0.0);
  float d = nh * nh * (a2 - 1.0) + 1.0;
  float f0 = mat == 2 ? 0.35 : 0.04;
  float fres = f0 + (1.0 - f0) * pow(1.0 - max(dot(V, H), 0.0), 5.0);
  color += uSunColor * shadow * max(nl, 0.0) * fres * a2 / (PI * d * d) * 0.25;
  vec3 R = reflect(-V, n);
  float fr = f0 + (1.0 - f0) * pow(1.0 - max(dot(n, V), 0.0), 5.0);
  color += skyRadiance(normalize(vec3(R.x, abs(R.y) + 0.02, R.z))) * fr * (1.0 - rough) * (1.0 - rough) * ao * 0.6;

  // Work lights: warm lamps on the module, a row under the roof line and a row above the ground.
  if (!topFace && mat <= 2 && vSize.y > 20.0) {
    float fromRoof = vSize.y - vLocal.y;
    float fromGround = vLocal.y + vSize.y;
    float row = fromRoof < fromGround ? fromRoof - 7.0 : fromGround - 13.0;
    float lit = step(0.5, hash21(vec2(pid.x, fromRoof < fromGround ? 1.0 : 2.0) + seed * 57.0));
    vec2 d = vec2((fract(uv.x / 30.0) - 0.5) * 30.0, row);
    float r = length(d);
    float fw = max(fwidth(uv.x), fwidth(uv.y));
    // A lamp under a pixel across is spread over that pixel rather than lost.
    float radius = max(0.6, 0.9 * fw);
    float core = (1.0 - smoothstep(radius * 0.5, radius, r)) * min(1.0, 0.6 / radius);
    // The pool it throws down the wall, visible wherever the sun is not.
    float pool = step(0.0, d.y) * exp(-length(d * vec2(1.0, 0.4)) / 3.5) * (1.0 - smoothstep(4.0, 40.0, fw));
    vec3 lamp = vec3(1.0, 0.56, 0.22);
    color += lit * lamp * (core * 140.0 + pool * 4.0 * albedo);
  }

  color += (glow * 28.0 + strip * 60.0) * vec3(1.0, 0.6, 0.26);
  // Flare flame: brightest at the lip, flickering.
  if (mat == 7) {
    float h = clamp(vLocal.y / vSize.y * 0.5 + 0.5, 0.0, 1.0);
    float flick = 0.75 + 0.25 * texture2D(uNoiseTex, vec2(uTime * 0.9 + seed * 7.0, h * 0.3)).r;
    color = mix(vec3(1.0, 0.42, 0.1), vec3(1.0, 0.16, 0.03), h) * 420.0 * flick * (1.0 - 0.6 * h);
  }

  gl_FragColor = vec4(surfaceOutput(color, vWorld), 1.0);
  ${OUTPUT_GLSL}
}
`;

/** A drawn primitive: a collision primitive or a piece of dressing, with its shading seed. */
interface Drawn { p: StructPrim; seed: number }

const SAND = 6 as StructMaterial;
const FLAME = 7 as StructMaterial;
const ground = (x: number, z: number) => heightAt(x, z);
const DRESS_REACH = 2.5; // dressing stays inside the 3 m radius aircraft are tested with

/**
 * Architectural dressing, drawn but not collided with: plinths, cornices, pilasters on the 30 m
 * module, roof plant and masts, ledges on the basalt, flanges and galleries on tanks and stacks.
 * It never reaches further out of a collision primitive than DRESS_REACH, apart from roof plant,
 * which sits on top of it. `density` thins it for the lower quality tiers.
 */
function dress(density: number): Drawn[] {
  const out: Drawn[] = [];
  if (density <= 0) return out;
  STRUCTURES.forEach((p, k) => {
    let state = (k + 1) * 2654435761 >>> 0;
    const rand = () => {
      state = (state ^ (state << 13)) >>> 0; state = (state ^ (state >>> 17)) >>> 0; state = (state ^ (state << 5)) >>> 0;
      return state / 4294967296;
    };
    const c = Math.cos(p.yaw);
    const s = Math.sin(p.yaw);
    const add = (kind: 'box' | 'cyl', material: StructMaterial, lx: number, y: number, lz: number, hx: number, hy: number, hz: number, taper = 1) => {
      const keep = rand() <= density || material === FLAME;
      const seed = rand();
      if (!keep) return;
      out.push({ p: { kind, x: p.x + c * lx + s * lz, y, z: p.z - s * lx + c * lz, hx, hy, hz, yaw: p.yaw, taper, material, family: p.family }, seed });
    };
    const height = p.hy * 2;
    const base = p.y - p.hy;
    const top = p.y + p.hy;
    /** Half extents of the primitive at a height above its base. */
    const at = (h: number) => 1 + (p.taper - 1) * (h / height);

    if (p.kind === 'cyl') {
      // Flares burn at the tip of the tallest towers; lesser stacks carry a warm beacon ring.
      if (p.family === 'refinery' && height > 400) add('cyl', FLAME, 0, top + 21, 0, 9, 21, 9, 0.25);
      else if (p.family === 'refinery' && height > 200) add('cyl', FLAME, 0, top - 6, 0, p.hx * p.taper + 0.6, 0.7, p.hx * p.taper + 0.6);
      // Sand banked against the foot.
      if (p.hx >= 10 && base < ground(p.x, p.z) + 1) add('cyl', SAND, 0, base + 6.5, 0, p.hx + 9, 3.5, p.hx + 9, (p.hx + 1) / (p.hx + 9));
      if (p.hx < 6 || height < 40) return;
      const skin = p.material === StructMaterial.Soot || p.material === StructMaterial.Steel ? StructMaterial.Steel : p.material;
      // Flanges up the shell, a rim, and a gallery near the top of tall stacks.
      const rings = Math.min(5, Math.floor(height / 60));
      for (let i = 1; i <= rings; i++) {
        const h = (i / (rings + 1)) * height;
        add('cyl', skin, 0, base + h, 0, p.hx * at(h) + 1.2, 0.9, p.hx * at(h) + 1.2);
      }
      add('cyl', skin, 0, top - 1.5, 0, p.hx * p.taper + 1.6, 1.5, p.hx * p.taper + 1.6);
      if (height > 150) add('cyl', StructMaterial.Steel, 0, top - 24, 0, p.hx * at(height - 24) + DRESS_REACH, 0.6, p.hx * at(height - 24) + DRESS_REACH);
      return;
    }

    const lx = p.hx * 2;
    const lz = p.hz * 2;
    if (p.material === StructMaterial.Basalt) {
      return;
    }
    if (p.material !== StructMaterial.Ivory && p.material !== StructMaterial.Concrete) return;
    if (height < 40 || Math.min(lx, lz) < 40) {
      // Decks and beams: a kerb along each long edge.
      if (height >= 12 && Math.max(lx, lz) >= 120 && Math.min(lx, lz) >= 24 && p.taper === 1) {
        const alongX = lx >= lz;
        for (const side of [-1, 1]) {
          if (alongX) add('box', StructMaterial.Concrete, 0, top + 1.2, side * (p.hz - 1), p.hx, 1.2, 1);
          else add('box', StructMaterial.Concrete, side * (p.hx - 1), top + 1.2, 0, 1, 1.2, p.hz);
        }
      }
      return;
    }
    // Service runs: ducts along one wall with risers up to the roof, and a railed gallery round the building.
    if (p.taper === 1 && height >= 60) {
      const alongX = lx >= lz;
      const len = alongX ? lx : lz;
      const side = rand() < 0.5 ? -1 : 1;
      const runs = 1 + Math.floor(rand() * 3);
      for (let i = 0; i < runs; i++) {
        const h = 16 + i * 3.4 + rand() * 0.6;
        const t = 1.1 - i * 0.25;
        const material = i === 0 ? StructMaterial.Rust : StructMaterial.Steel;
        if (alongX) add('box', material, 0, base + h, side * (p.hz + t), p.hx - 4, t, t);
        else add('box', material, side * (p.hx + t), base + h, 0, t, t, p.hz - 4);
      }
      for (let o = -len / 2 + 22; o < len / 2 - 8; o += 60 + Math.floor(rand() * 3) * 30) {
        const up = (height - 16) / 2;
        if (alongX) add('box', StructMaterial.Rust, o, base + 16 + up, side * (p.hz + 0.9), 0.9, up, 0.9);
        else add('box', StructMaterial.Rust, side * (p.hx + 0.9), base + 16 + up, o, 0.9, up, 0.9);
      }
      for (let h = 45; h < height - 20; h += 90) {
        add('box', StructMaterial.Steel, 0, base + h, 0, p.hx + DRESS_REACH, 0.25, p.hz + DRESS_REACH);
        add('box', StructMaterial.Steel, 0, base + h + 1.3, 0, p.hx + DRESS_REACH, 0.12, p.hz + DRESS_REACH);
      }
    }
    // A broken parapet: upstands on the module along the roof edge.
    if (height >= 60) {
      for (const [len, alongX] of [[lx * p.taper, true], [lz * p.taper, false]] as const) {
        for (let o = -len / 2 + 7.5; o < len / 2 - 4; o += 15) {
          const h = 1.5 + 3.5 * rand() * rand();
          if (rand() < 0.35) continue;
          for (const side of [-1, 1]) {
            if (alongX) add('box', p.material, o, top + h, side * (p.hz * p.taper - 1.2), 4.5, h, 1.2);
            else add('box', p.material, side * (p.hx * p.taper - 1.2), top + h, o, 1.2, h, 4.5);
          }
        }
      }
    }
    // Sand banked against the foot, deeper on the windward side.
    if (base < ground(p.x, p.z) + 1) {
      const h = 3 + 3 * rand();
      const reach = 9 + 6 * rand();
      add('box', SAND, -reach * 0.35, base + 3 + h, 0, p.hx + reach, h, p.hz + reach * 0.7, Math.min((p.hx + 1) / (p.hx + reach), (p.hz + 1) / (p.hz + reach * 0.7)));
    }
    // Plinth and cornice.
    add('box', StructMaterial.Concrete, 0, base + 5, 0, p.hx + DRESS_REACH, 5, p.hz + DRESS_REACH, at(10));
    add('box', p.material, 0, top - 2, 0, p.hx * p.taper + DRESS_REACH, 2, p.hz * p.taper + DRESS_REACH);
    if (height > 150) add('box', p.material, 0, top - 32, 0, p.hx * at(height - 32) + 1.5, 1, p.hz * at(height - 32) + 1.5);
    // Pilasters on the module, on straight walls only.
    if (p.taper === 1 && height >= 60) {
      for (const [len, alongX] of [[lx, true], [lz, false]] as const) {
        const step = len > 900 ? 60 : 30;
        const n = Math.floor(len / step);
        if (n < 2) continue;
        for (let i = 1; i < n; i++) {
          const o = -len / 2 + (len - (n - 0) * step) / 2 + i * step;
          for (const side of [-1, 1]) {
            if (alongX) add('box', p.material, o, p.y - 3, side * (p.hz + 1.2), 2.2, p.hy - 5, 1.2);
            else add('box', p.material, side * (p.hx + 1.2), p.y - 3, o, 1.2, p.hy - 5, 2.2);
          }
        }
      }
    }
    // Roof plant: housings, ducts, tanks and the odd mast.
    const rx = p.hx * p.taper - 8;
    const rz = p.hz * p.taper - 8;
    if (rx > 20 && rz > 20) {
      const n = Math.min(12, Math.round((rx * rz) / 2500) + 2);
      for (let i = 0; i < n; i++) {
        const w = 6 + rand() * Math.min(22, rx * 0.4);
        const d = 6 + rand() * Math.min(22, rz * 0.4);
        const h = 3 + rand() * rand() * 16;
        const ox = (rand() * 2 - 1) * (rx - w);
        const oz = (rand() * 2 - 1) * (rz - d);
        const r = rand();
        if (r < 0.2) add('cyl', StructMaterial.Rust, ox, top + h, oz, Math.min(w, d) * 0.6, h, Math.min(w, d) * 0.6);
        else add('box', r < 0.6 ? StructMaterial.Steel : StructMaterial.Concrete, ox, top + h, oz, w, h, d);
      }
      if (rand() < 0.5) {
        const h = 25 + rand() * 45;
        add('cyl', StructMaterial.Steel, (rand() * 2 - 1) * rx, top + h, (rand() * 2 - 1) * rz, 0.9, h, 0.9, 0.4);
      }
    }
  });
  return out;
}

function instanced(geometry: THREE.BufferGeometry, list: Drawn[]): THREE.InstancedBufferGeometry {
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', geometry.getAttribute('position'));
  geo.setAttribute('normal', geometry.getAttribute('normal'));
  geo.setIndex(geometry.getIndex());
  const centre = new Float32Array(list.length * 4);
  const size = new Float32Array(list.length * 4);
  const material = new Float32Array(list.length * 2);
  list.forEach(({ p, seed }, i) => {
    centre.set([p.x, p.y, p.z, p.yaw], i * 4);
    size.set([p.hx, p.hy, p.hz, p.taper], i * 4);
    material.set([p.material, seed], i * 2);
  });
  geo.setAttribute('aCentre', new THREE.InstancedBufferAttribute(centre, 4));
  geo.setAttribute('aSize', new THREE.InstancedBufferAttribute(size, 4));
  geo.setAttribute('aMaterial', new THREE.InstancedBufferAttribute(material, 2));
  geo.instanceCount = list.length;
  return geo;
}

/** Angle one pixel subtends; set each frame from the camera and the drawing buffer. */
export const PIXEL_ANGLE = { value: 0.0016 };

/**
 * Shadows of the structures on each other, where they stand close together (the refinery and the comb):
 * the height of their combined shadow volume over a square of the playa, swept like the terrain's.
 */
function structureShadowField(): { texture: THREE.DataTexture; region: THREE.Vector3 } {
  const N = 1024;
  const near = STRUCTURES.filter((p) => (p.family === 'refinery' || p.family === 'comb') && p.hy * 2 >= 15);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of near) {
    const r = Math.hypot(p.hx, p.hz);
    x0 = Math.min(x0, p.x - r); x1 = Math.max(x1, p.x + r);
    z0 = Math.min(z0, p.z - r); z1 = Math.max(z1, p.z + r);
  }
  const size = Math.max(x1 - x0, z1 - z0) + 200;
  x0 = (x0 + x1 - size) / 2;
  z0 = (z0 + z1 - size) / 2;
  const cell = size / N;
  const tops = new Float32Array(N * N).fill(-1000);
  for (const p of near) {
    // Footprint at mid height; decks and beams with air under them are left out by the thickness test above.
    const s = (1 + p.taper) / 2;
    const hx = p.hx * s, hz = p.hz * s;
    const r = Math.hypot(hx, hz);
    const c = Math.cos(p.yaw), sn = Math.sin(p.yaw);
    const top = p.y + p.hy;
    const i0 = Math.max(0, Math.floor((p.x - r - x0) / cell)), i1 = Math.min(N - 1, Math.ceil((p.x + r - x0) / cell));
    const j0 = Math.max(0, Math.floor((p.z - r - z0) / cell)), j1 = Math.min(N - 1, Math.ceil((p.z + r - z0) / cell));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dx = x0 + (i + 0.5) * cell - p.x, dz = z0 + (j + 0.5) * cell - p.z;
        const lx = c * dx - sn * dz, lz = sn * dx + c * dz;
        const inside = p.kind === 'cyl' ? lx * lx + lz * lz <= hx * hx : Math.abs(lx) <= hx && Math.abs(lz) <= hz;
        if (inside && top > tops[j * N + i]) tops[j * N + i] = top;
      }
    }
  }
  const field = sunShadow(tops, N, cell);
  const data = new Uint16Array(N * N);
  for (let k = 0; k < data.length; k++) data[k] = THREE.DataUtils.toHalfFloat(field[k]);
  const texture = new THREE.DataTexture(data, N, N, THREE.RedFormat, THREE.HalfFloatType);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return { texture, region: new THREE.Vector3(x0, z0, 1 / size) };
}

/** Draws every shared collision primitive and its dressing: two instanced draw calls for the whole world. */
export class Structures {
  readonly group = new THREE.Group();
  private materials: THREE.ShaderMaterial[] = [];

  /** Primitives drawn, including dressing. */
  count = 0;
  private meshes: THREE.Mesh[] = [];
  private shadowTex: THREE.Texture;

  constructor(tex: TextureArrays, groundTex: THREE.Texture, private density: number) {
    const all = this.list();
    const shadowField = structureShadowField();
    this.shadowTex = shadowField.texture;
    const make = (cylinder: boolean) => {
      const list = all.filter(({ p }) => (p.kind === 'cyl') === cylinder);
      const base = cylinder ? new THREE.CylinderGeometry(1, 1, 2, 40, 1) : new THREE.BoxGeometry(2, 2, 2);
      const material = new THREE.ShaderMaterial({
        uniforms: {
          ...atmosphereUniforms,
          uAlbedo: { value: tex.albedo }, uNormal: { value: tex.normal }, uArm: { value: tex.arm }, uMean: { value: tex.means },
          uGroundTex: { value: groundTex }, uPixelAngle: PIXEL_ANGLE,
          uStructShadow: { value: shadowField.texture }, uStructRegion: { value: shadowField.region },
        },
        defines: { CYLINDER: cylinder ? 1 : 0 },
        vertexShader: VERT,
        fragmentShader: FRAG.replace('void main() {', `uniform sampler2D uGroundTex;
uniform sampler2D uStructShadow;
uniform vec3 uStructRegion; // min x, min z, 1 / size
// Sun visibility past the other structures. Sampled a little off the surface, so a building does not shade its own walls.
float structureShadow(vec3 P, vec3 N) {
  vec2 uv = (P.xz + N.xz * 11.0 + uSunDir.xz * 5.0 - uStructRegion.xy) * uStructRegion.z;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 1.0;
  return smoothstep(-3.0, 5.0, P.y + 6.0 - textureLod(uStructShadow, uv, 0.0).r);
}
float shadowCeilingGround(vec2 xz) {
  // Terrain height from the surface texture's companion: coarse, only used to pile sand at the base.
  return textureLod(uGroundTex, (xz + INNER_HALF) / (2.0 * INNER_HALF), 0.0).r;
}
void main() {`),
      });
      registerSurfaceMaterial(material);
      this.materials.push(material);
      const mesh = new THREE.Mesh(instanced(base, list), material);
      mesh.userData.base = base;
      this.meshes.push(mesh);
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
    };
    make(false);
    make(true);
  }

  private list(): Drawn[] {
    const all = STRUCTURES.map((p, k) => ({ p, seed: (Math.sin(k * 12.9898) * 43758.5453) % 1 })).concat(dress(this.density));
    this.count = all.length;
    return all;
  }

  /** Fraction of the dressing to draw (quality tier). */
  setDensity(density: number): void {
    if (density === this.density) return;
    this.density = density;
    const all = this.list();
    this.meshes.forEach((mesh, i) => {
      mesh.geometry.dispose();
      mesh.geometry = instanced(mesh.userData.base, all.filter(({ p }) => (p.kind === 'cyl') === (i === 1)));
    });
  }

  dispose(): void {
    this.materials.forEach((m) => m.dispose());
    this.shadowTex.dispose();
    this.group.children.forEach((c) => (c as THREE.Mesh).geometry.dispose());
  }
}
