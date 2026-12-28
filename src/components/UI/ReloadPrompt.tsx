import React, { useEffect, useRef, useState } from 'react';
import { useRegisterSW } from '../../lib/pwaRegistration';
import { isReloadSessionCurrent } from '../../lib/sync/reloadBarrier';
import { prepareForSettledReload } from '../../lib/sync/safeReload';
import { pauseBackgroundPreload } from '../../lib/backgroundPreload';
import { applyPWAUpdate, checkForWaitingReplacement, PWAReleaseNotInstalledError, type PWAUpdatePhase } from '../../lib/pwaUpdate';
import { usePublishedReleaseNotice } from '../../hooks/usePublishedReleaseNotice';
import type { PWAInstallProgress } from '../../lib/pwaInstallProgress';
import { observePublishedRelease, samePWARelease, type PWARelease } from '../../lib/pwaRelease';
import { userMessage, UPDATE_FAILED } from '../../lib/userMessage';

type UpdatePhase = 'saving' | 'checking' | PWAUpdatePhase | 'reloading';
const UPDATE_PHASE_LABEL: Record<UpdatePhase, string> = {
  saving: 'Salvataggio…', checking: 'Controllo della versione…',
  downloading: 'Ricerca e download…', installing: 'Installazione…',
  activating: 'Installazione…', verifying: 'Controllo finale…',
  reloading: 'Controllo finale dei dati…',
};

const ReloadPrompt: React.FC<{ reloadDocument?: () => void }> = ({ reloadDocument = () => window.location.reload() }) => {
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mountedRef = useRef(false);
  const updateInFlight = useRef(false);
  const activationAbortRef = useRef<AbortController | null>(null);
  const visibilityCheckRef = useRef(0);
  const [updating, setUpdating] = useState(false);
  const [updatePhase, setUpdatePhase] = useState<UpdatePhase>('saving');
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [download, setDownload] = useState<PWAInstallProgress | null>(null);
  const [reloadReady, setReloadReady] = useState(false);
  const [chunkFailed, setChunkFailed] = useState(false);
  const published = usePublishedReleaseNotice();

  const {
    needRefresh: [needRefresh, setNeedRefresh],
  } = useRegisterSW({
    // Workbox otherwise reloads on "controlling" independently of this UI,
    // bypassing the owner-scoped reload barrier (including on another tab).
    onNeedReload: () => undefined,
    onRegisteredSW(_swScriptUrl, r) {
      if (r && typeof r.update === 'function') {
        const requestUpdate = () => {
          const requestId = visibilityCheckRef.current;
          // An already-waiting worker may not fire another Workbox callback.
          // The explicit prompt must also discover it at startup and on retries.
          void checkForWaitingReplacement(r)
            .then(waiting => {
              // Dismissal or a newer visibility check invalidates this async result.
              if (waiting && mountedRef.current && requestId === visibilityCheckRef.current) {
                setNeedRefresh(true);
              }
            })
            .catch(err => console.log('SW update error:', err));
        };

        // Controlla subito: iOS/PWA può tenere aperta una build per molto tempo.
        requestUpdate();

        // Mantieni anche il controllo periodico come fallback.
        if (intervalRef.current) clearInterval(intervalRef.current);
        intervalRef.current = setInterval(requestUpdate, 60 * 60 * 1000);
      }
    },
    onRegisterError(error) {
      console.log('SW registration error:', error);
    },
  });

  useEffect(() => {
    // The import must still reject: with preventDefault() Vite resolves it empty
    // and the section crashes as a program error instead of a failed download.
    const handlePreloadError = () => setChunkFailed(true);
    window.addEventListener('vite:preloadError', handlePreloadError);
    return () => window.removeEventListener('vite:preloadError', handlePreloadError);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activationAbortRef.current?.abort();
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, []);

  // Al risveglio dell'app o cambio di visibilità, controlla la presenza di aggiornamenti
  useEffect(() => {
    const visibilityLifetime = new AbortController();
    const handleVisibilityChange = () => {
      const requestId = ++visibilityCheckRef.current;
      if (
        document.visibilityState === 'visible' &&
        typeof navigator !== 'undefined' &&
        'serviceWorker' in navigator &&
        navigator.serviceWorker &&
        typeof navigator.serviceWorker.getRegistration === 'function'
      ) {
        try {
          navigator.serviceWorker.getRegistration().then(reg => {
            if (visibilityLifetime.signal.aborted || requestId !== visibilityCheckRef.current || document.visibilityState !== 'visible') return;
            if (reg && typeof reg.update === 'function') {
              try {
                void checkForWaitingReplacement(reg)
                  .then(waiting => {
                    if (!visibilityLifetime.signal.aborted && requestId === visibilityCheckRef.current
                      && document.visibilityState === 'visible' && waiting) {
                      setNeedRefresh(true);
                    }
                  })
                  .catch(err => console.log('SW visibility update error:', err));
              } catch (err) {
                console.log('SW visibility update synchronous error:', err);
              }
            }
          }).catch(() => {});
        } catch (err) {
          console.log('SW getRegistration error:', err);
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      visibilityLifetime.abort();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [setNeedRefresh]);

  useEffect(() => {
    const handleWaitingUpdate = () => setNeedRefresh(true);
    window.addEventListener('logbook:pwa-update-waiting', handleWaitingUpdate);
    return () => window.removeEventListener('logbook:pwa-update-waiting', handleWaitingUpdate);
  }, [setNeedRefresh]);

  if (!needRefresh && !chunkFailed && !published.release && !updating && !updateError && !reloadReady) {
    return null;
  }

  const handleUpdate = async () => {
    if (updateInFlight.current) return;
    const activation = new AbortController();
    activationAbortRef.current = activation;
    updateInFlight.current = true;
    setUpdating(true);
    setUpdatePhase('saving');
    setUpdateError(null);
    setDownload(null);
    setReloadReady(false);
    // Kept after a requested reload: this old document must not load anything
    // else while the new version is already in charge.
    const preload = pauseBackgroundPreload();
    let navigationRequested = false;
    try {
      // A missing hashed module can leave the old app shell active just like
      // a waiting update. Both cases must use the same SW activation path.
      // Never activate or reload until the durable owner-scoped barrier passed.
      const prepared = await prepareForSettledReload(activation.signal);
      if (activation.signal.aborted) throw new DOMException('Aggiornamento annullato.', 'AbortError');
      setUpdatePhase('checking');
      // A native waiting signal can precede the network observation, and a
      // shown version can be superseded. Resolve the target again on click.
      const observed = await observePublishedRelease(activation.signal);
      if (activation.signal.aborted) throw new DOMException('Aggiornamento annullato.', 'AbortError');
      // The diary may have opened or reopened during the network check: that
      // is ordinary (startup, return to the app). Prove its data as well.
      if (!isReloadSessionCurrent(prepared)) await prepareForSettledReload(activation.signal);
      await preload.settled;
      if (activation.signal.aborted) throw new DOMException('Aggiornamento annullato.', 'AbortError');
      const expectedRelease = observed.kind !== 'unknown'
        ? observed.release : published.release ?? undefined;
      setUpdatePhase('verifying');
      const apply = (target: PWARelease | undefined) => applyPWAUpdate(
        typeof navigator === 'undefined' ? undefined : navigator.serviceWorker,
        async (assertStillInstalled) => {
          if (activation.signal.aborted) throw new DOMException('Aggiornamento annullato.', 'AbortError');
          // The user can keep editing, and the diary can reopen, while the
          // browser activates its worker. Only this complete barrier permits
          // the navigation; nothing is carried over from the earlier one.
          setUpdatePhase('reloading');
          const finalSession = await prepareForSettledReload(activation.signal);
          if (activation.signal.aborted) throw new DOMException('Aggiornamento annullato.', 'AbortError');
          if (!isReloadSessionCurrent(finalSession)) {
            throw new Error('Sessione cambiata. Ripeti l’aggiornamento.');
          }
          // The owner-scoped final barrier awaits storage; a concurrent tab
          // must not replace the attested worker during that interval.
          assertStillInstalled?.();
          reloadDocument();
          // A synchronous navigation failure must not report completion.
          // Keep the verified result if the old document remains briefly
          // visible; never delay navigation just to animate the indicator.
          navigationRequested = true;
          setReloadReady(true);
        },
        undefined,
        {
          signal: activation.signal,
          expectedRelease: target,
          onPhase: phase => { if (!activation.signal.aborted) setUpdatePhase(phase); },
          onInstallProgress: progress => { if (!activation.signal.aborted) setDownload(progress); },
        },
      );
      try {
        await apply(expectedRelease);
      } catch (error) {
        // Two releases in a row: the browser downloaded a newer one than the
        // release observed at the click. Repeat once, only for a proven change.
        if (!(error instanceof PWAReleaseNotInstalledError) || !expectedRelease) throw error;
        const latest = await observePublishedRelease(activation.signal);
        if (activation.signal.aborted) throw new DOMException('Aggiornamento annullato.', 'AbortError');
        if (latest.kind === 'unknown' || samePWARelease(latest.release, expectedRelease)) throw error;
        setDownload(null);
        await apply(latest.release);
      }
    } catch (err) {
      if (!activation.signal.aborted && !(err instanceof Error && err.name === 'AbortError')) {
        setUpdateError(userMessage(err, UPDATE_FAILED));
      }
    } finally {
      if (activationAbortRef.current === activation) activationAbortRef.current = null;
      updateInFlight.current = false;
      if (!navigationRequested) preload.resume();
      setUpdating(false);
    }
  };

  const handleClose = () => {
    visibilityCheckRef.current++;
    activationAbortRef.current?.abort();
    setNeedRefresh(false);
    setChunkFailed(false);
    setUpdateError(null);
    setReloadReady(false);
    published.dismiss();
  };

  // Only the download can be measured. Every other step shows a moving ring
  // without a number instead of an invented percentage.
  const percent = download && Math.floor(download.completed / download.total * 100);
  // Room for the longest phase label (two lines), so the banner keeps its
  // height while the phases change.
  const buttonMinHeight = updating ? '4rem' : '2.75rem';

  return (
    <div
      role="alert"
      aria-live="polite"
      aria-atomic="true"
      className="reload-prompt-toast"
      style={{ display: "flex", flexDirection: "column", gap: "0.75rem", alignItems: "center", textAlign: "center" }}
    >
      <div
        className="ui-reload-prompt-1" style={{ fontWeight: 700 }}
      >
        {updating ? 'Aggiornamento in corso' : reloadReady ? 'Ricaricamento dell’applicazione' : chunkFailed ? 'Aggiornamento richiesto per caricare questa schermata' : 'Nuova versione disponibile'}
      </div>
      {published.release && !updating && !updateError && !reloadReady && <p style={{ margin: 0, color: 'var(--text-muted)' }}>
        Versione {published.release.version} pubblicata. Premi «Aggiorna» per installarla.
      </p>}
      {updateError && <p role="alert" className="ui-reload-prompt-2" style={{ margin: 0 }}>{updateError}</p>}
      {(updating || reloadReady) && <div className={`reload-prompt-progress${percent === null ? ' reload-prompt-progress--busy' : ''}`}
        role="progressbar" aria-label="Avanzamento dell’aggiornamento" aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        aria-valuetext={download ? `${download.completed} di ${download.total} file scaricati` : reloadReady ? 'Ricaricamento' : UPDATE_PHASE_LABEL[updatePhase]}>
        <svg viewBox="0 0 64 64" aria-hidden="true">
          <circle className="reload-prompt-progress__track" cx="32" cy="32" r="28" fill="none" strokeWidth="4" />
          <circle className="reload-prompt-progress__value" cx="32" cy="32" r="28" fill="none" strokeWidth="4"
            pathLength="100" strokeDasharray={`${percent ?? 25} 100`} transform="rotate(-90 32 32)" />
        </svg>
        {percent !== null && <span aria-hidden="true">{percent}%</span>}
      </div>}

      <div className="reload-prompt-actions" style={{ display: "flex", gap: "0.625rem", width: "100%", justifyContent: "center" }}>
        <button
          type="button"
          aria-label={updateError && !updating ? "Riprova aggiornamento" : reloadReady ? "Ricarica applicazione" : "Aggiorna applicazione"}
          className="btn btn-primary btn-small ui-reload-prompt-3"
          onClick={handleUpdate}
          disabled={updating}
          style={{ flex: 1, padding: "0.625rem", margin: 0, minHeight: buttonMinHeight, cursor: "pointer" }}
        >
          {updating ? UPDATE_PHASE_LABEL[updatePhase] : updateError ? 'Riprova' : reloadReady ? 'Ricarica' : 'Aggiorna'}
        </button>
        <button
          type="button"
          aria-label={updating ? "Annulla aggiornamento" : "Chiudi notifica"}
          className="btn btn-secondary btn-small ui-reload-prompt-4"
          onClick={handleClose}
          disabled={updating && (updatePhase === 'saving' || updatePhase === 'reloading')}
          style={{ flex: 1, padding: "0.625rem", margin: 0, minHeight: buttonMinHeight, cursor: "pointer" }}
        >
          {updating ? 'Annulla' : 'Chiudi'}
        </button>
      </div>
    </div>
  );
};

export default ReloadPrompt;
