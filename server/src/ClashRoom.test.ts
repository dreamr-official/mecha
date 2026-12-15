import { expect, it, vi } from 'vitest';
import type { Client } from 'colyseus';
import { BRIEFING_SECONDS, HEAT_SECONDS, type ClashFrame } from '@mach/shared';
import { ClashRoom } from './ClashRoom';

it('publishes one final result even when a seat changes before the next heat', () => {
  vi.useFakeTimers();
  try {
    const room = new ClashRoom();
    const pilot = (sessionId: string) => ({ sessionId, send: vi.fn() }) as unknown as Client;
    const first = pilot('one');
    const frames: ClashFrame[] = [];
    vi.spyOn(room, 'broadcast').mockImplementation((_, frame) => frames.push(frame as ClashFrame));
    room.onCreate();
    room.onJoin(first, { name: 'ACE' });
    room.onJoin(pilot('two'), { name: 'WING' });
    vi.advanceTimersByTime((BRIEFING_SECONDS + HEAT_SECONDS) * 1000 + 100);
    expect(frames[0].time).toBeLessThan(0);
    const result = frames.at(-1)!;
    expect(result.time).toBe(HEAT_SECONDS);
    room.onLeave(first);
    const next = pilot('three');
    room.onJoin(next, { name: 'NEXT' });
    expect(next.send).toHaveBeenCalledWith('seat', 0);
    expect(next.send).not.toHaveBeenCalledWith('frame', expect.anything());
    room.onReconnect(next);
    expect(next.send).not.toHaveBeenCalledWith('frame', expect.anything());
    const returning = pilot('two');
    room.onReconnect(returning);
    expect(returning.send).toHaveBeenCalledWith('frame', { ...result, events: [] });
    vi.advanceTimersByTime(5000);
    expect(frames.at(-1)).toBe(result);
    expect(result.pack[0].name).toBe('ACE');
    vi.advanceTimersByTime(1000);
    expect(frames.at(-1)!.round).toBe(2);
    expect(frames.at(-1)!.pack[0].name).toBe('NEXT');
  } finally {
    vi.useRealTimers();
  }
});
