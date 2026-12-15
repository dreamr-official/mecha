import * as THREE from 'three';
import {
  AIRCRAFT, courseDistance, SKIM_HEIGHT,
  LOADOUT, SNAPSHOT_RATE, LAKE_LEVEL, heightAt, hitsWorld, overWater, stepFlare, stepMissile, v3,
  type CombatSim, type GameEvent, type MissileSpec, type Vec3,
} from '@mach/shared';
import { NetClient } from '../net';
import { TRANSPARENT_HAZE_GLSL, hazeUniforms } from '../world/atmosphere';
import { viewOf } from '../aircraft/createAircraft';
import type { AircraftEntity, GameContext, System } from '../core/types';
import { GLOW_GAIN, fx, style, type Particles } from './Particles';
import { advanceTracer, Ripples, surfaceKind } from './Surface';

// Colour rule from the visual board: what the player owns is cold, what threatens them is warm.
const COOL_TRACER = new THREE.Color(0.75, 0.95, 1.0).multiplyScalar(3);
const WARM_TRACER = new THREE.Color(1.0, 0.45, 0.14).multiplyScalar(3);

const S = {
  muzzle: style({ life: 0.06, size0: 0.5, size1: 1.5, r: 1, g: 0.85, b: 0.6, alpha: 0.9, glow: 1 }),
  spark: style({ life: 0.7, size0: 0.14, size1: 0.05, r: 1, g: 0.75, b: 0.35, alpha: 1, glow: 1, drag: 1.4, lift: -20, streak: 0.035, shape: 2 }),
  hitFlash: style({ life: 0.12, size0: 1.5, size1: 5, r: 1, g: 0.85, b: 0.6, alpha: 0.8, glow: 1 }),
  hitSmoke: style({ life: 1.4, size0: 1, size1: 5, r: 0.2, g: 0.19, b: 0.18, alpha: 0.5, drag: 2, lift: 2 }),
  flash: style({ life: 0.2, size0: 10, size1: 36, r: 1, g: 0.93, b: 0.8, alpha: 0.7, glow: 1 }),
  fire: style({ life: 1.15, size0: 5, size1: 16, r: 1, g: 0.5, b: 0.14, alpha: 0.95, glow: 1, drag: 2.2, lift: 6 }),
  fireSmoke: style({ life: 6, size0: 6, size1: 30, r: 0.26, g: 0.235, b: 0.21, alpha: 0.5, drag: 1.6, lift: 4 }),
  ring: style({ life: 0.5, size0: 6, size1: 90, r: 1, g: 0.95, b: 0.9, alpha: 0.1, glow: 1, shape: 1 }),
  ember: style({ life: 1.8, size0: 0.3, size1: 0.1, r: 1, g: 0.6, b: 0.2, alpha: 1, glow: 1, drag: 0.8, lift: -9.8, streak: 0.03, shape: 2 }),
  missileSmoke: style({ life: 3.2, size0: 0.5, size1: 3.6, r: 0.74, g: 0.74, b: 0.76, alpha: 0.3, drag: 1.5, lift: 0.6 }),
  missileFlame: style({ life: 0.07, size0: 1.3, size1: 0.5, r: 0.8, g: 0.9, b: 1, alpha: 1, glow: 1 }),
  flare: style({ life: 0.12, size0: 2.6, size1: 1.2, r: 1, g: 0.9, b: 0.7, alpha: 1, glow: 1 }),
  flareSmoke: style({ life: 2.6, size0: 0.5, size1: 3.2, r: 0.9, g: 0.9, b: 0.9, alpha: 0.3, drag: 1.5, lift: 1 }),
  debrisSmoke: style({ life: 2.2, size0: 0.5, size1: 3.2, r: 0.28, g: 0.255, b: 0.23, alpha: 0.35, drag: 1.5, lift: 1.5 }),
  debrisFire: style({ life: 0.3, size0: 1.1, size1: 0.4, r: 1, g: 0.5, b: 0.15, alpha: 0.9, glow: 1 }),
  dust: style({ life: 3.2, size0: 3, size1: 16, r: 0.62, g: 0.55, b: 0.45, alpha: 0.55, drag: 1.8, lift: 1.2 }),
  fracture: style({ life: 1.4, size0: 7, size1: 26, r: .88, g: .69, b: .49, alpha: .72, drag: 1.4, lift: 3 }),
  mist: style({ life: 1.25, size0: 2, size1: 10, r: .74, g: .9, b: 1, alpha: .71, drag: 1.3, lift: -12 }),
  spray: style({ life: 1.6, size0: .83, size1: .13, r: .82, g: .96, b: 1, streak: .065, lift: -36, shape: 2 }),
  chip: style({ life: 1.3, size0: .53, size1: .16, r: .22, g: .14, b: .09, lift: -27, shape: 2 }),
  leaf: style({ life: 1.9, size0: .57, size1: .31, r: .35, g: .46, b: .08, lift: -11, drag: .86, shape: 2 }),
};

const rnd = (a = 1) => (Math.random() - 0.5) * 2 * a;

// ---------------------------------------------------------------------------------------------
// Tracers: every cannon round in the air is one instance of one quad.

const MAX_TRACERS = 768;

const tracerVertex = /* glsl */ `
${TRANSPARENT_HAZE_GLSL}
attribute vec3 aHead;
attribute vec3 aTail;
attribute vec3 aColor;
varying vec3 vColor;
varying vec2 vUv;
varying float vClear;
void main() {
  vec4 h = viewMatrix * vec4(aHead, 1.0);
  vec4 t = viewMatrix * vec4(aTail, 1.0);
  vec4 c = mix(t, h, position.y);
  vec2 dir = normalize(h.xy / max(-h.z, 0.1) - t.xy / max(-t.z, 0.1) + vec2(1e-6, 0.0));
  // Never thinner than about a pixel and a half, so distant fire still reads.
  float width = max(0.16, -c.z * 0.0011);
  c.xy += vec2(-dir.y, dir.x) * position.x * width;
  gl_Position = projectionMatrix * c;
  vColor = aColor;
  vUv = position.xy;
  // Drawn after the world's haze pass: emitted light is dimmed by the haze over its own distance.
  vClear = transparentHaze(mix(aTail, aHead, position.y), cameraPosition).a;
}`;

const tracerFragment = /* glsl */ `
varying vec3 vColor;
varying vec2 vUv;
varying float vClear;
void main() {
  float across = 1.0 - abs(vUv.x);
  float along = smoothstep(0.0, 0.35, vUv.y) * (1.0 - smoothstep(0.93, 1.0, vUv.y));
  float a = across * across * along;
  gl_FragColor = vec4(mix(vColor, vec3(3.0), across * across * 0.6 * vUv.y) * a * vClear * ${GLOW_GAIN.toFixed(3)}, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

interface Tracer {
  shot: number;
  owner: string;
  pos: Vec3;
  vel: Vec3;
  life: number;
  age: number;
  color: THREE.Color;
}

interface MissileFx {
  mid: number;
  owner: string;
  target: string;
  pos: Vec3;
  vel: Vec3;
  age: number;
  spec: MissileSpec;
  carry: number;
}

interface FlareFx {
  pos: Vec3;
  vel: Vec3;
  life: number;
}

const MAX_DEBRIS = 160;
/** Hull tones for wreckage: graphite, scorched graphite, bone panel, bare titanium. */
const DEBRIS_TONES = [0x2b2a2c, 0x121212, 0x8f887c, 0x6a6966, 0x766352, 0xc0a078, 0x444544, 0xc9eeff].map((c) => new THREE.Color(c));

/** A torn chunk of structure: a low-poly lump with every vertex pushed off the sphere, flat shaded so each facet catches the sun. */
function fragmentGeometry(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(0.5, 0);
  const pos = g.getAttribute('position');
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    // Hash on the position so the copies of a shared corner move together and the lump stays closed.
    const h = Math.sin(v.x * 12.9898 + v.y * 78.233 + v.z * 37.719) * 43758.5453;
    v.multiplyScalar(0.7 + 0.6 * (h - Math.floor(h)));
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

interface Debris {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  axis: THREE.Vector3;
  spin: number;
  angle: number;
  life: number;
  /** Metres along each axis: plates, spars and lumps. */
  size: THREE.Vector3;
  tone: number;
  bounced: boolean;
  burning: boolean;
}

const m4 = new THREE.Matrix4();
const q = new THREE.Quaternion();
const va = new THREE.Vector3();
const vb = new THREE.Vector3();
const FORWARD = new THREE.Vector3(0, 0, -1);

/**
 * Draws combat from `GameEvent`s alone, so it looks the same offline and online:
 * tracers, missiles and their smoke, flares, hits, explosions and debris.
 * Draw calls: 1 tracers + 1 missiles + 1 debris + the shared particle buffer.
 */
export class CombatEffects implements System {
  static current: CombatEffects | null = null;
  /** When a local `CombatSim` is running, missiles are drawn exactly where it has them. */
  authority: CombatSim | null = null;
  readonly missiles: MissileFx[] = [];
  private served: unknown = null;

  private tracers: Tracer[] = [];
  private ripples = new Ripples();
  private nextWake = 0;
  private flares: FlareFx[] = [];
  private debris: Debris[] = [];
  private tracerMesh!: THREE.Mesh;
  private tracerHead!: THREE.InstancedBufferAttribute;
  private tracerTail!: THREE.InstancedBufferAttribute;
  private tracerColor!: THREE.InstancedBufferAttribute;
  private missileMesh!: THREE.InstancedMesh;
  private debrisMesh!: THREE.InstancedMesh;
  private light = new THREE.PointLight(0xffc890, 0, 900, 1.6);
  private ctx!: GameContext;
  private off: (() => void)[] = [];

  init(ctx: GameContext) {
    CombatEffects.current = this;
    this.ctx = ctx;

    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.tracerHead = new THREE.InstancedBufferAttribute(new Float32Array(MAX_TRACERS * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.tracerTail = new THREE.InstancedBufferAttribute(new Float32Array(MAX_TRACERS * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.tracerColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_TRACERS * 3), 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aHead', this.tracerHead);
    geo.setAttribute('aTail', this.tracerTail);
    geo.setAttribute('aColor', this.tracerColor);
    geo.instanceCount = 0;
    this.tracerMesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      vertexShader: tracerVertex, fragmentShader: tracerFragment, uniforms: { ...hazeUniforms }, transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, side: THREE.DoubleSide,
    }));
    this.tracerMesh.frustumCulled = false;
    this.tracerMesh.renderOrder = 21;

    // Missile: a slim body, 3.4 m long, nose along -Z.
    const body = new THREE.CylinderGeometry(0.13, 0.13, 2.8, 8).rotateX(Math.PI / 2);
    const nose = new THREE.ConeGeometry(0.13, 0.6, 8).rotateX(-Math.PI / 2).translate(0, 0, -1.7);
    const fins = [0, 1].map((i) => new THREE.BoxGeometry(0.75, 0.02, 0.5).rotateZ((i * Math.PI) / 2).translate(0, 0, 1.15));
    const missileGeo = mergeSimple([body, nose, ...fins]);
    this.missileMesh = new THREE.InstancedMesh(missileGeo, new THREE.MeshStandardMaterial({ color: 0xcfc6b6, metalness: 0.5, roughness: 0.45 }), 48);
    this.missileMesh.count = 0;
    this.missileMesh.frustumCulled = false;

    this.debrisMesh = new THREE.InstancedMesh(
      fragmentGeometry(),
      new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.55, roughness: 0.55, flatShading: true }),
      MAX_DEBRIS,
    );
    this.debrisMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DEBRIS * 3), 3);
    this.debrisMesh.count = 0;
    this.debrisMesh.frustumCulled = false;

    ctx.scene.add(this.tracerMesh, this.missileMesh, this.debrisMesh, this.light, this.ripples.mesh);
    this.off.push(ctx.events.on('game', (e) => this.onEvent(e)));
  }

  private get particles(): Particles | null {
    return fx.particles;
  }

  private hostile(id: string): boolean {
    const e = this.ctx.entities.get(id);
    return e ? (viewOf(e.object)?.hostile ?? !e.local) : true;
  }

  private onEvent(e: GameEvent) {
    const ctx = this.ctx;
    const ent = ctx.entities.get(e.id);
    switch (e.type) {
      case 'fire': {
        if (this.tracers.length >= MAX_TRACERS) this.tracers.shift();
        const origin: Vec3 = [...e.origin];
        // Online, the server fired from where it had us a moment ago; draw from where we are now.
        if (ent?.local && !this.authority) {
          const muzzles = LOADOUT[ent.aircraft].cannon.muzzles;
          const m = muzzles[e.shot % muzzles.length]!;
          va.set(m[0], m[1], m[2]).applyQuaternion(ent.object.quaternion).add(ent.object.position).toArray(origin);
        }
        this.tracers.push({ shot: e.shot, owner: e.id, pos: origin, vel: [...e.vel], life: ctx.clash ? 0.19 : LOADOUT[ent?.aircraft ?? 'phantom'].cannon.life, age: 0, color: this.hostile(e.id) ? WARM_TRACER : COOL_TRACER });
        const v = ent?.flight.vel ?? [0, 0, 0];
        this.particles?.spawn(origin[0], origin[1], origin[2], v[0], v[1], v[2], S.muzzle);
        break;
      }
      case 'hit': {
        if (ent) ent.hp = e.hp;
        if (e.shot !== undefined) {
          const i = this.tracers.findIndex((t) => t.shot === e.shot && t.owner === e.by);
          if (i >= 0) this.tracers.splice(i, 1);
        }
        if (e.weapon === 'cannon') this.sparks(e.pos, ent?.flight.vel ?? [0, 0, 0]);
        break;
      }
      case 'damage':
        if (ent) ent.hp = e.hp;
        break;
      case 'missile':
        // A missile snapshot can get here before the launch event.
        if (this.missiles.some((x) => x.mid === e.mid)) break;
        this.missiles.push({ mid: e.mid, owner: e.id, target: e.target ?? '', pos: [...e.pos], vel: [...e.vel], age: 0, spec: LOADOUT[ent?.aircraft ?? 'phantom'].missile, carry: 0 });
        break;
      case 'decoyed': {
        const m = this.missiles.find((x) => x.mid === e.mid);
        if (m) m.target = '';
        break;
      }
      case 'missileEnd': {
        const i = this.missiles.findIndex((x) => x.mid === e.mid);
        const vel = i >= 0 ? this.missiles[i]!.vel : ([0, 0, 0] as Vec3);
        if (i >= 0) this.missiles.splice(i, 1);
        if (e.reason !== 'expired') {
          const ground = e.reason === 'ground';
          this.explode(e.pos, ground ? [0, 0, 0] : v3.scale(vel, 0.15), 0.42, ground);
          // For audio and the interface (ui/combat.ts).
          ctx.events.emit('game', { type: 'explosion', id: e.id, pos: e.pos });
        }
        break;
      }
      case 'flare':
        this.flares.push({ pos: [...e.pos], vel: [...e.vel], life: 3.6 });
        break;
      case 'destroyed': {
        if (ent) {
          ent.hp = 0;
          viewOf(ent.object)?.setDestroyed(true);
        }
        const ground = hitsWorld(...e.pos, 6);
        this.explode(e.pos, e.vel ?? ent?.flight.vel ?? [0, 0, 0], 1, ground, true);
        break;
      }
      case 'spawn':
        if (ent) {
          ent.hp = AIRCRAFT[ent.aircraft].hp;
          viewOf(ent.object)?.setDestroyed(false);
        }
        break;
    }
  }

  private sparks(pos: Vec3, vel: Vec3) {
    const p = this.particles;
    if (!p) return;
    p.spawn(pos[0], pos[1], pos[2], vel[0], vel[1], vel[2], S.hitFlash);
    p.spawn(pos[0], pos[1], pos[2], vel[0] * 0.5, vel[1] * 0.5, vel[2] * 0.5, S.hitSmoke);
    for (let i = 0; i < 9; i++) p.spawn(pos[0], pos[1], pos[2], vel[0] * 0.6 + rnd(45), vel[1] * 0.6 + rnd(45), vel[2] * 0.6 + rnd(45), S.spark);
  }

  private spall(pos:Vec3,velocity:Vec3,scale:number) {
    const [x,y,z]=pos;
    const n=va.fromArray(velocity).normalize().negate();
    const ice=z<-18100 && y>730;
    const count=fx.quality==='low' ? 3 : 6;
    for (let i=0;i<count && this.debris.length<MAX_DEBRIS;i++) {
      const size=scale*(i===0 ? 6.8 : 3.1+rnd(1.5));
      const speed=(47+rnd(17))*scale;
      this.debris.push({
        pos:new THREE.Vector3(x,y,z).addScaledVector(n,3),
        vel:new THREE.Vector3(rnd(29),12+rnd(28),rnd(29)).addScaledVector(n,speed),
        axis:new THREE.Vector3(rnd(),rnd(),rnd()).normalize(),spin:rnd(11),angle:rnd(3),
        life:3.5+rnd(1),size:new THREE.Vector3(size,size*.61,size*.8),
        tone:ice ? 7 : 4+i%3, bounced:false,burning:false,
      });
      this.particles?.spawn(x+n.x*4,y+n.y*4,z+n.z*4,
        n.x*speed+rnd(16),n.y*speed+rnd(18),n.z*speed+rnd(16),ice ? S.mist : S.fracture,scale*1.45);
    }
  }

  private impact(pos: Vec3, scale: number, velocity?:Vec3) {
    const p = this.particles;
    if (!p) return;
    const kind = surfaceKind(pos);
    const [x,y,z] = pos;
    const water = kind === 'water', metal = kind === 'metal';
    const ground = water ? LAKE_LEVEL : y;
    if (kind==='stone' && velocity) this.spall(pos,velocity,scale);
    if (water) this.ripples.add(x,z,scale);
    this.ctx.events.emit('surface', {pos, kind, scale});
    if (metal) p.spawn(x,y,z,0,0,0,S.hitFlash,scale);
    const bits = water ? S.spray : metal ? S.spark : kind === 'forest' ? S.leaf : S.chip;
    const puff = water ? S.mist : metal ? S.hitSmoke : S.dust;
    const count = Math.ceil((fx.quality === 'low' ? 7 : 14) * scale);
    for (let i = 0; i < count; i++) {
      const speed = (metal ? 48 : 19) * scale;
      p.spawn(x,ground+1,z,rnd(speed), (water ? 26 : 11) * scale + rnd(speed),rnd(speed),bits,scale);
      if (i % 3 === 0) p.spawn(x,ground+1,z,rnd(8),water ? 22*scale : 7,rnd(8),puff,scale);
    }
  }

  /** A fireball with smoke, embers, a shock ring and (for aircraft) burning wreckage. `scale` 1 = an aircraft. */
  explode(pos: Vec3, vel: Vec3, scale: number, ground = false, wreck = false) {
    const p = this.particles;
    if (!p) return;
    const [x, y, z] = pos;
    const few = fx.quality === 'low' ? 0.5 : 1;
    const drift: Vec3 = ground ? [0, 0, 0] : [vel[0] * 0.35, vel[1] * 0.35, vel[2] * 0.35];
    p.spawn(x, y, z, 0, 0, 0, S.flash, scale);
    p.spawn(x, y, z, 0, 0, 0, S.ring, scale);
    // Fire and smoke are interleaved so the fireball burns through the smoke rather than in front of or behind it.
    for (let i = 0; i < 18 * few; i++) {
      const s = 20 * scale;
      p.spawn(x + rnd(5 * scale), y + rnd(5 * scale), z + rnd(5 * scale), drift[0] * 0.7 + rnd(s), drift[1] * 0.7 + rnd(s) + (ground ? s * 0.5 : 0), drift[2] * 0.7 + rnd(s), S.fireSmoke, scale * (0.6 + Math.random() * 0.8));
      const f = 26 * scale;
      p.spawn(x + rnd(3 * scale), y + rnd(3 * scale), z + rnd(3 * scale), drift[0] + rnd(f), drift[1] + rnd(f) + (ground ? f * 0.6 : 0), drift[2] + rnd(f), S.fire, scale * (0.6 + Math.random() * 0.7));
    }
    for (let i = 0; i < 70 * few * scale; i++) {
      const s = 130 * Math.sqrt(scale);
      p.spawn(x, y, z, drift[0] + rnd(s), drift[1] + rnd(s) + (ground ? s * 0.4 : 0), drift[2] + rnd(s), S.ember);
    }
    if (ground) this.impact(pos, 2.2 * scale,vel);
    if (wreck) {
      const count = 44 * few;
      for (let i = 0; i < count; i++) {
        if (this.debris.length >= MAX_DEBRIS) this.debris.shift();
        // Mostly small scraps, a few larger pieces; none bigger than a control surface.
        const big = i < 6;
        const l = big ? 0.9 + Math.random() * 0.9 : 0.18 + Math.random() * 0.5;
        const kind = Math.random();
        const size = kind < 0.45 ? new THREE.Vector3(l, l * 0.12, l * (0.4 + Math.random() * 0.5)) // skin plate
          : kind < 0.7 ? new THREE.Vector3(l * 1.3, l * 0.16, l * 0.16) // spar
          : new THREE.Vector3(l * 0.6, l * 0.45, l * 0.5); // lump
        const out = big ? 28 : 60;
        this.debris.push({
          pos: new THREE.Vector3(x + rnd(4), y + rnd(2) + (ground ? 3 : 0), z + rnd(4)),
          vel: new THREE.Vector3(vel[0] * 0.55 + rnd(out), vel[1] * 0.55 + rnd(out * 0.8) + (ground ? 40 : 8), vel[2] * 0.55 + rnd(out)),
          axis: new THREE.Vector3(rnd(), rnd(), rnd()).normalize(), spin: (big ? 3 : 6) + Math.random() * 12, angle: Math.random() * 6,
          life: 5 + Math.random() * 3, size, tone: Math.floor(Math.random() * 4), bounced: false, burning: big,
        });
      }
    }
    this.light.position.set(x, y + 4, z);
    this.light.intensity = Math.max(this.light.intensity, 90000 * scale);
  }

  update(ctx: GameContext, dt: number) {
    const p = this.particles;
    const cam = ctx.camera.position;
    this.light.intensity *= Math.exp(-9 * dt);
    if (this.light.intensity < 1) this.light.intensity = 0;
    this.ripples.update(dt);
    if (p && ctx.time >= this.nextWake && ctx.clash && !ctx.clash.lobby && !ctx.clash.finished && !ctx.clash.paused) {
      this.nextWake = ctx.time + .065;
      for (const {flight, hp} of ctx.entities.values()) {
        const [x,y,z] = flight.pos;
        if (hp <= 0 || y > SKIM_HEIGHT || !overWater(x,z)) continue;
        const strength = 1 - (y - LAKE_LEVEL) / 32;
        const [vx,,vz]=flight.vel;
        const speed=Math.max(1,Math.hypot(vx,vz));
        const dx=vx/speed,dz=vz/speed;
        for (const side of [-1,1]) {
          const sx=-dz*side,sz=dx*side;
          const px=x+sx*4,pz=z+sz*4;
          p.spawn(px,LAKE_LEVEL+1,pz,sx*24-dx*8,16*strength,sz*24-dz*8,S.mist,strength);
          if (fx.quality!=='low') p.spawn(px,LAKE_LEVEL+1,pz,sx*15,30*strength,sz*15,S.spray,strength);
        }
      }
    }

    // Tracers.
    let n = 0;
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const t = this.tracers[i]!;
      t.age += dt;
      const impact = advanceTracer(t,dt,ctx.clash ? courseDistance(ctx.clash.frame.time) : undefined,ctx.clash?.arena);
      if (impact || t.life <= 0) {
        if (impact && p) this.impact(impact, .85,t.vel);
        this.tracers.splice(i, 1);
        continue;
      }
      const len = Math.min(0.045, t.age);
      this.tracerHead.setXYZ(n, t.pos[0], t.pos[1], t.pos[2]);
      this.tracerTail.setXYZ(n, t.pos[0] - t.vel[0] * len, t.pos[1] - t.vel[1] * len, t.pos[2] - t.vel[2] * len);
      this.tracerColor.setXYZ(n, t.color.r, t.color.g, t.color.b);
      n++;
    }
    (this.tracerMesh.geometry as THREE.InstancedBufferGeometry).instanceCount = n;
    this.tracerHead.needsUpdate = this.tracerTail.needsUpdate = this.tracerColor.needsUpdate = true;

    // Missiles.
    const spacing = fx.quality === 'low' ? 9 : 4.5;
    let mi = 0;
    // Online, the server owns the missiles: steer the local copies onto each missile snapshot as it arrives.
    const served = this.authority || ctx.clash ? null : NetClient.current?.missiles ?? null;
    if (served && served !== this.served) {
      this.served = served;
      for (const s of served) {
        let m = this.missiles.find((x) => x.mid === s.mid);
        if (!m) {
          // Launched before this client joined.
          m = { mid: s.mid, owner: s.owner, target: '', pos: [...s.pos], vel: [...s.vel], age: 1, spec: LOADOUT[ctx.entities.get(s.owner)?.aircraft ?? 'phantom'].missile, carry: 0 };
          this.missiles.push(m);
        }
        m.target = s.target ?? '';
        // The snapshot is one send interval old on average by the time it is replaced.
        for (let k = 0; k < 3; k++) m.pos[k] += (s.pos[k]! + s.vel[k]! / SNAPSHOT_RATE - m.pos[k]!) * 0.35;
        m.vel = [...s.vel];
      }
      // Gone from the server's list (the end event was missed): drop the local copy.
      for (let i = this.missiles.length - 1; i >= 0; i--) {
        const m = this.missiles[i]!;
        if (m.age > 0.3 && !served.some((s) => s.mid === m.mid)) this.missiles.splice(i, 1);
      }
    }
    if (ctx.clash) {
      for (let i = this.missiles.length - 1; i >= 0; i--) {
        const mid = this.missiles[i].mid;
        if (!ctx.clash.frame.pack.some(f => f.mid === mid && f.incoming)) this.missiles.splice(i, 1);
      }
    }
    for (const m of this.missiles) {
      const before: Vec3 = [...m.pos];
      const real = this.authority?.missiles.find((x) => x.mid === m.mid);
      if (real) {
        m.pos = [...real.pos];
        m.vel = [...real.vel];
        m.age = real.age;
        // The seeker can lose its target without an event (out of its field of view).
        if (!real.target) m.target = '';
      } else if (ctx.clash) {
        const target = ctx.entities.get(m.target);
        if (target) {
          const t = Math.min(1, m.age / 1.2);
          m.pos = v3.lerp(ctx.entities.get(m.owner)?.flight.pos ?? m.pos, target.flight.pos, t);
          m.pos[1] += 17 * Math.sin(t * Math.PI);
          m.vel = v3.add(m.pos, before, -1);
          if (v3.len(m.vel) < 0.001) m.vel = [0, 0, -1];
        }
        m.age += dt;
      } else {
        const target = m.target ? ctx.entities.get(m.target) : undefined;
        if (!stepMissile(m, target ? target.flight : null, dt)) m.target = '';
      }
      const speed = v3.len(m.vel);
      va.set(m.vel[0], m.vel[1], m.vel[2]).normalize();
      q.setFromUnitVectors(FORWARD, va);
      m4.compose(vb.set(m.pos[0], m.pos[1], m.pos[2]), q, va.set(1, 1, 1));
      if (mi < 48) this.missileMesh.setMatrixAt(mi++, m4);
      if (!p) continue;
      const burning = m.age < m.spec.burn;
      if (burning) p.spawn(m.pos[0] - (m.vel[0] / speed) * 2, m.pos[1] - (m.vel[1] / speed) * 2, m.pos[2] - (m.vel[2] / speed) * 2, m.vel[0], m.vel[1], m.vel[2], S.missileFlame);
      m.carry += Math.hypot(m.pos[0] - before[0], m.pos[1] - before[1], m.pos[2] - before[2]);
      const count = Math.min(Math.floor(m.carry / spacing), 24);
      m.carry -= count * spacing;
      S.missileSmoke.alpha = burning ? 0.42 : 0.14;
      for (let j = 0; j < count; j++) {
        const a = (j + Math.random()) / count;
        p.spawn(before[0] + (m.pos[0] - before[0]) * a + rnd(0.3), before[1] + (m.pos[1] - before[1]) * a + rnd(0.3), before[2] + (m.pos[2] - before[2]) * a + rnd(0.3), rnd(1.5), rnd(1.5), rnd(1.5), S.missileSmoke);
      }
    }
    this.missileMesh.count = mi;
    this.missileMesh.instanceMatrix.needsUpdate = true;

    // Flares.
    for (let i = this.flares.length - 1; i >= 0; i--) {
      const f = this.flares[i]!;
      if (!stepFlare(f, dt)) {
        this.flares.splice(i, 1);
        continue;
      }
      if (!p) continue;
      const near = Math.max(1, va.set(f.pos[0], f.pos[1], f.pos[2]).distanceTo(cam) / 500);
      p.spawn(f.pos[0], f.pos[1], f.pos[2], f.vel[0], f.vel[1], f.vel[2], S.flare, Math.min(near, 6) * Math.min(1, f.life));
      if (Math.random() < 0.6) p.spawn(f.pos[0], f.pos[1], f.pos[2], rnd(2), rnd(2), rnd(2), S.flareSmoke);
    }

    // Wreckage.
    let di = 0;
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i]!;
      d.life -= dt;
      const rock=d.tone>=4;
      d.vel.y -= (rock ? 34 : 9.81) * dt;
      d.vel.multiplyScalar(Math.exp(-0.35 * dt));
      d.pos.addScaledVector(d.vel, dt);
      d.angle += d.spin * dt;
      if (d.life > 0 && hitsWorld(d.pos.x, d.pos.y, d.pos.z, 0.3)) {
        const ground = heightAt(d.pos.x, d.pos.z);
        const onGround = d.pos.y <= ground + 0.3;
        const wet = onGround && overWater(d.pos.x, d.pos.z);
        if (wet && rock && d.size.x>2) this.ripples.add(d.pos.x,d.pos.z,.45);
        if (wet && rock && p) p.spawn(d.pos.x,ground+1,d.pos.z,0,22,0,S.mist,.9);
        if (onGround && p) p.spawn(d.pos.x, ground + 0.5, d.pos.z, rnd(3), 3 + Math.random() * 4, rnd(3), wet ? S.mist : S.dust, 0.25);
        // One skip off the sand, then it stays down; pieces that strike a structure just stop.
        if (onGround && !wet && !d.bounced && d.vel.y < -6) {
          d.bounced = true;
          d.pos.y = ground + 0.35;
          d.vel.set(d.vel.x * 0.5, -d.vel.y * 0.3, d.vel.z * 0.5);
          d.spin *= 0.5;
        } else d.life = 0;
      }
      if (d.life <= 0) {
        this.debris.splice(i, 1);
        continue;
      }
      // Shrink out over the last half second instead of popping.
      m4.compose(d.pos, q.setFromAxisAngle(d.axis, d.angle), va.copy(d.size).multiplyScalar(Math.min(1, d.life * 2)));
      this.debrisMesh.setMatrixAt(di, m4);
      this.debrisMesh.setColorAt(di++, DEBRIS_TONES[d.tone]!);
      if (p && rock && d.size.x>4 && !d.bounced && Math.random()<dt*14)
        p.spawn(d.pos.x,d.pos.y,d.pos.z,d.vel.x*.12,d.vel.y*.12,d.vel.z*.12,d.tone===7 ? S.mist : S.dust,.58);
      if (p && d.burning && Math.random() < 0.7) {
        p.spawn(d.pos.x, d.pos.y, d.pos.z, d.vel.x * 0.2, d.vel.y * 0.2, d.vel.z * 0.2, S.debrisSmoke);
        p.spawn(d.pos.x, d.pos.y, d.pos.z, d.vel.x * 0.8, d.vel.y * 0.8, d.vel.z * 0.8, S.debrisFire);
      }
    }
    this.debrisMesh.count = di;
    this.debrisMesh.instanceMatrix.needsUpdate = true;
    this.debrisMesh.instanceColor!.needsUpdate = true;
  }

  /** Remove everything in flight (used when switching between offline and online play). */
  clear() {
    this.tracers.length = 0;
    this.missiles.length = 0;
    this.flares.length = 0;
    this.debris.length = 0;
    this.ripples.update(2);
  }

  dispose() {
    this.off.forEach((f) => f());
    this.ripples.mesh.removeFromParent();
    this.ripples.mesh.geometry.dispose();
    this.ripples.mesh.material.dispose();
    this.ripples.mesh.dispose();
    if (CombatEffects.current === this) CombatEffects.current = null;
  }
}

/** Entities the player should treat as targets. */
export const isHostile = (e: AircraftEntity): boolean => viewOf(e.object)?.hostile ?? !e.local;

function mergeSimple(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [], normal: number[] = [], index: number[] = [];
  for (const g of parts) {
    const base = pos.length / 3;
    pos.push(...(g.attributes.position!.array as Float32Array));
    normal.push(...(g.attributes.normal!.array as Float32Array));
    index.push(...Array.from(g.index!.array, (i) => i + base));
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  out.setIndex(index);
  return out;
}
