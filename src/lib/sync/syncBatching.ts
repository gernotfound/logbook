import type { SemanticOperation, VectorClock } from './semanticProjection';

const MAX_SYNC_DOCUMENTS_PER_TRANSACTION = 8;

function assertDocumentLimit(maxDocuments: number): void {
    if (!Number.isSafeInteger(maxDocuments) || maxDocuments < 1) {
        throw new Error('Limite documenti sync non valido');
    }
}

function nextSafeSequence(previous: number): number {
    if (!Number.isSafeInteger(previous) || previous < 0 || previous === Number.MAX_SAFE_INTEGER) {
        throw new Error('Sequenza sync esaurita o non valida');
    }
    return previous + 1;
}

function chunkByDocument(operations: SemanticOperation[], maxDocuments: number): SemanticOperation[][] {
    assertDocumentLimit(maxDocuments);
    // Keep each document within one chunk, without reordering operations
    // between documents that belong to that same chunk.
    const documentChunk = new Map<string, number>();
    for (const operation of operations) {
        if (!documentChunk.has(operation.docPath)) {
            documentChunk.set(operation.docPath, Math.floor(documentChunk.size / maxDocuments));
        }
    }
    const chunks: SemanticOperation[][] = Array.from(
        { length: Math.ceil(documentChunk.size / maxDocuments) }, () => [],
    );
    for (const operation of operations) {
        chunks[documentChunk.get(operation.docPath)!].push(operation);
    }
    return chunks;
}

export function sequenceOperationsForBoundedTransactions(
    operations: SemanticOperation[],
    actorId: string,
    baseSeq: number,
    baseClock: VectorClock,
    maxDocuments = MAX_SYNC_DOCUMENTS_PER_TRANSACTION,
): { operations: SemanticOperation[]; actorSeq: number; clock: VectorClock } {
    if (operations.length === 0) {
        return { operations: [], actorSeq: baseSeq, clock: { ...baseClock } };
    }

    let actorSeq = Math.max(baseSeq, Object.hasOwn(baseClock, actorId) ? baseClock[actorId] : 0);
    const sequenced: SemanticOperation[] = [];
    for (const chunk of chunkByDocument(operations, maxDocuments)) {
        actorSeq = nextSafeSequence(actorSeq);
        const chunkClock: VectorClock = { ...baseClock, [actorId]: actorSeq };
        for (const operation of chunk) {
            sequenced.push({
                ...operation,
                actorId,
                seq: actorSeq,
                clock: chunkClock,
            });
        }
    }

    return {
        operations: sequenced,
        actorSeq,
        clock: { ...baseClock, [actorId]: actorSeq },
    };
}
