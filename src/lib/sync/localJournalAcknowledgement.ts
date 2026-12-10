import equal from 'fast-deep-equal';
import type { LegalConsent, UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { getCachedCatalog } from '../catalog/catalogService';
import { normalizeStorageOwner } from './owner';
import { updateArchiveRecord } from './secureArchiveRepository';
import { validateLocalEnvelope } from './localEnvelopeValidation';
import { projectDocuments, applyRemoteDocuments, type DocumentData } from './documentProjection';
import { type SemanticOperation, type SyncMeta, applySemanticOperations, coversVectorClock } from './semanticProjection';
import type { ReplicaIdentity } from './replicaProtocol';
import { parseGuestKindeD1Acknowledgement, type GuestKindeD1Acknowledgement } from './guestKindeD1Acknowledgement';
import { guestOriginalRecoveryDeliveryMatches } from './guestKindeReconciliationProof';

const parse = (value: unknown) => UserDataSchema.parse(value) as unknown as UserData;

/**
 * A remote delivery is not proof that a later local envelope still contains
 * the same operations. Verify the exact delivered prefix and replica generation
 * inside the IndexedDB update before retiring any local journal entries.
 */
export async function acknowledgeThrough(
    owner: string,
    expectedSeq: number,
    remote: UserData,
    months: string[],
    syncMeta: Record<string, SyncMeta> | undefined,
    delivery: { operations: SemanticOperation[]; replica: ReplicaIdentity; cloudflareBatchId?: string;
        trustedLegalConsent?: LegalConsent; guestKindeD1Acknowledgement?: GuestKindeD1Acknowledgement;
        guestReconciliationReceipt?: { batchId: string; revision: number; lastSeq: number };
        originalRecoveryBatchId?: string },
    guard?: () => boolean,
): Promise<void> {
    owner = normalizeStorageOwner(owner);
    if (!delivery || !Array.isArray(delivery.operations) || !delivery.replica) {
        throw new Error('Acknowledgement senza prova del batch e della replica; journal preservato.');
    }
    if (guard && !guard()) throw new Error('Acknowledgement invalidato dal cambio sessione; journal preservato.');
    // The general UserData schema uses a catch-all default. Reject malformed
    // transport envelopes before it can turn an invalid ACK into empty data.
    if (remote === null || typeof remote !== 'object' || Array.isArray(remote)) {
        throw new Error('Snapshot cloud non valido: acknowledgement sospeso per preservare il journal.');
    }
    const parsed = parse(remote);
    const catalog = await getCachedCatalog();
    await updateArchiveRecord<unknown>(owner, raw => {
        // Catalog and IndexedDB waits can outlive the Auth/consent epoch that
        // delivered the batch. Vault identity alone does not fence that session.
        if (guard && !guard()) throw new Error('Acknowledgement invalidato dal cambio sessione; journal preservato.');
        const current = validateLocalEnvelope(raw, owner);
        if (!current) throw new Error('Archivio locale non trovato');
        const reconciliation = current.guestKindeReconciliationBatch;
        const reconciliationReceipt = delivery.guestReconciliationReceipt;
        if (reconciliation || reconciliationReceipt) {
            if (!reconciliation || reconciliation.receiptRevision !== undefined || !reconciliationReceipt
                || !delivery.trustedLegalConsent || !current.cloudflareDelivery
                || delivery.guestKindeD1Acknowledgement
                || reconciliationReceipt.batchId !== reconciliation.batchId
                || reconciliationReceipt.batchId !== current.cloudflareDelivery.batch.batchId
                || reconciliationReceipt.revision !== reconciliation.baseRevision + 1
                || reconciliationReceipt.lastSeq !== reconciliation.lastSeq
                || expectedSeq !== reconciliation.lastSeq
                || !equal(current.pending, delivery.operations)) {
                throw new Error('Ricevuta riconciliazione guest non corrispondente: journal preservato.');
            }
        }
        // The Kinde D1 consent row, not the encrypted fitness root, is the
        // legal authority. A late ACK must never replace or manufacture it.
        if (delivery.trustedLegalConsent && (!delivery.cloudflareBatchId
            || !equal(current.data.legalConsent, delivery.trustedLegalConsent))) {
            throw new Error('Consenso D1 modificato durante ACK: journal preservato.');
        }
        const replica = current.replica;
        const sameReplica = replica !== null
            && replica.slot === delivery.replica.slot
            && replica.replicaId === delivery.replica.replicaId
            && replica.generation === delivery.replica.generation
            && current.actorId === delivery.replica.slot;
        if (current.cloudflareDelivery) {
            const intent = current.cloudflareDelivery;
            if (delivery.cloudflareBatchId !== intent.batch.batchId
                || !equal(delivery.operations, intent.operations)) {
                throw new Error('Acknowledgement D1 senza intento durevole corrispondente; journal preservato.');
            }
        } else if (delivery.cloudflareBatchId !== undefined) {
            throw new Error('Acknowledgement D1 senza intento durevole corrispondente; journal preservato.');
        }
        // Until finalization, only a guest-specific receipt may retire the
        // import prefix. After the complete readback, its original ACK must
        // stay immutable while later ordinary account batches are acknowledged.
        let guestD1Ack: GuestKindeD1Acknowledgement | undefined;
        if (current.guestKindeImport && !current.guestKindeCompletion && !reconciliation) {
            if (!delivery.guestKindeD1Acknowledgement || !delivery.trustedLegalConsent
                || !current.cloudflareDelivery) {
                throw new Error('ACK guest senza ricevuta D1 verificata: journal preservato.');
            }
            guestD1Ack = parseGuestKindeD1Acknowledgement(
                delivery.guestKindeD1Acknowledgement, owner, current.guestKindeImport);
            const previousAck = current.guestKindeD1Acknowledgement;
            const recovery = guestOriginalRecoveryDeliveryMatches(current.guestKindeReconciliationProof,
                previousAck, current.revision, current.cloudflareDelivery.batch.expectedRevision);
            if ((current.guestKindeReconciliationProof?.coverage === 'prefix' || delivery.originalRecoveryBatchId !== undefined)
                && (!recovery || delivery.originalRecoveryBatchId !== current.cloudflareDelivery.batch.batchId)) {
                throw new Error('ACK del recupero originale senza testimone dedicato.');
            }
            if (guestD1Ack.batchId !== current.cloudflareDelivery.batch.batchId
                || !equal(guestD1Ack.replica, current.cloudflareDelivery.batch.replica)
                || guestD1Ack.revision !== current.cloudflareDelivery.batch.expectedRevision + 1
                || guestD1Ack.lastSeq !== current.cloudflareDelivery.batch.lastSeq
                || guestD1Ack.fenceEpoch !== current.cloudflareDelivery.batch.expectedFenceEpoch
                || guestD1Ack.consentRevision !== current.cloudflareDelivery.batch.consentRevision
                || (previousAck && (
                    (previousAck.revision !== current.cloudflareDelivery.batch.expectedRevision && !recovery)
                    || previousAck.lastSeq >= guestD1Ack.lastSeq
                    || !equal(previousAck.replica, guestD1Ack.replica)
                    || previousAck.uid !== guestD1Ack.uid
                    || previousAck.intentId !== guestD1Ack.intentId
                    || previousAck.sourceDigest !== guestD1Ack.sourceDigest
                    || previousAck.fenceEpoch !== guestD1Ack.fenceEpoch
                    || previousAck.consentRevision !== guestD1Ack.consentRevision
                ))) {
                throw new Error('ACK D1 non associato al batch guest originale.');
            }
        } else if (delivery.guestKindeD1Acknowledgement) {
            throw new Error('ACK guest senza origine account: journal preservato.');
        }
        const deliveredPrefix = current.pending.filter(op => op.seq <= expectedSeq);
        if (!sameReplica
            || delivery.operations.length === 0
            || delivery.operations[delivery.operations.length - 1]?.seq !== expectedSeq
            || !equal(deliveredPrefix, delivery.operations)) {
            throw new Error('Acknowledgement invalidato: replica o batch locale cambiati; journal preservato.');
        }
        const pending = current.pending.filter(op => op.seq > expectedSeq);
        const incomingMeta = syncMeta ?? {};
        const incomingDoesNotCoverDurable = Object.entries(incomingMeta).some(([path, meta]) => {
            const durable = current.syncMetaByDocument[path];
            return durable !== undefined && !coversVectorClock(meta.clock, durable.clock);
        });
        // A different tab may have installed a newer or incomparable causal
        // frontier. Neither is safe to replace with this delivered snapshot.
        if (incomingDoesNotCoverDurable) throw new Error('Acknowledgement obsoleto rispetto al frontier locale; journal preservato.');
        const newClock = { ...current.clock };
        if (syncMeta) for (const meta of Object.values(syncMeta)) for (const [actor, seq] of Object.entries(meta.clock)) newClock[actor] = Math.max(newClock[actor] || 0, seq);
        const newSyncMeta = { ...current.syncMetaByDocument, ...(syncMeta || {}) };
        // The confirmed transaction touched only the delivered document paths.
        // Preserve unrelated months/root hydrated by another tab while it was in flight.
        const projectedRemote = projectDocuments(delivery.trustedLegalConsent
            ? { ...parsed, legalConsent: delivery.trustedLegalConsent } : parsed, catalog);
        const deliveredDocs = new Map<string, DocumentData>(
            [...new Set(delivery.operations.map(op => op.docPath))]
                .map(path => [path, projectedRemote.get(path) ?? {}]),
        );
        // A delivered empty monthly document must clear that month, but must
        // never clear a different month absent from this transaction.
        const acknowledgedBaseline = parse(applyRemoteDocuments(current.baseline, deliveredDocs, catalog));
        const acknowledgedState = parse(applyRemoteDocuments(current.data, deliveredDocs, catalog));
        const remoteDocs = projectDocuments(acknowledgedState, catalog);
        const { documents: mergedDocs } = applySemanticOperations(remoteDocs, pending, newSyncMeta);
        const reconciled = applyRemoteDocuments(current.data, mergedDocs, catalog);
        reconciled.pendingConflicts = current.data.pendingConflicts;
        const replayedData = parse(reconciled);
        // A guest import ACK is not a business edit, including on the LAST
        // batch. Reprojection may reorder monthly workouts; preserve the
        // original presentation order only after every business document
        // matches the authenticated ACK + replay projection.
        let data = replayedData;
        if (guestD1Ack || reconciliation) {
            const previousDocs = projectDocuments(current.data, catalog);
            const replayedDocs = projectDocuments(replayedData, catalog);
            if (previousDocs.size !== replayedDocs.size
                || [...previousDocs].some(([path, business]) =>
                    !replayedDocs.has(path) || !equal(business, replayedDocs.get(path)))) {
                throw new Error('ACK guest parziale altererebbe il business: journal e guest preservati.');
            }
            data = current.data;
        }
        if (delivery.trustedLegalConsent && (!equal(acknowledgedBaseline.legalConsent, delivery.trustedLegalConsent)
            || !equal(data.legalConsent, delivery.trustedLegalConsent))) {
            throw new Error('Consenso D1 incompatibile con la riconciliazione: journal preservato.');
        }
        // Persist only server-confirmed metadata; replayed pending operations are
        // speculative and must never become evidence that a cloud document exists.
        const next = { ...current, clock: newClock, baseline: acknowledgedBaseline, data, pending, completeMonths: [...new Set([...current.completeMonths, ...months])], syncMetaByDocument: newSyncMeta, ...(guestD1Ack ? { guestKindeD1Acknowledgement: guestD1Ack } : {}) };
        // A proven D1 receipt and the journal ACK retire the immutable ciphertext
        // together, in this ONE owner-encrypted IndexedDB transaction.
        if (delivery.cloudflareBatchId !== undefined) delete next.cloudflareDelivery;
        if (reconciliation && reconciliationReceipt) {
            next.guestKindeReconciliationBatch = { ...reconciliation, receiptRevision: reconciliationReceipt.revision };
        }
        // A partial ACK can change baseline and pending without changing the
        // displayed business state. Fence previously captured recovery previews.
        return equal(next, current) ? raw : { ...next, revision: current.revision + 1 };
    });
}
