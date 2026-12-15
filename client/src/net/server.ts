export const WAKE_TIMEOUT = 120_000;

export function serverUrl(): string {
  const configured = import.meta.env.VITE_SERVER_URL;
  if (configured) return configured;
  return import.meta.env.DEV ? `${location.protocol}//${location.hostname}:2567` : location.origin;
}

export async function reachable(timeoutMs: number): Promise<boolean> {
  try {
    // no-cors: only whether it answers matters, and the client may be served from another origin.
    await fetch(`${serverUrl()}/healthz`, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
    return true;
  } catch {
    return false;
  }
}

export async function waitForServer(onWaking: () => void, active = () => true) {
  if (await reachable(2500)) return true;
  if (!active()) return false;
  onWaking();
  const deadline = performance.now() + WAKE_TIMEOUT;
  while (active() && performance.now() < deadline) {
    if (await reachable(10_000)) return true;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}
