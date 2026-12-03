import type { SemanticOperation } from './semanticProjection';
import { boundedPendingTransactionBatch, distinctDocumentCount,
    MAX_SYNC_DOCUMENTS_PER_TRANSACTION } from './syncBatching';

export type GuestKindeImportBatchSchedule = {
    batchesRequired: number;
    documentCount: number;
    pendingCount: number;
};

/**
 * Read-only projection of the durable causal journal. This is diagnostic,
 * NOT approval to commit an individual prefix: receipt recovery, D1 CAS and
 * the complete source still require separate checks for every future batch.
 */
export function planGuestKindeImportBatches(
    pending: readonly SemanticOperation[],
): GuestKindeImportBatchSchedule {
    if (pending.length === 0) return { batchesRequired: 0, documentCount: 0, pendingCount: 0 };
    const actor = pending[0].actorId;
    let previousSeq = 0;
    for (const op of pending) {
        if (!actor || op.actorId !== actor || !Number.isSafeInteger(op.seq)
            || op.seq < 1 || op.seq < previousSeq
            || op.clock[actor] !== op.seq || typeof op.docPath !== 'string') {
            throw new Error('Journal guest non ordinato o con causalità incoerente: import sospeso.');
        }
        previousSeq = op.seq;
    }
    let remaining = pending.slice();
    let batchesRequired = 0;
    while (remaining.length > 0) {
        const batch = boundedPendingTransactionBatch(remaining);
        if (!batch.length || distinctDocumentCount(batch) > MAX_SYNC_DOCUMENTS_PER_TRANSACTION
            // An IDB journal prefix MUST remain a prefix: no sorting/reshuffling
            // may turn a future semantic operation into an earlier D1 commit.
            || batch.some((op, index) => op !== remaining[index])
            || (batchesRequired > 0 && batch[0].seq <= pending[0].seq)) {
            throw new Error('Batch guest non contiguo: journal originale preservato.');
        }
        remaining = remaining.slice(batch.length);
        batchesRequired++;
    }
    return {
        batchesRequired,
        documentCount: distinctDocumentCount(pending.slice()),
        pendingCount: pending.length,
    };
}
