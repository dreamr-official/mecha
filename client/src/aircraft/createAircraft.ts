import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { AIRCRAFT, type AircraftId, type FlightState } from '@mach/shared';
import { HDR_GAIN, fx, style, type Particles } from '../combat/Particles';
import { Exhaust, HeatShimmer, type EngineMount } from './Exhaust';
import { hullMaterial, nozzleMaterial, PALETTE, sharedMaterial, type HullUniforms } from './materials';

interface Surface {
  name: string;
  kind: 'elevon' | 'rudder';
  /** -1 left of the centreline, +1 right. */
  side: number;
  inner: boolean;
  pivot: THREE.Vector3;
  hinge: THREE.Vector3;
  geometry: THREE.BufferGeometry;
}

/** One airframe, parsed once and shared by every aircraft of that type. */
interface Airframe {
  /** Static geometry merged per material, so a whole airframe is a handful of draw calls. */
  parts: { material: string; geometry: THREE.BufferGeometry }[];
  surfaces: Surface[];
  engines: EngineMount[];
  tips: THREE.Vector3[];
  vortices: THREE.Vector3[];
  lights: THREE.Vector3[];
  triangles: number;
}

const loader = new GLTFLoader();
const airframes = new Map<AircraftId, Promise<Airframe>>();

function loadAirframe(id: AircraftId): Promise<Airframe> {
  let p = airframes.get(id);
  if (!p) {
    p = loader.loadAsync(`/assets/aircraft/${id}.glb`).then((gltf) => parseAirframe(gltf.scene));
    airframes.set(id, p);
  }
  return p;
}

function parseAirframe(scene: THREE.Object3D): Airframe {
  scene.updateMatrixWorld(true);
  const byMaterial = new Map<string, THREE.BufferGeometry[]>();
  const frame: Airframe = { parts: [], surfaces: [], engines: [], tips: [], vortices: [], lights: [], triangles: 0 };
  const world = new THREE.Vector3();
  scene.traverse((o) => {
    const name = o.name;
    o.getWorldPosition(world);
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) {
      const material = (mesh.material as THREE.Material).name;
      frame.triangles += (mesh.geometry.index?.count ?? mesh.geometry.attributes.position!.count) / 3;
      const extras = o.userData as { kind?: 'elevon' | 'rudder'; hinge?: number[] };
      if (extras.kind && extras.hinge) {
        frame.surfaces.push({
          name, kind: extras.kind, side: Math.sign(world.x) || 1, inner: name.includes('_in'),
          pivot: world.clone(), hinge: new THREE.Vector3().fromArray(extras.hinge).normalize(), geometry: mesh.geometry,
        });
        return;
      }
      const g = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
      let list = byMaterial.get(material);
      if (!list) byMaterial.set(material, (list = []));
      list.push(g);
    } else if (name.startsWith('engine')) {
      const e = o.userData as { radius: number; shape?: string; width?: number; height?: number };
      const flat = e.shape === 'flat';
      frame.engines.push({ pos: world.clone(), radius: e.radius, width: flat ? e.width! : e.radius, height: flat ? e.height! : e.radius });
    } else if (name.startsWith('tip')) frame.tips.push(world.clone());
    else if (name.startsWith('vortex')) frame.vortices.push(world.clone());
    else if (name.startsWith('light')) frame.lights.push(world.clone());
  });
  for (const [material, list] of byMaterial) {
    const geometry = mergeGeometries(list, false);
    if (geometry) frame.parts.push({ material, geometry });
  }
  return frame;
}

const vaporStyle = style({ life: 1.6, size0: 0.22, size1: 1.5, r: 0.95, g: 0.97, b: 1, alpha: 0.5, drag: 1.2 });
const cloudStyle = style({ life: 0.3, size0: 1.6, size1: 4.6, r: 1, g: 1, b: 1, alpha: 0.2, drag: 0.5 });
const coneStyle = style({ life: 0.2, size0: 1.6, size1: 4, r: 1, g: 1, b: 1, alpha: 0.16, drag: 0.3 });
const smokeStyle = style({ life: 3.2, size0: 1.2, size1: 9, r: 0.2, g: 0.185, b: 0.17, alpha: 0.5, drag: 1.4, lift: 2.5 });
const greySmokeStyle = style({ life: 2.2, size0: 0.9, size1: 6, r: 0.42, g: 0.41, b: 0.4, alpha: 0.4, drag: 1.4, lift: 2 });
const fireStyle = style({ life: 0.4, size0: 1.3, size1: 2.6, r: 1, g: 0.45, b: 0.12, alpha: 0.9, drag: 2, glow: 1 });

const v = new THREE.Vector3();
const w = new THREE.Vector3();
const lagRate = 13; // 1/s: about 75 ms behind the stick, as on the visual board.

/** Everything visible about one aircraft. Lives on `object.userData.view`. */
export class AircraftView {
  readonly root = new THREE.Group();
  /** Everything drawn; hidden while destroyed. `root.visible` belongs to the camera. */
  readonly body = new THREE.Group();
  destroyed = false;
  /** Fraction of health lost, 0..1: drives scorching, smoke and fire. */
  damage = 0;
  hostile = false;
  /** Set once the airframe has loaded. */
  stats = { triangles: 0, drawCalls: 0 };

  private hull: HullUniforms;
  private hullMat: THREE.MeshStandardMaterial;
  private nozzle = nozzleMaterial();
  private surfaces: { def: Surface; mesh: THREE.Mesh; angle: number }[] = [];
  private exhaust: Exhaust | null = null;
  private shimmer: HeatShimmer | null = null;
  private frame: Airframe | null = null;
  private lights: THREE.Points | null = null;
  private lastTips: THREE.Vector3[] = [];
  private lastPos = new THREE.Vector3();
  private fresh = true;
  private carry = 0;
  private smokeCarry = 0;
  /** Seconds spent inside the transonic band. */
  private coneDwell = 0;

  constructor(readonly id: AircraftId) {
    const h = hullMaterial(id);
    this.hull = h.uniforms;
    this.hullMat = h.material;
    this.root.name = `aircraft:${id}`;
    this.root.userData.view = this;
    this.root.add(this.body);
    void loadAirframe(id).then((f) => this.build(f));
  }

  private material(name: string): THREE.Material {
    return name === 'hull' ? this.hullMat : name === 'nozzle' ? this.nozzle : sharedMaterial(name);
  }

  private build(f: Airframe): void {
    this.frame = f;
    for (const part of f.parts) {
      const mesh = new THREE.Mesh(part.geometry, this.material(part.material));
      mesh.castShadow = true;
      this.body.add(mesh);
    }
    for (const def of f.surfaces) {
      const mesh = new THREE.Mesh(def.geometry, this.hullMat);
      mesh.position.copy(def.pivot);
      mesh.castShadow = true;
      this.body.add(mesh);
      this.surfaces.push({ def, mesh, angle: 0 });
    }
    this.exhaust = new Exhaust(f.engines);
    this.body.add(this.exhaust.group);
    // Built on every tier and shown only on high, so a tier change mid-flight takes effect on existing aircraft.
    this.shimmer = new HeatShimmer(f.engines);
    this.shimmer.mesh.visible = fx.quality === 'high';
    this.body.add(this.shimmer.mesh);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(f.lights.flatMap((p) => [p.x, p.y, p.z]), 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(f.lights.length * 3), 3));
    this.lights = new THREE.Points(geo, new THREE.PointsMaterial({
      size: 0.9, sizeAttenuation: true, vertexColors: true, map: glowSprite(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.lights.renderOrder = 11;
    this.body.add(this.lights);
    this.setHostile(this.hostile);
    this.lastTips = f.tips.map(() => new THREE.Vector3());
    this.stats = { triangles: f.triangles, drawCalls: f.parts.length + f.surfaces.length + f.engines.length * 2 + 1 + (this.shimmer?.mesh.visible ? 1 : 0) };
  }

  /** Friendly aircraft wear cold paint and lights; hostile ones are the only saturated warm thing in the sky. */
  setHostile(hostile: boolean): void {
    this.hostile = hostile;
    this.hull.uStripe.value.set(hostile ? PALETTE.hostile : PALETTE.friendly);
    if (!this.lights || !this.frame) return;
    const colors = this.lights.geometry.attributes.color as THREE.BufferAttribute;
    const c = new THREE.Color();
    this.frame.lights.forEach((p, i) => {
      c.set(hostile ? PALETTE.hostile : Math.abs(p.x) < 0.1 ? PALETTE.tailLight : PALETTE.navLight).multiplyScalar(2.2);
      colors.setXYZ(i, c.r, c.g, c.b);
    });
    colors.needsUpdate = true;
  }

  setDestroyed(destroyed: boolean): void {
    this.destroyed = destroyed;
    this.body.visible = !destroyed;
    if (!destroyed) this.reset();
  }

  /** Forget trail history after a teleport (respawn), so vapour does not streak across the map. */
  reset(): void {
    this.fresh = true;
    this.damage = 0;
  }

  update(flight: FlightState, time: number, dt: number): void {
    const f = this.frame;
    if (!f) return;
    const sf = flight.surfaces;
    const k = 1 - Math.exp(-lagRate * dt);
    for (const s of this.surfaces) {
      let target: number;
      if (s.def.kind === 'elevon') {
        // About the +X hinge a positive angle drops the trailing edge. Pitch up raises both sides;
        // roll right raises the right elevon and drops the left. Airbrake splits inner up, outer down.
        target = -sf.elevator * 0.42 - s.def.side * sf.aileron * 0.38 + sf.airbrake * (s.def.inner ? -0.6 : 0.6);
        target *= Math.sign(s.def.hinge.x) || 1;
      } else {
        // About +Y a positive angle swings the trailing edge right, which yaws the nose right.
        // Airbrake splays both rudders outboard.
        target = (sf.rudder * 0.45 + s.def.side * sf.airbrake * 0.55) * (Math.sign(s.def.hinge.y) || 1);
      }
      s.angle += (target - s.angle) * k;
      s.mesh.quaternion.setFromAxisAngle(s.def.hinge, s.angle);
    }

    const thrust = flight.thrust;
    const boost = flight.boost;
    this.exhaust?.update(time, thrust, boost);
    if (this.shimmer) {
      this.shimmer.mesh.visible = fx.quality === 'high';
      this.shimmer.update(time, thrust, boost);
    }
    // Cold titanium at cruise; the petals only glow, warm, once reheat is lit.
    this.nozzle.emissiveIntensity = (thrust * 0.02 + boost * 0.3) * HDR_GAIN;
    this.hull.uDamage.value += (this.damage - this.hull.uDamage.value) * (1 - Math.exp(-6 * dt));
    this.hull.uTime.value = time;
    if (this.lights) (this.lights.material as THREE.PointsMaterial).opacity = this.hostile ? 1 : 0.55 + 0.45 * Math.sign(Math.sin(time * 5.2) + 0.9);

    const particles = fx.particles;
    if (!particles || !this.root.visible || this.destroyed) {
      this.fresh = true;
      return;
    }
    this.root.updateMatrixWorld();
    this.emit(particles, f, flight, dt);
  }

  private emit(particles: Particles, f: Airframe, flight: FlightState, dt: number): void {
    const m = this.root.matrixWorld;
    const [vx, vy, vz] = flight.vel;
    const speed = flight.speed;
    const lod = fx.quality === 'low' ? 2 : 1;
    v.setFromMatrixPosition(m);
    if (this.fresh || v.distanceToSquared(this.lastPos) > 150 * 150) {
      f.tips.forEach((t, i) => this.lastTips[i]!.copy(t).applyMatrix4(m));
      this.lastPos.copy(v);
      this.fresh = false;
      return;
    }
    this.lastPos.copy(v);

    // Wingtip vortices condense when the wing is working hard: g load, high alpha, thick low air.
    const load = Math.abs(flight.g);
    const vapour = THREE.MathUtils.clamp((load - 3.2) / 4 + Math.max(0, flight.aoa - 0.12) * 2, 0, 1) * THREE.MathUtils.smoothstep(speed, 70, 160);
    const spacing = 2.4 * lod;
    this.carry += speed * dt;
    const n = Math.min(Math.floor(this.carry / spacing), 12);
    this.carry -= n * spacing;
    f.tips.forEach((t, i) => {
      const last = this.lastTips[i]!;
      w.copy(t).applyMatrix4(m);
      if (vapour > 0.05) {
        vaporStyle.alpha = 0.55 * vapour;
        for (let j = 0; j < n; j++) {
          const a = (j + Math.random()) / n;
          particles.spawn(
            last.x + (w.x - last.x) * a, last.y + (w.y - last.y) * a, last.z + (w.z - last.z) * a,
            vx * 0.03 + (Math.random() - 0.5), vy * 0.03 + (Math.random() - 0.5), vz * 0.03 + (Math.random() - 0.5), vaporStyle,
          );
        }
      }
      last.copy(w);
    });

    // Low-pressure cloud over the wing roots in hard turns, and a vapour cone through the transonic band.
    if (n > 0 && load > 6.5 && speed > 120) {
      cloudStyle.alpha = Math.min(0.26, (load - 6.5) * 0.05);
      for (const p of f.vortices) {
        w.copy(p);
        w.z += 1 + Math.random() * 3;
        w.x *= 1 + Math.random() * 0.8;
        w.applyMatrix4(m);
        particles.spawn(w.x, w.y, w.z, vx * 0.85, vy * 0.85, vz * 0.85, cloudStyle);
      }
    }
    // The cone is a passing event: it flashes while crossing Mach 1 and dies away if the aircraft
    // sits in the band, so an airframe that cruises near Mach 1 does not fly inside a white cloud.
    const band = 1 - Math.min(1, Math.abs(flight.mach - 1) / 0.03);
    this.coneDwell = band > 0 ? this.coneDwell + dt : 0;
    const transonic = band * Math.max(0, 1 - this.coneDwell / 1.2);
    if (n > 0 && transonic > 0 && flight.pos[1] < 6000) {
      coneStyle.alpha = 0.12 * transonic;
      for (let j = 0; j < 3; j++) {
        const a = Math.random() * Math.PI * 2;
        w.set(Math.cos(a) * 3.2, Math.sin(a) * 2, 3.5).applyMatrix4(m);
        particles.spawn(w.x, w.y, w.z, vx * 0.92, vy * 0.92, vz * 0.92, coneStyle);
      }
    }

    // Battle damage: grey smoke first, then black smoke and flame from an engine.
    if (this.damage > 0.35 && f.engines.length) {
      this.smokeCarry += dt * (this.damage > 0.65 ? 70 : 34) / lod;
      const e = f.engines[this.damage > 0.65 ? 0 : f.engines.length - 1]!;
      const st = this.damage > 0.65 ? smokeStyle : greySmokeStyle;
      while (this.smokeCarry >= 1) {
        this.smokeCarry -= 1;
        const a = Math.random();
        w.copy(e.pos).applyMatrix4(m);
        w.x -= vx * dt * a; w.y -= vy * dt * a; w.z -= vz * dt * a;
        particles.spawn(w.x, w.y, w.z, vx * 0.12 + (Math.random() - 0.5) * 4, vy * 0.12 + (Math.random() - 0.5) * 4, vz * 0.12 + (Math.random() - 0.5) * 4, st);
        if (this.damage > 0.65 && Math.random() < 0.5) particles.spawn(w.x, w.y, w.z, vx * 0.7, vy * 0.7, vz * 0.7, fireStyle);
      }
    }
  }

  dispose(): void {
    this.exhaust?.dispose();
    this.shimmer?.dispose();
    this.hullMat.dispose();
    this.nozzle.dispose();
    this.lights?.geometry.dispose();
    (this.lights?.material as THREE.Material | undefined)?.dispose();
  }
}

let sprite: THREE.Texture | null = null;
function glowSprite(): THREE.Texture {
  if (sprite) return sprite;
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot(x - size / 2 + 0.5, y - size / 2 + 0.5) / (size / 2);
      const a = Math.max(0, 1 - r) ** 2.5;
      data.set([255, 255, 255, Math.round(a * 255)], (y * size + x) * 4);
    }
  }
  sprite = new THREE.DataTexture(data, size, size);
  sprite.magFilter = sprite.minFilter = THREE.LinearFilter;
  sprite.needsUpdate = true;
  return sprite;
}

/**
 * The visual for one aircraft, in the body frame (-Z forward, +Y up). The airframe streams in
 * after this returns. `AircraftSystem` animates it from the owning entity's flight state.
 */
export function createAircraftObject(id: AircraftId): THREE.Object3D {
  return new AircraftView(id).root;
}

export const viewOf = (object: THREE.Object3D): AircraftView | undefined => object.userData.view as AircraftView | undefined;

/** Warm the cache so the first enemy to appear does not pop in late. */
export function preloadAircraft(): Promise<unknown> {
  return Promise.all((Object.keys(AIRCRAFT) as AircraftId[]).map(loadAirframe));
}
