import equal from 'fast-deep-equal';
import type { CachedGlobalCatalog, UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { sanitizeDocumentValues } from '../utils/object';
import type { LocalEnvelope } from './localEnvelopeValidation';
import { guestKindeCheckpointDigest, type GuestKindeCurrentCheckpointProof } from './guestKindeReconciliationProof';
import type { CloudReplicaCompleteScan, CloudReplicaControlSnapshot } from './cloudReplicaTransport';
import type { AuthenticatedCloudflareCheckpoint } from './cloudReplicaCheckpoint';
import { prepareCloudflareCommit } from './cloudReplicaCommit';
import { parseCloudflareDeliveryIntent } from './cloudReplicaDeliveryRecord';
import { projectDocuments, applyRemoteDocuments, type DocumentData } from './documentProjection';
import { diffDocuments, applySemanticOperations, coversVectorClock, mergeVectors, parseSyncMeta } from './semanticProjection';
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
            || !Number.isSafeInteger(value.verifiedRevision) || value.verifiedRevision < value.receiptRevision))
        || value.format !== 1 || typeof value.batchId !== 'string'
        || !/^[A-Za-z0-9_-]{16,128}$/.test(value.batchId)
        || !local.guestKindeImport || !ack || !proof || proof.coverage !== 'complete'
        || proof.uid !== ack.uid || proof.intentId !== ack.intentId || proof.batchId !== ack.batchId
        || proof.d1Revision !== ack.revision || proof.currentCheckpoint?.revision !== value.baseRevision
        || proof.currentCheckpoint?.comparison.kind !== 'no-collisions'
        || value.baseRevision < ack.revision || !Number.isSafeInteger(value.baseRevision + 1) || value.batchId === ack.batchId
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
        baseRevision: reconciliation.d1Revision - 1, lastSeq: reconciliation.lastSeq,
        receiptRevision: reconciliation.d1Revision,
        verifiedRevision: reconciliation.readbackRevision ?? reconciliation.d1Revision } : undefined;
}

function checkpointIntegrityFailure(): never {
    throw new Error('Dati D1 non riproducibili senza perdita: originali preservati.');
}

function assertGuestCheckpointProjection(expected: Map<string, DocumentData>, actual: Map<string, DocumentData>): void {
    for (const path of new Set([...expected.keys(), ...actual.keys()])) {
        const before = expected.get(path) ?? {};
        const after = actual.get(path) ?? {};
        if (!equal(normalizeGuestImportReadbackBusiness(path, before, after), after)) {
            checkpointIntegrityFailure();
        }
    }
}

/** Materialize only a complete authenticated successor to the account's
 * acknowledged baseline. The receipt and the current snapshot are distinct:
 * a later peer may legitimately supersede a value, but cannot erase evidence
 * of its causal history or change business at the same causal frontier. */
export function materializeGuestKindeAccountCheckpoint(
    account: LocalEnvelope, verified: AuthenticatedCloudflareCheckpoint, catalog: CachedGlobalCatalog,
) {
    const reference = projectDocuments(account.baseline, catalog);
    const cloudDocs = new Map<string, DocumentData>();
    const metadata = new Map<string, ReturnType<typeof parseSyncMeta>>();
    if (!verified.documents.has('')) checkpointIntegrityFailure();
    for (const [path, document] of verified.documents) {
        const before = reference.get(path) ?? {};
        const business = normalizeGuestImportReadbackBusiness(path, document.business, before);
        const remote = parseSyncMeta(document.sync);
        const prior = account.syncMetaByDocument[path];
        if (prior && (!coversVectorClock(remote.clock, prior.clock)
            || (coversVectorClock(prior.clock, remote.clock)
                && (!equal(remote, prior) || !equal(business, before))))) checkpointIntegrityFailure();
        cloudDocs.set(path, business);
        metadata.set(path, remote);
    }
    if (Object.keys(account.syncMetaByDocument).some(path => !metadata.has(path))
        || [...reference.keys()].some(path => !metadata.has(path))) checkpointIntegrityFailure();
    const empty = UserDataSchema.parse({}) as UserData;
    const baseData = applyRemoteDocuments(empty, cloudDocs, catalog);
    const baseline = sanitizeDocumentValues({ ...baseData, pendingConflicts: account.data.pendingConflicts });
    if (!equal(baseline.legalConsent, account.data.legalConsent)) checkpointIntegrityFailure();
    const baseDocs = projectDocuments(baseline, catalog);
    assertGuestCheckpointProjection(cloudDocs, baseDocs);
    const syncMetaByDocument = Object.fromEntries(metadata);
    const clock = [...metadata.values()].reduce((frontier, meta) =>
        mergeVectors(frontier, meta.clock), account.clock);
    if ((clock[account.actorId] ?? 0) > account.actorSeq) checkpointIntegrityFailure();
    const completeMonths = [...new Set([...cloudDocs.keys()].filter(Boolean).map(path => path.split('/')[1]!))];
    return { baseline, baseDocs, syncMetaByDocument, clock, completeMonths };
}

function materializeAdvancedGuestDelta(
    account: LocalEnvelope, original: UserData, guest: UserData,
    verified: AuthenticatedCloudflareCheckpoint, catalog: CachedGlobalCatalog,
) {
    const consent = account.data.legalConsent;
    const originalDocs = projectDocuments({ ...original, legalConsent: consent }, catalog);
    const guestDocs = projectDocuments({ ...guest, legalConsent: consent }, catalog);
    const { baseline, baseDocs, syncMetaByDocument, clock, completeMonths } =
        materializeGuestKindeAccountCheckpoint(account, verified, catalog);
    if (baseline.activeWorkout) checkpointIntegrityFailure();
    const intended = new Map(baseDocs);
    for (const path of new Set([...originalDocs.keys(), ...guestDocs.keys()])) {
        const old = new Map(Object.entries(originalDocs.get(path) ?? {}));
        const guestDocument = new Map(Object.entries(guestDocs.get(path) ?? {}));
        const fields = new Map(Object.entries(baseDocs.get(path) ?? {}));
        for (const key of new Set([...old.keys(), ...guestDocument.keys()])) {
            if (equal(old.get(key), guestDocument.get(key)) || equal(fields.get(key), guestDocument.get(key))) continue;
            // Another device may advance a different document, or already
            // contain this operation's outcome. A new write requires the
            // affected document's original causal metadata.
            if (!equal(old.get(key), fields.get(key))
                || !equal(account.syncMetaByDocument[path], syncMetaByDocument[path])) checkpointIntegrityFailure();
            if (guestDocument.has(key)) fields.set(key, guestDocument.get(key));
            else fields.delete(key);
        }
        intended.set(path, Object.fromEntries(fields));
    }
    const materialized = applyRemoteDocuments(UserDataSchema.parse({}) as UserData, intended, catalog);
    // Compare and persist the same JSON representation that IndexedDB will
    // decrypt on reload. Optional fields must not create phantom differences.
    const desired = sanitizeDocumentValues({ ...materialized, pendingConflicts: account.data.pendingConflicts });
    assertGuestCheckpointProjection(intended, projectDocuments(desired, catalog));
    return { baseline, desired, syncMetaByDocument, clock, completeMonths };
}

/**
 * Compile and seal one bounded delta over an authenticated primary checkpoint.
 * Independent remote edits join the durable baseline in the same CAS that
 * stages the guest journal, while the original receipt stays intact.
 */
export function prepareGuestKindeReconciliationBatch({
    account, original, guest, checkpoint, verified, scan, control, catalog, adk, current,
}: {
    account: LocalEnvelope; original: UserData; guest: UserData; checkpoint: GuestKindeCurrentCheckpointProof;
    verified: AuthenticatedCloudflareCheckpoint;
    scan: CloudReplicaCompleteScan; control: CloudReplicaControlSnapshot;
    catalog: CachedGlobalCatalog; adk: Uint8Array; current: () => boolean;
}): LocalEnvelope {
    const ack = account.guestKindeD1Acknowledgement;
    const proof = account.guestKindeReconciliationProof;
    const replica = account.replica;
    const member = replica && control.replicas[replica.slot];
    const require = () => { throw new Error('Riconciliazione non rappresentabile in un batch sicuro: copie preservate.'); };
    if (!current() || !ack || !proof || proof.coverage !== 'complete'
        || !equal(proof.currentCheckpoint, checkpoint) || checkpoint.revision < ack.revision
        || checkpoint.revision !== verified.revision || !Number.isSafeInteger(checkpoint.revision + 1)
        || checkpoint.comparison.kind !== 'no-collisions' || checkpoint.comparison.independentGuestChanges < 1
        || !replica || !member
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
        || control.revision !== checkpoint.revision || scan.revision !== control.revision
        || scan.fenceEpoch !== control.fenceEpoch || scan.consentRevision !== control.consentRevision) {
        return require() as never;
    }
    const advanced = checkpoint.revision > ack.revision || checkpoint.originalSuccessor
        ? materializeAdvancedGuestDelta(account, original, guest, verified, catalog) : undefined;
    const { desired, baseline, clock: baseClock, syncMetaByDocument, completeMonths } = advanced ?? {
        desired: UserDataSchema.parse({ ...guest, legalConsent: account.data.legalConsent }) as UserData,
        baseline: account.baseline, clock: account.clock,
        syncMetaByDocument: account.syncMetaByDocument, completeMonths: account.completeMonths,
    };
    const baseDocs = projectDocuments(advanced ? baseline : account.data, catalog);
    const targetDocs = projectDocuments(desired, catalog);
    const seq = account.actorSeq + 1;
    const clock = { ...baseClock, [account.actorId]: seq };
    const changes = enforceMonthlyEntityTombstones(baseDocs, targetDocs,
        diffDocuments(baseDocs, targetDocs, account.actorId, seq, clock), account.actorId, seq, clock);
    const compiled = sequenceOperationsForBoundedTransactions(changes, account.actorId, account.actorSeq, baseClock);
    if (!compiled.operations.length || !equal(boundedPendingTransactionBatch(compiled.operations), compiled.operations)
        || compiled.actorSeq !== seq) return require() as never;
    const replay = applySemanticOperations(baseDocs, compiled.operations);
    const materialized = applyRemoteDocuments(advanced ? baseline : account.data, replay.documents, catalog);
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
    const next: LocalEnvelope = { ...account, data: desired, baseline, syncMetaByDocument,
        completeMonths, pending: compiled.operations,
        actorSeq: compiled.actorSeq, clock: compiled.clock, cloudflareDelivery: delivery,
        guestKindeReconciliationBatch: { format: 1, batchId, baseRevision: checkpoint.revision, lastSeq: seq },
        revision: account.revision + 1 };
    parseGuestKindeReconciliationBatch(next.guestKindeReconciliationBatch, next);
    return next;
}

/**
 * Restage the same durable guest operations after the caller has ruled out
 * their original commit on the primary. Advance the baseline only across
 * authenticated independent changes and renew the delivery and its proof as
 * one envelope, so neither the old ciphertext nor a new CAS can be orphaned.
 */
export async function prepareUncommittedGuestKindeReplacement({
    account, verified, scan, control, catalog, adk, current,
}: {
    account: LocalEnvelope;
    verified: AuthenticatedCloudflareCheckpoint;
    scan: CloudReplicaCompleteScan;
    control: CloudReplicaControlSnapshot;
    catalog: CachedGlobalCatalog;
    adk: Uint8Array;
    current: () => boolean;
}): Promise<LocalEnvelope> {
    const marker = account.guestKindeReconciliationBatch;
    const delivery = account.cloudflareDelivery;
    const original = account.guestKindeD1Acknowledgement;
    const proof = account.guestKindeReconciliationProof;
    const replica = account.replica;
    if (!current() || !marker || marker.receiptRevision !== undefined || !delivery
        || !original || !proof?.currentCheckpoint || !replica
        || control.revision <= marker.baseRevision || control.revision !== verified.revision
        || !Number.isSafeInteger(verified.revision + 1)) return checkpointIntegrityFailure();

    const { baseline, baseDocs, syncMetaByDocument, clock, completeMonths } =
        materializeGuestKindeAccountCheckpoint(account, verified, catalog);
    if (baseline.activeWorkout) return checkpointIntegrityFailure();
    const paths = [...new Set(delivery.operations.map(operation => operation.docPath))];
    const intended = projectDocuments(account.data, catalog);
    const touchedDocs = new Map<string, DocumentData>();
    for (const path of paths) {
        // A separate device may have advanced any untouched document. Do
        // not reinterpret the guest's causal stamps on a changed document.
        if (!equal(syncMetaByDocument[path], account.syncMetaByDocument[path])) {
            return checkpointIntegrityFailure();
        }
        touchedDocs.set(path, intended.get(path) ?? {});
    }
    const entries = new Map(scan.documents.map(entry => [entry.path, entry]));
    const batchId = crypto.randomUUID();
    const prepared = prepareCloudflareCommit(original.uid, delivery.operations, {
        revision: scan.revision, fenceEpoch: scan.fenceEpoch, consentRevision: scan.consentRevision,
        documents: paths.map(path => entries.get(path) ?? { path, document: null, revision: null }),
    }, control, replica, batchId, adk, current);
    if (prepared.outcome.documents.size !== touchedDocs.size
        || paths.some(path => !prepared.outcome.documents.has(path))) return checkpointIntegrityFailure();
    assertGuestCheckpointProjection(prepared.outcome.documents, touchedDocs);
    const data = sanitizeDocumentValues(applyRemoteDocuments(baseline, touchedDocs, catalog));
    const target = new Map(baseDocs);
    for (const [path, document] of touchedDocs) target.set(path, document);
    assertGuestCheckpointProjection(target, projectDocuments(data, catalog));
    const checkpointDigest = await guestKindeCheckpointDigest(verified, original.revision);
    if (!current() || !Number.isSafeInteger(account.revision + 1)) return checkpointIntegrityFailure();

    const next: LocalEnvelope = {
        ...account, data, baseline, clock, completeMonths, syncMetaByDocument,
        cloudflareDelivery: parseCloudflareDeliveryIntent({
            batch: prepared.batch, replica, operations: delivery.operations,
        }, account.owner, account.pending, replica, account.consentRevision),
        guestKindeReconciliationBatch: { ...marker, batchId, baseRevision: verified.revision },
        guestKindeReconciliationProof: { ...proof, currentCheckpoint: { ...proof.currentCheckpoint,
            revision: verified.revision, documentCount: verified.documents.size, checkpointDigest } },
        revision: account.revision + 1,
    };
    parseGuestKindeReconciliationBatch(next.guestKindeReconciliationBatch, next);
    return next;
}
