import { describe, expect, it } from 'vitest';
import {
  ENTITY_BYTES, decodeInput, decodePong, decodeSnapshot, encodeInput, encodePing, encodePong, encodeSnapshot,
  encodeSnapshotBody, expandTick, packQuat, quantizeInput, unpackQuat, type SnapshotEntity,
} from './protocol';
import { createFlightState, neutralInput } from './flight';
import { quat, type Quat } from './math';

describe('protocol codecs', () => {
  it('round-trips an input exactly as quantizeInput predicts', () => {
    const input = { ...neutralInput(), pitch: 0.123456789, roll: -0.987654321, yaw: 0.5, throttle: 0.71, boost: true, fire: true, flare: true };
    const m = decodeInput(encodeInput({ seq: 70000, viewTick: 123456, input }), 123470)!;
    expect(m.seq).toBe(70000);
    expect(m.viewTick).toBe(123456);
    expect(m.input).toEqual(quantizeInput(input));
  });

  it('sanitises hostile input and rejects malformed packets', () => {
    const m = decodeInput(encodeInput({ seq: 1, viewTick: 0, input: { ...neutralInput(), pitch: 50, roll: NaN, throttle: -3 } }))!;
    expect(m.input.pitch).toBe(1);
    expect(m.input.roll).toBe(0);
    expect(m.input.throttle).toBe(0);
    expect(decodeInput(new Uint8Array(5))).toBeNull();
  });

  it('expands 16-bit ticks across wrap-around', () => {
    expect(expandTick(65530 & 0xffff, 65540)).toBe(65530);
    expect(expandTick(131080 & 0xffff, 131070)).toBe(131080);
  });

  it('packs quaternions to 32 bits within 0.2 degrees', () => {
    let q: Quat = quat.identity();
    for (let i = 0; i < 500; i++) {
      q = quat.integrate(q, Math.sin(i) * 3, Math.cos(i * 1.7) * 2, Math.sin(i * 0.3) * 4, 0.05);
      const r = unpackQuat(packQuat(q));
      const dot = Math.abs(q[0] * r[0] + q[1] * r[1] + q[2] * r[2] + q[3] * r[3]);
      expect(2 * Math.acos(Math.min(1, dot))).toBeLessThan(0.0035);
    }
  });

  it('round-trips a snapshot', () => {
    const self = createFlightState([1200.5, 3400.25, -9000.75], 1.2, 310);
    const ents: SnapshotEntity[] = [0, 1, 2, 3, 4, 5].map((slot) => ({
      slot, alive: slot !== 2, pos: [slot * 1000.5, 2000, -slot * 333.25], quat: quat.fromYaw(slot), vel: [300.4, -20.2, slot * 10],
      angVel: [0.5, -0.25, 3.4], thrust: 0.8, boost: 0.25, hp: 77,
    }));
    const bytes = encodeSnapshot(987654, 4242, self, true, encodeSnapshotBody(ents));
    expect(bytes.byteLength).toBe(10 + 64 + 6 * ENTITY_BYTES);
    const s = decodeSnapshot(bytes)!;
    expect(s.tick).toBe(987654);
    expect(s.ack).toBe(4242);
    expect(s.selfAlive).toBe(true);
    expect(s.self!.pos[0]).toBeCloseTo(1200.5, 3);
    expect(s.self!.vel[2]).toBeCloseTo(self.vel[2], 3);
    expect(s.entities).toHaveLength(6);
    expect(s.entities[2].alive).toBe(false);
    expect(s.entities[3].pos).toEqual([3001.5, 2000, -999.75]);
    expect(s.entities[3].vel[0]).toBeCloseTo(300.4, 1);
    expect(s.entities[3].angVel[2]).toBeCloseTo(3.4, 1);
    expect(s.entities[3].thrust).toBeCloseTo(0.8, 2);
    expect(s.entities[3].hp).toBe(77);
    expect(decodeSnapshot(bytes.subarray(0, 40))).toBeNull();
  });

  it('round-trips clock pings', () => {
    const pong = decodePong(encodePong(encodePing(1234.5678), 99999.25)!)!;
    expect(pong).toEqual({ clientTime: 1234.5678, serverTime: 99999.25 });
  });
});
