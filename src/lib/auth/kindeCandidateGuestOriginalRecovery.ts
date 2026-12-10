import equal from 'fast-deep-equal';
import type { CachedGlobalCatalog, UserData, LegalConsent } from '../../types';
import { UserDataSchema } from '../schema';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { validateLocalEnvelope } from '../sync/localEnvelopeValidation';
import { readLocal } from '../sync/localArchiveBootstrap';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import { readAuthenticatedCloudflareCheckpoint } from '../sync/cloudReplicaCheckpoint';
import { acquireCloudflareAccountKeyCandidate } from '../sync/cloudflareAccountKeyCandidate';
import { stageCloudflareDelivery, resumeCloudflareDelivery } from '../sync/cloudReplicaDurableDelivery';
import { createCloudflareReplicaTransport } from '../sync/cloudReplicaTransport';
import { proveGuestKindeImportPrefix } from '../sync/guestKindeImportPrefixProof';
import { boundedPendingTransactionBatch } from '../sync/syncBatching';
import { compareKindeGuestBusinessWithCloudCheckpoint } from '../sync/guestKindeBusinessComparison';
import { guestKindeAccountBasisDigest, guestKindeCheckpointDigest,
    guestOriginalRecoveryDeliveryMatches, parseGuestKindeReconciliationProof, reconciliationProofMatchesAcknowledgement,
    type GuestKindeCurrentCheckpointProof } from '../sync/guestKindeReconciliationProof';
import { matchesOriginalImport } from './kindeCandidateGuestTransferD1Readback';
import { KindeCandidateBoundaryError } from './kindeCandidateClient';

export type GuestOriginalRecoveryAction =
    | { kind: 'stage'; checkpointDigest: string }
    | { kind: 'resume'; batchId: string }
    | { kind: 'verify' };

export type GuestOriginalRecoveryState =
    | { kind: 'staged'; batchId: string }
    | { kind: 'verify' };

export function originalGuestRecoveryState(account: LocalEnvelope): GuestOriginalRecoveryState | undefined {
    const proof = account.guestKindeReconciliationProof;
    const ack = account.guestKindeD1Acknowledgement;
    if (!proof || proof.coverage !== 'prefix' || !ack || !account.guestKindeImport
        || proof.uid !== ack.uid || proof.intentId !== ack.intentId
        || proof.currentCheckpoint?.comparison.kind !== 'incomplete-original'
        || account.guestKindeCompletion || account.guestKindeReconciliationBatch) return undefined;
    if (account.cloudflareDelivery && guestOriginalRecoveryDeliveryMatches(
        proof, ack, account.revision, account.cloudflareDelivery.batch.expectedRevision)) {
        return { kind: 'staged', batchId: account.cloudflareDelivery.batch.batchId };
    }
    if (!account.cloudflareDelivery && ack.revision === proof.currentCheckpoint.revision + 1
        && ack.batchId !== proof.batchId && account.revision === proof.accountRevision + 2) {
        return { kind: 'verify' };
    }
    return undefined;
}

/**
 * Finish only the immutable original escrow, never the late guest edits.
 * A prefix is not a common ancestor. Stage, receipt-first submission and
 * fresh full readback are separate gestures; the old proof is deliberately
 * stale after staging/ACK and is used only to bind the recovery witnesses.
 * An advanced revision is admissible only when the entire original document
 * set, business and metadata still exactly match the acknowledged prefix.
 */
export async function recoverOriginalGuestImport({
    action, account, original, guest, catalog, legalConsent, csrfToken, send,
    current, assertWitnesses, verifyAccess,
}: {
    action: GuestOriginalRecoveryAction;
    account: LocalEnvelope;
    original: UserData;
    guest: UserData;
    catalog: CachedGlobalCatalog;
    legalConsent: LegalConsent;
    csrfToken: string;
    send: typeof fetch;
    current: () => boolean;
    assertWitnesses: (expected: LocalEnvelope) => Promise<void>;
    verifyAccess: () => Promise<void>;
}): Promise<{ account: LocalEnvelope; checkpoint?: GuestKindeCurrentCheckpointProof }> {
    const ack = account.guestKindeD1Acknowledgement;
    const proof = account.guestKindeReconciliationProof;
    const replica = account.replica;
    if (!current() || !ack || !replica || !proof || proof.coverage !== 'prefix'
        || proof.uid !== ack.uid || proof.intentId !== ack.intentId || !account.guestKindeImport
        || proof.currentCheckpoint?.comparison.kind !== 'incomplete-original'
        || account.guestKindeCompletion || account.guestKindeReconciliationBatch
        || account.actorId !== replica.slot || replica.slot !== ack.replica.slot
        || replica.replicaId !== ack.replica.replicaId || replica.generation !== ack.replica.generation
        || account.consentRevision !== ack.consentRevision
        || account.cloudIntegrityFence || account.cloudflareReplicaClaim
        || account.cloudflareReplicaRetirement || account.cloudflareReplicaCancellation
        || !equal(account.data.legalConsent, legalConsent)) throw new KindeCandidateBoundaryError();
    const owner = account.owner;
    const originalData = UserDataSchema.parse({ ...structuredClone(original), legalConsent }) as UserData;
    const transport = createCloudflareReplicaTransport(send);
    const adk = await acquireCloudflareAccountKeyCandidate({
        expected: { uid: ack.uid, fenceEpoch: ack.fenceEpoch, consentRevision: ack.consentRevision },
        purpose: 'recovery-inspect', stillCurrent: current, csrfToken: () => csrfToken, send,
    });
    try {
        const scan = async (requiredRevision?: number) => {
            const control = await transport.control();
            if (!current() || control.uid !== ack.uid || control.revision < ack.revision
                || (requiredRevision !== undefined && control.revision !== requiredRevision)
                || control.fenceEpoch !== ack.fenceEpoch || control.consentRevision !== ack.consentRevision) {
                throw new KindeCandidateBoundaryError();
            }
            const raw = await transport.scanAll(64 * 1024 * 1024);
            const checkpoint = await readAuthenticatedCloudflareCheckpoint(
                async () => raw, ack.uid, adk, ack.consentRevision, current,
            );
            await verifyAccess();
            const after = await transport.control();
            if (!current() || !equal(control, after) || checkpoint.revision !== control.revision
                || checkpoint.fenceEpoch !== ack.fenceEpoch) throw new KindeCandidateBoundaryError();
            await assertWitnesses(account);
            return { control, checkpoint };
        };
        const provePrefix = async (basis: LocalEnvelope) => {
            const { control, checkpoint } = await scan(proof.currentCheckpoint!.revision);
            const member = control.replicas[replica.slot];
            if (!proveGuestKindeImportPrefix(basis, originalData, checkpoint, control, catalog, true)
                || await guestKindeCheckpointDigest(checkpoint, ack.revision) !== proof.currentCheckpoint!.checkpointDigest
                || !member || member.leaseUntilMs !== replica.leaseUntilMs
                || member.checkpointAtMs !== replica.checkpointAtMs
                || member.leaseUntilMs <= Date.now()) throw new KindeCandidateBoundaryError();
            return { control, checkpoint };
        };
        await assertWitnesses(account);
        if (action.kind === 'stage') {
            if (account.cloudflareDelivery || !account.pending.length
                || !reconciliationProofMatchesAcknowledgement(proof, ack)
                || account.revision !== proof.accountRevision
                || await guestKindeAccountBasisDigest(account) !== proof.accountDigest
                || action.checkpointDigest !== proof.currentCheckpoint.checkpointDigest) {
                throw new KindeCandidateBoundaryError();
            }
            const { control, checkpoint } = await provePrefix(account);
            const operations = boundedPendingTransactionBatch(account.pending);
            const paths = [...new Set(operations.map(op => op.docPath))];
            if (!operations.length || paths.some(path => checkpoint.documents.has(path))) {
                throw new KindeCandidateBoundaryError();
            }
            const snapshot = { revision: checkpoint.revision, fenceEpoch: checkpoint.fenceEpoch,
                consentRevision: checkpoint.consentRevision,
                documents: paths.map(path => ({ path, revision: null, document: null })) };
            await assertWitnesses(account);
            const intent = await stageCloudflareDelivery(owner, operations, snapshot, control, replica,
                crypto.randomUUID(), adk, current, saved => {
                    if (!current() || replica.leaseUntilMs <= Date.now() || !equal(saved, account)) {
                        throw new KindeCandidateBoundaryError();
                    }
                });
            const next = { ...account, revision: account.revision + 1, cloudflareDelivery: intent };
            await assertWitnesses(next);
            return { account: next };
        }
        const state = originalGuestRecoveryState(account);
        if (action.kind === 'resume') {
            const intent = account.cloudflareDelivery;
            if (state?.kind !== 'staged' || state.batchId !== action.batchId || !intent
                || !equal(intent.operations, boundedPendingTransactionBatch(account.pending))
                || intent.batch.lastSeq !== intent.operations.at(-1)?.seq) throw new KindeCandidateBoundaryError();
            const basis = { ...account, revision: proof.accountRevision };
            delete basis.cloudflareDelivery;
            if (await guestKindeAccountBasisDigest(basis) !== proof.accountDigest) throw new KindeCandidateBoundaryError();
            const outcome = await resumeCloudflareDelivery(owner, adk, {
                ...transport,
                commit: (batch, csrf) => {
                    if (!current() || replica.leaseUntilMs <= Date.now()) throw new KindeCandidateBoundaryError();
                    return transport.commit(batch, csrf);
                },
            }, csrfToken, current, legalConsent, {
                expectedFenceEpoch: ack.fenceEpoch, originalRecoveryBatchId: intent.batch.batchId,
                beforeCommit: async batch => {
                    if (!equal(batch, intent.batch)) throw new KindeCandidateBoundaryError();
                    await provePrefix(basis);
                    await assertWitnesses(account);
                },
            });
            const next = await readLocal(owner);
            if (outcome !== 'acknowledged' || !next || next.cloudflareDelivery
                || next.guestKindeD1Acknowledgement?.batchId !== intent.batch.batchId
                || next.guestKindeD1Acknowledgement.revision !== intent.batch.expectedRevision + 1
                || next.guestKindeD1Acknowledgement.lastSeq !== intent.batch.lastSeq
                || !equal(next.pending, account.pending.slice(intent.operations.length))
                || !equal(next.data, account.data) || originalGuestRecoveryState(next)?.kind !== 'verify') {
                throw new KindeCandidateBoundaryError();
            }
            await assertWitnesses(next);
            return { account: next };
        }
        if (state?.kind !== 'verify') throw new KindeCandidateBoundaryError();
        const { control, checkpoint } = await scan();
        const coverage = account.pending.length ? 'prefix' : 'complete';
        if (coverage === 'prefix'
            ? !proveGuestKindeImportPrefix(account, originalData, checkpoint, control, catalog, true)
            : !matchesOriginalImport(account, originalData, checkpoint, control, catalog, true)) {
            throw new KindeCandidateBoundaryError();
        }
        const observation = {
            revision: checkpoint.revision, documentCount: checkpoint.documents.size,
            checkpointDigest: await guestKindeCheckpointDigest(checkpoint, ack.revision),
            comparison: compareKindeGuestBusinessWithCloudCheckpoint(
                original, guest, account, checkpoint, coverage, catalog),
        };
        const revision = account.revision + 1;
        const updated = parseGuestKindeReconciliationProof({
            ...proof, batchId: ack.batchId, d1Revision: ack.revision, coverage,
            accountRevision: revision, accountDigest: await guestKindeAccountBasisDigest(account, revision),
            currentCheckpoint: observation,
        }, owner);
        await assertWitnesses(account);
        const next = { ...account, revision, guestKindeReconciliationProof: updated };
        await updateArchiveRecord<LocalEnvelope>(owner, raw => {
            if (!current() || !equal(validateLocalEnvelope(raw, owner), account)) throw new KindeCandidateBoundaryError();
            return next;
        });
        await assertWitnesses(next);
        return { account: next, checkpoint: observation };
    } finally { adk.fill(0); }
}
