import equal from 'fast-deep-equal';
import type { CachedGlobalCatalog, UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { removeUndefinedValuesForFirestore } from '../utils/object';
import { createDefaultNutritionPlanning } from '../nutritionDefaults';
import { NutritionPlanningSchema } from '../schemas/schema_nutrition';
import type { AuthenticatedCloudflareCheckpoint } from './cloudReplicaCheckpoint';
import type { CloudReplicaControlSnapshot } from './cloudReplicaTransport';
import { projectDocuments, applyRemoteDocuments, type DocumentData } from './documentProjection';
import { enforceMonthlyEntityTombstones } from './monthlyEntityTombstones';
import type { LocalEnvelope } from './localEnvelopeValidation';
import { diffDocuments, parseSyncMeta } from './semanticProjection';
import { boundedPendingTransactionBatch, sequenceOperationsForBoundedTransactions } from './syncBatching';

export type GuestKindeImportPrefixEvidence = {
    confirmedDocumentCount: number;
    remainingDocumentCount: number;
    remainingBatchCount: number;
    revision: number;
};

/**
 * Proof for an ALREADY ACKed, incomplete guest import. Recompile the whole
 * original semantic journal from its independent owner-encrypted escrow,
 * then verify the exact, batch-aligned ACK prefix, local residual journal,
 * AEAD-opened D1 document set and causal writers. This does not stage, send,
 * acknowledge or authorize owner cutover.
 */
export function proveGuestKindeImportPrefix(
    local: LocalEnvelope,
    source: UserData,
    checkpoint: AuthenticatedCloudflareCheckpoint,
    control: CloudReplicaControlSnapshot,
    catalog: CachedGlobalCatalog,
): GuestKindeImportPrefixEvidence | null {
    const ack = local.guestKindeD1Acknowledgement;
    const replica = local.replica;
    if (!ack || !replica || !local.guestKindeImport
        || local.guestKindeImport.uid !== ack.uid
        || local.guestKindeImport.intentId !== ack.intentId
        || local.guestKindeImport.sourceDigest !== ack.sourceDigest
        || local.consentRevision !== ack.consentRevision
        || !equal(
            removeUndefinedValuesForFirestore(local.data),
            removeUndefinedValuesForFirestore(source),
        )
        || ack.replica.slot !== replica.slot
        || ack.replica.replicaId !== replica.replicaId
        || ack.replica.generation !== replica.generation
        || local.actorId !== replica.slot || local.cloudflareDelivery
        || local.cloudIntegrityFence || local.cloudflareReplicaClaim
        || local.cloudflareReplicaRetirement || local.cloudflareReplicaCancellation
        || !local.pending.length
        || control.uid !== ack.uid || control.revision !== ack.revision
        || control.fenceEpoch !== ack.fenceEpoch
        || control.consentRevision !== ack.consentRevision
        || checkpoint.revision !== ack.revision
        || checkpoint.fenceEpoch !== ack.fenceEpoch
        || checkpoint.consentRevision !== ack.consentRevision) {
        return null;
    }
    const active = control.replicas[ack.replica.slot];
    if (!active || active.status !== 'active'
        || active.replicaId !== ack.replica.replicaId
        || active.generation !== ack.replica.generation
        || active.lastSeq !== ack.lastSeq) {
        return null;
    }

    // The unimported account starts with separately confirmed legal consent.
    // Reconstruct from source business and the production compiler, never
    // trusting the local residual pending list as the entire original story.
    const empty = UserDataSchema.parse({ legalConsent: source.legalConsent }) as UserData;
    const from = projectDocuments(empty, catalog);
    const target = projectDocuments(source, catalog);
    const actor = replica.slot;
    const proposedClock = { [actor]: 1 };
    const changes = enforceMonthlyEntityTombstones(
        from, target, diffDocuments(from, target, actor, 1, proposedClock),
        actor, 1, proposedClock,
    );
    const compiled = sequenceOperationsForBoundedTransactions(changes, actor, 0, {});
    if (!compiled.operations.length || compiled.actorSeq !== local.actorSeq
        || !equal(compiled.clock, local.clock)) return null;

    let unconfirmed = compiled.operations.slice();
    const confirmedPaths = new Map<string, number>();
    let seenAcknowledgedBoundary = false;
    let remainingBatchCount = 0;
    while (unconfirmed.length) {
        const batch = boundedPendingTransactionBatch(unconfirmed);
        if (!batch.length || batch.some((op, index) => op !== unconfirmed[index])) return null;
        const batchLastSeq = batch.at(-1)!.seq;
        if (batchLastSeq <= ack.lastSeq) {
            for (const path of new Set(batch.map(op => op.docPath))) {
                // Initial import assigns every document to one causal chunk.
                if (confirmedPaths.has(path)) return null;
                confirmedPaths.set(path, batchLastSeq);
            }
            if (batchLastSeq === ack.lastSeq) seenAcknowledgedBoundary = true;
        } else {
            remainingBatchCount++;
        }
        unconfirmed = unconfirmed.slice(batch.length);
    }
    if (!seenAcknowledgedBoundary || !confirmedPaths.size || !remainingBatchCount
        || !equal(local.pending, compiled.operations.filter(op => op.seq > ack.lastSeq))
        || Object.keys(local.syncMetaByDocument).length !== confirmedPaths.size
        || checkpoint.documents.size !== confirmedPaths.size) {
        return null;
    }

    const cloudBusiness = new Map<string, DocumentData>();
    const originals = projectDocuments(source, catalog);
    const rootDefault = NutritionPlanningSchema.parse(createDefaultNutritionPlanning());
    const emptyDefault = NutritionPlanningSchema.parse({});
    for (const [path, expectedSeq] of confirmedPaths) {
        const observed = checkpoint.documents.get(path);
        const accountMeta = local.syncMetaByDocument[path];
        const sourceBusiness = originals.get(path);
        if (!observed || !accountMeta || !sourceBusiness) return null;
        let meta;
        try { meta = parseSyncMeta(observed.sync); }
        catch { return null; }
        const writer = meta.writer;
        if (!writer || !equal(meta, accountMeta)
            || writer.slot !== ack.replica.slot
            || writer.replicaId !== ack.replica.replicaId
            || writer.generation !== ack.replica.generation
            || writer.consentRevision !== ack.consentRevision
            || writer.seq !== expectedSeq) return null;

        const root = path === '' && observed.business.legalConsent === null
            ? { ...observed.business, legalConsent: sourceBusiness.legalConsent }
            : observed.business;
        const harmlessPlan = (plan: unknown) =>
            equal(plan, rootDefault) || equal(plan, emptyDefault);
        const defaultVsNull = path === ''
            && sourceBusiness.nutritionPlanningOrigin !== 'user-edited'
            && root.nutritionPlanningOrigin !== 'user-edited'
            && ((sourceBusiness.nutritionPlanning === null
                    && harmlessPlan(root.nutritionPlanning))
                || (root.nutritionPlanning === null
                    && harmlessPlan(sourceBusiness.nutritionPlanning)));
        const business = defaultVsNull
            ? { ...root, nutritionPlanning: sourceBusiness.nutritionPlanning }
            : root;
        if (!equal(business, sourceBusiness)) return null;
        cloudBusiness.set(path, path === ''
            ? { ...observed.business, legalConsent: source.legalConsent }
            : observed.business);
    }
    // Never accept invented extra D1 documents or local causal entries.
    if ([...checkpoint.documents.keys()].some(path => !confirmedPaths.has(path))
        || Object.keys(local.syncMetaByDocument)
            .some(path => !confirmedPaths.has(path))) return null;

    const expectedBaseline = applyRemoteDocuments(empty, cloudBusiness, catalog);
    // The local archive intentionally does not store optional undefined keys
    // which JSON would omit; no defined field or user-edited plan is ignored.
    if (!equal(
        removeUndefinedValuesForFirestore(expectedBaseline),
        removeUndefinedValuesForFirestore(local.baseline),
    )) return null;
    return {
        confirmedDocumentCount: confirmedPaths.size,
        remainingDocumentCount: target.size - confirmedPaths.size,
        remainingBatchCount,
        revision: ack.revision,
    };
}
