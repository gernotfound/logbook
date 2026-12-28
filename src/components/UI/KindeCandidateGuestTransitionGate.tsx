import { useCallback, useEffect, useRef, useState } from 'react';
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
import { KindeInviteGate } from './KindeInviteGate';
import { consumeInviteRefusal, hasEnteredInvite, readInviteRefusal } from '../../lib/auth/inviteAccess';
import { KindeInitialConsentForm, type KindeInitialConsentDecision } from './KindeInitialConsentForm';
import { inspectKindeGuestTransferSource } from '../../lib/auth/kindeCandidateGuestTransferSource';
import {
    inspectKindeGuestTransferReservation,
    type KindeGuestTransferReservationState,
} from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { GuestTransferSignInRequiredError, GuestTransferStartedError, GuestTransferUnfinishedError } from '../../lib/sync/guestKindeTransferMutationFence';
import { cancelKindeGuestTransferSafely } from '../../lib/auth/kindeCandidateGuestTransferCancellation';
import {
    recoverKindeGuestTransferTabExplicitly,
    retryOriginalKindeGuestRegistrationOAuth,
} from '../../lib/auth/kindeCandidateGuestTransferRecovery';

type Reservation = KindeGuestTransferReservationState | { kind: 'unreadable' };

const ACCOUNT_CREATION_FAILED = 'Non è stato possibile creare l’account. Il diario su questo dispositivo non è cambiato. Riprova.';

function guestTransferRecoveryHint(error: unknown): string | null {
    if (!(error instanceof Error)) return null;
    if (error instanceof GuestTransferUnfinishedError || error instanceof GuestTransferStartedError
        || error instanceof GuestTransferSignInRequiredError) return error.message;
    if (error.message.includes('Consenso salute ospite revocato')) {
        return 'Il consenso ai dati sulla salute è stato revocato o non si può leggere, quindi il diario non può passare all’account.';
    }
    if (error.message.includes('tentativo Kinde') || error.message.includes('Prenotazione Kinde')) {
        return 'Hai già iniziato a creare un account. Riprendi quella registrazione oppure annullala: il diario resta su questo dispositivo.';
    }
    return null;
}
type TransferStep =
    | { kind: 'needs-account-consent'; uid: string; fenceEpoch: number }
    | { kind: 'ready-to-transfer' }
    | { kind: 'sign-in-required'; otherAccount: boolean }
    | { kind: 'mode-selected-reload-required' }
    | null;
type TransferPhase = 'idle' | 'checking-access' | 'preparing-copy' | 'verifying-copies' | 'switching-account';

function readReservation(): Reservation {
    try { return inspectKindeGuestTransferReservation(); }
    catch { return { kind: 'unreadable' }; }
}

function phaseLabel(phase: TransferPhase): string | null {
    if (phase === 'checking-access') return 'Verifica dell’accesso all’account…';
    if (phase === 'preparing-copy') return 'Preparazione dei dati…';
    if (phase === 'verifying-copies') return 'Verifica dei dati salvati…';
    if (phase === 'switching-account') return 'Passaggio all’account…';
    return null;
}

type StagedHandoff = Extract<Awaited<ReturnType<typeof inspectStagedKindeGuestHandoff>>, { kind: 'staged' }>;

/** Only the account created for a staged transfer can finish or withdraw it.
 * An unreachable server answers null: the next step reports that by itself. */
async function requiredSignIn(staged: StagedHandoff, stillCurrent: () => boolean) {
    const identity = await readKindeCandidateIdentity({ stillCurrent }).catch(() => null);
    if (identity?.kind === 'signed-out') return { kind: 'sign-in-required', otherAccount: false } as const;
    return identity?.kind === 'email-verified' && identity.principal.uid !== staged.record.targetUid
        ? { kind: 'sign-in-required', otherAccount: true } as const : null;
}

export function KindeCandidateGuestTransitionGate({
    onClose, issuerOrigin, reloadDocument = () => window.location.reload(),
}: {
    onClose: () => void;
    // Injectable navigation only for isolated tests; production uses a full reload.
    reloadDocument?: () => void;
    // Trusted build configuration, never a URL, query parameter or OAuth response.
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
            const signIn = await requiredSignIn(staged, current);
            if (!current()) return;
            setTransferStep(signIn ?? { kind: 'ready-to-transfer' });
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
            const staged = await inspectStagedKindeGuestHandoff(current);
            const signIn = staged.kind === 'staged' ? await requiredSignIn(staged, current) : null;
            const identity = await readKindeCandidateIdentity({ stillCurrent: current });
            if (!current()) return;
            if (identity.kind === 'email-verified' && !signIn) {
                await verifyAccess(current);
                return;
            }
            if (identity.kind !== 'signed-out' && !signIn) throw new KindeCandidateBoundaryError();
            await retryOriginalKindeGuestRegistrationOAuth({
                issuerOrigin, stillCurrent: current,
            });
            // A successful restart navigates to Kinde with a fresh server
            // state. The original guest reservation remains unchanged.
        }, { creationFailure: true, startsRegistration: true });
    };

    const cancel = () => {
        void run(async current => {
            const state = inspectKindeGuestTransferReservation();
            if (state.kind === 'absent') return;
            try {
                await cancelKindeGuestTransferSafely({
                    intentId: state.intent.id, stillCurrent: current,
                });
            } catch (cause) {
                const staged = await inspectStagedKindeGuestHandoff(current);
                if (staged.kind === 'staged' && await requiredSignIn(staged, current)) {
                    throw new GuestTransferSignInRequiredError();
                }
                throw cause;
            }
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
                Il diario resta su questo dispositivo finché il trasferimento non è confermato.</p>
            {ready && !needsReload && (
                <p>Qui puoi solo creare un account nuovo. Hai già un account? Torna al diario e
                    premi Esci, poi accedi. Attenzione: uscendo, il diario di questo dispositivo
                    viene eliminato e non passa all’account. Prima esporta ciò che vuoi tenere.</p>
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
            {own && !expired && transferStep?.kind === 'sign-in-required' && (
                <>
                    <p role="status">{transferStep.otherAccount
                        ? 'Hai fatto l’accesso con un altro account. Accedi con quello creato per questo diario: gli altri non possono riceverlo.'
                        : 'L’account esiste già, ma ne sei uscito prima della fine del trasferimento. Accedi con le stesse credenziali per riprenderlo.'}</p>
                    <button className="btn btn-primary" type="button" disabled={busy}
                        onClick={retryOriginalRegistration}>Accedi e riprendi il trasferimento</button>
                </>
            )}
            {needsReload && (
                <>
                    <p role="status">Manca un passo: il diario non è ancora nell’account.
                        Ricarica TheLogBook per completare il trasferimento.</p>
                    <button type="button" className="btn btn-primary" disabled={busy}
                        onClick={reloadDocument}>Ricarica per continuare nell’account</button>
                </>
            )}
            {!needsReload && foreign && (
                <p role="status">Hai iniziato a creare l’account in un’altra scheda. Continua lì
                    oppure riprendi da qui. Se annulli, potresti interromperla anche nell’altra
                    scheda.</p>
            )}
            {!needsReload && expired && (
                <p role="status">È passato troppo tempo dall’inizio della registrazione. Prova a
                    riprenderla; se non funziona, annullala. Il diario resta su questo
                    dispositivo.</p>
            )}
            {!needsReload && (foreign || expired) && (
                <>
                    <button className="btn btn-primary" type="button" disabled={busy}
                        onClick={recoverOriginalAttempt}>
                        Riprendi la registrazione
                    </button>
                    <p role="status">Se non funziona, ripeti l’accesso con le stesse credenziali
                        usate all’inizio: con altre non può riuscire.</p>
                    <button className="btn" type="button" disabled={busy}
                        onClick={retryOriginalRegistration}>
                        Ripeti l’accesso e riprendi
                    </button>
                </>
            )}
            {own && !expired && !needsReload && transferStep?.kind !== 'sign-in-required' && (creationFailed || error) && (
                <>
                    <button className="btn btn-primary" type="button" disabled={busy}
                        onClick={verify}>Riprova la verifica dell’accesso</button>
                    <button className="btn" type="button" disabled={busy}
                        onClick={retryOriginalRegistration}>
                        Ripeti l’accesso e riprendi
                    </button>
                </>
            )}
            {!needsReload && (own || foreign) && (
                <>
                    <p role="status">La creazione dell’account non è finita. Fino ad allora il
                        diario non si può modificare: concludila o annullala. Annullando, i tuoi
                        progressi restano qui. Chiudi le altre schede di TheLogBook.</p>
                    <button className="btn" type="button" disabled={busy}
                        onClick={cancel}>Annulla la registrazione</button>
                </>
            )}
            {reservation.kind === 'unreadable' && (
                <p role="alert">Non è possibile sapere a che punto è la registrazione, quindi
                    non è stato fatto nulla. Il diario resta su questo dispositivo. Chiudi e
                    riapri TheLogBook.</p>
            )}
            {creationFailed && !needsReload && (
                <p role="alert">{ACCOUNT_CREATION_FAILED}</p>
            )}
            {error && !needsReload && (
                <p role="alert">Operazione non riuscita. Il diario su questo dispositivo non è
                    cambiato. {recoveryHint ?? 'Controlla la connessione e riprova.'}</p>
            )}
            {error && needsReload && (
                <p role="alert">La pagina non si è ricaricata. Premi di nuovo «Ricarica per
                    continuare nell’account», senza ripetere la registrazione.</p>
            )}
            {busy && <p role="status" aria-live="polite">{currentPhase ?? 'Verifica dei dati in corso…'}</p>}
            {!needsReload && (
                <button ref={closeRef} type="button" className="btn" onClick={close} disabled={busy}>
                    Torna al diario
                </button>
            )}
        </section>
    );
}
