import * as THREE from 'three';
import { SUN_DIR } from '@mach/shared';
import { ATMOSPHERE_GLSL, OUTPUT_GLSL, atmosphere, atmosphereUniforms } from './atmosphere';

// Single-scattering Rayleigh + Mie + ozone atmosphere (coefficients after Bruneton / Hillaire),
// integrated once into a texture because DUST's sun never moves.
const SKY_MODEL_GLSL = /* glsl */ `
#define PI 3.14159265359
uniform vec3 uSun;
uniform float uSunIrradiance;
uniform float uMie;
uniform float uAltitude;
const float RG = 6360e3;
const float RT = 6460e3;
const vec3 BR = vec3(5.802e-6, 13.558e-6, 33.1e-6);
const vec3 BO = vec3(0.650e-6, 1.881e-6, 0.085e-6);
const float HR = 8500.0;
const float HM = 1200.0;
const vec3 GROUND = vec3(0.46, 0.39, 0.31);

vec2 raySphere(vec3 o, vec3 d, float r) {
  float b = dot(o, d);
  float c = dot(o, o) - r * r;
  float disc = b * b - c;
  if (disc < 0.0) return vec2(1e12, -1e12);
  float s = sqrt(disc);
  return vec2(-b - s, -b + s);
}
vec3 densities(float h) {
  return vec3(exp(-h / HR), exp(-h / HM), max(0.0, 1.0 - abs(h - 25e3) / 15e3));
}
vec3 extinction(vec3 od) { return BR * od.x + vec3(uMie * 1.1) * od.y + BO * od.z; }
vec3 sunTransmittance(vec3 p) {
  if (raySphere(p, uSun, RG).x > 0.0 && raySphere(p, uSun, RG).y > 0.0) return vec3(0.0);
  float tMax = raySphere(p, uSun, RT).y;
  vec3 od = vec3(0.0);
  const int N = 10;
  float prev = 0.0;
  for (int i = 1; i <= N; i++) {
    float f = float(i) / float(N);
    float t = tMax * f * f;
    vec3 q = p + uSun * (0.5 * (t + prev));
    od += densities(length(q) - RG) * (t - prev);
    prev = t;
  }
  return exp(-extinction(od));
}
vec3 skyModel(vec3 dir) {
  vec3 o = vec3(0.0, RG + uAltitude, 0.0);
  float tGround = raySphere(o, dir, RG).x;
  bool hit = tGround > 0.0;
  float tMax = hit ? tGround : raySphere(o, dir, RT).y;
  float mu = dot(dir, uSun);
  float phaseR = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
  // Two-lobe Mie phase: a tight forward peak around the sun over a broad glow.
  float g1 = 0.80, g2 = 0.35;
  float pm1 = (1.0 - g1 * g1) / (4.0 * PI * pow(1.0 + g1 * g1 - 2.0 * g1 * mu, 1.5));
  float pm2 = (1.0 - g2 * g2) / (4.0 * PI * pow(1.0 + g2 * g2 - 2.0 * g2 * mu, 1.5));
  // Half the dust light has scattered more than once in thick haze and arrives nearly isotropic.
  float phaseM = mix(mix(pm2, pm1, 0.45), 1.0 / (4.0 * PI), 0.5);
  vec3 od = vec3(0.0);
  vec3 sum = vec3(0.0);
  const int N = 56;
  float prev = 0.0;
  for (int i = 1; i <= N; i++) {
    float f = float(i) / float(N);
    float t = tMax * f * f;
    float dt = t - prev;
    vec3 p = o + dir * (0.5 * (t + prev));
    vec3 dens = densities(length(p) - RG);
    od += dens * dt * 0.5;
    vec3 T = exp(-extinction(od));
    od += dens * dt * 0.5;
    vec3 Ts = sunTransmittance(p);
    vec3 scatR = BR * dens.x;
    vec3 scatM = vec3(uMie) * dens.y;
    // Multiple scattering, crudely: light that has already been scattered once arrives from everywhere.
    vec3 ms = (scatR + scatM) * (0.045 + 0.10 * Ts) * exp(-extinction(vec3(HR, HM, 0.0) * dens.xyx) * 0.6);
    sum += T * (Ts * (scatR * phaseR + scatM * phaseM) + ms) * dt;
    prev = t;
  }
  vec3 L = sum * uSunIrradiance;
  if (hit) {
    vec3 p = o + dir * tGround;
    vec3 n = normalize(p);
    vec3 T = exp(-extinction(od));
    L += T * GROUND / PI * uSunIrradiance * (sunTransmittance(p + n * 10.0) * max(dot(n, uSun), 0.0) + 0.08);
  }
  return L;
}
`;

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

/** Same optical-depth integral as the shader, for the colour of direct sunlight at the ground. */
function sunTransmittance(altitude: number, mie: number): THREE.Vector3 {
  const RG = 6360e3, RT = 6460e3;
  const o = new THREE.Vector3(0, RG + altitude, 0);
  const d = new THREE.Vector3(...SUN_DIR);
  const b = o.dot(d);
  const tMax = -b + Math.sqrt(b * b - (o.dot(o) - RT * RT));
  let r = 0, m = 0, oz = 0, prev = 0;
  const N = 64;
  for (let i = 1; i <= N; i++) {
    const f = i / N;
    const t = tMax * f * f;
    const h = o.clone().addScaledVector(d, 0.5 * (t + prev)).length() - RG;
    const dt = t - prev;
    r += Math.exp(-h / 8500) * dt;
    m += Math.exp(-h / 1200) * dt;
    oz += Math.max(0, 1 - Math.abs(h - 25e3) / 15e3) * dt;
    prev = t;
  }
  const BR = [5.802e-6, 13.558e-6, 33.1e-6];
  const BO = [0.65e-6, 1.881e-6, 0.085e-6];
  return new THREE.Vector3(...[0, 1, 2].map((c) => Math.exp(-(BR[c] * r + mie * 1.1 * m + BO[c] * oz))));
}

export interface SkyOptions { clouds: boolean }

export class Sky {
  static async loadSkyline(renderer: THREE.WebGLRenderer) {
    const texture = await new THREE.TextureLoader().loadAsync('/assets/textures/skyline.webp');
    texture.wrapS = THREE.RepeatWrapping;
    renderer.initTexture(texture);
    return texture;
  }
  readonly dome: THREE.Mesh;
  readonly sun: THREE.DirectionalLight;
  readonly fill: THREE.HemisphereLight;
  environment: THREE.Texture | null = null;
  private skyTarget: THREE.WebGLRenderTarget;
  private domeMaterial: THREE.ShaderMaterial;

  constructor(renderer: THREE.WebGLRenderer, opts: SkyOptions, private skyline: THREE.Texture) {
    const sunIrradiance = 15.5;
    const mie = 16e-6; // dusty desert air
    const altitude = 900;
    const params = {
      uSun: { value: new THREE.Vector3(...SUN_DIR) },
      uSunIrradiance: { value: sunIrradiance },
      uMie: { value: mie },
      uAltitude: { value: altitude },
    };

    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    quad.frustumCulled = false;
    const scene = new THREE.Scene();
    scene.add(quad);
    const cam = new THREE.Camera();
    const bake = (width: number, height: number, type: THREE.TextureDataType, mapping: string) => {
      const target = new THREE.WebGLRenderTarget(width, height, {
        type, format: THREE.RGBAFormat, depthBuffer: false,
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.ClampToEdgeWrapping,
      });
      const material = new THREE.ShaderMaterial({
        uniforms: params, vertexShader: FULLSCREEN_VERT, depthTest: false, depthWrite: false,
        fragmentShader: `${SKY_MODEL_GLSL}\nvarying vec2 vUv;\nvoid main() {\n  float az = (vUv.x - 0.5) * 2.0 * PI;\n  ${mapping}\n  vec3 dir = vec3(cos(el) * cos(az), sin(el), cos(el) * sin(az));\n  gl_FragColor = vec4(min(skyModel(dir), vec3(250.0)), 1.0);\n}`,
      });
      quad.material = material;
      const prev = renderer.getRenderTarget();
      const tm = renderer.toneMapping;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.setRenderTarget(target);
      renderer.render(scene, cam);
      renderer.setRenderTarget(prev);
      renderer.toneMapping = tm;
      material.dispose();
      return target;
    };

    // Lookup used by the dome and the haze: rows concentrated at the horizon.
    this.skyTarget = bake(1024, 512, THREE.HalfFloatType, 'float s = vUv.y * 2.0 - 1.0; float el = sign(s) * s * s * 0.5 * PI;');
    atmosphere.uSkyTex.value = this.skyTarget.texture;

    // Plain equirectangular copy for image-based lighting and for measuring sky irradiance.
    const envTarget = bake(128, 64, THREE.FloatType, 'float el = (vUv.y - 0.5) * PI;');
    envTarget.texture.mapping = THREE.EquirectangularReflectionMapping;
    const px = new Float32Array(128 * 64 * 4);
    renderer.readRenderTargetPixels(envTarget, 0, 0, 128, 64, px);
    const sky = new THREE.Vector3();
    for (let j = 32; j < 64; j++) {
      const el = ((j + 0.5) / 64 - 0.5) * Math.PI;
      const w = Math.sin(el) * Math.cos(el) * (Math.PI / 64) * ((2 * Math.PI) / 128);
      for (let i = 0; i < 128; i++) {
        const p = (j * 128 + i) * 4;
        sky.x += px[p] * w; sky.y += px[p + 1] * w; sky.z += px[p + 2] * w;
      }
    }
    // The single-scattering bake over-reads the blue fill; pull it to the board's 5:1 sun to sky ratio.
    const grey = 0.2126 * sky.x + 0.7152 * sky.y + 0.0722 * sky.z;
    sky.lerp(new THREE.Vector3(grey, grey, grey), 0.3).multiplyScalar(0.6);
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.environment = pmrem.fromEquirectangular(envTarget.texture).texture;
    pmrem.dispose();
    envTarget.dispose();

    const sunColor = sunTransmittance(altitude, mie).multiplyScalar(sunIrradiance);
    atmosphere.uSunColor.value.setRGB(sunColor.x, sunColor.y, sunColor.z);
    atmosphere.uSkyAmbient.value.setRGB(sky.x, sky.y, sky.z);
    // Light leaving sunlit desert: (sun on a horizontal plane + sky) x ground albedo.
    const ground = [0.5, 0.42, 0.33];
    const up = [sunColor.x * SUN_DIR[1] + sky.x, sunColor.y * SUN_DIR[1] + sky.y, sunColor.z * SUN_DIR[1] + sky.z];
    atmosphere.uGroundBounce.value.setRGB(up[0] * ground[0], up[1] * ground[1], up[2] * ground[2]);

    // Lights for other workstreams' standard materials (aircraft, effects), matched to the above.
    const sunMax = Math.max(sunColor.x, sunColor.y, sunColor.z);
    this.sun = new THREE.DirectionalLight(new THREE.Color(sunColor.x / sunMax, sunColor.y / sunMax, sunColor.z / sunMax), sunMax);
    this.sun.position.set(...SUN_DIR).multiplyScalar(1000);
    const skyMax = Math.max(sky.x, sky.y, sky.z);
    const b = atmosphere.uGroundBounce.value;
    this.fill = new THREE.HemisphereLight(
      new THREE.Color(sky.x / skyMax, sky.y / skyMax, sky.z / skyMax),
      new THREE.Color(b.r / skyMax, b.g / skyMax, b.b / skyMax),
      skyMax,
    );

    this.domeMaterial = new THREE.ShaderMaterial({
      uniforms: {
        ...atmosphereUniforms,
        uSkyline: { value:this.skyline },
        uInvProjection: { value: new THREE.Matrix4() },
        uCameraWorld: { value: new THREE.Matrix4() },
      },
      defines: { CLOUDS: opts.clouds ? 1 : 0 },
      depthWrite: false,
      depthFunc: THREE.LessEqualDepth,
      vertexShader: /* glsl */ `
        uniform mat4 uInvProjection;
        uniform mat4 uCameraWorld;
        varying vec3 vDir;
        void main() {
          vec4 v = uInvProjection * vec4(position.xy, 1.0, 1.0);
          vDir = mat3(uCameraWorld) * (v.xyz / v.w);
          gl_Position = vec4(position.xy, 1.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        ${ATMOSPHERE_GLSL}
        varying vec3 vDir;
        uniform sampler2D uSkyline;
        uniform vec4 uStorm;
        float n2(vec2 p) { return texture2D(uNoiseTex, p / 256.0).r; }
        float fbm(vec2 p) {
          float s = 0.0, a = 0.5;
          for (int i = 0; i < 5; i++) { s += a * n2(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3; a *= 0.5; }
          return s;
        }
        // High cirrus: streaks along the wind, sparse, never opaque.
        float cirrus(vec2 p) {
          vec2 w = vec2(0.9205, 0.3907);
          vec2 q = vec2(dot(p, w), dot(p, vec2(-w.y, w.x)));
          q += 2600.0 * (vec2(fbm(q / 9000.0), fbm(q / 9000.0 + 31.7)) - 0.5);
          float streak = fbm(vec2(q.x / 5200.0, q.y / 1100.0));
          float body = fbm(q / 14000.0 + 5.2);
          float fine = fbm(vec2(q.x / 900.0, q.y / 260.0));
          float d = streak * 0.62 + body * 0.5 + fine * 0.16;
          return smoothstep(0.60, 0.86, d) * smoothstep(0.42, 0.62, body);
        }
        void main() {
          vec3 dir = normalize(vDir);
          // Below the horizon there is only haze.
          vec3 col = skyRadiance(normalize(vec3(dir.x, max(dir.y, 0.03), dir.z)));
          float mu = dot(dir, uSunDir);
          // Sun disc, 1.2 degrees across with limb darkening, bright enough to bloom.
          float disc = smoothstep(0.99990, 0.99996, mu);
          vec3 sun = uSunColor * 26.0 * disc * (0.55 + 0.45 * smoothstep(0.99990, 1.0, mu));
          #if CLOUDS
          if (dir.y > 0.004) {
            // Intersect a shell 11 km up so the layer converges at the horizon.
            float R = 6360e3 + cameraPosition.y;
            float Rc = 6360e3 + 11000.0;
            float b = R * dir.y;
            float t = -b + sqrt(b * b + Rc * Rc - R * R);
            vec2 p = cameraPosition.xz + dir.xz * t + uTime * vec2(7.4, 3.1);
            float c = cirrus(p);
            if (c > 0.001) {
              float toSun = cirrus(p + uSunDir.xz * 900.0);
              float alpha = 0.55 * c * smoothstep(0.004, 0.06, dir.y);
              float fwd = 0.5 + 2.2 * pow(max(mu, 0.0), 12.0);
              vec3 lit = uSunColor * 0.085 * fwd * (1.0 - 0.6 * toSun) + uSkyAmbient * 0.22;
              vec4 tr = hazeTransmittance(cameraPosition, dir, min(t, 90000.0));
              lit = mix(col, lit, tr.g);
              col = mix(col, lit, alpha);
              sun *= 1.0 - alpha;
            }
          }
          #endif
          if (uFront.x > .001 && dir.y > 0.) {
            vec2 uv = dir.xz / (.1+dir.y) * 6. + cameraPosition.xz*.009 + vec2(uTime*.47,0.);
            float billow = .57*n2(uv) + .29*n2(uv*2.1) + .14*n2(uv*5.);
            float bank = smoothstep(.20,.64,billow) * smoothstep(.0,.13,dir.y) * uFront.x;
            col = mix(col, vec3(.24,.33,.46)*(1.5-billow), bank);
            sun *= 1.-bank;
          }
          float dusk = uStorm.x;
          float aureole = pow(max(mu,0.),8.);
          float gold = exp(-abs(dir.y-.24)*4.) * dusk;
          col *= mix(vec3(1.),vec3(.58,.26,.36),dusk);
          col += vec3(2.8,.68,.16)*gold*(.18+aureole);
          if (uStorm.y > .001 && dir.y > .0) {
            float x = dir.x + .46*sin(uStorm.z*4.7);
            float ragged = .10*n2(vec2(dir.y*18.,uStorm.z))+.032*n2(vec2(dir.y*94.,2.))+.014*n2(vec2(dir.y*220.,1.));
            float arc = abs(x+ragged-.075);
            float discharge = exp(-arc*430.)*(1.-smoothstep(.42,.62,dir.y));
            col += vec3(.52,.72,1.)*uStorm.y*max(-dir.z,0.)*(discharge*7.+exp(-arc*8.));
          }
          // Three ridgelines packed as depth, sunlight and snow. The horizon
          // moves with altitude, while low windblown mist separates the layers.
          float elevation = dir.y + cameraPosition.y/47000.;
          if (elevation < .38 && uStorm.w > .001) {
            vec2 uv = vec2(atan(dir.x,-dir.z)/(2.*PI)+.5, elevation/.38);
            vec3 ridge = texture2D(uSkyline,uv).rgb;
            float cover = smoothstep(.01,.22,ridge.r)*uStorm.w;
            float sunward = .75+.5*aureole;
            vec3 rock = mix(vec3(.062,.108,.19),vec3(.42,.56,.81),ridge.b);
            vec3 snow = mix(vec3(1.88,1.91,2.),vec3(3.,1.12,.42),uFront.y);
            rock += snow*ridge.g*sunward*(1.-.73*uFront.x);
            float mist = n2(vec2(uv.x*270.+uTime*.5,elevation*55.));
            float valley = smoothstep(.015,.195,elevation+mist*.035);
            float clarity = (.28+.67*ridge.r)*valley*(1.-.57*uFront.x);
            vec3 air = mix(hazeColor(dir),mix(vec3(.51,.68,.92),vec3(1.3,.49,.28),dusk)*(1.-.5*uFront.x),valley);
            col = mix(col,mix(air,rock,clarity),cover);
            sun *= 1.-cover;
          }
          col = mix(hazeColor(dir),col,smoothstep(.0,.08,elevation));
          gl_FragColor = vec4(col + sun, 1.0);
          ${OUTPUT_GLSL}
        }`,
    });
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.dome = new THREE.Mesh(tri, this.domeMaterial);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = 1000; // after every opaque object, so it only fills what is left
    this.dome.onBeforeRender = (_r, _s, camera) => {
      this.domeMaterial.uniforms.uInvProjection.value.copy((camera as THREE.PerspectiveCamera).projectionMatrixInverse);
      this.domeMaterial.uniforms.uCameraWorld.value.copy(camera.matrixWorld);
    };
  }

  setClouds(on: boolean): void {
    const v = on ? 1 : 0;
    if (this.domeMaterial.defines.CLOUDS === v) return;
    this.domeMaterial.defines.CLOUDS = v;
    this.domeMaterial.needsUpdate = true;
  }

  dispose(): void {
    this.skyline.dispose();
    this.skyTarget.dispose();
    this.domeMaterial.dispose();
    this.dome.geometry.dispose();
    this.environment?.dispose();
  }
}
