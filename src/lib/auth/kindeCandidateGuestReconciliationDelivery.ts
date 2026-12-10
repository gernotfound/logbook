import equal from 'fast-deep-equal';
import type { CachedGlobalCatalog, LegalConsent } from '../../types';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { validateLocalEnvelope } from '../sync/localEnvelopeValidation';
import { readLocal } from '../sync/localArchiveBootstrap';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import { readAuthenticatedCloudflareCheckpoint } from '../sync/cloudReplicaCheckpoint';
import { acquireCloudflareAccountKeyCandidate } from '../sync/cloudflareAccountKeyCandidate';
import { reconcileCloudflareDeliveryReceiptOnly, resumeCloudflareDelivery } from '../sync/cloudReplicaDurableDelivery';
import { CloudReplicaTransportError, createCloudflareReplicaTransport } from '../sync/cloudReplicaTransport';
import { guestKindeReconciliationBatchForRecovery, materializeGuestKindeAccountCheckpoint,
    prepareUncommittedGuestKindeReplacement } from '../sync/guestKindeReconciliationBatch';
import { guestKindeCheckpointDigest } from '../sync/guestKindeReconciliationProof';
import { normalizeGuestImportReadbackBusiness } from '../sync/guestKindeImportBusinessEquivalence';
import { projectDocuments } from '../sync/documentProjection';
import { parseSyncMeta } from '../sync/semanticProjection';
import { KindeCandidateBoundaryError } from './kindeCandidateClient';

class GuestKindeSubmissionCheckpointAdvanced extends KindeCandidateBoundaryError {}

/**
 * Caller holds the guest lifecycle lock and both authenticated device
 * capabilities. A receipt retires the exact immutable journal. Only primary
 * proof that the old batch cannot commit permits a replacement, which is
 * staged for a separate submission.
 */
export async function resumeGuestKindeReconciliationBatch({
    account, catalog, legalConsent, csrfToken, send, current, assertWitnesses, verifyAccess,
}: {
    account: LocalEnvelope;
    catalog: CachedGlobalCatalog;
    legalConsent: LegalConsent;
    csrfToken: string;
    send: typeof fetch;
    current: () => boolean;
    assertWitnesses: (expected: LocalEnvelope) => Promise<void>;
    verifyAccess: () => Promise<void>;
}): Promise<LocalEnvelope> {
    const marker = guestKindeReconciliationBatchForRecovery(account);
    const original = account.guestKindeD1Acknowledgement;
    const proof = account.guestKindeReconciliationProof;
    const replica = account.replica;
    if (!current() || !marker || !original || !proof?.currentCheckpoint || !replica
        || account.cloudIntegrityFence || account.cloudflareReplicaClaim
        || account.cloudflareReplicaRetirement || account.cloudflareReplicaCancellation
        || account.actorSeq !== marker.lastSeq || account.actorId !== original.replica.slot
        || replica.slot !== original.replica.slot || account.consentRevision !== original.consentRevision
        || replica.replicaId !== original.replica.replicaId || replica.generation !== original.replica.generation
        || (marker.receiptRevision !== undefined && (account.pending.length || account.cloudflareDelivery))
        || !equal(account.data.legalConsent, legalConsent)) throw new KindeCandidateBoundaryError();
    const owner = account.owner;
    const transport = createCloudflareReplicaTransport(send);
    const adk = await acquireCloudflareAccountKeyCandidate({
        expected: { uid: original.uid, fenceEpoch: original.fenceEpoch,
            consentRevision: original.consentRevision },
        purpose: 'recovery-inspect', stillCurrent: current, csrfToken: () => csrfToken, send,
    });
    try {
        const scan = async (revision: number, lastSeq: number, purpose: 'submit' | 'replace' | 'readback') => {
            const before = await transport.control();
            const member = before.replicas[replica.slot];
            if (!current() || before.uid !== original.uid || before.revision < revision
                || before.fenceEpoch !== original.fenceEpoch || before.consentRevision !== original.consentRevision
                || !member || member.status !== 'active' || member.replicaId !== replica.replicaId
                || member.generation !== replica.generation || member.lastSeq !== lastSeq
                || (purpose !== 'readback' && (member.leaseUntilMs !== replica.leaseUntilMs
                    || member.checkpointAtMs !== replica.checkpointAtMs || member.leaseUntilMs <= Date.now()))) {
                throw new KindeCandidateBoundaryError();
            }
            if (purpose === 'submit' && before.revision > revision) throw new GuestKindeSubmissionCheckpointAdvanced();
            if (purpose === 'replace' && before.revision !== revision) throw new KindeCandidateBoundaryError();
            const raw = await transport.scanAll(64 * 1024 * 1024);
            const checkpoint = await readAuthenticatedCloudflareCheckpoint(
                async () => raw, original.uid, adk, original.consentRevision, current,
            );
            await verifyAccess();
            const after = await transport.control();
            if (!current() || !equal(before, after) || checkpoint.revision !== before.revision
                || checkpoint.fenceEpoch !== original.fenceEpoch) throw new KindeCandidateBoundaryError();
            return { checkpoint, raw, control: before };
        };
        let saved = account;
        if (marker.receiptRevision === undefined) {
            const delivery = account.cloudflareDelivery;
            if (!delivery || delivery.batch.batchId !== marker.batchId) throw new KindeCandidateBoundaryError();
            await assertWitnesses(account);
            const submit = () => resumeCloudflareDelivery(owner, adk, transport, csrfToken, current,
                legalConsent, {
                    expectedFenceEpoch: original.fenceEpoch, reconciliationBatchId: marker.batchId,
                    beforeCommit: async batch => {
                        if (!equal(batch, delivery.batch)) throw new KindeCandidateBoundaryError();
                        const { checkpoint } = await scan(marker.baseRevision, original.lastSeq, 'submit');
                        const digest = await guestKindeCheckpointDigest(checkpoint, original.revision);
                        if (digest !== proof.currentCheckpoint!.checkpointDigest) throw new KindeCandidateBoundaryError();
                        await assertWitnesses(account);
                    },
                });
            let outcome: Awaited<ReturnType<typeof reconcileCloudflareDeliveryReceiptOnly>>;
            try {
                outcome = await submit();
            } catch (error) {
                if (!current() || !(error instanceof GuestKindeSubmissionCheckpointAdvanced
                    || (error instanceof CloudReplicaTransportError && error.status === 409))) throw error;
                const status = await transport.commitOutcome(delivery.batch, csrfToken);
                if (!current()) throw new KindeCandidateBoundaryError();
                if (status.outcome === 'committed') {
                    // Primary already proved the commit. A receipt-only
                    // recovery must not submit or rebase the writer again.
                    await verifyAccess();
                    await assertWitnesses(account);
                    outcome = await reconcileCloudflareDeliveryReceiptOnly(owner, adk, transport, current, {
                        trustedLegalConsent: legalConsent, expectedFenceEpoch: original.fenceEpoch,
                        reconciliationBatchId: marker.batchId,
                    });
                } else {
                    if (status.outcome !== 'not-committed' || status.currentRevision <= marker.baseRevision) {
                        throw error;
                    }
                    const { checkpoint, raw, control } = await scan(status.currentRevision, original.lastSeq, 'replace');
                    const next = await prepareUncommittedGuestKindeReplacement({
                        account, verified: checkpoint, scan: raw, control, catalog, adk, current,
                    });
                    await assertWitnesses(account);
                    validateLocalEnvelope(next, owner);
                    await updateArchiveRecord<LocalEnvelope>(owner, stored => {
                        if (!current() || replica.leaseUntilMs <= Date.now()
                            || !equal(validateLocalEnvelope(stored, owner), account)) {
                            throw new KindeCandidateBoundaryError();
                        }
                        return next;
                    });
                    await assertWitnesses(next);
                    return next;
                }
            }
            if (outcome !== 'acknowledged') throw new KindeCandidateBoundaryError();
            const local = await readLocal(owner);
            if (!local || !equal(local.guestKindeD1Acknowledgement, original)
                || local.guestKindeReconciliationBatch?.receiptRevision !== marker.baseRevision + 1
                || local.guestKindeReconciliationBatch?.batchId !== marker.batchId
                || local.pending.length || local.cloudflareDelivery) throw new KindeCandidateBoundaryError();
            saved = local;
        }
        // Every resume, including after a lost response or reload, requires an
        // independent complete scan to distinguish an ACK from recovery success.
        const savedBatch = guestKindeReconciliationBatchForRecovery(saved)!;
        const receiptRevision = savedBatch.receiptRevision!;
        const floor = savedBatch.verifiedRevision ?? receiptRevision;
        const { checkpoint } = await scan(floor, marker.lastSeq, 'readback');
        const wanted = projectDocuments(saved.data, catalog);
        const baseline = projectDocuments(saved.baseline, catalog);
        if (wanted.size !== baseline.size || [...wanted].some(([path, value]) => !equal(value, baseline.get(path)))) {
            throw new KindeCandidateBoundaryError();
        }
        let materialized: Partial<Pick<LocalEnvelope,
            'data' | 'baseline' | 'clock' | 'syncMetaByDocument' | 'completeMonths'>> = {};
        if (checkpoint.revision > floor) {
            const { baseline, clock, syncMetaByDocument, completeMonths } =
                materializeGuestKindeAccountCheckpoint(saved, checkpoint, catalog);
            materialized = { data: baseline, baseline, clock, syncMetaByDocument, completeMonths };
        } else {
            const durable = saved.syncMetaByDocument;
            if (checkpoint.documents.size !== Object.keys(durable).length
                || [...wanted.keys()].some(path => !checkpoint.documents.has(path))) throw new KindeCandidateBoundaryError();
            for (const [path, document] of checkpoint.documents) {
                const target = wanted.get(path) ?? {};
                if (!equal(parseSyncMeta(document.sync), durable[path])
                    || !equal(normalizeGuestImportReadbackBusiness(path, document.business, target), target)) {
                    throw new KindeCandidateBoundaryError();
                }
            }
        }
        await assertWitnesses(saved);
        if (savedBatch.verifiedRevision === checkpoint.revision) return saved;
        const next: LocalEnvelope = { ...saved, ...materialized, revision: saved.revision + 1 };
        if (saved.guestKindeCompletion?.reconciliation) {
            // Completion can already be durable while the browser is still
            // in guest mode after an interrupted pivot. Keep the receipt and
            // advance only the readback evidence with the adopted baseline.
            next.guestKindeCompletion = {
                ...saved.guestKindeCompletion,
                documentCount: checkpoint.documents.size,
                reconciliation: { ...saved.guestKindeCompletion.reconciliation, readbackRevision: checkpoint.revision },
            };
        } else {
            next.guestKindeReconciliationBatch = { ...savedBatch, verifiedRevision: checkpoint.revision };
        }
        if (!Number.isSafeInteger(next.revision)) throw new KindeCandidateBoundaryError();
        validateLocalEnvelope(next, owner);
        await updateArchiveRecord<LocalEnvelope>(owner, raw => {
            if (!current() || !equal(validateLocalEnvelope(raw, owner), saved)) throw new KindeCandidateBoundaryError();
            return next;
        });
        await assertWitnesses(next);
        return next;
    } finally { adk.fill(0); }
}
