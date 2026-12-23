import { describe, expect, it } from 'vitest';
import type { SemanticOperation, VectorClock } from '../../../src/lib/sync/semanticProjection';
import {
    sequenceOperationsForBoundedTransactions,
} from '../../../src/lib/sync/syncBatching';

const operation = (docPath: string, seq: number, actorId = 's00'): SemanticOperation => ({
    docPath,
    path: ['value'],
    isDelete: false,
    value: docPath,
    actorId,
    seq,
    clock: { [actorId]: seq },
});

describe('bounded causal sync batching', () => {
    const emptyChanges: Array<{ baseSeq: number; baseClock: VectorClock }> = [
        { baseSeq: 0, baseClock: { s01: 5 } },
        { baseSeq: 3, baseClock: { s00: 5, s01: 9 } },
    ];
    it.each(emptyChanges)('keeps an empty change a causal no-op without normalizing its observed frontier: %j', ({ baseSeq, baseClock }) => {
        const before = structuredClone(baseClock);
        const result = sequenceOperationsForBoundedTransactions([], 's00', baseSeq, baseClock);
        expect(result).toEqual({ operations: [], actorSeq: baseSeq, clock: before });
        expect(result.clock).not.toBe(baseClock);
        expect(baseClock).toEqual(before);
    });

    it('preserves interleaved original operation order inside one bounded group', () => {
        const input = [
            { ...operation('A', 1), value: 'A1' },
            { ...operation('B', 1), value: 'B1' },
            { ...operation('A', 1), value: 'A2' },
        ];
        const sequenced = sequenceOperationsForBoundedTransactions(input, 's00', 0, {});
        expect(sequenced.operations.map(op => op.value)).toEqual(['A1', 'B1', 'A2']);
        expect(sequenced.operations.every(op => op.seq === 1)).toBe(true);
    });

    it('preserves relative order inside each split group and keeps document operations atomic', () => {
        const paths = Array.from({ length: 8 + 1 }, (_, i) => String(i));
        const input = [
            { ...operation(paths[0], 1), value: 'first' },
            { ...operation(paths[1], 1), value: 'second' },
            { ...operation(paths[0], 1), value: 'third' },
            ...paths.slice(2).map(path => operation(path, 1)),
            { ...operation(paths[0], 1), value: 'last' },
        ];
        const before = structuredClone(input);
        const { operations } = sequenceOperationsForBoundedTransactions(input, 's00', 0, {});
        expect(operations.filter(op => op.seq === 1).map(op => op.value))
            .toEqual([...input.slice(0, -2).map(op => op.value), 'last']);
        expect(operations.filter(op => op.docPath === paths[0]).map(op => op.seq)).toEqual([1, 1, 1]);
        expect(input).toEqual(before);
        expect(new Set(operations.filter(op => op.seq === 1).map(item => item.docPath)).size).toBe(8);
        expect(new Set(operations.filter(op => op.seq === 2).map(item => item.docPath)).size).toBe(1);
    });

    it('rejects unsafe sequence increments before producing a journal', () => {
        const limit = Number.MAX_SAFE_INTEGER;
        expect(() => sequenceOperationsForBoundedTransactions(
            [operation('a', 1)], 's00', limit, { s00: limit },
        )).toThrow('Sequenza sync esaurita');
        const pending = Array.from({ length: 8 + 1 },
            (_, i) => operation(String(i), limit));
        expect(() => resequencePendingOperationsForBoundedTransactions(
            pending, 's00', limit, { s00: limit },
        )).toThrow('Sequenza sync esaurita');
        expect(pending.every(op => op.seq === limit)).toBe(true);
    });

    it('treats inherited actor coordinates as missing', () => {
        const result = sequenceOperationsForBoundedTransactions(
            [operation('a', 1, 'toString')], 'toString', 0, {},
        );
        expect(result.actorSeq).toBe(1);
        expect(Object.hasOwn(result.clock, 'toString')).toBe(true);
        expect(result.clock.toString).toBe(1);
    });

    it('splits a new multi-document change into complete causal groups below the transaction ceiling', () => {
        const input = Array.from({ length: 8 + 2 }, (_, index) =>
            operation(`history_months/2026-${String(index + 1).padStart(2, '0')}`, 1),
        );

        const result = sequenceOperationsForBoundedTransactions(input, 's00', 0, {});

        expect(result.actorSeq).toBe(2);
        expect(result.clock).toEqual({ s00: 2 });

        const first = result.operations.filter(item => item.seq === 1);
        const second = result.operations.filter(item => item.seq === 2);
        expect(new Set(first.map(item => item.docPath)).size).toBe(8);
        expect(new Set(second.map(item => item.docPath)).size).toBe(2);
        expect(first.every(item => item.clock.s00 === 1)).toBe(true);
        expect(second.every(item => item.clock.s00 === 2)).toBe(true);
    });

    it('never splits operations that target the same Documenti document', () => {
        const input = Array.from({ length: 50 }, (_, index): SemanticOperation => ({
            ...operation('history_months/2026-09', 4),
            path: ['workout-' + index],
        }));

        const result = sequenceOperationsForBoundedTransactions(input, 's00', 3, { s00: 3 });

        expect(result.actorSeq).toBe(4);
        expect(new Set(result.operations.map(item => item.seq))).toEqual(new Set([4]));
        expect(new Set(result.operations.map(item => item.docPath)).size).toBe(1);
    });


    it('rejects invalid document limits at every non-empty batching boundary', () => {
        const input = [operation('doc-1', 1)];
        for (const maxDocuments of [0, -1, 1.5, NaN, Infinity]) {
            expect(() => sequenceOperationsForBoundedTransactions(input, 's00', 0, {}, maxDocuments))
                .toThrow('Limite documenti sync non valido');
        }
    });


    it('rejects negative, non-integer or exhausted actor sequence coordinates before generating operations', () => {
        const operations = [operation('history_months/2026-01', 1)];
        for (const invalid of [-1, -100, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
            expect(() => sequenceOperationsForBoundedTransactions(
                operations, 's00', invalid, { s00: invalid },
            )).toThrow('Sequenza sync esaurita o non valida');
        }
    });

    it.each([
        { baseSeq: 3, baseClock: { s00: 5, s01: 9 } },
        { baseSeq: 5, baseClock: { s00: 3, s01: 9 } },
    ])('allocates after both the base counter and observed actor frontier: %j', ({ baseSeq, baseClock }) => {
        const input = [operation('nutrition_months/2026-01', 1)];
        const before = structuredClone(input);
        const observedClock = structuredClone(baseClock);
        const result = sequenceOperationsForBoundedTransactions(input, 's00', baseSeq, baseClock);
        expect(result).toEqual({
            actorSeq: 6,
            clock: { s00: 6, s01: 9 },
            operations: [{ ...before[0], seq: 6, clock: { s00: 6, s01: 9 } }],
        });
        expect(input).toEqual(before);
        expect(baseClock).toEqual(observedClock);
    });

});
