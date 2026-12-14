import { expect, it, vi } from 'vitest';
import type { Client } from 'colyseus';
import { HEAT_SECONDS, type ClashFrame } from '@mach/shared';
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
    vi.advanceTimersByTime(HEAT_SECONDS * 1000 + 100);
    const result = frames.at(-1)!;
    expect(result.time).toBe(HEAT_SECONDS);
    room.onLeave(first);
    room.onJoin(pilot('three'), { name: 'NEXT' });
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
