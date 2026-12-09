import equal from 'fast-deep-equal';
import { useAppStore } from '../../store/useAppStore';
import { writeBrowserValue } from '../sync/browserStorage';
import { completionForReadback } from '../sync/guestKindeAccountCompletionRecord';
import { guestKindeReconciliationBatchForRecovery } from '../sync/guestKindeReconciliationBatch';
import { validateLocalEnvelope, type LocalEnvelope } from '../sync/localEnvelopeValidation';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import { lockVault } from '../sync/secureArchiveSession';
import { invalidateSession, type SessionSnapshot } from '../sync/session';
import { readTabSnapshotState } from '../sync/tabSnapshotCausality';
import { KindeCandidateBoundaryError } from './kindeCandidateClient';

/**
 * Only after the same locked invocation has re-attested a complete D1
 * readback. Persist completion BEFORE the single mode flag pivot so a crash
 * between them can recover without repeating the commit or losing guest data.
 */
export async function finalizeAndSelectReconciledGuestAccount({
    account, source, guestSession, originalEscrowDigest, current, assertWitnesses,
}: {
    account: LocalEnvelope;
    source: LocalEnvelope;
    guestSession: SessionSnapshot;
    originalEscrowDigest: string;
    current: () => boolean;
    assertWitnesses: (expected: LocalEnvelope) => Promise<void>;
}): Promise<void> {
    const marker = guestKindeReconciliationBatchForRecovery(account);
    const proof = account.guestKindeReconciliationProof;
    const original = account.guestKindeD1Acknowledgement;
    const imported = account.guestKindeImport;
    const ramIsClean = () => {
        const state = useAppStore.getState();
        const tab = readTabSnapshotState(guestSession);
        return !state.localPersistenceBlocked && !state.syncing && state.dataOwner === 'guest'
            && !!state.userData && state.localWorkout === null && !!tab && !tab.dirty
            && equal(tab.base, state.userData) && equal(source.data, state.userData);
    };
    if (!current() || !ramIsClean() || !marker || marker.verifiedRevision === undefined
        || marker.verifiedRevision !== marker.receiptRevision || !original || !imported || !proof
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
            reconciliation: { batchId: marker.batchId, d1Revision: marker.verifiedRevision,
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
    writeBrowserValue('logbook_is_guest', 'false');
    invalidateSession();
    lockVault('guest');
    useAppStore.getState().resetStore({ force: true });
}
