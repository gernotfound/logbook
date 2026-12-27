export type BackgroundPreloadTask = () => Promise<unknown>;

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
}

type NavigatorWithConnection = Navigator & {
  connection?: NetworkInformationLike;
};

export interface BackgroundPreloadOptions {
  initialDelayMs?: number;
  fallbackIdleDelayMs?: number;
  isConstrainedNetwork?: () => boolean;
}

// Shared by every scheduler of this page.
let activePauses = 0;
const runningTasks = new Set<Promise<unknown>>();
const resumeSchedulers = new Set<() => void>();
const PAUSE_SETTLE_TIMEOUT_MS = 3000;

/**
 * Stops starting new preloads and waits for the running one. The update needs
 * it: a file requested while the browser hands over to the new Service Worker
 * restarts the previous one, and the handover then waits up to a minute.
 */
export function pauseBackgroundPreload(): { settled: Promise<void>; resume: () => void } {
  activePauses++;
  let resumed = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const settled = Promise.race([
    Promise.allSettled(runningTasks).then(() => undefined),
    new Promise<void>(resolve => { timeout = setTimeout(resolve, PAUSE_SETTLE_TIMEOUT_MS); }),
  ]).finally(() => clearTimeout(timeout));
  return {
    settled,
    resume: () => {
      if (resumed) return;
      resumed = true;
      activePauses--;
      if (activePauses === 0) for (const resume of resumeSchedulers) resume();
    },
  };
}

const DEFAULT_INITIAL_DELAY_MS = 1500;
const DEFAULT_FALLBACK_IDLE_DELAY_MS = 700;

function isBackgroundPreloadConstrained(): boolean {
  if (typeof navigator === 'undefined') return false;
  const connection = (navigator as NavigatorWithConnection).connection;
  return connection?.saveData === true
    || connection?.effectiveType === 'slow-2g'
    || connection?.effectiveType === '2g';
}

/**
 * Preloads one module at a time only while the app is visible and idle.
 * The tasks should import code only: they must not mount views or start view hooks.
 */
export function scheduleSequentialIdlePreload(
  tasks: readonly BackgroundPreloadTask[],
  options: BackgroundPreloadOptions = {},
): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined' || tasks.length === 0) {
    return () => undefined;
  }

  const isConstrainedNetwork = options.isConstrainedNetwork ?? isBackgroundPreloadConstrained;
  if (isConstrainedNetwork()) return () => undefined;

  const queue = [...tasks];
  const initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
  const fallbackIdleDelayMs = options.fallbackIdleDelayMs ?? DEFAULT_FALLBACK_IDLE_DELAY_MS;

  let cancelled = false;
  let running = false;
  let initialDelayPending = true;
  let timeoutHandle: number | null = null;
  let idleHandle: number | null = null;

  const clearScheduled = () => {
    if (timeoutHandle !== null) {
      window.clearTimeout(timeoutHandle);
      timeoutHandle = null;
    }
    if (idleHandle !== null && typeof window.cancelIdleCallback === 'function') {
      window.cancelIdleCallback(idleHandle);
      idleHandle = null;
    }
  };

  const canRun = () => (
    !cancelled
    && activePauses === 0
    && document.visibilityState === 'visible'
    && !isConstrainedNetwork()
  );

  const scheduleNext = () => {
    if (initialDelayPending || !canRun() || running || queue.length === 0 || timeoutHandle !== null || idleHandle !== null) return;

    if (typeof window.requestIdleCallback === 'function') {
      idleHandle = window.requestIdleCallback(() => {
        idleHandle = null;
        void runNext();
      });
      return;
    }

    timeoutHandle = window.setTimeout(() => {
      timeoutHandle = null;
      void runNext();
    }, fallbackIdleDelayMs);
  };

  const runNext = async () => {
    if (!canRun()) return;
    const task = queue.shift();
    if (!task) return;

    running = true;
    let operation: Promise<unknown> | undefined;
    try {
      operation = task();
      runningTasks.add(operation);
      await operation;
    } catch {
      // Best-effort warm-up only. Normal lazy navigation remains the recovery path.
    } finally {
      if (operation) runningTasks.delete(operation);
      running = false;
    }

    if (canRun()) scheduleNext();
  };

  const scheduleInitialDelay = () => {
    if (!initialDelayPending || !canRun() || timeoutHandle !== null) return;
    timeoutHandle = window.setTimeout(() => {
      timeoutHandle = null;
      initialDelayPending = false;
      scheduleNext();
    }, initialDelayMs);
  };

  const handleVisibilityChange = () => {
    if (cancelled) return;
    if (document.visibilityState !== 'visible') {
      clearScheduled();
      return;
    }
    if (initialDelayPending) {
      scheduleInitialDelay();
    } else {
      scheduleNext();
    }
  };

  document.addEventListener('visibilitychange', handleVisibilityChange);
  resumeSchedulers.add(handleVisibilityChange);

  scheduleInitialDelay();

  return () => {
    cancelled = true;
    clearScheduled();
    resumeSchedulers.delete(handleVisibilityChange);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  };
}
