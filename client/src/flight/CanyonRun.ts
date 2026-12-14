import { clamp, createFlightState, damp, heightAt, hitsWorld, quat, trenchFloorX, type FlightState, type PilotInput, type Vec3 } from '@mach/shared';

// Stations run north along the Trench (-Z). The pilot chooses a line across each bend.
export const START = 8520;
export const retryStation = (next: number) => next ? GATES[next - 1][0] + 220 : START;
export const RADIUS = 36;
export const GATES = [
  [9240, 0, 132, 'First bend'], [9800, 34, 106, 'Stone arch'],
  [10350, -42, 156, 'The fork'], [11000, 0, 205, 'Over the pipe'],
  [11700, 44, 147, 'East wall'], [12500, 15, 98, 'Under the lintel'],
  [13300, -46, 116, 'Dry wash'], [14100, 45, 182, 'Climb'],
  [14800, 0, 216, 'Over the pipe'], [15500, -48, 158, 'Left bank'],
  [16200, -18, 93, 'Stone arch'], [16900, 48, 138, 'The cut'],
  [17600, -18, 178, 'Over the pipe'], [18300, -46, 115, 'Inlet'],
  [19000, -25, 95, 'Under the lintel'], [19700, 47, 148, 'Right bank'],
  [20400, -42, 190, 'Climb'], [21000, 0, 204, 'Over the pipe'],
  [21750, 48, 123, 'Last bend'], [22500, 0, 105, 'Exit arch'],
] as const;

// Filter small changes in the rock face out of the guide heading.
export function line(d: number) {
  return (trenchFloorX(-d - 90) + 2 * trenchFloorX(-d) + trenchFloorX(-d + 90)) / 4;
}

const slope = (d: number) => (line(d + 40) - line(d - 40)) / 80;
export const gatePos = ([d, side, y]: typeof GATES[number]): Vec3 => [line(d) + side, y, -d];

export class CanyonRun {
  distance = START;
  next = 0;
  cleared = 0;
  crashes = 0;
  time = 0;
  paused = false;
  finished = false;
  flash = 0;
  message = '';
  bank = 0;
  heading = 0;
  side = 0;
  private lateral = 0;
  private vertical = 0;
  private speed = 145;
  private retry = 0;

  guidance(y: number) {
    const [, offset, altitude] = GATES[this.next];
    const dx = offset - this.side;
    const dy = altitude - y;
    const aligned = Math.hypot(dx, dy) <= RADIUS;
    return {
      aligned, dx, dy,
      horizontal: aligned || Math.abs(dx) < 21 ? 0 : Math.sign(dx),
      vertical: aligned || Math.abs(dy) < 21 ? 0 : Math.sign(dy),
    };
  }

  place(f: FlightState) {
    this.heading = -Math.atan(slope(this.distance));
    Object.assign(f, createFlightState([line(this.distance), 132, -this.distance], this.heading, this.speed));
    this.lateral = this.vertical = this.side = this.bank = 0;
  }

  restart(f: FlightState) {
    Object.assign(this, new CanyonRun());
    this.place(f);
  }

  step(f: FlightState, input: PilotInput, dt: number) {
    if (this.paused || this.finished) return;
    this.time += dt;
    this.flash = Math.max(0, this.flash - dt);
    if (this.retry > 0) {
      this.retry -= dt;
      if (this.retry <= 0) {
        this.distance = retryStation(this.next);
        this.speed = 140;
        this.place(f);
      }
      return;
    }

    const boost = input.boost && !input.brake;
    const target = input.brake ? 108 : boost ? 345 : 184;
    this.speed += (target - this.speed) * damp(input.brake ? 4 : 1.6, dt);
    const turn = clamp(input.roll + input.yaw, -1, 1);
    const rise = input.pitch;
    // Once lined up, releasing the stick settles toward the ring rather than drifting out.
    const guide = this.guidance(f.pos[1]);
    const trimX = guide.aligned ? guide.dx * 0.85 : -this.side * 0.36;
    const trimY = guide.aligned ? guide.dy * 0.85 : (135 - f.pos[1]) * 0.22;
    this.lateral += (turn * 88 + trimX - this.lateral) * damp(9, dt);
    this.vertical += (rise * 78 + trimY - this.vertical) * damp(9, dt);
    this.side = clamp(this.side + this.lateral * dt, -180, 180);
    const gradient = slope(this.distance);
    this.distance += this.speed * dt / Math.hypot(1, gradient);
    const d = this.distance;
    const x = line(d) + this.side;
    const y = clamp(f.pos[1] + this.vertical * dt, 12, 310);
    f.vel = [(x - f.pos[0]) / dt, (y - f.pos[1]) / dt, (-d - f.pos[2]) / dt];
    f.pos = [x, y, -d];
    const curve = Math.atan(slope(d + 140)) - Math.atan(gradient);
    const oldBank = this.bank;
    this.bank += (clamp(curve * 2.7 + turn * 0.82, -1.1, 1.1) - this.bank) * damp(5, dt);
    this.heading = -Math.atan(gradient);
    const yaw = this.heading - this.lateral * 0.0024;
    const pitch = Math.atan2(f.vel[1], this.speed) * 0.68;
    const pitchQ: typeof f.quat = [Math.sin(pitch / 2), 0, 0, Math.cos(pitch / 2)];
    f.quat = quat.mul(quat.mul(quat.fromYaw(yaw), pitchQ), [0, 0, -Math.sin(this.bank / 2), Math.cos(this.bank / 2)]);
    f.angVel[2] = (oldBank - this.bank) / dt;
    f.speed = Math.hypot(...f.vel);
    f.mach = f.speed / 340;
    f.thrust += ((boost ? 1 : input.brake ? 0 : 0.68) - f.thrust) * damp(5, dt);
    f.boost += (Number(boost) - f.boost) * damp(5, dt);
    f.agl = y - heightAt(x, -d);
    f.g = 1 + Math.abs(this.bank) * 3 + rise * 1.5;
    f.surfaces.aileron = turn;
    f.surfaces.elevator = rise;
    f.surfaces.airbrake = Number(input.brake);

    if (hitsWorld(x, y, -d, 5)) {
      this.crashes++;
      this.message = 'Impact  /  Retrying sector';
      this.retry = 0.55;
      this.flash = 1.25;
      return 'impact';
    }
    const [station, offset, altitude] = GATES[this.next];
    if (d < station) return;
    const hit = Math.hypot(this.side - offset, y - altitude) <= RADIUS;
    this.next++;
    if (hit) this.cleared++;
    this.message = hit ? 'Gate clear' : 'Missed  /  Keep going';
    this.flash = 0.85;
    this.finished = this.next === GATES.length;
    return hit ? 'clear' : 'miss';
  }
}
