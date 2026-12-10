import equal from 'fast-deep-equal';
import { useAppStore } from '../../store/useAppStore';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { sanitizeDocumentValues } from '../utils/object';
import { guestKindeAccountBasisDigest, parseGuestKindeReconciliationProof, type GuestKindeCurrentCheckpointProof } from '../sync/guestKindeReconciliationProof';
import { writeBrowserValue } from '../sync/browserStorage';
import { completionForReadback } from '../sync/guestKindeAccountCompletionRecord';
import { guestKindeReconciliationBatchForRecovery } from '../sync/guestKindeReconciliationBatch';
import { validateLocalEnvelope, type LocalEnvelope } from '../sync/localEnvelopeValidation';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import { lockVault } from '../sync/secureArchiveSession';
import { invalidateSession, type SessionSnapshot } from '../sync/session';
import { readTabSnapshotState } from '../sync/tabSnapshotCausality';
import { KindeCandidateBoundaryError } from './kindeCandidateClient';

function guestRamIsClean(source: LocalEnvelope, guestSession: SessionSnapshot): boolean {
    const state = useAppStore.getState();
    const tab = readTabSnapshotState(guestSession);
    return !state.localPersistenceBlocked && !state.syncing && state.dataOwner === 'guest'
        && !!state.userData && state.localWorkout === null && !!tab && !tab.dirty
        && equal(tab.base, state.userData) && equal(source.data, state.userData);
}

function selectAccountMode(): void {
    writeBrowserValue('logbook_is_guest', 'false');
    invalidateSession();
    lockVault('guest');
    useAppStore.getState().resetStore({ force: true });
}

type CompletionScope = {
    account: LocalEnvelope;
    source: LocalEnvelope;
    guestSession: SessionSnapshot;
    originalEscrowDigest: string;
    current: () => boolean;
    assertWitnesses: (expected: LocalEnvelope) => Promise<void>;
};

/**
 * Only after the same locked invocation has re-attested a complete D1
 * readback. Persist completion BEFORE the single mode flag pivot so a crash
 * between them can recover without repeating the commit or losing guest data.
 */
export async function finalizeAndSelectReconciledGuestAccount({
    account, source, guestSession, originalEscrowDigest, current, assertWitnesses,
}: CompletionScope): Promise<void> {
    const marker = guestKindeReconciliationBatchForRecovery(account);
    const proof = account.guestKindeReconciliationProof;
    const original = account.guestKindeD1Acknowledgement;
    const imported = account.guestKindeImport;
    const ramIsClean = () => guestRamIsClean(source, guestSession);
    if (!current() || !ramIsClean() || !marker || marker.verifiedRevision === undefined
        || marker.receiptRevision === undefined || marker.verifiedRevision < marker.receiptRevision
        || !original || !imported || !proof
        || proof.guestCiphertextDigest === originalEscrowDigest || account.pending.length || account.cloudflareDelivery
        || account.cloudIntegrityFence || account.cloudflareReplicaClaim
        || account.cloudflareReplicaRetirement || account.cloudflareReplicaCancellation) {
        throw new KindeCandidateBoundaryError();
    }
    await assertWitnesses(account);
    let next = account;
    if (!account.guestKindeCompletion) {
        const completion = completionForReadback({
            imported, ack: original, guestCiphertextDigest: originalEscrowDigest,
            documentCount: Object.keys(account.syncMetaByDocument).length,
            reconciliation: { batchId: marker.batchId, d1Revision: marker.receiptRevision,
                ...(marker.verifiedRevision > marker.receiptRevision ? { readbackRevision: marker.verifiedRevision } : {}),
                lastSeq: marker.lastSeq, guestCiphertextDigest: proof.guestCiphertextDigest },
        });
        const { guestKindeReconciliationBatch: _pending, ...rest } = account;
        next = { ...rest, guestKindeCompletion: completion, revision: account.revision + 1 };
        validateLocalEnvelope(next, account.owner);
        await updateArchiveRecord<LocalEnvelope>(account.owner, raw => {
            if (!current() || !ramIsClean() || !equal(validateLocalEnvelope(raw, account.owner), account)) {
                throw new KindeCandidateBoundaryError();
            }
            return next;
        });
    } else if (account.guestKindeCompletion.guestCiphertextDigest !== originalEscrowDigest
        || account.guestKindeCompletion.reconciliation?.batchId !== marker.batchId) {
        throw new KindeCandidateBoundaryError();
    }
    await assertWitnesses(next);
    if (!current() || !ramIsClean()) throw new KindeCandidateBoundaryError();
    selectAccountMode();
}

/**
 * A stale tab may reseal identical business. No new semantic operation or
 * receipt exists in that case. The caller has just authenticated the original
 * complete D1 checkpoint again; retain the new guest digest separately.
 */
export async function finalizeEquivalentGuestAccount({
    account, source, guestSession, originalEscrowDigest, current, assertWitnesses,
    originalBusiness, checkpoint,
}: CompletionScope & { originalBusiness: UserData; checkpoint: GuestKindeCurrentCheckpointProof }): Promise<void> {
    const proof = account.guestKindeReconciliationProof;
    const ack = account.guestKindeD1Acknowledgement;
    const imported = account.guestKindeImport;
    const ramIsClean = () => guestRamIsClean(source, guestSession);
    const canonical = (data: UserData) => sanitizeDocumentValues(UserDataSchema.parse({
        ...data, legalConsent: account.data.legalConsent,
    }) as UserData);
    if (!current() || !ramIsClean() || !proof || !ack || !imported
        || proof.coverage !== 'complete' || proof.d1Revision !== ack.revision
        || checkpoint.revision !== ack.revision || checkpoint.originalSuccessor || !equal(proof.currentCheckpoint, checkpoint)
        || checkpoint.comparison.kind !== 'no-collisions'
        || checkpoint.comparison.independentGuestChanges !== 0 || checkpoint.comparison.alreadyPresentInCloud !== 0
        || proof.guestCiphertextDigest === originalEscrowDigest
        || !equal(canonical(originalBusiness), canonical(source.data))
        || !equal(canonical(originalBusiness), canonical(account.data))
        || !equal(canonical(account.baseline), canonical(account.data))
        || account.pending.length || account.cloudflareDelivery || account.guestKindeReconciliationBatch
        || account.cloudIntegrityFence || account.cloudflareReplicaClaim
        || account.cloudflareReplicaRetirement || account.cloudflareReplicaCancellation
        || account.retiredReplicaConflictCapsule || account.retiredReplicaTransferDraft
        || account.data.activeWorkout || source.data.activeWorkout) {
        throw new KindeCandidateBoundaryError();
    }
    await assertWitnesses(account);
    let next = account;
    if (!account.guestKindeCompletion) {
        const revision = account.revision + 1;
        if (!Number.isSafeInteger(revision)) throw new KindeCandidateBoundaryError();
        const completion = completionForReadback({
            imported, ack, guestCiphertextDigest: originalEscrowDigest,
            documentCount: checkpoint.documentCount, equivalentGuestCiphertextDigest: proof.guestCiphertextDigest,
        });
        next = { ...account, guestKindeCompletion: completion, revision };
        // Refresh the historical basis so an interrupted browser pivot can
        // repeat the authenticated readback, not infer success from the flag.
        next.guestKindeReconciliationProof = parseGuestKindeReconciliationProof({
            ...proof, accountRevision: revision, accountDigest: await guestKindeAccountBasisDigest(next),
        }, account.owner);
        validateLocalEnvelope(next, account.owner);
        await updateArchiveRecord<LocalEnvelope>(account.owner, raw => {
            if (!current() || !ramIsClean() || !equal(validateLocalEnvelope(raw, account.owner), account)) {
                throw new KindeCandidateBoundaryError();
            }
            return next;
        });
    } else if (account.guestKindeCompletion.equivalentGuestCiphertextDigest !== proof.guestCiphertextDigest
        || account.guestKindeCompletion.guestCiphertextDigest !== originalEscrowDigest) {
        throw new KindeCandidateBoundaryError();
    }
    await assertWitnesses(next);
    if (!current() || !ramIsClean()) throw new KindeCandidateBoundaryError();
    selectAccountMode();
}
