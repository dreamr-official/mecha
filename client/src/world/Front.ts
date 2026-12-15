import * as THREE from 'three';
import { atmosphere } from './atmosphere';

const smooth = (a: number, b: number, x: number) => THREE.MathUtils.smoothstep(x,a,b);

// One moving volume, fixed in world space so the jet overtakes the precipitation.
export class Front {
  private light = atmosphere.uSunColor.value.clone();
  private ambient = atmosphere.uSkyAmbient.value.clone();
  private haze = atmosphere.uHaze.value.clone();
  private intensity: number;
  private particles: THREE.LineSegments<THREE.BufferGeometry,THREE.LineBasicMaterial>;
  private vertices = new THREE.BufferAttribute(new Float32Array(920*6),3).setUsage(THREE.DynamicDrawUsage);

  constructor(scene: THREE.Scene, private sun: THREE.DirectionalLight) {
    this.intensity = sun.intensity;
    this.particles = new THREE.LineSegments(new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ transparent: true, depthWrite: false }));
    this.particles.geometry.setAttribute('position',this.vertices);
    this.particles.frustumCulled = this.particles.visible = false;
    scene.add(this.particles);
  }

  update(cam: THREE.Vector3, time: number, distance: number, arena=false) {
    const band = (a:number,b:number,c:number,d:number) =>
      smooth(a,b,distance)*(1-smooth(c,d,distance));
    const dust = band(6500,7400,9850,11400);
    const rain = arena ? smooth(12,29,time)*(1-smooth(38,53,time)) : band(13250,14200,14900,15550);
    const leaves = band(15000,15500,16300,16900);
    const frost = band(18100,19600,21100,22100);
    const dusk = arena ? smooth(43,62,time) : smooth(20900,22100,distance);
    const cloud = Math.max(rain*.84,frost)*(1-.86*dusk);
    const warmth = Math.min(1,.52*dust + .36*leaves + dusk + (arena ? .28*(1-rain) : 0));
    const bolt = Math.floor(time/7);
    const flash = cloud*smooth(.02,.09,time-bolt*7)*(1-smooth(.09,.62,time-bolt*7));
    atmosphere.uStorm.value.set(dusk,flash,bolt,arena ? 1 : smooth(9800,11700,distance));
    const sun = atmosphere.uSunColor.value.copy(this.light);
    sun.r *= 1 + warmth*.27;
    sun.g *= 1 - warmth*.22;
    sun.b *= 1 - warmth*.53;
    sun.multiplyScalar(1-cloud*.78);
    this.sun.intensity = this.intensity*(1-cloud*.78);
    this.sun.color.copy(sun).multiplyScalar(1/this.sun.intensity);
    const ambient = atmosphere.uSkyAmbient.value.copy(this.ambient);
    ambient.b *= 1+cloud*.46-warmth*.3+flash*.32;
    ambient.r *= 1+warmth*.34;
    atmosphere.uFront.value.set(cloud,warmth);
    const haze = atmosphere.uHaze.value.copy(this.haze);
    haze.x *= 1+cloud*6+dust*2;
    haze.w *= 1+frost*2.5+leaves*1.7;

    const snow = frost > 0;
    const autumn = leaves > rain;
    const opacity = Math.max(frost*.78,rain*.36,leaves*.75);
    this.particles.visible = opacity > .015;
    if (!this.particles.visible) return;
    const mat = this.particles.material;
    mat.opacity = opacity;
    mat.color.setHex(snow ? 0xecffff : autumn ? 0xff992e : 0xbde0ed).multiplyScalar(2);
    const count = !snow && autumn ? 145 : 920;
    const fall = snow ? 7 : autumn ? 4 : 57;
    const drift = snow ? 27 : autumn ? 14 : 9;
    const span = 164;
    const wrap = THREE.MathUtils.euclideanModulo;
    for (let i=0; i<count; i++) {
      const x = cam.x + wrap(i*93.839 + time*drift - cam.x, span) - span/2;
      const y = cam.y + wrap(i*75.45 - time*fall - cam.y, 110) - 55;
      const z = cam.z + wrap(i*42.139 - cam.z, span) - span/2;
      this.vertices.setXYZ(2*i,x,y,z);
      this.vertices.setXYZ(2*i+1,x+drift*.016,y-fall*.024,z+(snow ? .6 : 1.2));
    }
    this.vertices.needsUpdate = true;
    this.particles.geometry.setDrawRange(0,2*count);
  }

  dispose() {
    this.update(this.particles.position,0,0);
    this.particles.geometry.dispose();
    this.particles.material.dispose();
  }
}
