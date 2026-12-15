import * as THREE from 'three';
import { AIRCRAFT, BEACONS, LAKE_LEVEL, clamp, damp, heightAt } from '@mach/shared';
import { shot } from './Prologue';
import { clearBoom } from './Passages';
import { controls, type ViewMode } from '../core/Input';
import type { AircraftEntity, GameContext, System } from '../core/types';
import { AimReticle } from './AimReticle';

const TRANSITION_SECONDS = 0.75;
/** Metres the chase camera may be pushed around by acceleration. */
const SWAY_BACK = 4;
const SWAY_FORWARD = 4;

const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Cheap smooth pseudo-noise in -1..1: three incommensurate sines. */
const wobble = (t: number, seed: number) =>
  (Math.sin(t * 1.0 + seed * 12.9) + Math.sin(t * 2.31 + seed * 78.2) * 0.6 + Math.sin(t * 4.87 + seed * 37.7) * 0.35) / 1.95;

interface Pose {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  fov: number;
}

/**
 * The flight cameras: a cinematic chase view, a cockpit view and free look on both,
 * with eased transitions between them.
 *
 * The chase camera rides on a frame that trails the aircraft's attitude, so the aircraft
 * visibly banks and pitches ahead of the camera before the horizon follows. Its position
 * in that frame is pushed around by what the pilot would feel: it falls behind under
 * afterburner, closes up under airbrake, sinks under g and slides out in a skid. Field of
 * view widens with speed and kicks with the afterburner. Shake comes from afterburner,
 * stall buffet, heavy g, the transonic bump and skimming the ground. Framing numbers
 * follow docs/research/visual-board.md section 6.
 *
 * In mouse-aim flight the frame follows the aim point instead, so the view leads the turn.
 */
export class FlightCamera implements System {
  /** Shake this frame in degrees of camera rotation (0..1), for audio and post-processing to key off. */
  shake = 0;

  private reticle = new AimReticle();
  private rig = new THREE.Quaternion();
  private sway = new THREE.Vector3();
  private headSway = new THREE.Vector3();
  private accel = new THREE.Vector3();
  private lastVel = new THREE.Vector3();
  private lastPos = new THREE.Vector3();
  private fov = 62;
  private view: ViewMode = controls.view;
  private blend = 1;
  private boom = 1;
  private from = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 62 };
  private target: Pose = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 62 };
  private tracked: AircraftEntity | null = null;
  private clock = 0;

  // Scratch.
  private body = new THREE.Quaternion();
  private inv = new THREE.Quaternion();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private vel = new THREE.Vector3();
  private v2 = new THREE.Vector3();
  private up = new THREE.Vector3();
  private frame = new THREE.Quaternion();
  private m = new THREE.Matrix4();
  private euler = new THREE.Euler();

  init(ctx: GameContext) {
    this.reticle.init();
  }

  dispose() {
    this.reticle.dispose();
  }

  update(ctx: GameContext, dt: number) {
    const p = ctx.player;
    if (!p) return;
    const cam = ctx.camera;
    const spec = AIRCRAFT[p.aircraft];
    const f = p.flight;
    const pos = p.object.position;
    const body = this.body.copy(p.object.quaternion);
    this.clock += dt;

    // A new aircraft or a teleport (respawn): cut, do not swoop.
    const jumped = this.tracked !== p || this.lastPos.distanceTo(pos) > Math.max(60, f.speed * dt * 4);
    this.lastPos.copy(pos);
    this.vel.fromArray(f.vel);
    if (jumped) {
      this.tracked = p;
      this.rig.copy(body);
      this.sway.set(0, 0, 0);
      this.headSway.set(0, 0, 0);
      this.accel.set(0, 0, 0);
      this.lastVel.copy(this.vel);
      this.blend = 1;
      this.boom = 1;
      this.view = controls.view;
    }

    // What the pilot feels: acceleration in the aircraft's own frame, smoothed.
    if (dt > 1e-4) {
      this.v.copy(this.vel).sub(this.lastVel).divideScalar(dt);
      this.lastVel.copy(this.vel);
      this.v.applyQuaternion(this.inv.copy(body).invert());
      if (this.v.lengthSq() < 400 * 400) this.accel.lerp(this.v, damp(5, dt));
    }
    const surge = -this.accel.z; // forward acceleration, m/s²
    const speedT = clamp((f.speed - spec.cruiseSpeed) / (spec.boostSpeed - spec.cruiseSpeed), 0, 1);
    const slowT = clamp((spec.cruiseSpeed - f.speed) / spec.cruiseSpeed, 0, 1);

    // Shake, in degrees of camera rotation: a faint hum of airflow, more at speed down low,
    // then afterburner, stall buffet, heavy g, the transonic bump and the airbrake.
    const transonic = Math.exp(-(((f.mach - 1) / 0.05) ** 2));
    const lowLevel = clamp(1 - f.agl / 150, 0, 1);
    const rush = clamp(f.speed / spec.maxSpeed, 0, 1.6);
    const degrees =
      0.03 * rush + 0.09 * rush * rush * lowLevel + 0.1 * f.boost + clamp(surge * 0.004, 0, 0.25) + 0.4 * f.stall +
      0.3 * smoothstep(spec.maxG * 0.6, spec.maxG, Math.abs(f.g)) + 0.3 * transonic + 0.2 * f.surfaces.airbrake * rush;
    this.shake = clamp(degrees * controls.settings.cameraShake * (ctx.clash ? .22 : 1), 0, 1);

    // Begin a transition from wherever the camera is now, held relative to the aircraft.
    if (controls.view !== this.view) {
      this.view = controls.view;
      this.inv.copy(body).invert();
      this.from.pos.copy(cam.position).sub(pos).applyQuaternion(this.inv);
      this.from.quat.copy(this.inv).multiply(cam.quaternion);
      this.from.fov = cam.fov;
      this.blend = 0;
    }

    // The rig frame keeps trailing the aircraft in both views so switching back is seamless.
    const route = ctx.canyon ?? ctx.clash;
    if (route) {
      // Keep the route readable while the jet banks underneath the chase camera.
      this.q.setFromEuler(this.euler.set(ctx.clash?.pitch ?? 0, route.heading, -route.bank * (ctx.clash ? .11 : .23), 'YXZ'));
      if (jumped) this.rig.copy(this.q);
      this.rig.slerp(this.q, damp(10, dt));
    } else if (controls.mouseAim) this.rig.slerp(controls.aim, damp(14, dt));
    else this.rig.slerp(body, damp(6, dt));

    if (this.view === 'chase') this.chasePose(p, dt, surge, speedT, slowT, !!route);
    else this.cockpitPose(p, dt, surge, speedT);

    // Shake is rotation only in the chase view (translation reads as a wobbling model);
    // in the cockpit the pilot's head also rattles a little.
    const t = this.clock;
    const amp = THREE.MathUtils.degToRad(this.shake) * (this.view === 'chase' ? 1 : 0.6);
    if (amp > 1e-5) {
      this.q.setFromEuler(this.euler.set(wobble(t * 88, 1) * amp, wobble(t * 81, 2) * amp, wobble(t * 74, 3) * amp * 1.4));
      this.target.quat.multiply(this.q);
      if (this.view === 'cockpit') {
        this.v.set(wobble(t * 85, 4), wobble(t * 92, 5), 0).multiplyScalar(this.shake * 0.02).applyQuaternion(this.target.quat);
        this.target.pos.add(this.v);
      }
    }

    // Blend out of the previous view.
    if (this.blend < 1) {
      this.blend = Math.min(1, this.blend + dt / TRANSITION_SECONDS);
      const e = this.blend * this.blend * this.blend * (this.blend * (this.blend * 6 - 15) + 10);
      this.v.copy(this.from.pos).applyQuaternion(body).add(pos);
      cam.position.lerpVectors(this.v, this.target.pos, e);
      cam.quaternion.copy(body).multiply(this.from.quat).slerp(this.target.quat, e);
      this.fov = this.from.fov + (this.target.fov - this.from.fov) * e;
    } else {
      cam.position.copy(this.target.pos);
      cam.quaternion.copy(this.target.quat);
      // Fast in, slow out.
      this.fov += (this.target.fov - this.fov) * damp(this.target.fov > this.fov ? 3 : 1.2, dt);
    }
    // The placeholder airframe has no interior; hide it once the camera is inside.
    p.object.visible = !(this.view === 'cockpit' && this.blend > 0.55);
    if (ctx.clash?.arena && ctx.clash.frame.time>=0 && this.view==='chase' && !ctx.clash.me.dead) {
      const clear=clearBoom(pos,cam.position);
      this.boom=Math.min(clear,this.boom+(1-this.boom)*damp(9,dt));
      if (this.boom<1) {
        cam.position.lerp(pos,1-this.boom);
        if (this.boom<.45) p.object.visible=false;
      }
    } else this.boom=1;

    let fov = this.fov;
    if (ctx.clash && !ctx.clash.lobby && ctx.clash.frame.time < 0) {
      const time = ctx.clash.frame.time;
      const cut = shot(time,ctx.clash.arena);
      const blend = smoothstep(-4,-.45,time);
      this.v.set(cut.x,cut.y,cut.z);
      this.v.applyQuaternion(this.rig).add(pos);
      this.v.y = Math.max(this.v.y,heightAt(this.v.x,this.v.z)+10);
      this.v2.set(0,0,cut.index===5 || cut.index===9 ? -30 : -1).applyQuaternion(this.rig).add(pos);
      if (ctx.clash.arena && cut.index<2) {
        const {x,z}=BEACONS[(ctx.clash.frame.round-1)%BEACONS.length];
        const u=cut.u;
        if (!cut.index) this.v.set(x+260-181*u, LAKE_LEVEL+107-80*u, z+180-89*u);
        else this.v.set(x-10+23*u, LAKE_LEVEL+4+5*u, z+24-9*u);
        this.v2.set(x,LAKE_LEVEL+2,z);
      }
      this.q.setFromRotationMatrix(this.m.lookAt(this.v,this.v2,Y_AXIS));
      cam.position.lerp(this.v,1-blend);
      cam.quaternion.slerp(this.q,1-blend);
      fov += (cut.fov-fov)*(1-blend);
      if (blend < .9) p.object.visible = true;
    }
    if (Math.abs(cam.fov - fov) > 0.005) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
    this.reticle.update(ctx, p);
  }

  private chasePose(p: AircraftEntity, dt: number, surge: number, speedT: number, slowT: number, canyon: boolean) {
    const spec = AIRCRAFT[p.aircraft];
    const f = p.flight;
    const look = controls.look;
    const [distance, height] = spec.chase;
    const pivot = p.object.position;

    // Where acceleration wants to put the camera, in the rig frame: the aircraft pulls
    // away under afterburner, surges back under airbrake, and rises in the frame under g.
    const back = clamp(surge * 0.045, -SWAY_FORWARD, SWAY_BACK);
    const sink = clamp(-(f.g - 1) * 0.16, -2.2, 1.2);
    const slide = clamp(-this.accel.x * 0.02 + f.slip * 8, -2.5, 2.5);
    this.sway.x += (slide - this.sway.x) * damp(3, dt);
    this.sway.y += (sink - this.sway.y) * damp(3.5, dt);
    this.sway.z += (back - this.sway.z) * damp(surge > 0 ? 3 : 4.5, dt);

    // Free look orbits the aircraft: yaw right swings the view to look right.
    const frame = this.frame.copy(this.rig);
    frame.multiply(this.q.setFromAxisAngle(Y_AXIS, -look.yaw)).multiply(this.q.setFromAxisAngle(X_AXIS, look.pitch));
    const orbit = clamp((Math.abs(look.yaw) + Math.abs(look.pitch)) / 0.6, 0, 1);

    // Close and tight when slow, further back and higher at speed.
    const station = -pivot.z;
    const vista = canyon ? smoothstep(10900,11800,station) * (1-smoothstep(13200,14500,station))
      + smoothstep(19400,20500,station) * (1-smoothstep(20800,21900,station)) : 0;
    const d = distance * (1 + 0.19 * speedT - 0.19 * slowT + .16 * vista);
    const h = height * (1 + 0.18 * speedT - 0.09 * slowT + .42 * vista) * (1 - 0.6 * orbit);
    this.target.pos.set(this.sway.x * (1 - orbit), h + this.sway.y * (1 - orbit), d + this.sway.z * (1 - orbit)).applyQuaternion(frame).add(pivot);

    // Never under the terrain.
    const floor = heightAt(this.target.pos.x, this.target.pos.z) + 2.5;
    if (this.target.pos.y < floor) this.target.pos.y = floor;

    // Look at a point ahead of the nose (or along the aim, or along the free-look), with
    // the lagging frame's up. Because the frame trails the aircraft, the aircraft slides
    // towards the inside of a turn and the nose points into the picture.
    const ahead = 45 + 15 * speedT;
    this.v.set(0, 0, -1).applyQuaternion(controls.mouseAim ? controls.aim : this.body);
    this.v2.set(0, 0, -1).applyQuaternion(frame);
    this.v.lerp(this.v2, canyon ? 0.88 + orbit * 0.12 : orbit).normalize().multiplyScalar(ahead * (1 - orbit)).add(pivot);
    this.up.set(0, 1, 0).applyQuaternion(frame);
    this.m.lookAt(this.target.pos, this.v, this.up);
    this.target.quat.setFromRotationMatrix(this.m);

    // 52 degrees slow, 58 at cruise, 68 flat out, plus a kick while the afterburner shoves.
    this.target.fov = clamp(58 + 10 * Math.pow(speedT, 0.8) - 6 * slowT + clamp(surge * 0.07, -2, 6), 48, 76);
    if (canyon) this.target.fov = 64 + 11 * f.boost - 6 * f.surfaces.airbrake + 6 * vista;
  }

  private cockpitPose(p: AircraftEntity, dt: number, surge: number, speedT: number) {
    const spec = AIRCRAFT[p.aircraft];
    const f = p.flight;
    const look = controls.look;
    const body = this.body;

    // The pilot's head: pressed down by g, back by acceleration, sideways in a skid.
    this.headSway.x += (clamp(-this.accel.x * 0.0012, -0.06, 0.06) - this.headSway.x) * damp(5, dt);
    this.headSway.y += (clamp(-(f.g - 1) * 0.011, -0.1, 0.05) - this.headSway.y) * damp(5, dt);
    this.headSway.z += (clamp(surge * 0.0022, -0.12, 0.2) - this.headSway.z) * damp(5, dt);
    this.target.pos.fromArray(spec.eye).add(this.headSway).applyQuaternion(body).add(p.object.position);

    let yaw = look.yaw;
    let pitch = look.pitch;
    if (controls.mouseAim && !look.active) {
      // Turn the head most of the way towards the aim point so it stays in view.
      this.v.set(0, 0, -1).applyQuaternion(controls.aim).applyQuaternion(this.inv.copy(body).invert());
      yaw += clamp(Math.atan2(this.v.x, -this.v.z), -1.3, 1.3) * 0.7;
      pitch += clamp(Math.asin(clamp(this.v.y, -1, 1)), -0.9, 0.9) * 0.7;
    }
    // Head tips slightly into the g.
    pitch += clamp((f.g - 1) * 0.004, -0.02, 0.05);
    this.target.quat.copy(body).multiply(this.q.setFromAxisAngle(Y_AXIS, -yaw)).multiply(this.q.setFromAxisAngle(X_AXIS, pitch));
    this.target.quat.multiply(this.q.setFromAxisAngle(Z_AXIS, clamp(this.accel.x * 0.0006, -0.04, 0.04)));
    this.target.fov = clamp(70 + 12 * speedT + 5 * f.boost + clamp(surge * 0.03, -2, 3), 55, 95);
  }
}
