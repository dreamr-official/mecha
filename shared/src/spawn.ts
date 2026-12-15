// Spawn safety: nobody enters the sky pointed at a wall. Shared, so the server and a client working
// out its own slot arrive at the same place.
import { AIRCRAFT, type AircraftId } from './aircraft';
import { createFlightState, neutralInput, stepFlight, type FlightState } from './flight';
import { structureAt } from './structures';
import { heightAt } from './terrain';

/** Seconds of clear flight a spawn must have ahead of it. */
export const SPAWN_CLEAR_SECONDS = 8;
/** Distance a spawn's flight path keeps from structures, and height it keeps above the ground (m). */
export const SPAWN_CLEARANCE = 120;

const STEP = 0.1;

/**
 * Test-flies a copy of `state` hands-off for `seconds`; true if it stays `clearance` metres from
 * every structure and above the ground the whole way.
 */
export function flightPathClear(state: FlightState, aircraft: AircraftId, seconds = SPAWN_CLEAR_SECONDS, clearance = SPAWN_CLEARANCE): boolean {
  const spec = AIRCRAFT[aircraft];
  const f: FlightState = {
    ...state,
    pos: [state.pos[0], state.pos[1], state.pos[2]],
    quat: [state.quat[0], state.quat[1], state.quat[2], state.quat[3]],
    vel: [state.vel[0], state.vel[1], state.vel[2]],
    angVel: [state.angVel[0], state.angVel[1], state.angVel[2]],
    surfaces: { ...state.surfaces },
  };
  const input = neutralInput();
  input.throttle = state.thrust;
  input.boost = state.boost > 0.5;
  const blocked = (): boolean => {
    const [x, y, z] = f.pos;
    if (y < heightAt(x, z) + clearance || structureAt(x, y, z, clearance) >= 0) return true;
    // A cliff standing beside the path counts as well as one under it.
    const v = Math.hypot(f.vel[0], f.vel[2]) || 1;
    const sx = (f.vel[2] / v) * clearance, sz = (-f.vel[0] / v) * clearance;
    return y < heightAt(x + sx, z + sz) || y < heightAt(x - sx, z - sz);
  };
  if (blocked()) return false;
  for (let t = STEP; t <= seconds + 1e-6; t += STEP) {
    stepFlight(f, input, spec, STEP);
    if (blocked()) return false;
  }
  return true;
}

const TURNS = [0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1].map((t) => t * Math.PI);
const LIFTS = [0, 300, 600, 1000, 1500];

/**
 * A flight state at `pos` heading `yaw`, or the nearest to it with a clear flight path: first other
 * headings from the same point, then the same from higher up. The point over the ground is kept,
 * so spawns set apart stay apart.
 */
export function safeSpawn(pos: readonly [number, number, number], yaw: number, speed: number, aircraft: AircraftId, launch = false): FlightState {
  const make = (lift: number, turn: number): FlightState => {
    const s = createFlightState([pos[0], pos[1] + lift, pos[2]], yaw + turn, speed);
    if (launch) s.thrust = s.boost = 1;
    return s;
  };
  for (const lift of LIFTS) {
    for (const turn of TURNS) {
      const s = make(lift, turn);
      if (flightPathClear(s, aircraft)) return s;
    }
  }
  return make(LIFTS[LIFTS.length - 1]!, 0);
}
