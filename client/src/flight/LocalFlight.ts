import * as THREE from 'three';
import { AIRCRAFT, createFlightState, heightAt, stepFlight, type AircraftId } from '@mach/shared';
import { createAircraftObject } from '../aircraft/createAircraft';
import { controls } from '../core/Input';
import type { AircraftEntity, GameContext, System } from '../core/types';

export { FlightCamera, FlightCamera as ChaseCamera } from './FlightCamera';

const a = new THREE.Vector3();
const b = new THREE.Vector3();
const qa = new THREE.Quaternion();
const qb = new THREE.Quaternion();

/** Spawns the local aircraft and advances it with the shared flight model (client prediction). */
export class LocalFlight implements System {
  // Pose before the latest fixed step, for render interpolation.
  private prevPos = new THREE.Vector3();
  private prevQuat = new THREE.Quaternion();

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
  }

  private spawn() {
    return createFlightState([0, heightAt(0, 0) + 1200, 0], 0, AIRCRAFT[this.aircraft].cruiseSpeed);
  }

  fixedUpdate(ctx: GameContext, dt: number) {
    const p = ctx.player;
    if (!p) return;
    this.prevPos.fromArray(p.flight.pos);
    this.prevQuat.fromArray(p.flight.quat);
    stepFlight(p.flight, ctx.input, AIRCRAFT[p.aircraft], dt);
    const [x, y, z] = p.flight.pos;
    if (y < heightAt(x, z) + 3) {
      ctx.events.emit('game', { type: 'destroyed', id: p.id, pos: [x, y, z] });
      p.flight = this.spawn();
      // Mouse-aim must not steer the new aircraft back to where the old one was pointing.
      controls.aim.fromArray(p.flight.quat);
      this.prevPos.fromArray(p.flight.pos);
      this.prevQuat.fromArray(p.flight.quat);
    }
  }

  update(ctx: GameContext, _dt: number, alpha: number) {
    const p = ctx.player;
    if (!p) return;
    // Render between the last two simulation steps so motion stays smooth at any refresh rate.
    a.copy(this.prevPos);
    b.fromArray(p.flight.pos);
    // A correction or respawn larger than a step could cover is shown at once.
    if (a.distanceToSquared(b) > 60 * 60) a.copy(b);
    p.object.position.lerpVectors(a, b, alpha);
    p.object.quaternion.slerpQuaternions(qa.copy(this.prevQuat), qb.fromArray(p.flight.quat), alpha);
  }
}
