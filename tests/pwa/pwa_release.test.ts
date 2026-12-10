import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkPublishedRelease, parsePWARelease } from '../../src/lib/pwaRelease';

vi.unmock('../../src/lib/pwaRelease');

const running = { version: __APP_VERSION__, sha: __BUILD_SHA__ };
const replacement = { version: '9.99.0', sha: 'b'.repeat(40) };

describe('network-only PWA release identity', () => {
  afterEach(() => vi.useRealTimers());

  it('uses the exact running build and does not cache or send session credentials', async () => {
    const fetchMock = vi.fn(async () => Response.json(running));
    globalThis.fetch = fetchMock;
    await expect(checkPublishedRelease()).resolves.toEqual({ kind: 'current', release: running });
    expect(fetchMock).toHaveBeenCalledWith('/version.json', expect.objectContaining({
      cache: 'no-store', credentials: 'omit', redirect: 'error',
    }));
  });

  it('detects an equal-version different SHA and coalesces only overlapping checks', async () => {
    const changed = { ...running, sha: 'f'.repeat(40) };
    let finish!: (response: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
    globalThis.fetch = fetchMock;
    const first = checkPublishedRelease();
    const second = checkPublishedRelease();
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledOnce();
    finish(Response.json(changed));
    await expect(second).resolves.toEqual({ kind: 'available', release: changed });
    fetchMock.mockResolvedValueOnce(Response.json(running));
    await expect(checkPublishedRelease()).resolves.toMatchObject({ kind: 'current' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('detects a changed published version even when the SHA is the same', async () => {
    const changed = { ...running, version: replacement.version };
    globalThis.fetch = vi.fn(async () => Response.json(changed));
    await expect(checkPublishedRelease()).resolves.toEqual({ kind: 'available', release: changed });
  });

  it('rejects malformed, non-JSON, unavailable and unexpected release metadata', async () => {
    for (const response of [
      Response.json({ version: '2.0.0' }),
      Response.json({ ...replacement, extra: true }),
      Response.json({ ...replacement, sha: 'short' }),
      new Response('<html>old shell</html>', { headers: { 'content-type': 'text/html' } }),
      new Response('{broken', { headers: { 'content-type': 'application/json' } }),
      Response.json(replacement, { status: 503 }),
    ]) {
      globalThis.fetch = vi.fn(async () => response);
      await expect(checkPublishedRelease()).resolves.toEqual({ kind: 'unknown' });
    }
    globalThis.fetch = vi.fn(async () => { throw new Error('offline'); });
    await expect(checkPublishedRelease()).resolves.toEqual({ kind: 'unknown' });
    expect(parsePWARelease([])).toBeNull();
    expect(parsePWARelease({ ...replacement, version: 'https://other.invalid' })).toBeNull();
  });

  it('times out a stalled request without manufacturing an up-to-date result', async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi.fn((_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const probe = checkPublishedRelease();
    await vi.advanceTimersByTimeAsync(8_000);
    await expect(probe).resolves.toEqual({ kind: 'unknown' });
    globalThis.fetch = vi.fn(async () => Response.json(replacement));
    await expect(checkPublishedRelease()).resolves.toMatchObject({ kind: 'available' });
  });
});
