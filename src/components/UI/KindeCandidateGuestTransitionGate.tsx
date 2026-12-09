import { useEffect, useRef, useState } from 'react';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { useDialogStore } from '../../store/useDialogStore';
import { beginKindeGuestTransferOAuth } from '../../lib/auth/kindeCandidateGuestTransferStart';
import { inspectKindeGuestTransferOAuthReturn } from '../../lib/auth/kindeCandidateGuestTransferPreflight';
import { readKindeCandidateAccess, KindeCandidateBoundaryError } from '../../lib/auth/kindeCandidateClient';
import { acceptKindeCandidateInitialConsent } from '../../lib/auth/kindeCandidateConsent';
import { inspectStagedKindeGuestHandoff } from '../../lib/auth/kindeCandidateGuestTransferHandoff';
import { prepareKindeGuestAccountEscrowCandidate } from '../../lib/auth/kindeCandidateGuestTransferEscrowPreparation';
import { inspectKindeGuestOwnerSwitchPreflight } from '../../lib/auth/kindeCandidateGuestOwnerSwitchPreflight';
import { selectKindeGuestAccountModeCandidate } from '../../lib/auth/kindeCandidateGuestOwnerModeHandoff';
import { inspectKindeGuestReconciliationCandidate,
    type GuestKindeReconciliationObservation } from '../../lib/auth/kindeCandidateGuestReconciliationInspection';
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
    | { kind: 'ready-to-prepare' }
    | { kind: 'account-escrow-preserved' }
    | { kind: 'copies-verified' }
    | { kind: 'mode-selected-reload-required' }
    | null;

function readReservation(): Reservation {
    try { return inspectKindeGuestTransferReservation(); }
    catch { return { kind: 'unreadable' }; }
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
    const [busy, setBusy] = useState(false);
    const [confirmedAdultForRegistration, setConfirmedAdultForRegistration] = useState(false);
    const [error, setError] = useState(false);
    const [recoveryHint, setRecoveryHint] = useState<string | null>(null);
    const [observed, setObserved] = useState(false);
    const [transferStep, setTransferStep] = useState<TransferStep>(null);
    const [businessComparison, setBusinessComparison] = useState<GuestKindeReconciliationObservation | null>(null);
    const mounted = useRef(false);
    const lifetime = useRef(0);
    const running = useRef(false);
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
            setObserved(false);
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

    const run = (action: (stillCurrent: () => boolean) => Promise<void>) => {
        if (running.current || modeSelected.current || !mounted.current) return Promise.resolve();
        running.current = true;
        setBusy(true);
        setError(false);
        setRecoveryHint(null);
        setBusinessComparison(null);
        const lease = lifetime.current;
        const stillCurrent = () => mounted.current && lifetime.current === lease;
        return action(stillCurrent).catch(cause => {
            if (stillCurrent()) {
                setError(true);
                setRecoveryHint(guestTransferRecoveryHint(cause));
            }
        }).finally(() => {
            running.current = false;
            if (mounted.current) {
                setReservation(readReservation());
                setBusy(false);
            }
        });
    };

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
        });
    };

    const verify = () => {
        void run(async current => {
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
                setTransferStep({ kind: 'ready-to-prepare' });
                setObserved(false);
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
                setTransferStep({ kind: 'ready-to-prepare' });
            } else throw new KindeCandidateBoundaryError();
            setObserved(true);
        });
    };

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
                setTransferStep({ kind: 'ready-to-prepare' });
        });
    };

    const prepare = () => {
        void run(async current => {
            if (transferStep?.kind !== 'ready-to-prepare') throw new KindeCandidateBoundaryError();
            const result = await prepareKindeGuestAccountEscrowCandidate({ stillCurrent: current });
            if (current() && result === 'account-escrow-preserved') {
                setTransferStep({ kind: 'account-escrow-preserved' });
            }
        });
    };

    const verifyCopies = () => {
        void run(async current => {
            if (transferStep?.kind !== 'account-escrow-preserved') {
                throw new KindeCandidateBoundaryError();
            }
            const result = await inspectKindeGuestOwnerSwitchPreflight({
                stillCurrent: current,
            });
            if (current() && result.kind === 'guest-and-account-copies-intact') {
                setTransferStep({ kind: 'copies-verified' });
            }
        });
    };

    const selectAccount = () => {
        void run(async current => {
            if (transferStep?.kind !== 'copies-verified') {
                throw new KindeCandidateBoundaryError();
            }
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
                setObserved(false);
                setTransferStep(null);
                setReservation(readReservation());
            }
        });
    };

    const retryOriginalRegistration = () => {
        void run(async current => {
            await retryOriginalKindeGuestRegistrationOAuth({
                issuerOrigin, stillCurrent: current,
            });
            // A successful restart navigates to Kinde with a fresh server
            // state. The original guest reservation remains unchanged.
        });
    };

    const inspectBusiness = (verifyCurrentD1Checkpoint: boolean, stageForCheckpointDigest?: string,
        resumeForBatchId?: string, selectAccountAfterReadback = false, selectEquivalentForCheckpointDigest?: string) => {
        void run(async current => {
            const observation = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: current, verifyCurrentD1Checkpoint,
                ...(stageForCheckpointDigest ? { stageForCheckpointDigest } : {}),
                ...(resumeForBatchId ? { resumeForBatchId } : {}),
                ...(selectAccountAfterReadback ? { selectAccountAfterReadback } : {}),
                ...(selectEquivalentForCheckpointDigest ? { selectEquivalentForCheckpointDigest } : {}),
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
                setObserved(false);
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

    return (
        <section ref={dialogRef} role="dialog" aria-modal="true" aria-busy={busy} tabIndex={-1}
            aria-labelledby="guest-kinde-candidate-title" className="auth-panel">
            <h2 id="guest-kinde-candidate-title">Accesso Kinde per archivio locale</h2>
            <p>Questa fase verifica la registrazione e può conservare una copia cifrata
                separata sul dispositivo. I progressi ospite non vengono cancellati
                né inviati automaticamente a Cloudflare.</p>
            {ready && !needsReload && (
                <div>
                    <p>Da questa modalità puoi avviare soltanto una nuova registrazione.
                        Se Kinde riconosce un account già usato, i progressi ospite
                        non devono essere importati automaticamente.</p>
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
            {own && !expired && !needsReload
                && transferStep?.kind !== 'account-escrow-preserved'
                && transferStep?.kind !== 'copies-verified' && (
                <button className="btn btn-primary" type="button" disabled={busy}
                    onClick={verify}>Verifica il ritorno da Kinde</button>
            )}
            {own && !expired && transferStep?.kind === 'needs-account-consent' && (
                <KindeInitialConsentForm busy={busy} onAccept={accept} />
            )}
            {own && !expired && transferStep?.kind === 'ready-to-prepare' && (
                <button className="btn btn-primary" type="button" disabled={busy}
                    onClick={prepare}>Prepara copia cifrata per il nuovo account</button>
            )}
            {transferStep?.kind === 'account-escrow-preserved' && (
                <>
                    <p role="status">Copia cifrata dell’account conservata sul dispositivo.
                        I progressi ospite rimangono intatti. La sincronizzazione Cloudflare
                        e il cambio definitivo di modalità non sono ancora attivi.</p>
                    <button className="btn btn-primary" type="button" disabled={busy}
                        onClick={verifyCopies}>Verifica le due copie cifrate</button>
                </>
            )}
            {transferStep?.kind === 'copies-verified' && (
                <>
                    <p role="status">Le due copie sono integre in questo momento. Per
                        passare alla schermata account occorre una nuova verifica di
                        Kinde, consenso, dati e schede sotto il blocco ospite.
                        Nessun dato sarà eliminato e l’importazione D1 richiederà
                        una conferma separata.</p>
                    <button className="btn btn-primary" type="button" disabled={busy}
                        onClick={selectAccount}>Passa all’account conservando i dati ospite</button>
                </>
            )}
            {needsReload && (
                <>
                    <p role="status">Modalità account selezionata. Le copie cifrate
                        ospite e account sono state conservate. È necessario ricaricare
                        questa scheda per verificare la sessione account e riprendere
                        il trasferimento. La selezione della modalità non conferma da sola nuovi invii D1.</p>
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
            {own && !expired && !needsReload && (
                <>
                    <button className="btn" type="button" disabled={busy}
                        onClick={inspectOriginalBusiness}>
                        Confronta le copie preparate (sola lettura)
                    </button>
                    {businessComparison && (
                        <div role="status" aria-label="Confronto dati ospite e copia Kinde">
                            <p>{businessComparison.comparison.kind === 'business-identical'
                                ? 'Nessuna differenza nei dati business confrontabili.'
                                : 'Sono presenti differenze nei dati business: nessuna fusione automatica.'}</p>
                            <p>Allenamenti: {businessComparison.comparison.workouts.additions} aggiunti,
                                {' '}{businessComparison.comparison.workouts.edits} modificati,
                                {' '}{businessComparison.comparison.workouts.removals} rimossi.
                                Giornate alimentari: {businessComparison.comparison.nutritionDays.additions} aggiunte,
                                {' '}{businessComparison.comparison.nutritionDays.edits} modificate,
                                {' '}{businessComparison.comparison.nutritionDays.removals} rimosse.
                                Altre sezioni modificate: {businessComparison.comparison.rootFieldsChanged}.</p>
                            {businessComparison.comparison.unclassifiedChanges && (
                                <p role="alert">Ci sono anche differenze non classificabili con sicurezza.</p>
                            )}
                            {businessComparison.historicalD1Readback && (
                                <>
                                    <p>Per queste copie una rilettura D1 precedente ha verificato la revisione {businessComparison.historicalD1Readback.d1Revision}
                                        {businessComparison.historicalD1Readback.coverage === 'prefix'
                                            ? ' limitata ai batch già confermati.' : ' per l’intero trasferimento originale.'}
                                        Prima di scrivere dati serve una nuova verifica su Cloudflare.</p>
                                    <button className="btn" type="button" disabled={busy}
                                        onClick={inspectCurrentD1Checkpoint}>
                                        Verifica l’archivio D1 attuale e confronta le modifiche
                                    </button>
                                </>
                            )}
                            {(businessComparison.currentD1Checkpoint ?? businessComparison.savedD1Checkpoint) && (() => {
                                const checkpoint = (businessComparison.currentD1Checkpoint ?? businessComparison.savedD1Checkpoint)!;
                                const comparison = checkpoint.comparison;
                                return <div role={comparison.kind === 'no-collisions' ? 'status' : 'alert'}>
                                    <p>{businessComparison.currentD1Checkpoint ? 'Archivio D1 autenticato'
                                        : 'Ultima verifica D1 salvata (da riconfermare)'}: revisione {checkpoint.revision},
                                        {' '}{checkpoint.documentCount} documenti.</p>
                                    {comparison.kind === 'incomplete-original'
                                        ? <p>Il trasferimento originale è ancora parziale: non è possibile classificare tutte le modifiche.</p>
                                        : <p>Modifiche ospite indipendenti: {comparison.independentGuestChanges};
                                            {' '}già presenti su D1: {comparison.alreadyPresentInCloud};
                                            {' '}in conflitto: {comparison.conflictingGuestChanges};
                                            {' '}da verificare causalmente: {comparison.causallyUncertainGuestChanges}.
                                            {comparison.kind === 'unclassified' ? ' Restano differenze non classificabili.' : null}</p>}
                                    <p>La verifica è salvata nel vault cifrato. Non è un trasferimento né un’autorizzazione alla scrittura.</p>
                                </div>;
                            })()}
                            {businessComparison.currentD1Checkpoint?.comparison.kind === 'no-collisions'
                                && businessComparison.currentD1Checkpoint.revision === businessComparison.historicalD1Readback?.d1Revision
                                && businessComparison.historicalD1Readback?.coverage === 'complete'
                                && businessComparison.currentD1Checkpoint.comparison.independentGuestChanges > 0
                                && !businessComparison.reconciliationBatch && (
                                <button className="btn" type="button" disabled={busy}
                                    onClick={() => inspectBusiness(true, businessComparison.currentD1Checkpoint!.checkpointDigest)}>
                                    Prepara le modifiche ospite per la sincronizzazione
                                </button>
                            )}
                            {businessComparison.comparison.kind === 'business-identical'
                                && !businessComparison.guestCiphertextMatchesEscrow
                                && businessComparison.currentD1Checkpoint?.comparison.kind === 'no-collisions'
                                && businessComparison.currentD1Checkpoint.revision === businessComparison.historicalD1Readback?.d1Revision
                                && businessComparison.historicalD1Readback?.coverage === 'complete'
                                && !businessComparison.reconciliationBatch && (
                                <button className="btn btn-primary" type="button" disabled={busy}
                                    onClick={() => inspectBusiness(true, undefined, undefined, false,
                                        businessComparison.currentD1Checkpoint!.checkpointDigest)}>
                                    Continua nell’account senza nuovi invii
                                </button>
                            )}
                            {businessComparison.reconciliationBatch && (
                                <>
                                    <p role="status">{businessComparison.reconciliationBatch.verifiedRevision !== undefined
                                        ? (businessComparison.reconciliationReadbackCurrent
                                            ? 'Modifiche confermate con ricevuta D1 e rilettura completa. Le copie originali restano protette.'
                                            : 'Precedente rilettura D1 salvata nel vault: da riconfermare. Le copie originali restano protette.')
                                        : businessComparison.reconciliationBatch.receiptRevision !== undefined
                                            ? 'Ricevuta D1 salvata; rilettura completa da riconfermare.'
                                            : 'Modifiche preparate nel journal cifrato. Nessun nuovo invio D1 confermato.'}</p>
                                    <button className="btn" type="button" disabled={busy}
                                        onClick={() => inspectBusiness(false, undefined, businessComparison.reconciliationBatch!.batchId)}>
                                        {businessComparison.reconciliationBatch.verifiedRevision !== undefined
                                            ? 'Riconferma le modifiche su D1' : 'Riprendi la sincronizzazione delle modifiche'}
                                    </button>
                                    {businessComparison.reconciliationBatch.verifiedRevision !== undefined && (
                                        <button className="btn btn-primary" type="button" disabled={busy}
                                            onClick={() => inspectBusiness(false, undefined, businessComparison.reconciliationBatch!.batchId, true)}>
                                            Continua nell’account dopo la verifica
                                        </button>
                                    )}
                                </>
                            )}
                            {businessComparison.localAccountComparison && (
                                <p role={businessComparison.localAccountComparison.kind === 'local-no-collisions'
                                    ? 'status' : 'alert'}>
                                    Confronto con la copia locale dell’account: modifiche ospite senza
                                    collisioni locali visibili: {' '}
                                    {businessComparison.localAccountComparison.independentGuestChanges};
                                    {' '}già presenti nell’account: {' '}
                                    {businessComparison.localAccountComparison.alreadyPresentLocally};
                                    {' '}in conflitto: {' '}
                                    {businessComparison.localAccountComparison.conflictingGuestChanges}.
                                    {businessComparison.localAccountComparison.kind === 'unclassified'
                                        ? ' Altre differenze non sono classificabili con sicurezza.'
                                        : null}
                                    {' '}Questa osservazione non verifica la copia D1, la causalità
                                    né autorizza il recupero dei dati.
                                </p>
                            )}
                            <p>{businessComparison.guestCiphertextMatchesEscrow
                                ? 'Il ciphertext ospite coincide con la copia originale.'
                                : 'Il ciphertext ospite è diverso dalla copia originale.'}
                                {' '}La verifica non attesta che gli eventuali cambiamenti
                                successivi siano stati sincronizzati. Le copie e i journal
                                restano intatti; gli editor account non vengono sbloccati.</p>
                        </div>
                    )}
                </>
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
            {observed && !needsReload && transferStep?.kind !== 'account-escrow-preserved'
                && transferStep?.kind !== 'copies-verified' && (
                <p role="status">Sessione Kinde e ritorno OAuth verificati in questa scheda.
                    Il trasferimento dei progressi non è ancora abilitato.</p>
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
            {busy && <p role="status" aria-live="polite">Verifica e conservazione dei dati in corso…</p>}
            {!needsReload && (
                <button ref={closeRef} type="button" className="btn" onClick={close} disabled={busy}>
                    Torna alla modalità locale
                </button>
            )}
        </section>
    );
}
