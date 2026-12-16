import equal from 'fast-deep-equal';
import { get, getMany } from 'idb-keyval';
import { useAppStore } from '../../store/useAppStore';
import { findPendingAccountDeletion } from '../sync/accountGate';
import { readBrowserValueStrict, writeBrowserValue } from '../sync/browserStorage';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { isGuestKindeTransferHealthConsentClear, inspectGuestKindeSourceCiphertextStatus } from '../sync/guestKindeSourceCiphertext';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { guestKindeAccountEscrowStorageKey } from '../sync/guestKindeAccountEscrowRecord';
import type { GuestKindeHandoffRecord } from '../sync/guestKindeHandoffRecord';
import { userOwner } from '../sync/owner';
import { readLocal } from '../sync/localArchiveBootstrap';
import { isKindeAccountLocalFitnessClear } from '../sync/kindeOwnerLocalFitnessFence';
import { validateLocalEnvelope, type LocalEnvelope } from '../sync/localEnvelopeValidation';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import {
    guestKindeAccountBasisDigest, guestKindeProofDigest, parseGuestKindeReconciliationProof,
    type GuestKindeReconciliationProof,
} from '../sync/guestKindeReconciliationProof';
import { SEALED_LOCAL_PREFIX } from '../sync/secureArchiveCipher';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { lockVault, readVaultControl, unlockVaultForOwner } from '../sync/secureArchiveSession';
import {
    activateGuestSession, captureSession, GUEST_REVOCATION_KEY,
    GUEST_SESSION_KEY, invalidateSession, isActiveGuestSession, isCurrentSession,
} from '../sync/session';
import { computeKindeGuestHandoffSourceDigest } from './kindeCandidateGuestTransferHandoff';
import { readKindeGuestTransferIntentForModeRecovery,
    type KindeGuestTransferIntent } from './kindeCandidateGuestTransferIntent';
import { captureKindeCandidateSessionFence, KindeCandidateBoundaryError, readPinnedKindeFitnessAccess } from './kindeCandidateClient';
import { createGuestKindeD1ReadFence } from './kindeCandidateGuestTransferD1ReadFence';
import { inspectKindeGuestImportD1Readback } from './kindeCandidateGuestTransferD1Readback';
import { assertGuestTransferSessionWitness } from './kindeCandidateGuestTransferPreflight';
import { isKindeSessionDeadlineCurrent } from './kindeCandidateSessionDeadline';

const GUEST = 'logbook:v2:guest';
const MAX_GUEST_CIPHERTEXT_LENGTH = 64 * 1024 * 1024;

type GuestModeRecovery = Readonly<{
    kind: 'original-guest-mode-restored-reload-required';
    generation: string;
    intentId: string;
}>;

type DivergentGuestProof = {
    handoff: GuestKindeHandoffRecord;
    accountKey: string;
    accountBytes: string | undefined;
    escrowKey: string;
    escrowBytes: string;
};

type PrepareDivergentGuest = (
    intent: KindeGuestTransferIntent, guestBytes: string, current: () => boolean,
) => Promise<DivergentGuestProof>;

/**
 * Candidate ONLY: recover the ORIGINAL guest view after an interrupted mode
 * change, even without a Kinde cookie. The original guest session generation,
 * health consent, vault and authenticated handoff marker must all survive.
 *
 * The reservation MUST remain present: it freezes synchronous device drafts
 * while the immutable guest handoff freezes IndexedDB business writes.
 * Recovery never clears either marker, sends data to D1, or claims account
 * consent. Guest mode remains read-only until an explicit, separately verified
 * cancellation or account import resolution.
 */
export async function reopenOriginalKindeGuestViewCandidate({
    stillCurrent = () => true,
}: { stillCurrent?: () => boolean } = {}): Promise<GuestModeRecovery> {
    return reopenGuestView(stillCurrent);
}

/**
 * Explicit recovery after a verified import prefix. Only the original guest
 * mode is reopened, with the reservation and handoff still freezing writes.
 * A local ACK or a cached UI result is insufficient to prepare this route.
 */
export async function reopenKindeGuestViewForReconciliation({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: Parameters<typeof inspectKindeGuestImportD1Readback>[0]): Promise<GuestModeRecovery> {
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    return reopenGuestView(fence.stillCurrent, async (intent, guestBytes, modeCurrent) => {
        const owner = userOwner(expected.uid);
        const accountKey = 'logbook:v2:' + owner;
        const escrowKey = guestKindeAccountEscrowStorageKey(owner);
        const [accountBytes, escrowBytes] = await getMany<unknown>([accountKey, escrowKey]);
        if (!modeCurrent() || typeof accountBytes !== 'string'
            || typeof escrowBytes !== 'string') throw new KindeCandidateBoundaryError();
        const readback = createGuestKindeD1ReadFence(
            () => modeCurrent() && isKindeAccountLocalFitnessClear(owner, expected.healthConsentRevision),
            send,
        );
        const proof = await inspectKindeGuestImportD1Readback({
            expected, stillCurrent: readback.current, send: readback.send, browserCookies,
        });
        if (proof.kind !== 'account-prefix-confirmed-guest-diverged'
            && proof.kind !== 'account-readback-confirmed-guest-diverged') {
            throw new KindeCandidateBoundaryError();
        }
        await assertGuestTransferSessionWitness(intent, expected,
            { ...fence, stillCurrent: readback.current }, readback.send);
        const grant = await unlockVaultForOwner(owner, readback.current);
        try {
            const escrow = await readGuestKindeAccountEscrow(owner);
            const account = await readLocal(owner);
            const ack = account?.guestKindeD1Acknowledgement;
            if (!readback.current() || !grant.isCurrent() || !escrow || !account || !ack
                || escrow.handoff.intentId !== intent.id || escrow.uid !== expected.uid
                || ack.intentId !== intent.id || ack.revision !== proof.revision) {
                throw new KindeCandidateBoundaryError();
            }
            const current = () => readback.current() && grant.isCurrent();
            const snapshot = await storeGuestReadbackProof({
                owner, account, guestBytes, accountKey, accountBytes, escrowKey, escrowBytes,
                current, csrfToken: fence.csrfToken,
                coverage: proof.kind === 'account-prefix-confirmed-guest-diverged' ? 'prefix' : 'complete',
                uid: expected.uid, intentId: intent.id, batchId: ack.batchId, d1Revision: ack.revision,
            });
            return { handoff: escrow.handoff, accountKey, accountBytes: snapshot, escrowKey, escrowBytes };
        } finally {
            grant.release();
        }
    });
}

/**
 * P4 can reopen the locally authenticated guest copy without claiming that
 * any account delivery succeeded. No P3 readback, ADK, receipt, or writer is
 * involved. The original guest reservation and handoff keep it read-only.
 */
export async function reopenKindeOnlineGuestCopy({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: Parameters<typeof inspectKindeGuestImportD1Readback>[0]): Promise<GuestModeRecovery> {
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    return reopenGuestView(fence.stillCurrent, async (intent, guestBytes, modeCurrent) => {
        const owner = userOwner(expected.uid);
        const accountKey = 'logbook:v2:' + owner;
        const escrowKey = guestKindeAccountEscrowStorageKey(owner);
        const [accountBytes, escrowBytes] = await getMany<unknown>([accountKey, escrowKey]);
        let deadline: Awaited<ReturnType<typeof readPinnedKindeFitnessAccess>>['sessionDeadline'] | undefined;
        const accessCurrent = () => modeCurrent() && navigator.onLine !== false
            && (!deadline || isKindeSessionDeadlineCurrent(deadline))
            && isKindeAccountLocalFitnessClear(owner, expected.healthConsentRevision);
        if (!accessCurrent() || (accountBytes !== undefined && typeof accountBytes !== 'string')
            || typeof escrowBytes !== 'string') throw new KindeCandidateBoundaryError();
        const access = await readPinnedKindeFitnessAccess({ expected, stillCurrent: accessCurrent, send, browserCookies });
        if (access.recoveryGeneration === undefined) throw new KindeCandidateBoundaryError();
        deadline = access.sessionDeadline;
        await assertGuestTransferSessionWitness(intent, expected, { ...fence, stillCurrent: accessCurrent }, send);
        const grant = await unlockVaultForOwner(owner, accessCurrent);
        try {
            const current = () => accessCurrent() && grant.isCurrent();
            const escrow = await readGuestKindeAccountEscrow(owner);
            if (!current() || !escrow || escrow.uid !== expected.uid
                || escrow.handoff.intentId !== intent.id
                || escrow.handoff.consentRevision !== expected.healthConsentRevision
                || escrow.handoff.fenceEpoch !== expected.fenceEpoch
                || await inspectGuestKindeSourceCiphertextStatus(escrow.guestCiphertextDigest, current) !== 'changed-requires-new-choice') {
                throw new KindeCandidateBoundaryError();
            }
            const latestAccess = await readPinnedKindeFitnessAccess({ expected, stillCurrent: current, send, browserCookies });
            if (!current() || latestAccess.recoveryGeneration !== access.recoveryGeneration
                || !equal(latestAccess.legalConsent, access.legalConsent)
                || !equal(await getMany<unknown>([GUEST, accountKey, escrowKey]), [guestBytes, accountBytes, escrowBytes])
                || !current()) throw new KindeCandidateBoundaryError();
            return { handoff: escrow.handoff, accountKey, accountBytes, escrowKey, escrowBytes };
        } finally { grant.release(); }
    });
}

async function storeGuestReadbackProof({
    owner, account, guestBytes, accountKey, accountBytes, escrowKey, escrowBytes, current,
    csrfToken, coverage, uid, intentId, batchId, d1Revision,
}: Pick<GuestKindeReconciliationProof, 'uid' | 'intentId' | 'batchId' | 'd1Revision' | 'coverage'> & {
    owner: string;
    account: LocalEnvelope;
    guestBytes: string;
    accountKey: string;
    accountBytes: string;
    escrowKey: string;
    escrowBytes: string;
    current: () => boolean;
    csrfToken: string;
}): Promise<string> {
    const [guestCiphertextDigest, escrowCiphertextDigest, sessionDigest, existingBasis] = await Promise.all([
        guestKindeProofDigest(guestBytes), guestKindeProofDigest(escrowBytes),
        guestKindeProofDigest(csrfToken), guestKindeAccountBasisDigest(account),
    ]);
    const candidate = {
        format: 1 as const, uid, intentId, batchId, d1Revision, coverage,
        guestCiphertextDigest, escrowCiphertextDigest, sessionDigest,
        accountRevision: account.revision, accountDigest: existingBasis,
    };
    const reused = equal(account.guestKindeReconciliationProof, candidate);
    const revision = reused ? account.revision : account.revision + 1;
    const evidence = parseGuestKindeReconciliationProof({
        ...candidate, accountRevision: revision,
        accountDigest: reused ? existingBasis : await guestKindeAccountBasisDigest(account, revision),
    }, owner);

    const archiveKeys = [GUEST, accountKey, escrowKey];
    if (!equal(await getMany<unknown>(archiveKeys), [guestBytes, accountBytes, escrowBytes])
        || !current()) throw new KindeCandidateBoundaryError();
    if (reused) return accountBytes;
    await updateArchiveRecord<LocalEnvelope>(owner, raw => {
        if (!current() || !raw || !equal(validateLocalEnvelope(raw, owner), account)) {
            throw new KindeCandidateBoundaryError();
        }
        // Only append historical observation metadata. The import, receipts,
        // pending journal and business data retain their exact prior meaning.
        return { ...raw, revision, guestKindeReconciliationProof: evidence };
    });

    const [guest, accountAfter, escrow] = await getMany<unknown>(archiveKeys);
    const saved = await readLocal(owner);
    if (!equal(await getMany<unknown>(archiveKeys), [guest, accountAfter, escrow])
        || !current() || guest !== guestBytes || escrow !== escrowBytes || typeof accountAfter !== 'string'
        || !equal(saved, { ...account, revision, guestKindeReconciliationProof: evidence })) {
        throw new KindeCandidateBoundaryError();
    }
    return accountAfter;
}

async function reopenGuestView(
    stillCurrent: () => boolean, prepareDivergent?: PrepareDivergentGuest,
): Promise<GuestModeRecovery> {
    return withGuestLifecycleLock(async () => {
        const accountModeCurrent = () => stillCurrent()
            && readBrowserValueStrict('logbook_is_guest') === 'false'
            && readBrowserValueStrict(GUEST_REVOCATION_KEY) === null
            && isGuestKindeTransferHealthConsentClear()
            && findPendingAccountDeletion() === null;
        const ramIsEmpty = () => {
            const state = useAppStore.getState();
            return state.userData === null && state.localWorkout === null
                && !state.localPersistenceBlocked && !state.syncing;
        };
        if (!accountModeCurrent()) {
            throw new Error('Ripresa ospite non verificabile: archivi preservati.');
        }
        const generation = readBrowserValueStrict(GUEST_SESSION_KEY);
        const intent = readKindeGuestTransferIntentForModeRecovery();
        if (!intent || intent.mode !== 'register'
            || intent.source.guestGeneration !== generation
            || intent.source.guestConsentMarker !== readBrowserValueStrict(
                'logbook:v2:guest:health-consent-withdrawal',
            )) {
            throw new Error('Prenotazione originale non verificabile: archivi preservati.');
        }
        const raw = await get<unknown>(GUEST);
        if (!accountModeCurrent() || !generation || !/^[0-9a-f]{32}$/.test(generation)
            || readBrowserValueStrict(GUEST_SESSION_KEY) !== generation
            || !equal(readKindeGuestTransferIntentForModeRecovery(), intent)
            || typeof raw !== 'string' || !raw.startsWith(SEALED_LOCAL_PREFIX)
            || raw.length > MAX_GUEST_CIPHERTEXT_LENGTH
            || !ramIsEmpty()) {
            throw new Error('Archivio o sessione ospite non verificabili: nessun ripristino.');
        }

        const divergent = prepareDivergent
            ? await prepareDivergent(intent, raw, accountModeCurrent) : null;
        const sameArchives = async () => {
            if (!divergent) return (await get<unknown>(GUEST)) === raw;
            const latest = await getMany<unknown>([GUEST, divergent.accountKey, divergent.escrowKey]);
            return equal(latest, [raw, divergent.accountBytes, divergent.escrowBytes]);
        };
        if (divergent && (!(await sameArchives()) || !accountModeCurrent() || !ramIsEmpty()
            || readBrowserValueStrict(GUEST_SESSION_KEY) !== generation
            || !equal(readKindeGuestTransferIntentForModeRecovery(), intent))) {
            throw new KindeCandidateBoundaryError();
        }

        // If this single-key write completes and the process crashes, main.tsx
        // will authenticate the original guest key before showing any health
        // data; no new generation is created. If verification fails here,
        // restore the previous mode without touching either ciphertext.
        writeBrowserValue('logbook_is_guest', 'true');
        let grant: Awaited<ReturnType<typeof createAndMigrateVault>> | null = null;
        try {
            // Session capture reads browser storage and can fail after the
            // mode write. It must be covered by the same rollback boundary.
            activateGuestSession(generation);
            const session = captureSession();
            const current = () => stillCurrent() && session.owner === 'guest'
                && session.guestSessionId === generation
                && isCurrentSession(session) && isActiveGuestSession()
                && isGuestKindeTransferHealthConsentClear()
                && findPendingAccountDeletion() === null
                && equal(readKindeGuestTransferIntentForModeRecovery(), intent);
            if (!current()) throw new Error('Generazione ospite non più attiva.');
            grant = divergent ? await unlockVaultForOwner('guest', current)
                : await createAndMigrateVault('guest', current);
            if (!current() || !grant.isCurrent()) {
                throw new Error('Chiave ospite non più attiva.');
            }
            const control = readVaultControl('guest');
            const local = await readLocal('guest');
            const marker = local?.guestKindeHandoff;
            if (!current() || !grant.isCurrent() || !control
                || control.phase !== 'active' || !local || !marker
                || marker.guestGeneration !== generation
                || marker.vaultEpoch !== control.epoch
                || marker.guestConsentMarker !== (session.consentMarker ?? null)
                || (divergent
                    ? local.revision <= marker.stagedRevision || !equal(marker, divergent.handoff)
                    : marker.stagedRevision !== local.revision)
                || marker.intentId !== intent.id
                || marker.sourceRevision !== intent.source.sourceRevision
                || marker.vaultEpoch !== intent.source.vaultEpoch
                || marker.guestConsentMarker !== intent.source.guestConsentMarker) {
                throw new Error('Trasferimento ospite non autenticabile.');
            }

            // An advanced archive is authenticated against the original
            // handoff and stable ciphertext, not the digest of old business.
            const intactOriginal = divergent !== null || await computeKindeGuestHandoffSourceDigest(
                local, marker.sourceRevision,
            ) === marker.sourceDigest;
            const last = await readLocal('guest');
            const archivesStillMatch = await sameArchives();
            if (!current() || !grant.isCurrent() || !intactOriginal
                || !equal(last, local) || !archivesStillMatch
                || !equal(control, readVaultControl('guest'))
                || !equal(readKindeGuestTransferIntentForModeRecovery(), intent)
                // Never clear data loaded or edited while the async vault
                // checks were in flight, even if both ciphertexts survived.
                || !ramIsEmpty()) {
                throw new Error('Dati ospite cambiati durante il recupero.');
            }
            useAppStore.getState().resetStore({ force: true });
            return {
                kind: 'original-guest-mode-restored-reload-required',
                generation,
                intentId: marker.intentId,
            };
        } catch (error) {
            let rollbackError: unknown = null;
            try { writeBrowserValue('logbook_is_guest', 'false'); }
            catch (rollback) { rollbackError = rollback; }
            invalidateSession();
            lockVault('guest');
            if (rollbackError) {
                throw new AggregateError([error, rollbackError],
                    'Ripresa ospite incompleta: nessun archivio eliminato.');
            }
            throw error;
        } finally {
            grant?.release();
        }
    });
}
