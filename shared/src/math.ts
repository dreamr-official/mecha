// Allocation-light vector/quaternion helpers on plain tuples, usable on client and server.
export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number]; // x, y, z, w

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** Frame-rate independent exponential approach factor. */
export const damp = (rate: number, dt: number) => 1 - Math.exp(-rate * dt);

export const v3 = {
  add: (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s],
  scale: (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  len: (a: Vec3) => Math.hypot(a[0], a[1], a[2]),
  lerp: (a: Vec3, b: Vec3, t: number): Vec3 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)],
  rotate(v: Vec3, q: Quat): Vec3 {
    const [x, y, z] = v;
    const [qx, qy, qz, qw] = q;
    const tx = 2 * (qy * z - qz * y);
    const ty = 2 * (qz * x - qx * z);
    const tz = 2 * (qx * y - qy * x);
    return [x + qw * tx + qy * tz - qz * ty, y + qw * ty + qz * tx - qx * tz, z + qw * tz + qx * ty - qy * tx];
  },
};

export const quat = {
  identity: (): Quat => [0, 0, 0, 1],
  mul(a: Quat, b: Quat): Quat {
    const [ax, ay, az, aw] = a;
    const [bx, by, bz, bw] = b;
    return [
      aw * bx + ax * bw + ay * bz - az * by,
      aw * by - ax * bz + ay * bw + az * bx,
      aw * bz + ax * by - ay * bx + az * bw,
      aw * bw - ax * bx - ay * by - az * bz,
    ];
  },
  normalize(q: Quat): Quat {
    const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
  },
  /** Rotate q by body-frame angular rates (rad/s) over dt. */
  integrate(q: Quat, wx: number, wy: number, wz: number, dt: number): Quat {
    const dq: Quat = [wx * dt * 0.5, wy * dt * 0.5, wz * dt * 0.5, 1];
    return quat.normalize(quat.mul(q, dq));
  },
  fromYaw: (yaw: number): Quat => [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
};
