import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { get } from 'idb-keyval';
import type { OnlineGuestRestartWitness } from '../../lib/sync/onlineSessionLocal';
import { ACCOUNT_FITNESS_PROTOCOL } from '../../lib/auth/accountFitnessProtocol';
import KindeDiaryLoading from './KindeDiaryLoading';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { runKindeGuestImportD1Candidate, type KindeGuestImportD1RunOutcome } from '../../lib/auth/kindeCandidateGuestTransferD1Orchestrator';
import { stageKindeGuestAccountBusinessImport } from '../../lib/auth/kindeCandidateGuestTransferAccountEscrow';
import { reopenKindeGuestViewForReconciliation, reopenKindeOnlineGuestViewForReconciliation } from '../../lib/auth/kindeCandidateGuestModeRecovery';
import {
    finalizeKindeGuestEmptyRegistrationCandidate,
    inspectKindeGuestEmptyRegistrationLocal,
} from '../../lib/auth/kindeCandidateGuestEmptyRegistration';
import {
    finalizeKindeGuestImportCandidate, inspectKindeGuestImportCompletionLocal,
} from '../../lib/auth/kindeCandidateGuestTransferCompletion';
import { guestKindeAccountEscrowStorageKey } from '../../lib/sync/guestKindeAccountEscrowRecord';
import { isKindeAccountLocalFitnessClear } from '../../lib/sync/kindeOwnerLocalFitnessFence';
import { readBrowserValueStrict } from '../../lib/sync/browserStorage';
import { requiresKindeStorageRecheck } from '../../lib/auth/kindeBrowserLifecycle';
import { readLocal } from '../../lib/sync/localArchiveBootstrap';
import { LocalCiphertextError } from '../../lib/sync/secureArchiveCipher';
import { userOwner } from '../../lib/sync/owner';
import { isVaultUnlocked, unlockVaultForOwner } from '../../lib/sync/secureArchiveSession';
import { readGuestKindeAccountEscrow } from '../../lib/sync/guestKindeAccountEscrowRepository';
import { retireTransferredGuestCopyAfterVerifiedImport } from '../../lib/auth/kindeCandidateGuestTransferredCopyRetirement';
import { isLocalPurgeIncomplete } from '../../lib/sync/localPurgeFence';

type Session = ReturnType<typeof useKindeAccountSession>;
type Presence = 'checking' | 'absent' | 'escrow-present' | 'account-import-complete'
    | 'account-no-import-required' | 'guest-source-changed' | 'guest-handoff-unresolved'
    | 'guest-archive-unresolved' | 'unreadable';

// Each invocation is receipt-first and capped independently. Re-enter only
// after a complete D1 prefix proof, with an overall bound on foreground work.
const MAX_AUTO_RESUME_ROUNDS = 8;

async function transferredGuestCopyStillPresent(): Promise<boolean> {
    return await get<unknown>('logbook:v2:guest') !== undefined
        || isLocalPurgeIncomplete('guest')
        || readBrowserValueStrict('logbook:v2:guest:kinde-transfer-intent') !== null;
}

async function retireVerifiedGuestCopy(owner: string, uid: string, current: () => boolean): Promise<void> {
    const grant = isVaultUnlocked(owner) ? null : await unlockVaultForOwner(owner, current);
    try {
        const escrow = await readGuestKindeAccountEscrow(owner);
        if (!current() || !escrow || escrow.uid !== uid) throw new Error('Copia ospite non verificabile.');
        await retireTransferredGuestCopyAfterVerifiedImport({
            uid, expectedDigest: escrow.guestCiphertextDigest, stillCurrent: current,
        });
    } finally { grant?.release(); }
}

/**
 * Candidate account-side recovery screen. A raw IndexedDB presence read is
 * only a routing hint; account/consent, authenticated escrow, local journal,
 * D1 receipt and complete readback are revalidated by their own boundaries.
 * No pending guest escrow may fall through to the ordinary fitness editor.
 */
export function KindeCandidateGuestImportProgressGate({
    session, management, children, ordinaryEntry = false, reloadDocument = () => window.location.reload(),
}: { session: Session; management: ReactNode; children: ReactNode; ordinaryEntry?: boolean; reloadDocument?: () => void }) {
    const onlineAccount = ACCOUNT_FITNESS_PROTOCOL === 4;
    const view = session.view;
    const principal = view.phase === 'consent-confirmed' ? view.principal : null;
    const owner = principal ? userOwner(principal.uid) : null;
    const [presence, setPresence] = useState<Presence>('checking');
    const [busy, setBusy] = useState(false);
    const [step, setStep] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);
    const [guestReloadRequired, setGuestReloadRequired] = useState(false);
    const guestReopened = useRef(false);
    const [outcome, setOutcome] = useState<KindeGuestImportD1RunOutcome | null>(null);
    const [restartOffer, setRestartOffer] = useState<{ generation: number; witness: OnlineGuestRestartWitness } | null>(null);
    const [transferCompleted, setTransferCompleted] = useState(false);
    const [interrupted, setInterrupted] = useState(false);
    const active = useRef(false);
    const running = useRef(false);
    const completed = useRef(false);
    const autoResumed = useRef(false);
    const lifetime = useRef(0);
    const latestSession = useRef(session);
    useEffect(() => {
        latestSession.current = session;
    }, [session]);

    useEffect(() => {
        active.current = true;
        let alive = true;
        let probe = 0;
        const inspect = async () => {
            const ticket = ++probe;
            if (!owner) {
                if (alive) setPresence('unreadable');
                return;
            }
            try {
                const value = await get<unknown>(guestKindeAccountEscrowStorageKey(owner));
                if (!alive || ticket !== probe) return;
                if (onlineAccount) {
                    const accountKey = 'logbook:v2:' + owner;
                    const rawAccount = await get<unknown>(accountKey);
                    if (!alive || ticket !== probe) return;
                    if (value === undefined) {
                        const guest = await get<unknown>('logbook:v2:guest');
                        if (!alive || ticket !== probe) return;
                        if (readBrowserValueStrict('logbook:v2:guest:kinde-transfer-intent') !== null) {
                            completed.current = false; setPresence('guest-handoff-unresolved'); return;
                        }
                        if (guest !== undefined) {
                            completed.current = false; setPresence('guest-archive-unresolved'); return;
                        }
                    } else if (typeof value !== 'string' || !value.startsWith('tlb-sealed:v1:')) {
                        throw new LocalCiphertextError();
                    }
                    if (rawAccount === undefined && value === undefined) {
                        completed.current = false; setPresence('absent'); return;
                    }
                    const observed = latestSession.current.view;
                    if (observed.phase !== 'consent-confirmed' || userOwner(observed.principal.uid) !== owner) throw new Error('Sessione cambiata.');
                    const pinned = { ...observed.principal };
                    const generation = observed.generation;
                    const current = () => {
                        const fresh = latestSession.current.view;
                        return alive && active.current && ticket === probe && fresh.phase === 'consent-confirmed'
                            && fresh.generation === generation && fresh.principal.uid === pinned.uid
                            && fresh.principal.fenceEpoch === pinned.fenceEpoch
                            && fresh.principal.healthConsentRevision === pinned.healthConsentRevision
                            && isKindeAccountLocalFitnessClear(owner, pinned.healthConsentRevision);
                    };
                    const grant = isVaultUnlocked(owner) ? null : await unlockVaultForOwner(owner, current);
                    try {
                        const { inspectOnlineGuestLocalAdmission } = await import('../../lib/sync/onlineSessionLocal');
                        if (!current()) throw new Error('Sessione cambiata.');
                        const state = await inspectOnlineGuestLocalAdmission({ owner, consentRevision: pinned.healthConsentRevision,
                            fenceEpoch: pinned.fenceEpoch, current });
                        if (await get<unknown>(accountKey) !== rawAccount
                            || await get<unknown>(guestKindeAccountEscrowStorageKey(owner)) !== value || !current()) throw new Error('Archivio cambiato.');
                        if ((state === 'account-import-complete' || state === 'account-no-import-required')
                            && await transferredGuestCopyStillPresent()) {
                            await retireVerifiedGuestCopy(owner, pinned.uid, current);
                            if (!current()) throw new Error('Sessione cambiata.');
                        }
                        completed.current = state !== 'escrow-present' && state !== 'guest-source-changed' && rawAccount !== undefined;
                        setPresence(state);
                    } finally { grant?.release(); }
                    return;
                }
                if (value === undefined) {
                    // A missing reservation is NOT proof that the original
                    // guest ciphertext has been retired. Some interrupted
                    // transitions may lose localStorage but preserve IndexedDB.
                    const guest = await get<unknown>('logbook:v2:guest');
                    if (!alive || ticket !== probe) return;
                    if (readBrowserValueStrict('logbook:v2:guest:kinde-transfer-intent') !== null) {
                        completed.current = false;
                        setPresence('guest-handoff-unresolved');
                        return;
                    }
                    if (guest !== undefined) {
                        completed.current = false;
                        setPresence('guest-archive-unresolved');
                        return;
                    }
                    // No escrow and no guest bytes do not prove a clean account:
                    // a previously imported owner archive can survive both.
                    const accountKey = 'logbook:v2:' + owner;
                    const accountBytes = await get<unknown>(accountKey);
                    if (!alive || ticket !== probe) return;
                    if (accountBytes !== undefined) {
                        const observed = latestSession.current.view;
                        if (observed.phase !== 'consent-confirmed'
                            || userOwner(observed.principal.uid) !== owner) {
                            throw new Error('Sessione account cambiata.');
                        }
                        const pinned = { ...observed.principal };
                        const generation = observed.generation;
                        const current = () => {
                            const fresh = latestSession.current.view;
                            return alive && active.current && ticket === probe
                                && fresh.phase === 'consent-confirmed'
                                && fresh.generation === generation
                                && fresh.principal.uid === pinned.uid
                                && fresh.principal.fenceEpoch === pinned.fenceEpoch
                                && fresh.principal.healthConsentRevision === pinned.healthConsentRevision
                                && isKindeAccountLocalFitnessClear(owner, pinned.healthConsentRevision);
                        };
                        const grant = isVaultUnlocked(owner) ? null : await unlockVaultForOwner(owner, current);
                        try {
                            if (!current()) throw new Error('Sessione account cambiata.');
                            const local = await readLocal(owner);
                            const stillAccount = await get<unknown>(accountKey);
                            const stillEscrow = await get<unknown>(guestKindeAccountEscrowStorageKey(owner));
                            if (!current() || !local || local.owner !== owner
                                || stillAccount !== accountBytes || stillEscrow !== undefined) {
                                throw new Error('Archivio account cambiato durante la verifica.');
                            }
                            if (local.guestKindeImport || local.guestKindeD1Acknowledgement
                                || local.guestKindeCompletion || local.guestKindeEmptyRegistration) {
                                completed.current = false;
                                setPresence('unreadable');
                                return;
                            }
                        } finally {
                            // Do not revoke an already active editor's capability.
                            grant?.release();
                        }
                    }
                    if (!alive || ticket !== probe) return;
                    // After a clean, authenticated owner envelope is verified,
                    // focus checks belong to its active fitness realm. Probing
                    // again would unmount drafts and could rotate a live key.
                    completed.current = accountBytes !== undefined;
                    setPresence('absent');
                } else if (typeof value !== 'string' || !value.startsWith('tlb-sealed:v1:')) {
                    completed.current = false;
                    setPresence('unreadable');
                } else {
                    // A raw escrow is merely an import hint. An authenticated
                    // owner-vault completion may be trusted only after the
                    // original guest ciphertext/consent still matches it.
                    const rawAccount = await get<unknown>('logbook:v2:' + owner);
                    if (!alive || ticket !== probe) return;
                    if (rawAccount === undefined) {
                        completed.current = false;
                        setPresence('escrow-present');
                        return;
                    }
                    const observed = latestSession.current.view;
                    if (observed.phase !== 'consent-confirmed'
                        || userOwner(observed.principal.uid) !== owner) {
                        throw new Error('Sessione account cambiata.');
                    }
                    const pinned = {
                        uid: observed.principal.uid,
                        fenceEpoch: observed.principal.fenceEpoch,
                        healthConsentRevision: observed.principal.healthConsentRevision,
                    };
                    const originalGeneration = observed.generation;
                    const noImport = await inspectKindeGuestEmptyRegistrationLocal({
                        expected: pinned,
                        stillCurrent: () => {
                            const fresh = latestSession.current.view;
                            return alive && active.current && ticket === probe
                                && fresh.phase === 'consent-confirmed'
                                && fresh.generation === originalGeneration
                                && fresh.principal.uid === pinned.uid
                                && fresh.principal.fenceEpoch === pinned.fenceEpoch
                                && fresh.principal.healthConsentRevision === pinned.healthConsentRevision;
                        },
                    });
                    const marker = noImport ? null : await inspectKindeGuestImportCompletionLocal({
                        expected: pinned,
                        stillCurrent: () => {
                            const fresh = latestSession.current.view;
                            return alive && active.current && ticket === probe
                                && fresh.phase === 'consent-confirmed'
                                && fresh.generation === originalGeneration
                                && fresh.principal.uid === pinned.uid
                                && fresh.principal.fenceEpoch === pinned.fenceEpoch
                                && fresh.principal.healthConsentRevision === pinned.healthConsentRevision;
                        },
                    });
                    if (!alive || ticket !== probe) return;
                    if ((noImport || marker) && await transferredGuestCopyStillPresent()) {
                        const pinned = {
                            uid: observed.principal.uid,
                            fenceEpoch: observed.principal.fenceEpoch,
                            healthConsentRevision: observed.principal.healthConsentRevision,
                        };
                        await retireVerifiedGuestCopy(owner, pinned.uid, () => {
                            const fresh = latestSession.current.view;
                            return alive && active.current && ticket === probe
                                && fresh.phase === 'consent-confirmed'
                                && fresh.generation === originalGeneration
                                && fresh.principal.uid === pinned.uid
                                && fresh.principal.fenceEpoch === pinned.fenceEpoch
                                && fresh.principal.healthConsentRevision === pinned.healthConsentRevision;
                        });
                    }
                    if (!alive || ticket !== probe) return;
                    completed.current = Boolean(noImport || marker);
                    setPresence(noImport ? 'account-no-import-required'
                        : marker ? 'account-import-complete' : 'escrow-present');
                }
            } catch {
                if (alive && ticket === probe) {
                    completed.current = false;
                    setPresence('unreadable');
                }
            }
        };
        const recheck = () => {
            if (!alive || completed.current || guestReopened.current) {
                // A finished import is now owned by the account lifecycle.
                // Re-unlocking its vault on focus would revoke the active
                // fitness editor's device-key capability. Account consent,
                // session and storage fences remain enforced by that realm.
                return;
            }
            lifetime.current += 1;
            autoResumed.current = true;
            setInterrupted(true);
            setOutcome(null);
            setRestartOffer(null);
            setTransferCompleted(false);
            setFailed(running.current);
            if (running.current) return;
            setPresence('checking');
            void inspect();
        };
        const onStorage = (event: StorageEvent) => {
            if (requiresKindeStorageRecheck(event)) recheck();
        };
        const onPageHide = () => { lifetime.current += 1; };
        void inspect();
        // IndexedDB does not broadcast mutations to this view. A tab restore,
        // new focus, visibility return or same-origin storage change invalidates
        // any displayed readback; only an explicit fresh D1 run can confirm it again.
        window.addEventListener('focus', recheck);
        if (onlineAccount) window.addEventListener('offline', recheck);
        window.addEventListener('pageshow', recheck);
        window.addEventListener('storage', onStorage);
        document.addEventListener('visibilitychange', recheck);
        window.addEventListener('pagehide', onPageHide);
        return () => {
            alive = false;
            active.current = false;
            lifetime.current += 1;
            window.removeEventListener('focus', recheck);
            window.removeEventListener('offline', recheck);
            window.removeEventListener('pageshow', recheck);
            window.removeEventListener('storage', onStorage);
            document.removeEventListener('visibilitychange', recheck);
            window.removeEventListener('pagehide', onPageHide);
        };
    }, [owner, view.generation, onlineAccount]);

    const guestSourceDiverged = outcome?.kind === 'account-prefix-confirmed-guest-diverged'
        || outcome?.kind === 'account-readback-confirmed-guest-diverged'
        || outcome?.kind === 'account-batch-acknowledged-guest-diverged';
    const guestConsentUnavailable = outcome?.kind === 'guest-source-consent-unavailable';
    const canInspectOnlineGuest = onlineAccount && !restartOffer && (failed || outcome?.kind === 'reconciliation-required');

    const run = useCallback((action: 'resume' | 'guest-recovery' | 'restart') => {
        if (running.current || guestReopened.current || !principal || !owner
            || (action !== 'guest-recovery' && presence !== 'escrow-present')
            || (action === 'guest-recovery' && !(guestSourceDiverged || canInspectOnlineGuest || presence === 'guest-source-changed'))
            || (action === 'restart' && (!onlineAccount || restartOffer?.generation !== view.generation))) return;
        const pinned = {
            uid: principal.uid,
            fenceEpoch: principal.fenceEpoch,
            healthConsentRevision: principal.healthConsentRevision,
        };
        const generation = view.generation;
        const lease = lifetime.current;
        const sameSession = () => {
            const observed = latestSession.current.view;
            return active.current && lifetime.current === lease
                && observed.phase === 'consent-confirmed'
                && observed.generation === generation
                && observed.principal.uid === pinned.uid
                && observed.principal.fenceEpoch === pinned.fenceEpoch
                && observed.principal.healthConsentRevision === pinned.healthConsentRevision;
        };
        const current = () => sameSession() && isKindeAccountLocalFitnessClear(owner, pinned.healthConsentRevision);
        running.current = true;
        setBusy(true);
        setFailed(false);
        if (action === 'resume' || action === 'restart') setOutcome(null);
        setInterrupted(false);
        setRestartOffer(null);
        setStep('Verifica dell’account e delle copie cifrate…');
        void (async () => {
            if (!current()) throw new Error('Sessione cambiata.');
            if (action === 'guest-recovery') {
                const reopen = onlineAccount ? reopenKindeOnlineGuestViewForReconciliation : reopenKindeGuestViewForReconciliation;
                await reopen({
                    expected: pinned, stillCurrent: onlineAccount ? sameSession : current,
                });
                guestReopened.current = true;
                if (active.current) setGuestReloadRequired(true);
                reloadDocument();
                return;
            }
            if (onlineAccount) {
                const { runKindeOnlineGuestImport } = await import('../../lib/auth/kindeOnlineFitnessReadiness');
                if (!current()) throw new Error('Sessione cambiata.');
                setStep('Trasferimento protetto dei dati e verifica del salvataggio…');
                const result = await runKindeOnlineGuestImport({ expected: pinned, stillCurrent: current,
                    ...(action === 'restart' && restartOffer ? { restart: restartOffer.witness } : {}) });
                if (!current()) return;
                if (result.kind === 'replacement-confirmation-required') {
                    setRestartOffer({ generation, witness: result.witness });
                    return;
                }
                if (result.kind === 'receipt-recovery-required') {
                    setOutcome({ kind: 'reconciliation-required' });
                    setFailed(true);
                    return;
                }
                setStep('Verifica dei dati trasferiti…');
                await retireVerifiedGuestCopy(owner, pinned.uid, current);
                if (!current()) return;
                completed.current = true;
                setTransferCompleted(true);
                setPresence(result.kind === 'account-no-import-required' ? 'account-no-import-required' : 'account-import-complete');
                return;
            }
            // Resume the original guest-specific journal directly. Generic
            // account hydration must never replay or overwrite a staged import.
            const localRaw = await get<unknown>('logbook:v2:' + owner);
            let alreadyImported = false;
            if (localRaw !== undefined) {
                const grant = await unlockVaultForOwner(owner, current);
                try {
                    const local = await readLocal(owner);
                    if (!current() || !local) throw new Error('Archivio account non verificabile.');
                    alreadyImported = Boolean(local.guestKindeImport);
                } finally { grant.release(); }
            }
            if (!current()) throw new Error('Sessione cambiata.');
            if (!alreadyImported) {
                const ready = await latestSession.current.prepareCandidateArchive({
                    drainPendingJournal: false,
                });
                if (!current() || ready.kind !== 'candidate-observed'
                    || ready.checkpointRevision === null
                    || (ready.replicaOutcome !== 'adopted' && ready.replicaOutcome !== 'already-active')) {
                    throw new Error('Archivio account non ancora pronto.');
                }
                setStep('Controllo della copia ospite e dell’eventuale trasferimento…');
                const empty = await finalizeKindeGuestEmptyRegistrationCandidate({
                    expected: pinned, stillCurrent: current,
                });
                if (!current()) throw new Error('Sessione cambiata.');
                if (empty === 'empty-guest-registration-verified') {
                    setStep('Verifica dei dati trasferiti…');
                    await retireVerifiedGuestCopy(owner, pinned.uid, current);
                    if (!current()) return;
                    completed.current = true;
                    setTransferCompleted(true);
                    setPresence('account-no-import-required');
                    return;
                }
                setStep('Registrazione cifrata dei progressi sul dispositivo…');
                await stageKindeGuestAccountBusinessImport({ expected: pinned, stillCurrent: current });
                if (!current()) throw new Error('Sessione cambiata.');
            }
            setStep('Trasferimento protetto dei dati e verifica del salvataggio…');
            let previousPrefix: {
                revision: number; remainingBatchCount: number;
                confirmedDocumentCount: number; remainingDocumentCount: number;
            } | null = null;
            for (let round = 0; round < MAX_AUTO_RESUME_ROUNDS; round++) {
                if (!current()) throw new Error('Sessione cambiata.');
                const result = await runKindeGuestImportD1Candidate({
                    expected: pinned, stillCurrent: current,
                    onProgress: progress => {
                        if (!current()) return;
                        if (progress.kind === 'batch-prepared') {
                            setStep('Dati preparati sul dispositivo. Conferma del salvataggio in attesa…');
                        } else if (progress.kind === 'batch-acknowledged') {
                            setStep(`Salvataggio in corso. Controllo dei dati trasferiti…`);
                        } else if (progress.kind === 'prefix-confirmed') {
                            setStep(`Documenti verificati: ${progress.confirmedDocumentCount}; ancora da verificare: ${progress.remainingDocumentCount}.`);
                        } else {
                            setStep(`Verifica dei dati trasferiti completata (${progress.documentCount} documenti).`);
                        }
                    },
                });
                if (!current()) return;
                if (result.kind === 'account-readback-confirmed-guest-intact') {
                    setStep('Completamento del trasferimento sul dispositivo…');
                    const finalization = await finalizeKindeGuestImportCandidate({
                        expected: pinned, stillCurrent: current,
                    });
                    if (!current()) return;
                    if (finalization.kind !== 'account-import-finalized-guest-preserved') {
                        setOutcome({ kind: 'reconciliation-required' });
                        return;
                    }
                    setStep('Verifica dei dati trasferiti…');
                    await retireVerifiedGuestCopy(owner, pinned.uid, current);
                    if (!current()) return;
                    completed.current = true;
                    setTransferCompleted(true);
                    setPresence('account-import-complete');
                    return;
                }
                if (result.kind !== 'account-prefix-confirmed-guest-intact') {
                    setOutcome(result);
                    return;
                }
                if (!Number.isSafeInteger(result.revision) || result.revision < 1
                    || !Number.isSafeInteger(result.remainingBatchCount) || result.remainingBatchCount < 1
                    || !Number.isSafeInteger(result.confirmedDocumentCount) || result.confirmedDocumentCount < 0
                    || !Number.isSafeInteger(result.remainingDocumentCount) || result.remainingDocumentCount < 0
                    || (previousPrefix && (result.revision <= previousPrefix.revision
                        || result.remainingBatchCount >= previousPrefix.remainingBatchCount
                        || result.confirmedDocumentCount < previousPrefix.confirmedDocumentCount
                        || result.remainingDocumentCount > previousPrefix.remainingDocumentCount))) {
                    setOutcome({ kind: 'reconciliation-required' });
                    return;
                }
                previousPrefix = result;
                if (round + 1 === MAX_AUTO_RESUME_ROUNDS) {
                    setOutcome(result);
                    return;
                }
                setStep(`Verificati ${result.confirmedDocumentCount} documenti. Trasferimento dei dati rimanenti…`);
            }
        })().catch(error => {
            if (!current()) return;
            if (error instanceof LocalCiphertextError) {
                // A missing/corrupt encrypted guest is not a retryable D1
                // transport error and must not reopen an import action.
                setOutcome(null);
                setPresence('unreadable');
                return;
            }
            setFailed(true);
        }).finally(() => {
            running.current = false;
            if (active.current) {
                setStep(null);
                setBusy(false);
            }
        });
    }, [principal, owner, presence, guestSourceDiverged, canInspectOnlineGuest,
        onlineAccount, restartOffer, view.generation, reloadDocument]);

    useEffect(() => {
        if (presence !== 'escrow-present' || busy || failed || restartOffer || transferCompleted || interrupted) return;
        if (autoResumed.current || running.current) return;
        autoResumed.current = true;
        run('resume');
        // Ordinary resume is automatic after a valid account session; Riprendi
        // remains only after an interruption or an unresolved receipt.
    }, [presence, busy, failed, restartOffer, transferCompleted, interrupted, run]);

    if (guestReloadRequired) {
        return <section aria-label="Ripresa della copia ospite">
            <p role="status">Ricarica la scheda per consultare la copia ospite in sola lettura.</p>
            <button type="button" className="btn btn-primary" onClick={reloadDocument}>
                Ricarica nella modalità ospite
            </button>
        </section>;
    }
    if (transferCompleted && (presence === 'account-import-complete'
        || presence === 'account-no-import-required')) {
        return <section aria-label="Trasferimento completato">
            <p role="status">Trasferimento completato</p>
            {children}
        </section>;
    }
    if (presence === 'absent' || presence === 'account-import-complete'
        || presence === 'account-no-import-required') return <>{children}</>;
    if (presence === 'checking' && ordinaryEntry) return <KindeDiaryLoading />;
    return <section aria-label="Recupero trasferimento ospite" aria-busy={busy}>
        <h3>Trasferisci i tuoi progressi</h3>
        <p>Il diario ospite resta sul dispositivo finché il trasferimento non è confermato e verificato.</p>
        {presence === 'checking' && <p role="status">Controllo delle copie cifrate…</p>}
        {presence === 'unreadable' && <p role="alert">Non posso verificare lo stato
            del trasferimento: l’archivio account resta bloccato.</p>}
        {presence === 'guest-source-changed' && <>
            <p role="alert">La copia ospite è cambiata dopo la registrazione. Puoi consultarla in sola lettura dopo la verifica.</p>
            {busy && <p role="status">{step}</p>}
            {failed && <p role="alert">Impossibile verificare la copia ospite. Le copie cifrate sono conservate.</p>}
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run('guest-recovery')}>
                Verifica la copia ospite in sola lettura
            </button>
        </>}
        {presence === 'guest-handoff-unresolved' && <p role="alert">
            La preparazione ospite è ancora in sospeso, ma la copia cifrata account
            non è presente. Nessun dato viene considerato trasferito: recupera
            o annulla il tentativo originale dalla modalità ospite prima di procedere.
        </p>}
        {presence === 'guest-archive-unresolved' && <p role="alert">
            Sul dispositivo esiste ancora un archivio ospite, ma non è possibile
            collegarlo a una preparazione account verificata. Non viene trattato
            come vuoto né sostituito: recupera la copia originale prima di
            usare gli editor dell’account.
        </p>}
        {presence === 'escrow-present' && <>
            <p role="status">Il trasferimento non è ancora completato. Puoi riprenderlo senza perdere la copia originale.</p>
            {busy && <p role="status" aria-live="polite">{step}</p>}
            {failed && <p role="alert">Operazione non confermata. I dati e le ricevute
                già salvati sono conservati. Puoi tentare una nuova verifica esplicita.</p>}
            {outcome?.kind === 'account-readback-confirmed-guest-intact' && (
                <p role="status">Il salvataggio e la verifica completa sono confermati per {outcome.documentCount} documenti.
                    La copia ospite rimane intatta; il trasferimento deve ancora essere finalizzato sul dispositivo.</p>
            )}
            {outcome?.kind === 'account-prefix-confirmed-guest-intact' && (
                <p role="status">Verificati {outcome.confirmedDocumentCount} documenti
                    nell’account; ne restano {outcome.remainingDocumentCount}.
                    La verifica parziale non completa il trasferimento.</p>
            )}
            {outcome?.kind === 'account-batch-acknowledged-guest-diverged' && (
                <p role="alert">La copia ospite è cambiata rispetto a quella
                    preparata per il trasferimento. Esiste una ricevuta D1
                    autentica per il batch, ma non una rilettura completa
                    verificata. L’invio non verrà ripetuto e nessuna copia
                    verrà eliminata o sovrascritta.</p>
            )}
            {outcome?.kind === 'account-prefix-confirmed-guest-diverged' && (
                <p role="alert">La copia ospite è cambiata rispetto a quella
                    preparata per il trasferimento. La rilettura cifrata D1
                    ha verificato {outcome.confirmedDocumentCount} documenti
                    dell’originale; ne restano {outcome.remainingDocumentCount} non verificati.
                    Non è possibile completare né riprendere
                    automaticamente l’importazione. Entrambe le copie restano conservate.</p>
            )}
            {outcome?.kind === 'account-readback-confirmed-guest-diverged' && (
                <p role="alert">La copia ospite è cambiata rispetto a quella
                    preparata per il trasferimento. La rilettura cifrata
                    completa su Cloudflare è stata verificata per i
                    {outcome.documentCount} documenti della copia originale,
                    ma non attesta che eventuali modifiche successive
                    dell’ospite siano state trasferite. L’account resta bloccato
                    fino alla riconciliazione; nessuna copia viene sovrascritta
                    o eliminata.</p>
            )}
            {guestConsentUnavailable && (
                <p role="alert">Il consenso sanitario della modalità ospite è
                    stato revocato o non è verificabile. Le ricevute Cloudflare
                    esistenti non vengono cancellate né interpretate come
                    autorizzazione a trasferire dati. La ripresa automatica
                    resta sospesa e le copie cifrate sono conservate.</p>
            )}
            {outcome && !guestSourceDiverged && !guestConsentUnavailable
                && outcome.kind !== 'account-readback-confirmed-guest-intact'
                && outcome.kind !== 'account-prefix-confirmed-guest-intact' && (
                <p role="alert">È necessaria una riconciliazione o una verifica ulteriore.
                    Nessuna conclusione o pulizia dei dati è autorizzata.</p>
            )}
            {guestSourceDiverged && (
                <button type="button" className="btn btn-primary" disabled={busy}
                    onClick={() => run('guest-recovery')}>
                    Torna alla copia ospite per confrontare i dati
                </button>
            )}
            {canInspectOnlineGuest && (
                <button type="button" className="btn" disabled={busy} onClick={() => run('guest-recovery')}>
                    Verifica la copia ospite in sola lettura
                </button>
            )}
            {onlineAccount && restartOffer?.generation === view.generation && <>
                <p role="status">Il tentativo precedente non è stato salvato nell’account. La copia ospite è intatta e il server non contiene ancora i dati. Puoi confermare un nuovo trasferimento con questa sessione.</p>
                <button type="button" className="btn btn-primary" disabled={busy}
                    onClick={() => run('restart')}>Conferma nuovo trasferimento</button>
            </>}
            {(interrupted || failed || outcome?.kind === 'reconciliation-required'
                || outcome?.kind === 'account-prefix-confirmed-guest-intact')
                && outcome?.kind !== 'account-readback-confirmed-guest-intact'
                && (!restartOffer || restartOffer.generation !== view.generation)
                && !guestSourceDiverged && !guestConsentUnavailable && (
                <button type="button" className="btn btn-primary" disabled={busy}
                    onClick={() => { autoResumed.current = true; run('resume'); }}>Riprendi il trasferimento</button>
            )}
        </>}
        <details>
            <summary className="disclosure-summary">Gestione account e recupero</summary>
            {management}
        </details>
    </section>;
}
