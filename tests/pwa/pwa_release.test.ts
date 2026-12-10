import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageChannel as NodeMessageChannel } from 'node:worker_threads';
import { checkPublishedRelease, observePublishedRelease, parsePWARelease, PUBLISHED_RELEASE_OBSERVED_EVENT, workerMatchesRelease } from '../../src/lib/pwaRelease';
import { readReleaseFromShell, releaseShellMarker } from '../../src/lib/pwaReleaseIdentity';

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

  it('reports both available and current observations, but never invents one offline', async () => {
    const listener = vi.fn();
    window.addEventListener(PUBLISHED_RELEASE_OBSERVED_EVENT, listener);
    try {
      globalThis.fetch = vi.fn(async () => Response.json(replacement));
      await expect(observePublishedRelease()).resolves.toMatchObject({ kind: 'available' });
      expect(listener.mock.calls[0][0].detail).toEqual(replacement);
      globalThis.fetch = vi.fn(async () => Response.json(running));
      await expect(observePublishedRelease()).resolves.toMatchObject({ kind: 'current' });
      expect(listener.mock.calls[1][0].detail).toEqual(running);
      globalThis.fetch = vi.fn(async () => { throw new Error('offline'); });
      await expect(observePublishedRelease()).resolves.toEqual({ kind: 'unknown' });
      expect(listener).toHaveBeenCalledTimes(2);
      let finish!: (response: Response) => void;
      globalThis.fetch = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
      const controller = new AbortController();
      const canceled = observePublishedRelease(controller.signal);
      controller.abort();
      finish(Response.json(replacement));
      await canceled;
      expect(listener).toHaveBeenCalledTimes(2);
    } finally { window.removeEventListener(PUBLISHED_RELEASE_OBSERVED_EVENT, listener); }
  });

  it('releases the shared probe even if an aborted response body never settles', async () => {
    vi.useFakeTimers();
    let finish!: (value: unknown) => void;
    const body = new Promise(resolve => { finish = resolve; });
    const slow = { ok: true, headers: new Headers({ 'content-type': 'application/json' }), json: () => body };
    const fetchMock = vi.fn().mockResolvedValueOnce(slow).mockResolvedValueOnce(Response.json(running));
    globalThis.fetch = fetchMock;
    const listener = vi.fn();
    window.addEventListener(PUBLISHED_RELEASE_OBSERVED_EVENT, listener);
    try {
      const old = observePublishedRelease();
      await vi.advanceTimersByTimeAsync(8_000);
      await expect(old).resolves.toEqual({ kind: 'unknown' });
      await expect(observePublishedRelease()).resolves.toEqual({ kind: 'current', release: running });
      finish(replacement);
      await vi.advanceTimersByTimeAsync(0);
      expect(listener).toHaveBeenCalledOnce();
      expect(listener.mock.calls[0][0].detail).toEqual(running);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally { window.removeEventListener(PUBLISHED_RELEASE_OBSERVED_EVENT, listener); }
  });

  it('cancels the observer promptly without aborting another observer of the same network probe', async () => {
    let finish!: (response: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
    globalThis.fetch = fetchMock;
    const controller = new AbortController();
    const cancelled = observePublishedRelease(controller.signal);
    const shared = checkPublishedRelease();
    controller.abort();
    await expect(cancelled).resolves.toEqual({ kind: 'unknown' });
    finish(Response.json(replacement));
    await expect(shared).resolves.toEqual({ kind: 'available', release: replacement });
    expect(fetchMock).toHaveBeenCalledOnce();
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

describe('installed navigation shell identity', () => {
  it('requires exactly one valid release marker inside the actual cached HTML', () => {
    const marker = releaseShellMarker(replacement);
    expect(readReleaseFromShell('<html><head>' + marker + '</head></html>')).toEqual(replacement);
    expect(readReleaseFromShell('<html><head>' + releaseShellMarker(running) + '</head></html>')).toEqual(running);
    for (const html of [
      '<html>old build</html>',
      marker + marker,
      '<meta name="logbook-release" content="9.99.0 wrong-sha">',
      '<meta name="logbook-release" content="9.99.0 ' + replacement.sha + ' extra">',
    ]) expect(readReleaseFromShell(html)).toBeNull();
  });

  it('queries the particular installed or activated worker, verifies the response and rejects missing or changed identity', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'MessageChannel');
    Object.defineProperty(globalThis, 'MessageChannel', { configurable: true, value: NodeMessageChannel });
    const worker = {
      state: 'installed' as ServiceWorkerState,
      postMessage: vi.fn((_message: unknown, ports: MessagePort[]) => {
        ports[0].postMessage(replacement);
        ports[0].close();
      }),
    };
    try {
      await expect(workerMatchesRelease(worker as unknown as ServiceWorker, replacement)).resolves.toBe(false);
      expect(worker.postMessage).not.toHaveBeenCalled();
      await expect(workerMatchesRelease(worker as unknown as ServiceWorker, replacement, undefined, 'installed')).resolves.toBe(true);
      expect(worker.postMessage.mock.calls[0][0]).toEqual({ type: 'LOGBOOK_RELEASE_IDENTITY' });
      worker.state = 'activated';
      await expect(workerMatchesRelease(worker as unknown as ServiceWorker, running)).resolves.toBe(false);
      await expect(workerMatchesRelease(worker as unknown as ServiceWorker, replacement)).resolves.toBe(true);
      worker.postMessage.mockImplementationOnce((_message, ports) => {
        worker.state = 'redundant';
        ports[0].postMessage(replacement);
        ports[0].close();
      });
      await expect(workerMatchesRelease(worker as unknown as ServiceWorker, replacement)).resolves.toBe(false);
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'MessageChannel', descriptor);
      else Reflect.deleteProperty(globalThis, 'MessageChannel');
    }
  });

  it('times out and cancels an unresponsive worker without granting proof', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'MessageChannel');
    Object.defineProperty(globalThis, 'MessageChannel', { configurable: true, value: NodeMessageChannel });
    const worker = {
      state: 'activated',
      postMessage: vi.fn((_message: unknown, ports: MessagePort[]) => { ports[0].close(); }),
    } as unknown as ServiceWorker;
    vi.useFakeTimers();
    try {
      const probe = workerMatchesRelease(worker, replacement);
      await vi.advanceTimersByTimeAsync(3000);
      await expect(probe).resolves.toBe(false);
      const controller = new AbortController();
      const canceled = workerMatchesRelease(worker, replacement, controller.signal);
      controller.abort();
      await expect(canceled).resolves.toBe(false);
      await expect(workerMatchesRelease(worker, replacement, controller.signal)).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
      if (descriptor) Object.defineProperty(globalThis, 'MessageChannel', descriptor);
      else Reflect.deleteProperty(globalThis, 'MessageChannel');
    }
  });
});
