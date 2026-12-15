import * as THREE from 'three';
import { AIRCRAFT, createFlightState, heightAt, hitsWorld, stepFlight, type AircraftId, type FlightState } from '@mach/shared';
import { createAircraftObject } from '../aircraft/createAircraft';
import { controls } from '../core/Input';
import type { AircraftEntity, GameContext, System } from '../core/types';
import { NetClient } from '../net/NetClient';

export { FlightCamera, FlightCamera as ChaseCamera } from './FlightCamera';

const a = new THREE.Vector3();
const b = new THREE.Vector3();
const qa = new THREE.Quaternion();
const qb = new THREE.Quaternion();

const crashed = (f: FlightState) => hitsWorld(f.pos[0], f.pos[1], f.pos[2]);

/** Spawns the local aircraft and advances it with the shared flight model (client prediction). */
export class LocalFlight implements System {
  // Pose before the latest fixed step, for render interpolation.
  private prevPos = new THREE.Vector3();
  private prevQuat = new THREE.Quaternion();
  /** Crashed in a room: held where it hit until the server's respawn arrives. */
  private wrecked = false;
  private flying = false;

  constructor(private aircraft: AircraftId, private name: string) {}

  init(ctx: GameContext) {
    const object = createAircraftObject(this.aircraft);
    ctx.scene.add(object);
    const player: AircraftEntity = {
      id: 'local', name: this.name, aircraft: this.aircraft, local: true, ai: false,
      flight: this.spawn(), hp: AIRCRAFT[this.aircraft].hp, object,
    };
    ctx.player = player;
    ctx.entities.set(player.id, player);
    ctx.events.emit('entityAdded', player);
    this.prevPos.fromArray(player.flight.pos);
    this.prevQuat.fromArray(player.flight.quat);
    ctx.events.on('pilot', (pilot) => this.setPilot(ctx, pilot.aircraft, pilot.name));
    ctx.events.on('phase', ({ phase }) => {
      this.flying = phase === 'flight';
      if (this.flying && (ctx.canyon || ctx.clash)) this.placed(player);
    });
  }

  /** Swaps the local aircraft and callsign in place; position and motion carry over. */
  private setPilot(ctx: GameContext, aircraft: AircraftId, name: string) {
    const p = ctx.player;
    if (!p || (p.aircraft === aircraft && p.name === name)) return;
    // Remove and re-add, so systems that keep per-entity state rebuild it for the new airframe.
    ctx.events.emit('entityRemoved', p);
    if (p.aircraft !== aircraft) {
      const object = createAircraftObject(aircraft);
      object.position.copy(p.object.position);
      object.quaternion.copy(p.object.quaternion);
      ctx.scene.remove(p.object);
      ctx.scene.add(object);
      p.object = object;
      p.aircraft = this.aircraft = aircraft;
      p.hp = AIRCRAFT[aircraft].hp;
    }
    p.name = this.name = name;
    ctx.events.emit('entityAdded', p);
  }

  private spawn() {
    return createFlightState([0, heightAt(0, 0) + 1200, 0], 0, AIRCRAFT[this.aircraft].cruiseSpeed);
  }

  fixedUpdate(ctx: GameContext, dt: number) {
    const p = ctx.player;
    if (!p) return;
    if (ctx.clash) {
      if (!this.flying) return;
      this.prevPos.fromArray(p.flight.pos);
      this.prevQuat.fromArray(p.flight.quat);
      ctx.clash.step(dt);
      return;
    }
    if (ctx.canyon) {
      if (!this.flying) return;
      this.prevPos.fromArray(p.flight.pos);
      this.prevQuat.fromArray(p.flight.quat);
      const result = ctx.canyon.step(p.flight, ctx.input, dt);
      if (result) ctx.events.emit('ui', { cue: result === 'clear' ? 'select' : 'deny' });
      if (p.flight.pos[2] > this.prevPos.z) this.placed(p);
      return;
    }
    // In a room the server decides where and when a destroyed aircraft comes back.
    const net = NetClient.current?.state;
    const online = net === 'connected' || net === 'reconnecting';
    if (this.wrecked) {
      if (!crashed(p.flight)) this.placed(p);
      else if (!online) this.respawn(p);
      else {
        // Keep mouse-aim on the wreck's nose, so no steering is sent for the server to apply at respawn.
        controls.aim.fromArray(p.flight.quat);
        return;
      }
    }
    this.prevPos.fromArray(p.flight.pos);
    this.prevQuat.fromArray(p.flight.quat);
    stepFlight(p.flight, ctx.input, AIRCRAFT[p.aircraft], dt);
    if (crashed(p.flight)) {
      ctx.events.emit('game', { type: 'destroyed', id: p.id, pos: [...p.flight.pos] });
      if (online) {
        this.wrecked = true;
        controls.aim.fromArray(p.flight.quat);
      }
      else this.respawn(p);
    }
  }

  private respawn(p: AircraftEntity) {
    p.flight = this.spawn();
    this.placed(p);
  }

  /** The aircraft has just been put somewhere new, by a local respawn or by the server. */
  private placed(p: AircraftEntity) {
    this.wrecked = false;
    // Mouse-aim must not steer the new aircraft back to where the old one was pointing.
    controls.aim.fromArray(p.flight.quat);
    this.prevPos.fromArray(p.flight.pos);
    this.prevQuat.fromArray(p.flight.quat);
  }

  update(ctx: GameContext, _dt: number, alpha: number) {
    const p = ctx.player;
    if (!p) return;
    // Render between the last two simulation steps so motion stays smooth at any refresh rate.
    ctx.clash?.interpolate(alpha);
    a.copy(this.prevPos);
    b.fromArray(p.flight.pos);
    // A correction or respawn larger than a step could cover is shown at once.
    if (a.distanceToSquared(b) > 60 * 60) {
      a.copy(b);
      this.prevQuat.fromArray(p.flight.quat);
    }
    p.object.position.lerpVectors(a, b, alpha);
    p.object.quaternion.slerpQuaternions(qa.copy(this.prevQuat), qb.fromArray(p.flight.quat), alpha);
  }
}
