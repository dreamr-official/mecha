import * as THREE from 'three';
import { AIRCRAFT, createFlightState, heightAt, stepFlight, type AircraftId } from '@mach/shared';
import { createAircraftObject } from '../aircraft/createAircraft';
import type { AircraftEntity, GameContext, System } from '../core/types';

/** Spawns the local aircraft and advances it with the shared flight model (client prediction). */
export class LocalFlight implements System {
  constructor(private aircraft: AircraftId, private name: string) {}

  init(ctx: GameContext) {
    const object = createAircraftObject(this.aircraft);
    ctx.scene.add(object);
    const player: AircraftEntity = {
      id: 'local', name: this.name, aircraft: this.aircraft, local: true, ai: false,
      flight: createFlightState([0, heightAt(0, 0) + 1200, 0]), hp: AIRCRAFT[this.aircraft].hp, object,
    };
    ctx.player = player;
    ctx.entities.set(player.id, player);
    ctx.events.emit('entityAdded', player);
  }

  fixedUpdate(ctx: GameContext, dt: number) {
    const p = ctx.player;
    if (!p) return;
    stepFlight(p.flight, ctx.input, AIRCRAFT[p.aircraft], dt);
    const [x, y, z] = p.flight.pos;
    if (y < heightAt(x, z) + 3) {
      ctx.events.emit('game', { type: 'destroyed', id: p.id, pos: [x, y, z] });
      p.flight = createFlightState([0, heightAt(0, 0) + 1200, 0]);
    }
  }

  update(ctx: GameContext) {
    const p = ctx.player;
    if (!p) return;
    p.object.position.fromArray(p.flight.pos);
    p.object.quaternion.fromArray(p.flight.quat);
  }
}

const offset = new THREE.Vector3();
const look = new THREE.Vector3();
const up = new THREE.Vector3();

/** Baseline chase camera: trails the aircraft with lag and widens FOV with speed. */
export class ChaseCamera implements System {
  update(ctx: GameContext, dt: number) {
    const p = ctx.player;
    if (!p) return;
    const spec = AIRCRAFT[p.aircraft];
    const speed = Math.hypot(...p.flight.vel);
    const t = THREE.MathUtils.clamp((speed - spec.cruiseSpeed) / (spec.boostSpeed - spec.cruiseSpeed), 0, 1);
    offset.set(0, 4.5, 26 + t * 8).applyQuaternion(p.object.quaternion).add(p.object.position);
    ctx.camera.position.lerp(offset, 1 - Math.exp(-10 * dt));
    up.set(0, 1, 0).applyQuaternion(p.object.quaternion);
    ctx.camera.up.lerp(up, 1 - Math.exp(-4 * dt)).normalize();
    look.set(0, 2, -40).applyQuaternion(p.object.quaternion).add(p.object.position);
    ctx.camera.lookAt(look);
    const fov = 62 + t * 26;
    if (Math.abs(ctx.camera.fov - fov) > 0.01) {
      ctx.camera.fov += (fov - ctx.camera.fov) * (1 - Math.exp(-3 * dt));
      ctx.camera.updateProjectionMatrix();
    }
  }
}
