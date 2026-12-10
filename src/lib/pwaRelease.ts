import { parsePWARelease, samePWARelease, type PWARelease } from './pwaReleaseIdentity';
export { parsePWARelease, samePWARelease, type PWARelease } from './pwaReleaseIdentity';
export type PublishedReleaseStatus =
  | { kind: 'current' | 'available'; release: PWARelease }
  | { kind: 'unknown' };

export const PUBLISHED_RELEASE_OBSERVED_EVENT = 'logbook:pwa-release-observed';
export const RELEASE_CHECK_INTERVAL_MS = 10 * 60 * 1000;
const NETWORK_TIMEOUT_MS = 8_000;
const WORKER_REPLY_TIMEOUT_MS = 3_000;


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

/** Publish as soon as the shared network probe settles, not after a slow native SW check. */
export async function observePublishedRelease(signal?: AbortSignal): Promise<PublishedReleaseStatus> {
  const status = await checkPublishedRelease();
  if (!signal?.aborted && status.kind !== 'unknown') {
    window.dispatchEvent(new CustomEvent(PUBLISHED_RELEASE_OBSERVED_EVENT, { detail: status.release }));
  }
  return status;
}

/** A response comes from the specific worker's cached navigation shell, not the live URL. */
export async function workerMatchesRelease(
  worker: ServiceWorker, expected: PWARelease, signal?: AbortSignal,
  requiredState: 'activated' | 'installed' = 'activated',
): Promise<boolean> {
  if (signal?.aborted || worker.state !== requiredState || typeof MessageChannel === 'undefined') return false;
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
      finish(Boolean(actual && samePWARelease(actual, expected) && worker.state === requiredState));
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
