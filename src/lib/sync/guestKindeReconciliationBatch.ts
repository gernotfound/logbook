import equal from 'fast-deep-equal';
import type { CachedGlobalCatalog, UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { sanitizeDocumentValues } from '../utils/object';
import type { LocalEnvelope } from './localEnvelopeValidation';
import type { GuestKindeCurrentCheckpointProof } from './guestKindeReconciliationProof';
import type { CloudReplicaCompleteScan, CloudReplicaControlSnapshot } from './cloudReplicaTransport';
import { prepareCloudflareCommit } from './cloudReplicaCommit';
import { parseCloudflareDeliveryIntent } from './cloudReplicaDeliveryRecord';
import { projectDocuments, applyRemoteDocuments } from './documentProjection';
import { diffDocuments, applySemanticOperations } from './semanticProjection';
import { enforceMonthlyEntityTombstones } from './monthlyEntityTombstones';
import { sequenceOperationsForBoundedTransactions, boundedPendingTransactionBatch } from './syncBatching';
import { normalizeGuestImportReadbackBusiness } from './guestKindeImportBusinessEquivalence';

/** Separate from the original immutable import receipt. No new ACK is inferred from staging. */
export type GuestKindeReconciliationBatch = Readonly<{
    format: 1;
    batchId: string;
    baseRevision: number;
    lastSeq: number;
    receiptRevision?: number;
    verifiedRevision?: number;
}>;

export function parseGuestKindeReconciliationBatch(raw: unknown, local: LocalEnvelope): GuestKindeReconciliationBatch {
    const invalid = () => { throw new Error('Batch di riconciliazione guest non valido: originali preservati.'); };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid() as never;
    const value = raw as GuestKindeReconciliationBatch;
    const ack = local.guestKindeD1Acknowledgement;
    const proof = local.guestKindeReconciliationProof;
    const delivery = local.cloudflareDelivery;
    const keys = ['baseRevision', 'batchId', 'format', 'lastSeq',
        ...(value.receiptRevision !== undefined ? ['receiptRevision'] : []),
        ...(value.verifiedRevision !== undefined ? ['verifiedRevision'] : [])].sort().join(',');
    if (Object.keys(value).sort().join(',') !== keys
        || (value.verifiedRevision !== undefined && (value.receiptRevision === undefined
            || value.verifiedRevision !== value.receiptRevision))
        || value.format !== 1 || typeof value.batchId !== 'string'
        || !/^[A-Za-z0-9_-]{16,128}$/.test(value.batchId)
        || !local.guestKindeImport || !ack || !proof || proof.coverage !== 'complete'
        || proof.uid !== ack.uid || proof.intentId !== ack.intentId || proof.batchId !== ack.batchId
        || proof.d1Revision !== ack.revision || proof.currentCheckpoint?.revision !== ack.revision
        || proof.currentCheckpoint?.comparison.kind !== 'no-collisions'
        || value.baseRevision !== ack.revision || !Number.isSafeInteger(value.baseRevision + 1) || value.batchId === ack.batchId
        || !Number.isSafeInteger(value.lastSeq) || value.lastSeq !== ack.lastSeq + 1
        || local.actorSeq !== value.lastSeq || !local.replica || local.actorId !== ack.replica.slot
        || local.replica.slot !== ack.replica.slot || local.replica.replicaId !== ack.replica.replicaId
        || local.replica.generation !== ack.replica.generation || local.guestKindeCompletion
        || local.consentRevision !== ack.consentRevision
        || (value.receiptRevision === undefined
            ? (!delivery || delivery.batch.batchId !== value.batchId
                || delivery.batch.expectedRevision !== value.baseRevision
                || delivery.batch.lastSeq !== value.lastSeq || !equal(delivery.operations, local.pending))
            : (value.receiptRevision !== value.baseRevision + 1 || !!delivery || local.pending.length !== 0))) {
        return invalid() as never;
    }
    return value;
}

/** The pending marker is retired at completion; the historical readback can
 * still be re-attested if the mode pivot was interrupted after that commit. */
export function guestKindeReconciliationBatchForRecovery(account: LocalEnvelope | undefined): GuestKindeReconciliationBatch | undefined {
    if (!account) return undefined;
    if (account.guestKindeReconciliationBatch) return account.guestKindeReconciliationBatch;
    const completion = account.guestKindeCompletion;
    const reconciliation = completion?.reconciliation;
    return completion && reconciliation ? { format: 1, batchId: reconciliation.batchId,
        baseRevision: completion.d1Revision, lastSeq: reconciliation.lastSeq,
        receiptRevision: reconciliation.d1Revision, verifiedRevision: reconciliation.d1Revision } : undefined;
}

/**
 * Compile and seal one bounded delta over the unchanged, fully acknowledged
 * original import. The existing semantic compiler and D1 encryption engine
 * are used; no second transport or ACK exists. The caller must CAS the whole
 * envelope under its fresh guest/session/escrow/control witnesses.
 */
export function prepareGuestKindeReconciliationBatch({
    account, guest, checkpoint, scan, control, catalog, adk, current,
}: {
    account: LocalEnvelope; guest: UserData; checkpoint: GuestKindeCurrentCheckpointProof;
    scan: CloudReplicaCompleteScan; control: CloudReplicaControlSnapshot;
    catalog: CachedGlobalCatalog; adk: Uint8Array; current: () => boolean;
}): LocalEnvelope {
    const ack = account.guestKindeD1Acknowledgement;
    const proof = account.guestKindeReconciliationProof;
    const replica = account.replica;
    const member = replica && control.replicas[replica.slot];
    const require = () => { throw new Error('Riconciliazione non rappresentabile in un batch sicuro: copie preservate.'); };
    if (!current() || !ack || !proof || proof.coverage !== 'complete'
        || !equal(proof.currentCheckpoint, checkpoint) || checkpoint.revision !== ack.revision
        || checkpoint.comparison.kind !== 'no-collisions' || checkpoint.comparison.independentGuestChanges < 1
        || checkpoint.comparison.alreadyPresentInCloud !== 0 || !replica || !member
        || member.status !== 'active' || member.replicaId !== replica.replicaId
        || member.generation !== replica.generation || member.lastSeq !== ack.lastSeq
        || member.leaseUntilMs !== replica.leaseUntilMs || member.checkpointAtMs !== replica.checkpointAtMs
        || replica.leaseUntilMs <= Date.now() || account.actorId !== replica.slot
        || account.actorSeq !== ack.lastSeq || account.pending.length || account.cloudflareDelivery
        || account.guestKindeCompletion || account.guestKindeReconciliationBatch
        || account.cloudflareReplicaClaim || account.cloudflareReplicaRetirement || account.cloudflareReplicaCancellation
        || account.cloudIntegrityFence || account.retiredReplicaConflictCapsule || account.retiredReplicaTransferDraft
        || account.data.activeWorkout || guest.activeWorkout
        || !equal(account.data.pendingConflicts, guest.pendingConflicts)
        || !Number.isSafeInteger(account.revision + 1) || !Number.isSafeInteger(account.actorSeq + 1)
        || control.revision !== ack.revision || scan.revision !== control.revision
        || scan.fenceEpoch !== control.fenceEpoch || scan.consentRevision !== control.consentRevision) {
        return require() as never;
    }
    const desired = UserDataSchema.parse({ ...guest, legalConsent: account.data.legalConsent }) as UserData;
    const baseDocs = projectDocuments(account.data, catalog);
    const targetDocs = projectDocuments(desired, catalog);
    const seq = account.actorSeq + 1;
    const clock = { ...account.clock, [account.actorId]: seq };
    const changes = enforceMonthlyEntityTombstones(baseDocs, targetDocs,
        diffDocuments(baseDocs, targetDocs, account.actorId, seq, clock), account.actorId, seq, clock);
    const compiled = sequenceOperationsForBoundedTransactions(changes, account.actorId, account.actorSeq, account.clock);
    if (!compiled.operations.length || !equal(boundedPendingTransactionBatch(compiled.operations), compiled.operations)
        || compiled.actorSeq !== seq) return require() as never;
    const replay = applySemanticOperations(baseDocs, compiled.operations);
    const materialized = applyRemoteDocuments(account.data, replay.documents, catalog);
    if (!equal(sanitizeDocumentValues(materialized), sanitizeDocumentValues(desired))) return require() as never;
    const entries = new Map(scan.documents.map(entry => [entry.path, entry]));
    const paths = [...new Set(compiled.operations.map(op => op.docPath))];
    const snapshot = { revision: scan.revision, fenceEpoch: scan.fenceEpoch, consentRevision: scan.consentRevision,
        documents: paths.map(path => entries.get(path) ?? { path, document: null, revision: null }) };
    const batchId = crypto.randomUUID();
    const prepared = prepareCloudflareCommit(ack.uid, compiled.operations, snapshot, control, replica, batchId, adk, current);
    // Compare the ACTUAL semantic encryption outcome with the requested delta,
    // including delete-to-empty months and the narrow original import equivalences.
    for (const path of paths) {
        const actual = prepared.outcome.documents.get(path);
        const wanted = targetDocs.get(path) ?? {};
        if (!actual || !equal(normalizeGuestImportReadbackBusiness(path, actual, wanted), wanted)) return require() as never;
    }
    const delivery = parseCloudflareDeliveryIntent({
        batch: prepared.batch, replica, operations: compiled.operations,
    }, account.owner, compiled.operations, replica, account.consentRevision);
    const next: LocalEnvelope = { ...account, data: desired, pending: compiled.operations,
        actorSeq: compiled.actorSeq, clock: compiled.clock, cloudflareDelivery: delivery,
        guestKindeReconciliationBatch: { format: 1, batchId, baseRevision: ack.revision, lastSeq: seq },
        revision: account.revision + 1 };
    parseGuestKindeReconciliationBatch(next.guestKindeReconciliationBatch, next);
    return next;
}
