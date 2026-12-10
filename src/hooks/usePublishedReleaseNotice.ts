import { useEffect, useRef, useState } from 'react';
import {
  checkPublishedRelease, parsePWARelease, samePWARelease, PUBLISHED_RELEASE_OBSERVED_EVENT,
  RELEASE_CHECK_INTERVAL_MS, type PWARelease,
} from '../lib/pwaRelease';

export function usePublishedReleaseNotice() {
  const [release, setRelease] = useState<PWARelease | null>(null);
  const epoch = useRef(0);

  useEffect(() => {
    let alive = true;
    let pendingEpoch: number | null = null;
    let retryEpoch: number | null = null;
    let lastAttempt = Number.NEGATIVE_INFINITY;
    const run = (force = false) => {
      if (!alive || document.visibilityState === 'hidden') return;
      if (pendingEpoch !== null) {
        // A foreground/reconnect event can invalidate an offline or hidden
        // request; perform one trailing check instead of losing the wake-up.
        if (pendingEpoch !== epoch.current) retryEpoch = epoch.current;
        return;
      }
      if (!force && Date.now() - lastAttempt < 1_000) return;
      lastAttempt = Date.now();
      const requestEpoch = epoch.current;
      pendingEpoch = requestEpoch;
      void checkPublishedRelease().then(result => {
        if (!alive || requestEpoch !== epoch.current || document.visibilityState === 'hidden') return;
        if (result.kind === 'available') setRelease(result.release);
        else if (result.kind === 'current') setRelease(null);
        // Unknown does not erase a previously observed release.
      }).finally(() => {
        pendingEpoch = null;
        const retry = retryEpoch;
        retryEpoch = null;
        if (retry === epoch.current) run(true);
      });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') epoch.current++;
      else run(true);
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) { epoch.current++; run(true); }
    };
    // iOS can restore window focus without a visibility transition. The
    // existing throttle coalesces focus with the normal foreground checks.
    const onFocus = () => run();
    const onOnline = () => { epoch.current++; run(true); };
    const onControllerChange = () => { epoch.current++; run(true); };
    const onManualRelease = (event: Event) => {
      const observed = parsePWARelease((event as CustomEvent<unknown>).detail);
      if (!observed) return;
      epoch.current++;
      setRelease(samePWARelease(observed, { version: __APP_VERSION__, sha: __BUILD_SHA__ }) ? null : observed);
    };
    const worker = navigator.serviceWorker;
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', onOnline);
    window.addEventListener('focus', onFocus);
    worker?.addEventListener?.('controllerchange', onControllerChange);
    window.addEventListener(PUBLISHED_RELEASE_OBSERVED_EVENT, onManualRelease);
    const interval = setInterval(run, RELEASE_CHECK_INTERVAL_MS);
    run();
    return () => {
      alive = false;
      epoch.current++;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('focus', onFocus);
      worker?.removeEventListener?.('controllerchange', onControllerChange);
      window.removeEventListener(PUBLISHED_RELEASE_OBSERVED_EVENT, onManualRelease);
    };
  }, []);

  return {
    release,
    dismiss() {
      epoch.current++;
      setRelease(null);
    },
  };
}
