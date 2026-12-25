import { useEffect, useRef } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';

type State = ReturnType<typeof useKindeCandidateFitnessLifecycle>['state'];

const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000];

/** A shared status for all editors in the same verified archive. While a save
 * is only on this device it says so, retries by itself and offers the button. */
export function KindeCandidateJournalStatus({ state, onRetry }: { state: State; onRetry: () => void }) {
    const retry = useRef(onRetry);
    useEffect(() => { retry.current = onRetry; });
    const attempt = state.phase === 'recheck-required' ? state.attempt : null;
    useEffect(() => {
        if (attempt === null) return;
        const timer = window.setTimeout(() => retry.current(),
            RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]);
        return () => window.clearTimeout(timer);
    }, [attempt]);

    if (state.phase === 'ready' && state.saving) {
        return <div className="sync-indicator" role="status">
            <div className="sync-indicator-spinner" aria-hidden="true" /><span>Salvataggio in corso…</span>
        </div>;
    }
    if (state.phase === 'opening' && state.saving) {
        return <div className="kinde-diary-loading" role="status">Salvataggio in corso…</div>;
    }
    if (state.phase === 'refresh-required') {
        return <p role="status">Salvato. Riapri il diario per continuare.</p>;
    }
    if (state.phase === 'offline-pending') {
        return <p role="status">Non ancora salvato: connessione assente. La modifica è conservata su questo dispositivo e verrà inviata quando torna la rete.</p>;
    }
    if (state.phase !== 'recheck-required') return null;
    return <>
        <p role="status">Salvataggio non riuscito. La modifica è conservata su questo dispositivo: riproviamo da soli, oppure puoi riprovare ora.</p>
        <button type="button" className="btn btn-primary" onClick={onRetry}>Riprova</button>
    </>;
}
