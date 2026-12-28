import { parseInstallProgress, type PWAInstallProgress } from './pwaInstallProgress';
import { UserMessageError, UPDATE_NEEDS_NETWORK } from './userMessage';
import { observePublishedRelease, workerMatchesRelease, type PWARelease } from './pwaRelease';

const DEFAULT_UPDATE_SETTLE_TIMEOUT_MS = 5000;
export const PWA_UPDATE_DEADLINE_MS = 60_000;
const WORKER_STATE_RECHECK_MS = 500;
const UPDATE_TIMEOUT_MESSAGE = 'Il browser non ha completato l’aggiornamento. Riprova. Se succede ancora, chiudi e riapri TheLogBook, senza cancellare i dati.';
/** The browser holds a different release from the expected one. */
export class PWAReleaseNotInstalledError extends UserMessageError {
  constructor() {
    super('La nuova versione non è ancora stata scaricata su questo dispositivo. Riprova tra poco.');
    this.name = 'PWAReleaseNotInstalledError';
  }
}
export type PWAUpdatePhase = 'downloading' | 'installing' | 'activating' | 'verifying';

function waitForWorkerStateChange(
  worker: ServiceWorker, timeoutMs: number, signal?: AbortSignal, registration?: ServiceWorkerRegistration,
): Promise<void> {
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
      clearInterval(recheck);
      worker.removeEventListener('statechange', handleStateChange);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };
    const handleStateChange = () => {
      // A replacement may detach the previous installing worker before its
      // terminal state is observable. Stop observing that obsolete target.
      if (worker.state === 'installed' || worker.state === 'activated' || worker.state === 'redundant'
        || (registration && registration.installing !== worker)) finish();
    };
    const onAbort = () => finish(new DOMException('Aggiornamento annullato.', 'AbortError'));
    // WebKit can deliver lifecycle events late. Re-read the same worker's
    // actual state while this bounded observation is alive.
    const recheck = setInterval(handleStateChange, WORKER_STATE_RECHECK_MS);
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
  onInstalling?: () => void,
): Promise<boolean> {
  throwIfCancelled(signal);
  if (registration.waiting) return true;

  // Do not restart a download that another tab or the native update check
  // already initiated. Browser update() itself can remain pending.
  if (!registration.installing) {
    await waitForNativeProgress(registration, timeoutMs, signal);
  }
  if (registration.waiting) return true;

  const candidate = registration.installing;
  if (!candidate) return false;

  onInstalling?.();
  await waitForWorkerStateChange(candidate, timeoutMs, signal, registration);
  throwIfCancelled(signal);
  return Boolean(registration.waiting);
}

const DEFAULT_ACTIVATION_TIMEOUT_MS = 5000;

// Native checks are shared per registration. A timed-out UI observation does
// not cancel the underlying browser operation, so never start a second one
// while the browser is still handling the first.
type NativeUpdate = {
  outcome: { kind: 'pending' | 'fulfilled' } | { kind: 'rejected'; error: unknown };
  listeners: Set<() => void>;
};
const nativeUpdates = new WeakMap<ServiceWorkerRegistration, NativeUpdate>();
function requestNativeUpdate(registration: ServiceWorkerRegistration): NativeUpdate {
  const pending = nativeUpdates.get(registration);
  if (pending) return pending;
  const operation = Promise.resolve(registration.update());
  const update: NativeUpdate = { outcome: { kind: 'pending' }, listeners: new Set() };
  nativeUpdates.set(registration, update);
  const settle = (outcome: NativeUpdate['outcome']) => {
    update.outcome = outcome;
    if (nativeUpdates.get(registration) === update) nativeUpdates.delete(registration);
    for (const listener of update.listeners) listener();
    update.listeners.clear();
  };
  // Only one continuation is attached to the native promise. Cancelled UI
  // observers must not accumulate on an indefinitely pending browser call.
  void operation.then(() => settle({ kind: 'fulfilled' }), error => settle({ kind: 'rejected', error }));
  return update;
}

/** Native update() may still be pending even when the registration exposes a
 * replacement. Observe that progress without pretending the request was
 * cancelled or accepting an old waiting worker as a new one. */
function waitForNativeProgress(
  registration: ServiceWorkerRegistration,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  throwIfCancelled(signal);
  const oldWaiting = registration.waiting;
  const oldActive = registration.active;
  const update = requestNativeUpdate(registration);
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      if (settled) return false;
      settled = true;
      clearInterval(recheck);
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      update.listeners.delete(onNativeSettled);
      return true;
    };
    const complete = () => { if (cleanup()) resolve(); };
    const fail = (error: unknown) => { if (cleanup()) reject(error); };
    const onAbort = () => fail(new DOMException('Aggiornamento annullato.', 'AbortError'));
    const onNativeSettled = () => {
      if (update.outcome.kind === 'rejected') fail(update.outcome.error);
      else if (update.outcome.kind === 'fulfilled') complete();
    };
    const check = () => {
      if (registration.installing
        || (registration.waiting && registration.waiting !== oldWaiting)
        || (registration.active && registration.active !== oldActive)) complete();
    };
    const recheck = setInterval(check, WORKER_STATE_RECHECK_MS);
    if (Number.isFinite(timeoutMs)) {
      timer = setTimeout(() => fail(new Error('Verifica aggiornamento PWA non disponibile. Riprova.')), timeoutMs);
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    update.listeners.add(onNativeSettled);
    if (signal?.aborted) onAbort();
    else { onNativeSettled(); if (!settled) check(); }
  });
}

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

/** A first installation can briefly be waiting before automatic activation.
 * Only a registration with an already active release can advertise a native
 * replacement. The independent network witness can still advertise a release
 * on an uncontrolled document. */
export async function checkForWaitingReplacement(
  registration: ServiceWorkerRegistration,
  timeoutMs = DEFAULT_UPDATE_SETTLE_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<boolean> {
  if (registration.active?.state !== 'activated') return false;
  return checkForWaitingServiceWorker(registration, timeoutMs, signal);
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
      waiting = await checkForWaitingReplacement(registration, DEFAULT_UPDATE_SETTLE_TIMEOUT_MS, controller.signal);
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
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new DOMException('Aggiornamento annullato.', 'AbortError'));
    };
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
  onPhase?: (phase: PWAUpdatePhase) => void;
  onInstallProgress?: (progress: PWAInstallProgress) => void;
};

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Aggiornamento annullato.', 'AbortError');
}

function activateWaitingWorker(
  worker: ServiceWorker,
  container: ServiceWorkerContainer,
  timeoutMs: number,
  options: ActivationOptions,
  isStillWaiting: () => boolean = () => false,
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
      clearTimeout(deadlineTimer);
      clearInterval(recheck);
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
    // A delayed event is not a failure. Re-read the target and resend at
    // most once, only to the same still-waiting, previously checked worker.
    const slowTimer = setTimeout(() => {
      onWorkerStateChange();
      if (settled || options.signal?.aborted) return;
      options.onActivationDelayed?.();
      if (worker.state === 'installed' && isStillWaiting()) {
        try { worker.postMessage({ type: 'SKIP_WAITING' }); }
        catch { /* The original request may still activate; keep observing. */ }
        onWorkerStateChange();
      }
    }, timeoutMs);
    const recheck = setInterval(onWorkerStateChange, WORKER_STATE_RECHECK_MS);
    const deadlineTimer = setTimeout(() => {
      onWorkerStateChange();
      if (!settled) finish(new UserMessageError(UPDATE_TIMEOUT_MESSAGE));
    }, PWA_UPDATE_DEADLINE_MS);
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
      if (worker.state !== 'activating') {
        if (!isStillWaiting()) throw new Error('Il nuovo service worker è stato sostituito. Riprova.');
        worker.postMessage({ type: 'SKIP_WAITING' });
      }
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
  if (!options.signal) return applyPWAUpdateAttempt(container, reload, timeoutMs, options);
  throwIfCancelled(options.signal);
  const externalSignal = options.signal;
  const attempt = new AbortController();
  let expired = false;
  const onAbort = () => attempt.abort();
  externalSignal.addEventListener('abort', onAbort, { once: true });
  if (externalSignal.aborted) onAbort();
  const expire = () => {
    expired = true;
    attempt.abort();
  };
  let deadline = setTimeout(expire, PWA_UPDATE_DEADLINE_MS);
  let latest: PWAInstallProgress | undefined;
  const onWorkerMessage = (event: MessageEvent) => {
    const progress = parseInstallProgress(event.data);
    if (!progress || attempt.signal.aborted) return;
    // Messages can arrive out of order: the percentage never goes backwards.
    if (latest?.total === progress.total && progress.completed <= latest.completed) return;
    latest = progress;
    // A slow connection that is still storing files is not a stuck browser:
    // the deadline bounds the time without any progress.
    clearTimeout(deadline);
    deadline = setTimeout(expire, PWA_UPDATE_DEADLINE_MS);
    options.onInstallProgress?.(progress);
  };
  container?.addEventListener?.('message', onWorkerMessage);
  try {
    await applyPWAUpdateAttempt(container, async assertInstalled => {
      throwIfCancelled(attempt.signal);
      // The browser deadline ends at the proven worker. The separate durable
      // storage barrier retains ownership and must finish before navigation.
      container?.removeEventListener?.('message', onWorkerMessage);
      clearTimeout(deadline);
      await reload(assertInstalled);
    }, timeoutMs, { ...options, signal: attempt.signal });
  } catch (error) {
    if (expired && !externalSignal.aborted) throw new UserMessageError(UPDATE_TIMEOUT_MESSAGE);
    throw error;
  } finally {
    container?.removeEventListener?.('message', onWorkerMessage);
    clearTimeout(deadline);
    externalSignal.removeEventListener('abort', onAbort);
  }
}

async function applyPWAUpdateAttempt(
  container: ServiceWorkerContainer | undefined,
  reload: (assertStillInstalled?: () => void) => void | Promise<void>,
  timeoutMs: number,
  options: ActivationOptions,
): Promise<void> {
  throwIfCancelled(options.signal);
  let activatedReplacement = false;
  let assertStillInstalled: (() => void) | undefined;
  if (container && typeof container.getRegistration === 'function') {
    // The UI supplies an abort signal: a slow browser check is cancellable,
    // but five seconds alone cannot prove the new worker is unavailable.
    let delayReported = false;
    const reportDelay = () => {
      if (!delayReported && !options.signal?.aborted) {
        delayReported = true;
        options.onActivationDelayed?.();
      }
    };
    const activationOptions = { ...options, onActivationDelayed: reportDelay };
    const slowTimer = options.signal ? setTimeout(reportDelay, timeoutMs) : undefined;
    options.onPhase?.('verifying');
    let registration: ServiceWorkerRegistration | undefined;
    let verifiedWorker: ServiceWorker | null = null;
    const activeWorker = () => registration?.active ?? container.controller;
    const verifyActiveRelease = async (): Promise<ServiceWorker | null> => {
      if (!options.expectedRelease) return null;
      const active = activeWorker();
      if (!active) return null;
      if (active.state === 'activating') {
        options.onPhase?.('activating');
        await activateWaitingWorker(active, container, timeoutMs, activationOptions);
      }
      options.onPhase?.('verifying');
      const verified = await workerMatchesRelease(active, options.expectedRelease, options.signal);
      throwIfCancelled(options.signal);
      return verified && active.state === 'activated' && activeWorker() === active ? active : null;
    };
    const waitingMatches = async (waiting: ServiceWorker): Promise<boolean> => {
      if (!options.expectedRelease) return true;
      options.onPhase?.('verifying');
      let verified = await workerMatchesRelease(waiting, options.expectedRelease, options.signal, 'installed');
      throwIfCancelled(options.signal);
      // A suspended waiting worker can miss the first MessageChannel probe.
      // Retry once only while the same worker is still the waiting target.
      if (!verified && options.signal && registration?.waiting === waiting && waiting.state === 'installed') {
        verified = await workerMatchesRelease(waiting, options.expectedRelease, options.signal, 'installed');
        throwIfCancelled(options.signal);
      }
      return verified && registration?.waiting === waiting && waiting.state === 'installed';
    };
    let verifiedWaiting: ServiceWorker | null = null;
    try {
      const registrationRequest = container.getRegistration();
      registration = options.signal
        ? await waitForCancellation(registrationRequest, options.signal)
        : await boundedUpdateStep(registrationRequest, timeoutMs);
      if (registration) {
        const currentRegistration = registration;
        // An identity probe yields to the browser. Startup installation or
        // another tab can publish a different waiting/active worker meanwhile.
        // Reobserve the changed slots before starting a native update; using
        // the new waiting worker as the baseline of update() can wait forever
        // for yet another replacement even though the target is installed.
        const findInstalledTarget = async (): Promise<boolean> => {
          for (;;) {
            throwIfCancelled(options.signal);
            const waiting = currentRegistration.waiting;
            const active = activeWorker();
            if (waiting && await waitingMatches(waiting)) {
              verifiedWaiting = waiting;
              return true;
            }
            verifiedWorker = await verifyActiveRelease();
            if (verifiedWorker) return true;
            if (currentRegistration.waiting === waiting && activeWorker() === active) return false;
          }
        };
        if (!await findInstalledTarget()) {
          const check = async () => {
            options.onPhase?.('downloading');
            if (currentRegistration.waiting) {
              if (!currentRegistration.installing) await waitForNativeProgress(
                currentRegistration, options.signal ? Number.POSITIVE_INFINITY : timeoutMs, options.signal,
              );
              const installing = currentRegistration.installing;
              if (installing) {
                options.onPhase?.('installing');
                await waitForWorkerStateChange(installing, options.signal ? Number.POSITIVE_INFINITY : timeoutMs, options.signal, currentRegistration);
              }
            } else {
              await checkForWaitingServiceWorker(
                currentRegistration, options.signal ? Number.POSITIVE_INFINITY : timeoutMs, options.signal,
                () => options.onPhase?.('installing'),
              );
            }
          };
          if (options.signal) await check();
          else await boundedUpdateStep(check(), timeoutMs);
          await findInstalledTarget();
        }
      }
    } finally {
      if (slowTimer !== undefined) clearTimeout(slowTimer);
    }
    throwIfCancelled(options.signal);
    if (verifiedWaiting && registration?.waiting === verifiedWaiting) {
      const target = verifiedWaiting;
      options.onPhase?.('activating');
      await activateWaitingWorker(target, container, timeoutMs, activationOptions, () => registration?.waiting === target);
      activatedReplacement = true;
    }
    if (options.expectedRelease && (registration || container.controller)) {
      const active = verifiedWorker ?? await verifyActiveRelease();
      assertStillInstalled = () => {
        throwIfCancelled(options.signal);
        if (!active || active.state !== 'activated' || activeWorker() !== active) {
          throw new PWAReleaseNotInstalledError();
        }
      };
      assertStillInstalled();
      activatedReplacement = true;
    }
  }
  // When the registration is missing or unsupported, the old shell may be
  // the only usable offline copy. A confirmed new worker can reload from cache.
  if (!activatedReplacement && typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new UserMessageError(UPDATE_NEEDS_NETWORK);
  }
  throwIfCancelled(options.signal);
  await reload(assertStillInstalled);
}
