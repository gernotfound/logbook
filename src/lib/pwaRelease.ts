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
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const unknown: PublishedReleaseStatus = { kind: 'unknown' };
  const read = async (): Promise<PublishedReleaseStatus> => {
    try {
      const response = await fetch('/version.json', {
        cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
      });
      if (controller.signal.aborted || !response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
        return unknown;
      }
      const release = parsePWARelease(await response.json());
      if (!release || controller.signal.aborted) return unknown;
      // The exact SHA matters even for the same version or a rollback.
      return {
        kind: samePWARelease(release, { version: __APP_VERSION__, sha: __BUILD_SHA__ }) ? 'current' : 'available',
        release,
      };
    } catch { return unknown; }
  };
  try {
    // Abort the transport and independently bound the observation, including
    // body reads: a delayed native promise must not hold the shared probe.
    return await Promise.race([
      read(),
      new Promise<PublishedReleaseStatus>(resolve => {
        timeout = setTimeout(() => { controller.abort(); resolve(unknown); }, NETWORK_TIMEOUT_MS);
      }),
    ]);
  } finally { if (timeout !== undefined) clearTimeout(timeout); }
}

/** Share only the outstanding request; never treat an old result as network truth. */
export function checkPublishedRelease(): Promise<PublishedReleaseStatus> {
  if (!inFlight) inFlight = readPublishedRelease().finally(() => { inFlight = undefined; });
  return inFlight;
}

/** Publish as soon as the shared network probe settles, not after a slow native SW check. */
export async function observePublishedRelease(signal?: AbortSignal): Promise<PublishedReleaseStatus> {
  if (signal?.aborted) return { kind: 'unknown' };
  const shared = checkPublishedRelease();
  let onAbort: (() => void) | undefined;
  const status = await (signal ? Promise.race([
    shared,
    new Promise<PublishedReleaseStatus>(resolve => {
      onAbort = () => resolve({ kind: 'unknown' });
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    }),
  ]).finally(() => { if (onAbort) signal.removeEventListener('abort', onAbort); }) : shared);
  if (!signal?.aborted && status.kind !== 'unknown') {
    window.dispatchEvent(new CustomEvent(PUBLISHED_RELEASE_OBSERVED_EVENT, { detail: status.release }));
  }
  return status;
}

/** A response comes from the specific worker's cached navigation shell, not the live URL. */
export async function readWorkerRelease(
  worker: ServiceWorker, signal?: AbortSignal,
  requiredState: 'activated' | 'installed' = 'activated',
): Promise<PWARelease | null> {
  if (signal?.aborted || worker.state !== requiredState || typeof MessageChannel === 'undefined') return null;
  return new Promise<PWARelease | null>(resolve => {
    const channel = new MessageChannel();
    let settled = false;
    const finish = (release: PWARelease | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
      channel.port1.close();
      resolve(release);
    };
    const onAbort = () => finish(null);
    const timeout = setTimeout(onAbort, WORKER_REPLY_TIMEOUT_MS);
    channel.port1.onmessage = event => {
      const actual = parsePWARelease(event.data);
      finish(worker.state === requiredState ? actual : null);
    };
    channel.port1.onmessageerror = onAbort;
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) {
      channel.port2.close();
      finish(null);
      return;
    }
    try {
      worker.postMessage({ type: 'LOGBOOK_RELEASE_IDENTITY' }, [channel.port2]);
    } catch {
      channel.port2.close();
      finish(null);
    }
  });
}

export async function workerMatchesRelease(
  worker: ServiceWorker, expected: PWARelease, signal?: AbortSignal,
  requiredState: 'activated' | 'installed' = 'activated',
): Promise<boolean> {
  const actual = await readWorkerRelease(worker, signal, requiredState);
  return actual !== null && worker.state === requiredState && samePWARelease(actual, expected);
}
