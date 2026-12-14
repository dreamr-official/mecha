import { afterEach, expect, it, vi } from 'vitest';
import { waitForServer } from './server';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it('waits for a split host to wake before starting the room handshake', async () => {
  vi.useFakeTimers();
  vi.stubEnv('VITE_SERVER_URL', 'https://mach.example');
  const waking = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => {
    if (performance.now() < 60_000) throw new Error('host sleeping');
    return new Response('ok');
  }));
  const ready = waitForServer(waking);
  await vi.advanceTimersByTimeAsync(61_000);
  expect(waking).toHaveBeenCalledOnce();
  expect(await ready).toBe(true);
});
