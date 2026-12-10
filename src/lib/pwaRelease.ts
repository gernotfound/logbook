export type PWARelease = Readonly<{ version: string; sha: string }>;
export type PublishedReleaseStatus =
  | { kind: 'current' | 'available'; release: PWARelease }
  | { kind: 'unknown' };

export const PUBLISHED_RELEASE_AVAILABLE_EVENT = 'logbook:pwa-release-available';
export const RELEASE_CHECK_INTERVAL_MS = 10 * 60 * 1000;
const NETWORK_TIMEOUT_MS = 8_000;
const WORKER_REPLY_TIMEOUT_MS = 3_000;

export function parsePWARelease(value: unknown): PWARelease | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { version, sha } = value as Record<string, unknown>;
  if (Object.keys(value).length !== 2 ||
      typeof version !== 'string' || version.length > 100 ||
      !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version) ||
      typeof sha !== 'string' || !/^(?:[a-f0-9]{40}|dev)$/.test(sha)) return null;
  return { version, sha };
}

export function samePWARelease(a: PWARelease, b: PWARelease): boolean {
  return a.version === b.version && a.sha === b.sha;
}

let inFlight: Promise<PublishedReleaseStatus> | undefined;

async function readPublishedRelease(): Promise<PublishedReleaseStatus> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { kind: 'unknown' };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), NETWORK_TIMEOUT_MS);
  try {
    const response = await fetch('/version.json', {
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
    });
    if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
      return { kind: 'unknown' };
    }
    const release = parsePWARelease(await response.json());
    if (!release || controller.signal.aborted) return { kind: 'unknown' };
    // A different SHA is also a different deployment, even for an equal version.
    // A legitimate rollback must be discoverable without assuming increasing numbers.
    return {
      kind: samePWARelease(release, { version: __APP_VERSION__, sha: __BUILD_SHA__ }) ? 'current' : 'available',
      release,
    };
  } catch {
    return { kind: 'unknown' };
  } finally {
    clearTimeout(timeout);
  }
}

/** Share only the outstanding request; never treat an old result as network truth. */
export function checkPublishedRelease(): Promise<PublishedReleaseStatus> {
  if (!inFlight) inFlight = readPublishedRelease().finally(() => { inFlight = undefined; });
  return inFlight;
}

/** A response comes from the specific worker's revisioned precache, not the live URL. */
export async function workerMatchesRelease(
  worker: ServiceWorker, expected: PWARelease, signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted || worker.state !== 'activated' || typeof MessageChannel === 'undefined') return false;
  return new Promise<boolean>(resolve => {
    const channel = new MessageChannel();
    let settled = false;
    const finish = (matches: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
      channel.port1.close();
      resolve(matches);
    };
    const onAbort = () => finish(false);
    const timeout = setTimeout(onAbort, WORKER_REPLY_TIMEOUT_MS);
    channel.port1.onmessage = event => {
      const actual = parsePWARelease(event.data);
      finish(Boolean(actual && samePWARelease(actual, expected) && worker.state === 'activated'));
    };
    channel.port1.onmessageerror = onAbort;
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) {
      channel.port2.close();
      finish(false);
      return;
    }
    try {
      worker.postMessage({ type: 'LOGBOOK_RELEASE_IDENTITY' }, [channel.port2]);
    } catch {
      channel.port2.close();
      finish(false);
    }
  });
}
