import type { GuestOriginalRecoveryAction } from '../../lib/auth/kindeCandidateGuestOriginalRecovery';
import { useCallback, useEffect, useRef, useState } from 'react';
import { KindeCandidateGuestReconciliationPanel } from './KindeCandidateGuestReconciliationPanel';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { useDialogStore } from '../../store/useDialogStore';
import { beginKindeGuestTransferOAuth } from '../../lib/auth/kindeCandidateGuestTransferStart';
import { inspectKindeGuestTransferOAuthReturn } from '../../lib/auth/kindeCandidateGuestTransferPreflight';
import { readKindeCandidateAccess, KindeCandidateBoundaryError } from '../../lib/auth/kindeCandidateClient';
import { readKindeCandidateIdentity } from '../../lib/auth/kindeCandidateIdentity';
import { acceptKindeCandidateInitialConsent } from '../../lib/auth/kindeCandidateConsent';
import { inspectStagedKindeGuestHandoff } from '../../lib/auth/kindeCandidateGuestTransferHandoff';
import { prepareKindeGuestAccountEscrowCandidate } from '../../lib/auth/kindeCandidateGuestTransferEscrowPreparation';
import { inspectKindeGuestOwnerSwitchPreflight } from '../../lib/auth/kindeCandidateGuestOwnerSwitchPreflight';
import { selectKindeGuestAccountModeCandidate } from '../../lib/auth/kindeCandidateGuestOwnerModeHandoff';
import { inspectKindeGuestReconciliationCandidate,
    type GuestKindeReconciliationObservation } from '../../lib/auth/kindeCandidateGuestReconciliationInspection';
import { KindeInviteGate } from './KindeInviteGate';
import { consumeInviteRefusal, hasEnteredInvite, readInviteRefusal } from '../../lib/auth/inviteAccess';
import { KindeInitialConsentForm, type KindeInitialConsentDecision } from './KindeInitialConsentForm';
import { inspectKindeGuestTransferSource } from '../../lib/auth/kindeCandidateGuestTransferSource';
import {
    inspectKindeGuestTransferReservation,
    type KindeGuestTransferReservationState,
} from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { cancelKindeGuestTransferSafely } from '../../lib/auth/kindeCandidateGuestTransferCancellation';
import {
    recoverKindeGuestTransferTabExplicitly,
    retryOriginalKindeGuestRegistrationOAuth,
} from '../../lib/auth/kindeCandidateGuestTransferRecovery';

type Reservation = KindeGuestTransferReservationState | { kind: 'unreadable' };

const ACCOUNT_CREATION_FAILED = 'Non è stato possibile creare l’account. Puoi riprovare';

function guestTransferRecoveryHint(error: unknown): string | null {
    if (!(error instanceof Error)) return null;
    if (error.message.includes('Archivio ospite con dati o recuperi ancora da gestire')) {
        return 'L’archivio contiene un allenamento, una bozza o una situazione di recupero ancora aperta. Completa o verifica queste operazioni nella modalità locale prima di registrarti; nessun dato è stato scartato.';
    }
    if (error.message.includes('Consenso salute ospite revocato')) {
        return 'Il consenso salute della modalità locale è stato revocato. La registrazione non può trasferire quei dati: verifica il consenso prima di riprovare.';
    }
    if (error.message.includes('tentativo Kinde') || error.message.includes('Prenotazione Kinde')) {
        return 'Esiste già una registrazione iniziata: recupera o annulla esplicitamente quel tentativo, senza eliminarne l’archivio.';
    }
    return null;
}
type TransferStep =
    | { kind: 'needs-account-consent'; uid: string; fenceEpoch: number }
    | { kind: 'ready-to-transfer' }
    | { kind: 'mode-selected-reload-required' }
    | null;
type TransferPhase = 'idle' | 'checking-access' | 'preparing-copy' | 'verifying-copies' | 'switching-account';

function readReservation(): Reservation {
    try { return inspectKindeGuestTransferReservation(); }
    catch { return { kind: 'unreadable' }; }
}

function phaseLabel(phase: TransferPhase): string | null {
    if (phase === 'checking-access') return 'Verifica dell’accesso all’account…';
    if (phase === 'preparing-copy') return 'Preparazione della copia protetta…';
    if (phase === 'verifying-copies') return 'Verifica delle copie salvate…';
    if (phase === 'switching-account') return 'Passaggio all’account…';
    return null;
}

export function KindeCandidateGuestTransitionGate({
    onClose, issuerOrigin, reloadDocument = () => window.location.reload(),
}: {
    onClose: () => void;
    // Injectable navigation only for isolated tests; production uses a full reload.
    reloadDocument?: () => void;
    // Trusted candidate configuration, never a URL, query parameter or OAuth response.
    issuerOrigin: string;
}) {
    const [reservation, setReservation] = useState<Reservation>(readReservation);
    const [inviteRefusal, setInviteRefusal] = useState(readInviteRefusal);
    const [invited, setInvited] = useState(() => inviteRefusal === null && hasEnteredInvite());
    useEffect(() => { if (inviteRefusal !== null) consumeInviteRefusal(); }, [inviteRefusal]);
    const [busy, setBusy] = useState(false);
    const [confirmedAdultForRegistration, setConfirmedAdultForRegistration] = useState(false);
    const [error, setError] = useState(false);
    const [creationFailed, setCreationFailed] = useState(false);
    const [recoveryHint, setRecoveryHint] = useState<string | null>(null);
    const [transferStep, setTransferStep] = useState<TransferStep>(null);
    const [phase, setPhase] = useState<TransferPhase>('idle');
    const [businessComparison, setBusinessComparison] = useState<GuestKindeReconciliationObservation | null>(null);
    const mounted = useRef(false);
    const lifetime = useRef(0);
    const running = useRef(false);
    const autoVerified = useRef(false);
    // After the durable pivot the old guest UI must never be shown again.
    const modeSelected = useRef(false);
    const dialogRef = useRef<HTMLElement>(null);
    const closeRef = useRef<HTMLButtonElement>(null);
    const globalDialogOpen = useDialogStore(state => state.isOpen);

    useModalFocusTrap({
        containerRef: dialogRef, initialFocusRef: closeRef,
        active: !globalDialogOpen, onEscape: () => {
            if (running.current || modeSelected.current) return;
            mounted.current = false;
            lifetime.current += 1;
            onClose();
        },
    });

    useEffect(() => {
        lifetime.current += 1;
        mounted.current = true;
        // Focus may restore a stale tab without pageshow. pagehide also
        // revokes pending async attestations before a BFCache restoration.
        const invalidateLease = () => { lifetime.current += 1; };
        const invalidate = () => {
            if (!mounted.current) return;
            // A reactivated tab or a cross-tab change invalidates pending
            // navigation as well as an earlier non-authoritative display.
            invalidateLease();
            autoVerified.current = false;
            setBusinessComparison(null);
            if (modeSelected.current) {
                setTransferStep({ kind: 'mode-selected-reload-required' });
            } else {
                setTransferStep(null);
                setReservation(readReservation());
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

    const run = useCallback((action: (stillCurrent: () => boolean) => Promise<void>, options?: {
        creationFailure?: boolean;
        // The server refuses a registration start without a valid code.
        startsRegistration?: boolean;
    }) => {
        if (running.current || modeSelected.current || !mounted.current) return Promise.resolve();
        running.current = true;
        setBusy(true);
        setError(false);
        setCreationFailed(false);
        setRecoveryHint(null);
        setBusinessComparison(null);
        const lease = lifetime.current;
        const stillCurrent = () => mounted.current && lifetime.current === lease;
        return action(stillCurrent).catch(cause => {
            if (stillCurrent() && options?.startsRegistration
                && cause instanceof KindeCandidateBoundaryError && cause.status === 403) {
                setInviteRefusal('richiesto');
                setInvited(false);
            } else if (stillCurrent()) {
                const hint = guestTransferRecoveryHint(cause);
                setRecoveryHint(hint);
                if (options?.creationFailure && !hint) setCreationFailed(true);
                else setError(true);
            }
        }).finally(() => {
            running.current = false;
            if (mounted.current) {
                setReservation(readReservation());
                setBusy(false);
                setPhase('idle');
            }
        });
    }, []);

    const verifyAccess = useCallback(async (current: () => boolean) => {
        setPhase('checking-access');
        const state = inspectKindeGuestTransferReservation();
        if (state.kind !== 'own-tab' || state.expired) {
            throw new Error('Tentativo non verificabile in questa scheda.');
        }
        // A crash between guest-marker and account-escrow staging must
        // resume from the marker, not try to rebuild the original source.
        const staged = await inspectStagedKindeGuestHandoff(current);
        if (!current()) return;
        if (staged.kind === 'staged') {
            if (staged.source !== 'intact' || staged.record.intentId !== state.intent.id
                || staged.record.guestGeneration !== state.intent.source.guestGeneration
                || staged.record.sourceRevision !== state.intent.source.sourceRevision
                || staged.record.vaultEpoch !== state.intent.source.vaultEpoch
                || staged.record.guestConsentMarker !== state.intent.source.guestConsentMarker
                || state.intent.mode !== 'register') throw new KindeCandidateBoundaryError();
            // The durable marker is not a new OAuth or consent proof.
            // Escrow staging will independently recheck the Worker witness.
            setTransferStep({ kind: 'ready-to-transfer' });
            return;
        }
        const observation = await inspectKindeGuestTransferOAuthReturn({ stillCurrent: current });
        if (!current() || observation.reservationId !== state.intent.id
            || state.intent.mode !== 'register') throw new KindeCandidateBoundaryError();
        const access = await readKindeCandidateAccess({ stillCurrent: current });
        if (!current() || access.kind === 'signed-out'
            || access.principal.uid !== observation.principal.uid
            || access.principal.fenceEpoch !== observation.principal.fenceEpoch
            || access.principal.healthConsentRevision !== observation.principal.healthConsentRevision) {
            throw new KindeCandidateBoundaryError();
        }
        if (access.kind === 'consent-required' && access.principal.healthConsentRevision === 0) {
            setTransferStep({ kind: 'needs-account-consent',
                uid: access.principal.uid, fenceEpoch: access.principal.fenceEpoch });
        } else if (access.kind === 'consent-confirmed'
            && access.principal.healthConsentRevision === 1) {
            setTransferStep({ kind: 'ready-to-transfer' });
        } else throw new KindeCandidateBoundaryError();
    }, []);

    const begin = () => {
        if (!confirmedAdultForRegistration) return;
        void run(async current => {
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
        }, { creationFailure: true, startsRegistration: true });
    };

    const verify = useCallback(() => {
        void run(async current => { await verifyAccess(current); }, { creationFailure: true });
    }, [run, verifyAccess]);

    useEffect(() => {
        if (!mounted.current || running.current || modeSelected.current || autoVerified.current) return;
        if (reservation.kind !== 'own-tab' || reservation.expired || transferStep) return;
        autoVerified.current = true;
        verify();
        // Auto-verify only the current own-tab reservation; later retries stay explicit.
    }, [reservation, transferStep, verify]);

    const accept = (decision: KindeInitialConsentDecision): Promise<void> => {
        if (transferStep?.kind !== 'needs-account-consent') return Promise.resolve();
        const expectedOwner = { uid: transferStep.uid, fenceEpoch: transferStep.fenceEpoch };
        return run(async current => {
                const state = inspectKindeGuestTransferReservation();
                if (state.kind !== 'own-tab' || state.expired || state.intent.mode !== 'register') {
                    throw new KindeCandidateBoundaryError();
                }
                const accepted = await acceptKindeCandidateInitialConsent({
                    decision, expectedOwner, stillCurrent: current,
                });
                if (!current()) return;
                if (accepted.principal.uid !== expectedOwner.uid
                    || accepted.principal.fenceEpoch !== expectedOwner.fenceEpoch
                    || accepted.principal.healthConsentRevision !== 1) {
                    throw new KindeCandidateBoundaryError();
                }
                setTransferStep({ kind: 'ready-to-transfer' });
        });
    };

    const transfer = () => {
        void run(async current => {
            if (transferStep?.kind !== 'ready-to-transfer') throw new KindeCandidateBoundaryError();
            setPhase('preparing-copy');
            const prepared = await prepareKindeGuestAccountEscrowCandidate({ stillCurrent: current });
            if (!current() || prepared !== 'account-escrow-preserved') throw new KindeCandidateBoundaryError();
            setPhase('verifying-copies');
            const copies = await inspectKindeGuestOwnerSwitchPreflight({ stillCurrent: current });
            if (!current() || copies.kind !== 'guest-and-account-copies-intact') {
                throw new KindeCandidateBoundaryError();
            }
            setPhase('switching-account');
            // The previous read was only diagnostic. This helper repeats all
            // trusted fences under the guest Web Lock before a single mode pivot.
            const result = await selectKindeGuestAccountModeCandidate({
                stillCurrent: current,
            });
            if (result.kind !== 'account-mode-selected-guest-preserved'
                || result.reloadRequired !== true) throw new KindeCandidateBoundaryError();
            modeSelected.current = true;
            if (mounted.current) setTransferStep({ kind: 'mode-selected-reload-required' });
            // No ordinary guest reload barrier can be used AFTER the mode
            // changes: the durable guest is intentionally no longer current.
            // The pivot already rejected RAM/drafts and reset the store.
            try { reloadDocument(); }
            catch { if (mounted.current) setError(true); }
        });
    };

    const recoverOriginalAttempt = () => {
        void run(async current => {
            await recoverKindeGuestTransferTabExplicitly({ stillCurrent: current });
            if (current()) {
                autoVerified.current = false;
                setTransferStep(null);
                setReservation(readReservation());
            }
        });
    };

    const retryOriginalRegistration = () => {
        void run(async current => {
            const identity = await readKindeCandidateIdentity({ stillCurrent: current });
            if (!current()) return;
            if (identity.kind === 'email-verified') {
                await verifyAccess(current);
                return;
            }
            if (identity.kind !== 'signed-out') throw new KindeCandidateBoundaryError();
            await retryOriginalKindeGuestRegistrationOAuth({
                issuerOrigin, stillCurrent: current,
            });
            // A successful restart navigates to Kinde with a fresh server
            // state. The original guest reservation remains unchanged.
        }, { creationFailure: true, startsRegistration: true });
    };

    const inspectBusiness = (verifyCurrentD1Checkpoint: boolean, stageForCheckpointDigest?: string,
        resumeForBatchId?: string, selectAccountAfterReadback = false, selectEquivalentForCheckpointDigest?: string,
        originalImportAction?: GuestOriginalRecoveryAction) => {
        void run(async current => {
            const observation = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: current, verifyCurrentD1Checkpoint,
                ...(stageForCheckpointDigest ? { stageForCheckpointDigest } : {}),
                ...(resumeForBatchId ? { resumeForBatchId } : {}),
                ...(selectAccountAfterReadback ? { selectAccountAfterReadback } : {}),
                ...(selectEquivalentForCheckpointDigest ? { selectEquivalentForCheckpointDigest } : {}),
                ...(originalImportAction ? { originalImportAction } : {}),
            });
            if (observation.accountModeSelected) {
                modeSelected.current = true;
                if (mounted.current) setTransferStep({ kind: 'mode-selected-reload-required' });
                try { reloadDocument(); }
                catch { if (mounted.current) setError(true); }
            } else if (current()) setBusinessComparison(observation);
        });
    };
    const inspectOriginalBusiness = () => inspectBusiness(false);
    const inspectCurrentD1Checkpoint = () => inspectBusiness(true);

    const cancel = () => {
        void run(async current => {
            const state = inspectKindeGuestTransferReservation();
            if (state.kind === 'absent') return;
            await cancelKindeGuestTransferSafely({
                intentId: state.intent.id, stillCurrent: current,
            });
            if (current()) {
                autoVerified.current = false;
                setTransferStep(null);
                setConfirmedAdultForRegistration(false);
            }
        });
    };

    const close = () => {
        if (running.current || modeSelected.current) return;
        mounted.current = false;
        lifetime.current += 1;
        onClose();
    };

    const ready = reservation.kind === 'absent';
    const own = reservation.kind === 'own-tab';
    const foreign = reservation.kind === 'other-tab';
    const expired = (own || foreign) && reservation.expired;
    const needsReload = transferStep?.kind === 'mode-selected-reload-required';
    const currentPhase = phaseLabel(phase);

    return (
        <section ref={dialogRef} role="dialog" aria-modal="true" aria-busy={busy} tabIndex={-1}
            aria-labelledby="guest-kinde-candidate-title" className="auth-panel">
            <h2 id="guest-kinde-candidate-title">Crea il tuo account</h2>
            <p>Crea un account per trasferire i progressi salvati su questo dispositivo.
                Il diario ospite resta sul dispositivo finché il trasferimento non è confermato.</p>
            {ready && !needsReload && (
                <p>Da questa modalità puoi avviare soltanto una nuova registrazione.
                    Se hai già un account, i progressi ospite non saranno importati automaticamente.
                    Per accedere, senza codice invito, torna alla modalità locale e scegli Esci:
                    i dati ospite saranno eliminati da questo dispositivo, quindi esporta prima
                    quelli che vuoi conservare.</p>
            )}
            {!invited && !needsReload && !transferStep && (
                <KindeInviteGate key={inviteRefusal} refusal={inviteRefusal} onAccepted={() => {
                    setInviteRefusal(null);
                    setInvited(true);
                }} />
            )}
            {ready && invited && !needsReload && (
                <div>
                    <label className="auth-registration-adult">
                        <input type="checkbox" checked={confirmedAdultForRegistration}
                            onChange={event => setConfirmedAdultForRegistration(event.target.checked)} />
                        <span>Dichiaro di avere almeno 18 anni.</span>
                    </label>
                    <button className="btn btn-primary" type="button"
                        disabled={busy || !confirmedAdultForRegistration}
                        onClick={begin}>Crea un account</button>
                </div>
            )}
            {own && !expired && transferStep?.kind === 'needs-account-consent' && (
                <KindeInitialConsentForm busy={busy} onAccept={accept} />
            )}
            {own && !expired && transferStep?.kind === 'ready-to-transfer' && !needsReload && (
                <button className="btn btn-primary" type="button" disabled={busy}
                    onClick={transfer}>Passa all’account e porta con te i tuoi dati</button>
            )}
            {needsReload && (
                <>
                    <p role="status">Le copie sono conservate. Ricarica TheLogBook per entrare
                        nell’account e completare il trasferimento. I dati non risultano ancora trasferiti.</p>
                    <button type="button" className="btn btn-primary" disabled={busy}
                        onClick={reloadDocument}>Ricarica per continuare nell’account</button>
                </>
            )}
            {!needsReload && foreign && (
                <p role="status">Esiste già un tentativo associato a un’altra scheda.
                    Puoi riprenderlo soltanto con una verifica esplicita che Kinde
                    associ la sessione corrente allo stesso tentativo originale.
                    Annullandolo potresti interrompere il tentativo ancora aperto nell’altra scheda.</p>
            )}
            {!needsReload && expired && (
                <p role="status">La prenotazione è scaduta. Puoi provare a recuperare
                    espressamente la registrazione originale se la stessa sessione
                    Kinde risulta ancora attiva; altrimenti annulla il tentativo
                    senza cancellare i dati ospite.</p>
            )}
            {!needsReload && (foreign || expired) && (
                <>
                    <button className="btn btn-primary" type="button" disabled={busy}
                        onClick={recoverOriginalAttempt}>
                        Riprendi la registrazione verificando Kinde
                    </button>
                    <p role="status">Se non esiste più una sessione Kinde valida,
                        puoi ripetere l’accesso presso Kinde con il tentativo originale.
                        Non viene creata una nuova prenotazione ospite. Il server
                        accetterà soltanto l’identità associata alla prima registrazione;
                        una sessione revocata o scaduta può impedire il recupero.</p>
                    <button className="btn" type="button" disabled={busy}
                        onClick={retryOriginalRegistration}>
                        Riprova Kinde con la registrazione originale
                    </button>
                </>
            )}
            {own && !expired && !needsReload && (creationFailed || error) && (
                <>
                    <button className="btn btn-primary" type="button" disabled={busy}
                        onClick={verify}>Riprova la verifica dell’accesso</button>
                    <button className="btn" type="button" disabled={busy}
                        onClick={retryOriginalRegistration}>
                        Riprova Kinde con la registrazione originale
                    </button>
                </>
            )}
            {own && !expired && !needsReload && (
                <details>
                    <summary className="disclosure-summary">Confronto e recupero delle copie</summary>
                    <button className="btn" type="button" disabled={busy}
                        onClick={inspectOriginalBusiness}>
                        Confronta le copie preparate (sola lettura)
                    </button>
                    {businessComparison && (
                        <KindeCandidateGuestReconciliationPanel
                            businessComparison={businessComparison} busy={busy}
                            onVerifyCurrentCheckpoint={inspectCurrentD1Checkpoint}
                            onStageChanges={digest => inspectBusiness(true, digest)}
                            onSelectEquivalent={digest => inspectBusiness(true, undefined, undefined, false, digest)}
                            onResumeBatch={batchId => inspectBusiness(false, undefined, batchId)}
                            onSelectAfterReadback={batchId => inspectBusiness(false, undefined, batchId, true)}
                            onRecoverOriginal={action => inspectBusiness(false, undefined, undefined, false, undefined, action)} />
                    )}
                </details>
            )}
            {!needsReload && (own || foreign) && (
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
            {creationFailed && !needsReload && (
                <p role="alert">{ACCOUNT_CREATION_FAILED}</p>
            )}
            {error && !needsReload && (
                <p role="alert">Operazione non confermata. I dati locali restano intatti.
                    {recoveryHint ?? ' Verifica la connessione o lo stato della prenotazione prima di riprovare.'}</p>
            )}
            {error && needsReload && (
                <p role="alert">Il ricaricamento non è riuscito. La modalità account
                    è già stata selezionata: usa il pulsante Ricarica, senza
                    annullare o ripetere il trasferimento.</p>
            )}
            {busy && <p role="status" aria-live="polite">{currentPhase ?? 'Verifica e conservazione dei dati in corso…'}</p>}
            {!needsReload && (
                <button ref={closeRef} type="button" className="btn" onClick={close} disabled={busy}>
                    Torna alla modalità locale
                </button>
            )}
        </section>
    );
}
