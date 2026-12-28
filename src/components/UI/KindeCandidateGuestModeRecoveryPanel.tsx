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
 * Account-side escape hatch for a failed/interrupted OAuth or
 * offline session. The reservation is only a display hint: the action itself
 * must authenticate the original guest AES-wrapped key, handoff and intent
 * under the origin-wide lifecycle lock. Never re-create a guest generation.
 *
 * Not mounted in identity-only mode or during an active account
 * fitness/import flow.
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
        return <section role="alert" aria-label="Registrazione non leggibile">
            Non è possibile leggere lo stato della registrazione iniziata su questo dispositivo.
            I dati non sono stati cancellati. Chiudi e riapri TheLogBook.
        </section>;
    }

    return <>
        <section aria-label="Creazione dell’account non finita" aria-busy={phase === 'working'}>
            <h3>Creazione dell’account non finita</h3>
            {phase === 'reload-required' ? (
                <>
                    <p role="status">Puoi rileggere il diario, ma non modificarlo. Ricarica la
                        pagina per aprirlo. Il trasferimento all’account non è confermato.</p>
                    {reloadError && <p role="alert">La pagina non si è ricaricata. I dati non
                        sono stati cancellati: ricaricala tu.</p>}
                    <button className="btn btn-primary" type="button" onClick={reloadDocument}>
                        Ricarica e apri il diario
                    </button>
                </>
            ) : (
                <>
                    <p>Il diario è ancora su questo dispositivo. Per completare il trasferimento
                        accedi al tuo account. Se non ci riesci, puoi riaprire il diario per leggerlo, ma non per modificarlo,
                        finché la registrazione non è conclusa o annullata.</p>
                    {phase === 'error' && <p role="alert">Non è stato possibile riaprire il
                        diario. Non è stato cancellato né trasferito: riprova.</p>}
                    {phase === 'working' && <p role="status" aria-live="polite">
                        Verifica dei dati in corso…</p>}
                    <button className="btn btn-primary" type="button"
                        disabled={phase === 'working'} onClick={recover}>
                        Riapri il diario senza account (sola lettura)
                    </button>
                </>
            )}
        </section>
        {(phase === 'idle' || phase === 'error') && children}
    </>;
}
