import { observePublishedRelease, workerMatchesRelease, type PWARelease } from './pwaRelease';

const DEFAULT_UPDATE_SETTLE_TIMEOUT_MS = 5000;

function waitForWorkerStateChange(worker: ServiceWorker, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  throwIfCancelled(signal);
  if (worker.state === 'installed' || worker.state === 'activated' || worker.state === 'redundant') {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      worker.removeEventListener('statechange', handleStateChange);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };
    const handleStateChange = () => {
      if (worker.state === 'installed' || worker.state === 'activated' || worker.state === 'redundant') finish();
    };
    const onAbort = () => finish(new DOMException('Aggiornamento annullato.', 'AbortError'));
    if (Number.isFinite(timeoutMs)) timer = setTimeout(() => finish(), timeoutMs);
    worker.addEventListener('statechange', handleStateChange);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    else handleStateChange();
  });
}

/**
 * Ask the browser to check for a new service worker and wait for an installing
 * worker to reach a stable state before deciding whether an update is waiting.
 * ServiceWorkerRegistration.update() can resolve while the new worker is still
 * installing, so checking registration.waiting immediately can produce a false
 * "up to date" result.
 */
export async function checkForWaitingServiceWorker(
  registration: ServiceWorkerRegistration,
  timeoutMs = DEFAULT_UPDATE_SETTLE_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<boolean> {
  throwIfCancelled(signal);
  if (registration.waiting) return true;

  await waitForCancellation(registration.update(), signal);
  if (registration.waiting) return true;

  const candidate = registration.installing;
  if (!candidate) return false;

  await waitForWorkerStateChange(candidate, timeoutMs, signal);
  throwIfCancelled(signal);
  return Boolean(registration.waiting);
}

const DEFAULT_ACTIVATION_TIMEOUT_MS = 5000;

function boundedUpdateStep<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    operation,
    new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Verifica aggiornamento PWA non disponibile. Riprova.')), timeoutMs);
    }),
  ]).finally(() => {
    if (timeout !== undefined) clearTimeout(timeout);
  });
}

/** Manual checks use the same release observation as the global banner. */
export async function checkForAvailablePWAUpdate(): Promise<'available' | 'current' | 'unknown'> {
  const published = observePublishedRelease();
  let waiting = false;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const registration = await boundedUpdateStep(
      navigator.serviceWorker?.getRegistration() ?? Promise.resolve(undefined), 8_000,
    );
    if (registration && !controller.signal.aborted) {
      waiting = await checkForWaitingServiceWorker(registration, DEFAULT_UPDATE_SETTLE_TIMEOUT_MS, controller.signal);
    }
  } catch {
    // Network metadata may still prove a changed release without a usable SW.
  } finally {
    clearTimeout(timeout);
  }
  const status = await published;
  if (waiting) window.dispatchEvent(new Event('logbook:pwa-update-waiting'));
  if (waiting || status.kind === 'available') return 'available';
  return status.kind;
}

function waitForCancellation<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  throwIfCancelled(signal);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aggiornamento annullato.', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    operation.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      error => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
    if (signal.aborted) onAbort();
  });
}

type ActivationOptions = {
  expectedRelease?: PWARelease;
  signal?: AbortSignal;
  onActivationDelayed?: () => void;
};

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Aggiornamento annullato.', 'AbortError');
}

function activateWaitingWorker(
  worker: ServiceWorker,
  container: ServiceWorkerContainer,
  timeoutMs: number,
  options: ActivationOptions,
): Promise<void> {
  if (worker.state === 'redundant') {
    return Promise.reject(new Error('Aggiornamento PWA non più disponibile. Riprova.'));
  }
  if (worker.state === 'activated') return Promise.resolve();

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(slowTimer);
      worker.removeEventListener('statechange', onWorkerStateChange);
      container.removeEventListener('controllerchange', onControllerChange);
      options.signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onWorkerStateChange = () => {
      if (worker.state === 'activated') finish();
      else if (worker.state === 'redundant') {
        finish(new Error('Il nuovo service worker è stato sostituito. Riprova.'));
      }
    };
    // clientsClaim may change the controller while the targeted worker is
    // still activating. Its precache cleanup and activation must finish first.
    const onControllerChange = onWorkerStateChange;
    const onAbort = () => finish(new DOMException('Aggiornamento annullato.', 'AbortError'));
    // Five seconds is a UX threshold, not proof of failed activation. Some
    // browsers activate later; retain listeners until success, replacement or
    // explicit cancellation rather than reporting failure before a real reload.
    const slowTimer = setTimeout(() => {
      if (!settled) options.onActivationDelayed?.();
    }, timeoutMs);
    worker.addEventListener('statechange', onWorkerStateChange);
    container.addEventListener('controllerchange', onControllerChange);
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    onWorkerStateChange();
    onControllerChange();
    if (settled) return;
    try {
      if (worker.state !== 'activating') worker.postMessage({ type: 'SKIP_WAITING' });
      onWorkerStateChange();
      onControllerChange();
    } catch (error) {
      finish(error instanceof Error ? error : new Error('Attivazione PWA non disponibile.'));
    }
  });
}

/**
 * A manually discovered waiting worker does not necessarily trigger Workbox's
 * internal "waiting" event. In that case updateServiceWorker() can resolve
 * without scheduling a page reload. Activate the observed registration directly
 * and reload after confirmed activation. If the banner is stale and no worker
 * is waiting, refresh the app shell after the caller's durable reload barrier.
 *
 * Only the caller decides whether reload is safe; this helper NEVER clears
 * browser storage or bypasses the owner-bound persistence barrier.
 */
export async function applyPWAUpdate(
  container: ServiceWorkerContainer | undefined,
  reload: (assertStillInstalled?: () => void) => void | Promise<void>,
  timeoutMs = DEFAULT_ACTIVATION_TIMEOUT_MS,
  options: ActivationOptions = {},
): Promise<void> {
  throwIfCancelled(options.signal);
  let activatedReplacement = false;
  let assertStillInstalled: (() => void) | undefined;
  if (container && typeof container.getRegistration === 'function') {
    // The UI supplies an abort signal: a slow browser check is cancellable,
    // but five seconds alone cannot prove the new worker is unavailable.
    const slowTimer = options.signal ? setTimeout(() => {
      if (!options.signal?.aborted) options.onActivationDelayed?.();
    }, timeoutMs) : undefined;
    let registration: ServiceWorkerRegistration | undefined;
    let verifiedWorker: ServiceWorker | null = null;
    const activeWorker = () => registration?.active ?? container.controller;
    const verifyActiveRelease = async (): Promise<ServiceWorker | null> => {
      if (!options.expectedRelease) return null;
      const active = activeWorker();
      if (!active) return null;
      if (active.state === 'activating') {
        await activateWaitingWorker(active, container, timeoutMs, options);
      }
      const verified = await workerMatchesRelease(active, options.expectedRelease, options.signal);
      throwIfCancelled(options.signal);
      return verified && active.state === 'activated' && activeWorker() === active ? active : null;
    };
    const waitingMatches = async (waiting: ServiceWorker): Promise<boolean> => {
      if (!options.expectedRelease) return true;
      const verified = await workerMatchesRelease(waiting, options.expectedRelease, options.signal, 'installed');
      throwIfCancelled(options.signal);
      return verified && registration?.waiting === waiting && waiting.state === 'installed';
    };
    let verifiedWaiting: ServiceWorker | null = null;
    try {
      const registrationRequest = container.getRegistration();
      registration = options.signal
        ? await waitForCancellation(registrationRequest, options.signal)
        : await boundedUpdateStep(registrationRequest, timeoutMs);
      if (registration) {
        const initialWaiting = registration.waiting;
        if (initialWaiting && await waitingMatches(initialWaiting)) {
          verifiedWaiting = initialWaiting;
        } else {
          // A different release may already be active, or an older waiting
          // worker may have survived a rollback or a second deployment.
          verifiedWorker = await verifyActiveRelease();
          if (!verifiedWorker) {
            const check = async () => {
              if (registration!.waiting) {
                await waitForCancellation(registration!.update(), options.signal);
                const installing = registration!.installing;
                if (installing) await waitForWorkerStateChange(
                  installing, options.signal ? Number.POSITIVE_INFINITY : timeoutMs, options.signal,
                );
              } else {
                await checkForWaitingServiceWorker(
                  registration!, options.signal ? Number.POSITIVE_INFINITY : timeoutMs, options.signal,
                );
              }
            };
            if (options.signal) await check();
            else await boundedUpdateStep(check(), timeoutMs);
            const waiting = registration.waiting;
            if (waiting && await waitingMatches(waiting)) verifiedWaiting = waiting;
          }
        }
      }
    } finally {
      if (slowTimer !== undefined) clearTimeout(slowTimer);
    }
    throwIfCancelled(options.signal);
    if (verifiedWaiting && registration?.waiting === verifiedWaiting) {
      await activateWaitingWorker(verifiedWaiting, container, timeoutMs, options);
      activatedReplacement = true;
    }
    if (options.expectedRelease && (registration || container.controller)) {
      const active = verifiedWorker ?? await verifyActiveRelease();
      assertStillInstalled = () => {
        throwIfCancelled(options.signal);
        if (!active || active.state !== 'activated' || activeWorker() !== active) {
          throw new Error('La versione pubblicata non è ancora installata sul dispositivo. Riprova tra poco.');
        }
      };
      assertStillInstalled();
      activatedReplacement = true;
    }
  }
  // When the registration is missing or unsupported, the old shell may be
  // the only usable offline copy. A confirmed new worker can reload from cache.
  if (!activatedReplacement && typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Sei offline e la nuova versione non è ancora installata. Riprova quando torni online.');
  }
  throwIfCancelled(options.signal);
  await reload(assertStillInstalled);
}
