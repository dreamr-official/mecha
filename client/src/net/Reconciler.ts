import { quat, v3, type FlightState, type PilotInput, type Quat, type Vec3 } from '@mach/shared';

interface Pending {
  seq: number;
  input: PilotInput;
  /** Predicted state after applying `input`. */
  pos: Vec3;
  quat: Quat;
  vel: Vec3;
}

const POS_EPS = 0.02;
const VEL_EPS = 0.02;
const QUAT_EPS = 2e-4;
/** Errors beyond this are teleports (respawn): snap instead of smoothing. */
const SNAP_DISTANCE = 40;
const MAX_PENDING = 300;

const conj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const quatDiff = (a: Quat, b: Quat) => 1 - Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);

export const cloneFlight = (s: FlightState): FlightState => ({ ...s, pos: [...s.pos], quat: [...s.quat], vel: [...s.vel], angVel: [...s.angVel], surfaces: { ...s.surfaces } });

/**
 * Client-side prediction bookkeeping for the local aircraft.
 *
 * The local simulation runs ahead of the server. Every fixed step is recorded with its
 * input; when a snapshot acknowledges input N, the recorded prediction for N is compared
 * with the server's state. On a mismatch the aircraft is rewound to the server state and
 * the unacknowledged inputs are replayed. The visible jump is absorbed into an offset
 * that decays over a few frames, so corrections never pop.
 */
export class Reconciler {
  seq = 0;
  /** Number of corrections applied so far and the size of the last one (metres). */
  corrections = 0;
  lastError = 0;
  /** Visual offset to add to the predicted transform while a correction blends out. */
  offsetPos: Vec3 = [0, 0, 0];
  offsetQuat: Quat = [0, 0, 0, 1];
  private pending: Pending[] = [];
  /** The most recently acknowledged step, kept for snapshots that repeat an ack. */
  private acked: Pending | null = null;

  get pendingCount(): number {
    return this.pending.length;
  }

  /** Records a step that the local simulation just took. Returns its sequence number. */
  record(input: PilotInput, after: FlightState): number {
    const seq = ++this.seq;
    this.pending.push({ seq, input: { ...input }, pos: [...after.pos], quat: [...after.quat], vel: [...after.vel] });
    if (this.pending.length > MAX_PENDING) this.pending.shift();
    return seq;
  }

  /** Drops prediction history, e.g. after a reconnect. Sequence numbers keep counting. */
  reset(): void {
    this.pending.length = 0;
    this.acked = null;
    this.offsetPos = [0, 0, 0];
    this.offsetQuat = [0, 0, 0, 1];
  }

  /**
   * Compares the server's state after input `ack` with what was predicted.
   * Returns the corrected present state when the prediction was wrong, otherwise null.
   * `step` must advance a state by one fixed tick exactly as the local simulation does.
   */
  reconcile(ack: number, server: FlightState, current: FlightState, step: (s: FlightState, input: PilotInput) => void): FlightState | null {
    const p = this.pending;
    let i = 0;
    while (i < p.length && p[i].seq < ack) i++;
    let at = i < p.length && p[i].seq === ack ? p[i] : null;
    p.splice(0, at ? i + 1 : i);
    if (at) this.acked = at;
    else if (this.acked?.seq === ack) at = this.acked;
    if (at) {
      const error = dist(at.pos, server.pos);
      if (error < POS_EPS && dist(at.vel, server.vel) < VEL_EPS && quatDiff(at.quat, server.quat) < QUAT_EPS) return null;
      this.lastError = error;
    } else {
      // The server is not where any recorded input left it (join, respawn, coasting).
      this.lastError = dist(current.pos, server.pos);
    }
    const fixed = cloneFlight(server);
    for (const step_ of p) {
      step(fixed, step_.input);
      step_.pos = [...fixed.pos];
      step_.quat = [...fixed.quat];
      step_.vel = [...fixed.vel];
    }
    const jump = dist(current.pos, fixed.pos);
    if (jump < POS_EPS / 4 && quatDiff(current.quat, fixed.quat) < QUAT_EPS / 4) return fixed;
    this.corrections++;
    if (jump > SNAP_DISTANCE) {
      this.offsetPos = [0, 0, 0];
      this.offsetQuat = [0, 0, 0, 1];
    } else {
      // Keep what is on screen where it was: rendered = offset ∘ predicted.
      const shownPos = v3.add(current.pos, this.offsetPos);
      const shownQuat = quat.mul(this.offsetQuat, current.quat);
      this.offsetPos = v3.add(shownPos, fixed.pos, -1);
      this.offsetQuat = quat.normalize(quat.mul(shownQuat, conj(fixed.quat)));
      // Corrections arriving faster than they blend out add up; past the limit, cut instead of sliding.
      if (Math.hypot(...this.offsetPos) > SNAP_DISTANCE) {
        this.offsetPos = [0, 0, 0];
        this.offsetQuat = [0, 0, 0, 1];
      }
    }
    return fixed;
  }

  /** Decays the visual offset; call once per rendered frame. */
  decay(dt: number): void {
    const k = Math.exp(-dt * 12);
    this.offsetPos = v3.scale(this.offsetPos, k);
    const q = this.offsetQuat;
    const s = q[3] < 0 ? -1 : 1;
    this.offsetQuat = quat.normalize([q[0] * k * s, q[1] * k * s, q[2] * k * s, q[3] * s]);
  }
}
