import { useEffect, useRef, useState } from 'react';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { useDialogStore } from '../../store/useDialogStore';
import { beginKindeGuestTransferOAuth } from '../../lib/auth/kindeCandidateGuestTransferStart';
import { inspectKindeGuestTransferOAuthReturn } from '../../lib/auth/kindeCandidateGuestTransferPreflight';
import { inspectKindeGuestTransferSource } from '../../lib/auth/kindeCandidateGuestTransferSource';
import {
    inspectKindeGuestTransferReservation,
    type KindeGuestTransferReservationState,
} from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { cancelKindeGuestTransferSafely } from '../../lib/auth/kindeCandidateGuestTransferCancellation';

type Reservation = KindeGuestTransferReservationState | { kind: 'unreadable' };

function readReservation(): Reservation {
    try { return inspectKindeGuestTransferReservation(); }
    catch { return { kind: 'unreadable' }; }
}

export function KindeCandidateGuestTransitionGate({
    onClose, issuerOrigin,
}: {
    onClose: () => void;
    // Trusted candidate configuration, never a URL, query parameter or OAuth response.
    issuerOrigin: string;
}) {
    const [reservation, setReservation] = useState<Reservation>(readReservation);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(false);
    const [observed, setObserved] = useState(false);
    const mounted = useRef(false);
    const lifetime = useRef(0);
    const running = useRef(false);
    const dialogRef = useRef<HTMLElement>(null);
    const closeRef = useRef<HTMLButtonElement>(null);
    const globalDialogOpen = useDialogStore(state => state.isOpen);

    useModalFocusTrap({
        containerRef: dialogRef, initialFocusRef: closeRef,
        active: !globalDialogOpen, onEscape: () => {
            if (running.current) return;
            mounted.current = false;
            lifetime.current += 1;
            onClose();
        },
    });

    useEffect(() => {
        lifetime.current += 1;
        mounted.current = true;
        // Page restore or a concurrent tab must never retain a visible
        // attestation as a usable owner grant. No remote probe runs here.
        const invalidate = () => {
            if (!mounted.current) return;
            // A reactivated tab or a cross-tab change invalidates pending
            // navigation as well as an earlier non-authoritative display.
            lifetime.current += 1;
            setObserved(false);
            setReservation(readReservation());
        };
        window.addEventListener('storage', invalidate);
        window.addEventListener('pageshow', invalidate);
        return () => {
            mounted.current = false;
            lifetime.current += 1;
            window.removeEventListener('storage', invalidate);
            window.removeEventListener('pageshow', invalidate);
        };
    }, []);

    const run = (action: (stillCurrent: () => boolean) => Promise<void>) => {
        if (running.current || !mounted.current) return;
        running.current = true;
        setBusy(true);
        setError(false);
        const lease = lifetime.current;
        const stillCurrent = () => mounted.current && lifetime.current === lease;
        void action(stillCurrent).catch(() => {
            if (stillCurrent()) setError(true);
        }).finally(() => {
            running.current = false;
            if (mounted.current) {
                setReservation(readReservation());
                setBusy(false);
            }
        });
    };

    const begin = () => {
        run(async current => {
            if (inspectKindeGuestTransferReservation().kind !== 'absent') {
                throw new Error('Un tentativo è già presente.');
            }
            const source = await inspectKindeGuestTransferSource(current);
            if (!current()) return;
            await beginKindeGuestTransferOAuth({
                source, mode: 'register', issuerOrigin, stillCurrent: current,
            });
            // Navigating away invalidates this view; the persisted marker
            // remains and must be explicitly checked on a later return.
        });
    };

    const verify = () => {
        run(async current => {
            const state = inspectKindeGuestTransferReservation();
            if (state.kind !== 'own-tab' || state.expired) {
                throw new Error('Tentativo non verificabile in questa scheda.');
            }
            await inspectKindeGuestTransferOAuthReturn({ stillCurrent: current });
            if (current()) setObserved(true);
        });
    };

    const cancel = () => {
        run(async current => {
            const state = inspectKindeGuestTransferReservation();
            if (state.kind === 'absent') return;
            await cancelKindeGuestTransferSafely({
                intentId: state.intent.id, stillCurrent: current,
            });
            if (current()) setObserved(false);
        });
    };

    const close = () => {
        if (running.current) return;
        mounted.current = false;
        lifetime.current += 1;
        onClose();
    };

    const ready = reservation.kind === 'absent';
    const own = reservation.kind === 'own-tab';
    const foreign = reservation.kind === 'other-tab';
    const expired = (own || foreign) && reservation.expired;

    return (
        <section ref={dialogRef} role="dialog" aria-modal="true" aria-busy={busy} tabIndex={-1}
            aria-labelledby="guest-kinde-candidate-title" className="auth-panel">
            <h2 id="guest-kinde-candidate-title">Accesso Kinde per archivio locale</h2>
            <p>Questa fase prepara e verifica l’accesso. I dati della modalità locale
                non vengono trasferiti, sovrascritti né cancellati.</p>
            {ready && (
                <div>
                    <p>Da questa modalità puoi avviare soltanto una nuova registrazione.
                        Se Kinde riconosce un account già usato, i progressi ospite
                        non devono essere importati automaticamente.</p>
                    <button className="btn btn-primary" type="button" disabled={busy}
                        onClick={begin}>Crea un account</button>
                </div>
            )}
            {own && !expired && (
                <button className="btn btn-primary" type="button" disabled={busy}
                    onClick={verify}>Verifica il ritorno da Kinde</button>
            )}
            {foreign && (
                <p role="status">Esiste già un tentativo associato a un’altra scheda.
                    Non può essere adottato automaticamente. Annullandolo potresti interrompere
                    il tentativo ancora aperto nell’altra scheda.</p>
            )}
            {expired && (
                <p role="status">La prenotazione non è più valida per verificare l’accesso.
                    Annullala esplicitamente prima di un nuovo tentativo.</p>
            )}
            {(own || foreign) && (
                <>
                    <p role="status">Passaggio in sospeso. I salvataggi di questa versione
                        dell’app sono bloccati per proteggere il guest, ma una vecchia
                        scheda può ancora generare copie da riconciliare. L’annullamento
                        ritira le copie temporanee senza cancellare i progressi ospite.</p>
                    <button className="btn" type="button" disabled={busy}
                        onClick={cancel}>{foreign
                            ? 'Annulla in sicurezza il tentativo di un’altra scheda'
                            : 'Annulla in sicurezza il tentativo corrente'}</button>
                </>
            )}
            {reservation.kind === 'unreadable' && (
                <p role="alert">Non è possibile leggere in sicurezza la prenotazione.
                    I progressi locali rimangono conservati: nessun accesso o annullamento è stato avviato.</p>
            )}
            {observed && (
                <p role="status">Sessione Kinde e ritorno OAuth verificati in questa scheda.
                    Il trasferimento dei progressi non è ancora abilitato.</p>
            )}
            {error && (
                <p role="alert">Operazione non confermata. I dati locali restano intatti:
                    verifica la connessione o lo stato della prenotazione prima di riprovare.</p>
            )}
            {busy && <p role="status" aria-live="polite">Verifica e conservazione dei dati in corso…</p>}
            <button ref={closeRef} type="button" className="btn" onClick={close} disabled={busy}>
                Torna alla modalità locale
            </button>
        </section>
    );
}
