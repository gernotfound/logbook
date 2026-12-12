import { useEffect, useRef, useState, type ReactNode } from 'react';
import { readBrowserValueStrict } from '../../lib/sync/browserStorage';
import { readKindeGuestTransferIntentForModeRecovery } from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { reopenOriginalKindeGuestViewCandidate } from '../../lib/auth/kindeCandidateGuestModeRecovery';

type Presence = 'absent' | 'pending' | 'unreadable';
type Phase = 'idle' | 'working' | 'reload-required' | 'error';

function readPresence(): Presence {
    try {
        if (readBrowserValueStrict('logbook_is_guest') !== 'false') return 'absent';
        return readKindeGuestTransferIntentForModeRecovery() ? 'pending' : 'absent';
    } catch { return 'unreadable'; }
}

/**
 * Candidate account-side escape hatch for a failed/interrupted OAuth or
 * offline session. The reservation is only a display hint: the action itself
 * must authenticate the original guest AES-wrapped key, handoff and intent
 * under the origin-wide lifecycle lock. Never re-create a guest generation.
 *
 * Not mounted in the public identity-only runtime or during an active
 * candidate account fitness/import flow.
 */
export function KindeCandidateGuestModeRecoveryPanel({
    children, reloadDocument = () => window.location.reload(),
}: {
    children: ReactNode;
    reloadDocument?: () => void;
}) {
    const [presence, setPresence] = useState<Presence>(readPresence);
    const [phase, setPhase] = useState<Phase>('idle');
    const [reloadError, setReloadError] = useState(false);
    const lifetime = useRef(0);
    const mounted = useRef(false);
    const running = useRef(false);
    const recovered = useRef(false);

    useEffect(() => {
        mounted.current = true;
        const invalidateLease = () => { lifetime.current += 1; };
        const invalidate = () => {
            invalidateLease();
            // Invalidate the current async key/intent observation, but keep
            // account controls hidden until its promise has actually settled.
            if (!running.current && !recovered.current) {
                setPresence(readPresence());
                setPhase('idle');
            }
        };
        window.addEventListener('storage', invalidate);
        window.addEventListener('pageshow', invalidate);
        window.addEventListener('focus', invalidate);
        document.addEventListener('visibilitychange', invalidate);
        window.addEventListener('pagehide', invalidateLease);
        return () => {
            mounted.current = false;
            invalidateLease();
            window.removeEventListener('storage', invalidate);
            window.removeEventListener('pageshow', invalidate);
            window.removeEventListener('focus', invalidate);
            document.removeEventListener('visibilitychange', invalidate);
            window.removeEventListener('pagehide', invalidateLease);
        };
    }, []);

    const recover = () => {
        if (!mounted.current || running.current || presence !== 'pending'
            || phase === 'reload-required') return;
        running.current = true;
        setPhase('working');
        setReloadError(false);
        const lease = lifetime.current;
        const current = () => mounted.current && lifetime.current === lease;
        void reopenOriginalKindeGuestViewCandidate({ stillCurrent: current })
            .then(result => {
                if (result.kind !== 'original-guest-mode-restored-reload-required') {
                    throw new Error('Ripresa ospite non verificata.');
                }
                // The original guest is frozen and store state was cleared.
                // Reload is required to rehydrate via the normal guest bootstrap.
                recovered.current = true;
                if (mounted.current) setPhase('reload-required');
                try { reloadDocument(); }
                catch { if (mounted.current) setReloadError(true); }
            }).catch(error => {
                if (!mounted.current) return;
                // A failed rollback is not evidence that account mode is still
                // active. Do not mount login/fitness controls on uncertain mode.
                if (error instanceof AggregateError || readPresence() !== 'pending') {
                    setPresence('unreadable');
                }
                setPhase('error');
            }).finally(() => {
                running.current = false;
            });
    };

    if (presence === 'absent') return <>{children}</>;
    if (presence === 'unreadable') {
        return <section role="alert" aria-label="Recupero ospite non verificabile">
            La prenotazione ospite non è leggibile. Nessun recupero automatico
            o creazione di una nuova sessione può essere considerato sicuro.
            I dati originali restano conservati.
        </section>;
    }

    return <>
        <section aria-label="Recupero della copia ospite" aria-busy={phase === 'working'}>
            <h3>Trasferimento ospite in sospeso</h3>
            {phase === 'reload-required' ? (
                <>
                    <p role="status">La copia ospite originale è stata autenticata e la
                        modalità locale ripristinata. I dati restano bloccati per le
                        modifiche: ricarica questa scheda per visualizzarli in sicurezza.
                        Il trasferimento nell’account non è stato confermato.</p>
                    {reloadError && <p role="alert">Il ricaricamento automatico è fallito.
                        I dati locali sono conservati: ricarica manualmente.</p>}
                    <button className="btn btn-primary" type="button" onClick={reloadDocument}>
                        Ricarica nella modalità locale
                    </button>
                </>
            ) : (
                <>
                    <p>La copia originale è ancora sul dispositivo. Se l’account non è
                        raggiungibile, puoi tornare a consultare i dati ospite senza
                        cancellare il trasferimento. Finché resta in sospeso non
                        potrai modificarli.</p>
                    {phase === 'error' && <p role="alert">Non è stato possibile
                        verificare la copia originale. Nessun dato è stato eliminato
                        né considerato trasferito. Puoi ritentare.</p>}
                    {phase === 'working' && <p role="status" aria-live="polite">
                        Verifica della prenotazione e della copia ospite cifrata…</p>}
                    <button className="btn btn-primary" type="button"
                        disabled={phase === 'working'} onClick={recover}>
                        Torna alla copia locale conservata (sola lettura)
                    </button>
                </>
            )}
        </section>
        {(phase === 'idle' || phase === 'error') && children}
    </>;
}
