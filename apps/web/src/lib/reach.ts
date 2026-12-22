import { getToken } from './api';

/**
 * Whether the server really answers. `navigator.onLine` only knows about a network, not about Tailscale, and the
 * service worker answers the vault list and notes from its cache, so the app looks connected when it isn't.
 * `offline`: the device has no network; `unreachable`: no answer from the server (Tailscale off, a Wi-Fi login page);
 * `down`: its proxy answers, the app behind it doesn't.
 */
export type Reach = 'online' | 'offline' | 'unreachable' | 'down';

/** Longer than the 3 s `/api/health` may wait for the AI service. */
const TIMEOUT_MS = 6000;
/** While not online: look again soon. */
const RETRY_MS = 5000;
/** While online and visible. */
const CHECK_MS = 20_000;

export async function probeServer(): Promise<Reach> {
  if (!navigator.onLine) return 'offline';
  const c = new AbortController();
  const timer = setTimeout(() => c.abort(), TIMEOUT_MS);
  try {
    // Not through `request`: an expired token (401) is an answer too, and signing out is not this check's business.
    const res = await fetch('/api/health', { cache: 'no-store', signal: c.signal, headers: { Authorization: `Bearer ${getToken() ?? ''}` } });
    if (res.status >= 502 && res.status <= 504) return 'down';
    await res.json();
    return 'online';
  } catch {
    return 'unreachable';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reports the server's reachability at start, whenever the app becomes visible or the network changes, and regularly
 * in between. Once online, it takes two failed checks in a row: going offline makes the editor read-only.
 */
export function watchServer(report: (r: Reach) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let run = 0;
  let last: Reach | null = null;
  const set = (r: Reach) => { last = r; report(r); };
  const check = async () => {
    clearTimeout(timer);
    const mine = ++run;
    let r = await probeServer();
    if (mine === run && r !== 'online' && r !== 'offline' && last === 'online') r = await probeServer();
    if (mine !== run) return;
    set(r);
    timer = setTimeout(() => { if (document.visibilityState === 'visible') void check(); }, r === 'online' ? CHECK_MS : RETRY_MS);
  };
  const wake = () => { if (document.visibilityState === 'visible') void check(); };
  const off = () => { run++; clearTimeout(timer); set('offline'); };
  void check();
  document.addEventListener('visibilitychange', wake);
  addEventListener('online', wake);
  addEventListener('offline', off);
  return () => {
    run++;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', wake);
    removeEventListener('online', wake);
    removeEventListener('offline', off);
  };
}
