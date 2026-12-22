// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { probeServer, watchServer, type Reach } from './reach';

const ok = () => new Response(JSON.stringify({ backend: 'ok' }), { headers: { 'content-type': 'application/json' } });
let answer: (signal?: AbortSignal | null) => Promise<Response>;
beforeEach(() => {
  answer = async () => ok();
  vi.stubGlobal('fetch', vi.fn((_u: string, i?: RequestInit) => answer(i?.signal)));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const refused = async () => { throw new TypeError('Failed to fetch'); };
/** What a tailnet address does with Tailscale off: no answer at all. */
const silent = (signal?: AbortSignal | null) => new Promise<Response>((_r, rej) => signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));

describe('probeServer', () => {
  it('the app answers: online', async () => expect(await probeServer()).toBe('online'));
  it('an error the app itself sends still means online', async () => {
    answer = async () => new Response(JSON.stringify({ error: 'x' }), { status: 404 });
    expect(await probeServer()).toBe('online');
  });
  it('no connection: unreachable', async () => {
    answer = refused;
    expect(await probeServer()).toBe('unreachable');
  });
  it('no answer in time: unreachable', async () => {
    vi.useFakeTimers();
    answer = silent;
    const p = probeServer();
    await vi.advanceTimersByTimeAsync(6000);
    expect(await p).toBe('unreachable');
  });
  it("a login page of a Wi-Fi portal is not the server", async () => {
    answer = async () => new Response('<html>Welcome</html>', { headers: { 'content-type': 'text/html' } });
    expect(await probeServer()).toBe('unreachable');
  });
  it('the proxy answers but the app does not: down', async () => {
    answer = async () => new Response('', { status: 502 });
    expect(await probeServer()).toBe('down');
  });
  it('the device has no network: offline, without asking', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(await probeServer()).toBe('offline');
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('watchServer', () => {
  it('says so at start, keeps trying and notices the server is back', async () => {
    vi.useFakeTimers();
    answer = refused;
    const seen: Reach[] = [];
    const stop = watchServer((r) => seen.push(r));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(['unreachable']);
    answer = async () => ok();
    await vi.advanceTimersByTimeAsync(5000);
    expect(seen.at(-1)).toBe('online');
    stop();
  });

  it('once online, one failed check is not enough; two in a row are', async () => {
    vi.useFakeTimers();
    const seen: Reach[] = [];
    const stop = watchServer((r) => seen.push(r));
    await vi.advanceTimersByTimeAsync(0);
    let failures = 1;
    answer = async () => { if (failures-- > 0) throw new TypeError('x'); return ok(); };
    await vi.advanceTimersByTimeAsync(30_000);
    expect(new Set(seen)).toEqual(new Set(['online']));
    answer = refused;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(seen.at(-1)).toBe('unreachable');
    stop();
  });

  it('the browser going offline shows at once', async () => {
    const seen: Reach[] = [];
    const stop = watchServer((r) => seen.push(r));
    await vi.waitFor(() => expect(seen).toEqual(['online']));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    dispatchEvent(new Event('offline'));
    expect(seen.at(-1)).toBe('offline');
    stop();
  });
});
