import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { get } from 'idb-keyval';
import type { OnlineGuestRestartWitness } from '../../lib/sync/onlineGuestImport';
import KindeDiaryLoading from './KindeDiaryLoading';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { reopenKindeOnlineGuestViewForReconciliation } from '../../lib/auth/kindeCandidateGuestModeRecovery';
import { guestKindeAccountEscrowStorageKey } from '../../lib/sync/guestKindeAccountEscrowRecord';
import { isKindeAccountLocalFitnessClear } from '../../lib/sync/kindeOwnerLocalFitnessFence';
import { readBrowserValueStrict } from '../../lib/sync/browserStorage';
import { requiresKindeStorageRecheck } from '../../lib/auth/kindeBrowserLifecycle';
import { LocalCiphertextError } from '../../lib/sync/secureArchiveCipher';
import { userOwner } from '../../lib/sync/owner';
import { isVaultUnlocked, unlockVaultForOwner } from '../../lib/sync/secureArchiveSession';
import { readGuestKindeAccountEscrow } from '../../lib/sync/guestKindeAccountEscrowRepository';
import { retireTransferredGuestCopyAfterVerifiedImport } from '../../lib/auth/kindeCandidateGuestTransferredCopyRetirement';
import { isLocalPurgeIncomplete } from '../../lib/sync/localPurgeFence';
import { isGuestDeletionRequested, reopenUnlinkedGuestDiary } from '../../lib/auth/unlinkedGuestDiary';

type Session = ReturnType<typeof useKindeAccountSession>;
type Presence = 'checking' | 'absent' | 'escrow-present' | 'account-import-complete'
    | 'account-no-import-required' | 'guest-source-changed' | 'guest-handoff-unresolved'
    | 'guest-archive-unresolved' | 'guest-deletion-unfinished' | 'unreadable';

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
 * Account-side recovery screen. A raw IndexedDB presence read is
 * only a routing hint; account/consent, authenticated escrow, local journal,
 * D1 receipt and complete readback are revalidated by their own boundaries.
 * No pending guest escrow may fall through to the ordinary fitness editor.
 */
export function KindeCandidateGuestImportProgressGate({
    session, management, children, ordinaryEntry = false, reloadDocument = () => window.location.reload(),
}: { session: Session; management: ReactNode; children: ReactNode; ordinaryEntry?: boolean; reloadDocument?: () => void }) {
    const view = session.view;
    const principal = view.phase === 'consent-confirmed' ? view.principal : null;
    const owner = principal ? userOwner(principal.uid) : null;
    const [presence, setPresence] = useState<Presence>('checking');
    const [busy, setBusy] = useState(false);
    const [step, setStep] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);
    const [guestReloadRequired, setGuestReloadRequired] = useState<'read-only' | 'editable' | null>(null);
    const guestReopened = useRef(false);
    const [reconciliationRequired, setReconciliationRequired] = useState(false);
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
        // No guest copy was found, so the diary is already mounted below.
        let admitted = false;
        const settle = (state: Presence) => { admitted = state === 'absent'; setPresence(state); };
        const inspect = async () => {
            const ticket = ++probe;
            if (!owner) {
                if (alive) settle('unreadable');
                return;
            }
            try {
                const value = await get<unknown>(guestKindeAccountEscrowStorageKey(owner));
                if (!alive || ticket !== probe) return;
                const accountKey = 'logbook:v2:' + owner;
                const rawAccount = await get<unknown>(accountKey);
                if (!alive || ticket !== probe) return;
                if (value === undefined) {
                    const guest = await get<unknown>('logbook:v2:guest');
                    if (!alive || ticket !== probe) return;
                    if (readBrowserValueStrict('logbook:v2:guest:kinde-transfer-intent') !== null) {
                        completed.current = false; settle('guest-handoff-unresolved'); return;
                    }
                    if (guest !== undefined) {
                        completed.current = false; settle(isGuestDeletionRequested() ? 'guest-deletion-unfinished' : 'guest-archive-unresolved'); return;
                    }
                } else if (typeof value !== 'string' || !value.startsWith('tlb-sealed:v1:')) {
                    throw new LocalCiphertextError();
                }
                // An archive that appears after admission was created by this
                // same diary: with no guest copy there is still nothing to import.
                if (value === undefined && (rawAccount === undefined || admitted)) {
                    completed.current = false; settle('absent'); return;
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
                    const { inspectOnlineGuestLocalAdmission } = await import('../../lib/sync/onlineGuestImport');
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
                    settle(state);
                } finally { grant?.release(); }
            } catch {
                if (alive && ticket === probe) {
                    completed.current = false;
                    settle('unreadable');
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
            setReconciliationRequired(false);
            setRestartOffer(null);
            setTransferCompleted(false);
            setFailed(running.current);
            if (running.current) return;
            // Repeat the check behind the open diary: hiding it would close
            // the editor in use every time the user comes back to the app.
            if (!admitted) setPresence('checking');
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
        window.addEventListener('offline', recheck);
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
    }, [owner, view.generation]);

    const canInspectOnlineGuest = !restartOffer && (failed || reconciliationRequired);

    const run = useCallback((action: 'resume' | 'guest-recovery' | 'guest-reopen' | 'restart') => {
        if (running.current || guestReopened.current || !principal || !owner
            || ((action === 'resume' || action === 'restart') && presence !== 'escrow-present')
            || (action === 'guest-reopen' && presence !== 'guest-archive-unresolved')
            || (action === 'guest-recovery' && !(canInspectOnlineGuest || presence === 'guest-source-changed'))
            || (action === 'restart' && restartOffer?.generation !== view.generation)) return;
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
        if (action === 'resume' || action === 'restart') setReconciliationRequired(false);
        setInterrupted(false);
        setRestartOffer(null);
        setStep('Verifica dell’account e dei dati…');
        void (async () => {
            if (!current()) throw new Error('Sessione cambiata.');
            if (action === 'guest-recovery' || action === 'guest-reopen') {
                if (action === 'guest-reopen') await reopenUnlinkedGuestDiary(sameSession);
                else await reopenKindeOnlineGuestViewForReconciliation({ expected: pinned, stillCurrent: sameSession });
                guestReopened.current = true;
                if (active.current) setGuestReloadRequired(action === 'guest-reopen' ? 'editable' : 'read-only');
                reloadDocument();
                return;
            }
            const { runKindeOnlineGuestImport } = await import('../../lib/auth/kindeOnlineFitnessReadiness');
            if (!current()) throw new Error('Sessione cambiata.');
            setStep('Trasferimento dei dati e verifica del salvataggio…');
            const result = await runKindeOnlineGuestImport({ expected: pinned, stillCurrent: current,
                ...(action === 'restart' && restartOffer ? { restart: restartOffer.witness } : {}) });
            if (!current()) return;
            if (result.kind === 'replacement-confirmation-required') {
                setRestartOffer({ generation, witness: result.witness });
                return;
            }
            if (result.kind === 'receipt-recovery-required') {
                setReconciliationRequired(true);
                setFailed(true);
                return;
            }
            setStep('Verifica dei dati trasferiti…');
            await retireVerifiedGuestCopy(owner, pinned.uid, current);
            if (!current()) return;
            completed.current = true;
            setTransferCompleted(true);
            setPresence(result.kind === 'account-no-import-required' ? 'account-no-import-required' : 'account-import-complete');
        })().catch(error => {
            if (!current()) return;
            if (error instanceof LocalCiphertextError && action !== 'guest-reopen') {
                // A missing/corrupt encrypted guest is not a retryable
                // transport error and must not reopen an import action.
                setReconciliationRequired(false);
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
    }, [principal, owner, presence, canInspectOnlineGuest, restartOffer, view.generation, reloadDocument]);

    useEffect(() => {
        if (presence !== 'escrow-present' || busy || failed || restartOffer || transferCompleted || interrupted) return;
        if (autoResumed.current || running.current) return;
        autoResumed.current = true;
        run('resume');
        // Ordinary resume is automatic after a valid account session; Riprendi
        // remains only after an interruption or an unresolved receipt.
    }, [presence, busy, failed, restartOffer, transferCompleted, interrupted, run]);

    if (guestReloadRequired) {
        return <section aria-label="Diario senza account">
            <p role="status">{guestReloadRequired === 'editable' ? 'Ricarica la pagina per aprire il diario.'
                : 'Ricarica la pagina per rileggere il diario. Per ora non potrai modificarlo.'}</p>
            <button type="button" className="btn btn-primary" onClick={reloadDocument}>
                Ricarica e apri il diario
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
    return <section aria-label="Trasferimento del diario" aria-busy={busy}>
        {presence === 'guest-archive-unresolved' || presence === 'guest-deletion-unfinished'
            ? <h3>C’è un altro diario su questo dispositivo</h3>
            : <>
                <h3>Trasferisci i tuoi progressi</h3>
                <p>Il diario resta su questo dispositivo finché il trasferimento non è confermato.</p>
            </>}
        {presence === 'checking' && <p role="status">Controllo dei dati…</p>}
        {presence === 'unreadable' && <p role="alert">Non è possibile verificare se il diario è
            stato trasferito, quindi quello dell’account resta chiuso. Ricarica la pagina e non
            cancellare i dati del browser.</p>}
        {presence === 'guest-source-changed' && <>
            <p role="alert">Il diario su questo dispositivo è cambiato dopo la registrazione e non può essere trasferito. Puoi riaprirlo per leggerlo.</p>
            {busy && <p role="status">{step}</p>}
            {failed && <p role="alert">Non è stato possibile riaprire il diario. Non è stato cancellato: riprova.</p>}
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run('guest-recovery')}>
                Riapri il diario senza account (sola lettura)
            </button>
        </>}
        {presence === 'guest-handoff-unresolved' && <p role="alert">
            Il diario non è stato trasferito. Torna al diario senza account e riprendi o annulla
            la registrazione.
        </p>}
        {presence === 'guest-archive-unresolved' && <>
            <p role="alert">È un diario usato senza account. Non è stato cancellato, ma finché c’è
                quello dell’account resta chiuso.</p>
            <p>Puoi riaprirlo ed esportare ciò che vuoi tenere. Per tornare all’account premi Esci dal
                diario e poi accedi. Attenzione: uscendo, il diario di questo dispositivo viene
                eliminato e non passa all’account.</p>
            {busy && <p role="status">{step}</p>}
            {failed && <p role="alert">Non è stato possibile riaprire il diario. Non è stato
                cancellato: chiudi le altre schede di TheLogBook e riprova. Se succede ancora, chiedi
                assistenza e non cancellare i dati del browser.</p>}
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run('guest-reopen')}>
                Riapri il diario senza account
            </button>
        </>}
        {presence === 'guest-deletion-unfinished' && <p role="alert">Avevi scelto di uscire dal diario
            usato senza account, ma la sua eliminazione non è finita. Finché non lo è, il diario
            dell’account resta chiuso. Per completarla esci dall’account e premi «Continua senza
            account»: si aprirà un diario vuoto.</p>}
        {presence === 'escrow-present' && <>
            <p role="status">Il trasferimento non è ancora completo. Il diario è ancora su questo dispositivo.</p>
            {busy && <p role="status" aria-live="polite">{step}</p>}
            {failed && <p role="alert">Il trasferimento non è confermato. Il diario è ancora su
                questo dispositivo: riprova.</p>}
            {reconciliationRequired && (
                <p role="alert">Non sappiamo ancora se i dati sono arrivati nell’account. Controlla la
                    connessione e premi «Riprendi il trasferimento». Finché non è completato non
                    uscire dall’account e non cancellare i dati del browser.</p>
            )}
            {canInspectOnlineGuest && (
                <button type="button" className="btn" disabled={busy} onClick={() => run('guest-recovery')}>
                    Riapri il diario senza account (sola lettura)
                </button>
            )}
            {restartOffer?.generation === view.generation && <>
                <p role="status">Il primo trasferimento non è riuscito e nell’account non c’è ancora nulla. Il diario è intatto su questo dispositivo: puoi trasferirlo di nuovo.</p>
                <button type="button" className="btn btn-primary" disabled={busy}
                    onClick={() => run('restart')}>Trasferisci di nuovo</button>
            </>}
            {(interrupted || failed || reconciliationRequired)
                && (!restartOffer || restartOffer.generation !== view.generation) && (
                <button type="button" className="btn btn-primary" disabled={busy}
                    onClick={() => { autoResumed.current = true; run('resume'); }}>Riprendi il trasferimento</button>
            )}
        </>}
        <details className="auth-details">
            <summary className="disclosure-summary">Gestione dell’account</summary>
            {management}
        </details>
    </section>;
}
