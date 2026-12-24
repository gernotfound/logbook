import equal from 'fast-deep-equal';
import { updateArchiveRecord } from './secureArchiveRepository';
import { assertWorkoutNotClosed } from './localSnapshotCommit';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { generateId } from '../utils/date';
import { type SemanticOperation } from './semanticProjection';
import { getCachedCatalog } from '../catalog/catalogService';
import { normalizeStorageOwner } from './owner';
import { requireBusinessId } from '../businessIdentity';
import {
    applyDomainOperations,
    compileDomainOperations,
    normalizeDomainOperationBatch,
    type DomainOperationBatch,
} from './domainOperations';
import {
    CURRENT_DATA_SCHEMA,
    CURRENT_LOCAL_ENVELOPE,
    CURRENT_SYNC_PROTOCOL,
} from '../schemaEvolution';
import { sequenceOperationsForBoundedTransactions } from './syncBatching';
import { validateLocalEnvelope, type LocalEnvelope } from './localEnvelopeValidation';

export type LocalWriteGuard = (current: LocalEnvelope | undefined) => boolean;

const currentEnvelopeVersions = () => ({
    version: CURRENT_LOCAL_ENVELOPE,
    dataSchemaVersion: CURRENT_DATA_SCHEMA,
    syncProtocolVersion: CURRENT_SYNC_PROTOCOL,
});

const parse = (value: unknown) => UserDataSchema.parse(value) as unknown as UserData;

export interface DomainCommitResult { operations: SemanticOperation[]; data: UserData; }

export async function commitDomainOperations(owner: string, batch: DomainOperationBatch, initialBase: UserData, guard?: LocalWriteGuard,
): Promise<DomainCommitResult> {
    owner = normalizeStorageOwner(owner);
    const domainOperations = normalizeDomainOperationBatch(batch);
    let fallbackData: UserData | undefined;
    const fallback = (): UserData => fallbackData ??= structuredClone(parse(initialBase));
    const catalog = await getCachedCatalog();
    let operations: SemanticOperation[] = [];
    let savedData = initialBase;
    await updateArchiveRecord<any>(owner, raw => {
        const current = validateLocalEnvelope(raw, owner);
        if (guard && !guard(current)) throw new Error('Commit locale invalidato dal cambio sessione');
        const base = current?.data ?? fallback();
        // A retry after a durable local completion can deliver an outstanding
        // journal without completing the same workout twice.
        const effectiveDomainOperations = domainOperations.map(operation => {
            if (operation.type !== 'workout.complete') return operation;
            const id = requireBusinessId(operation.workout.id, 'Allenamento completato');
            const previouslyClosed = current?.lastClosedWorkoutId === id || current?.closedWorkoutIds?.includes(id);
            if (!previouslyClosed) return operation;
            if (base.activeWorkout !== null || !base.history?.some(item => item.id === id)) {
                throw new Error('Allenamento già chiuso: impossibile completarlo nuovamente.');
            }
            return { type: 'active-workout.set' as const, workout: null };
        });
        const lastClosedWorkoutId = effectiveDomainOperations.reduce<string | undefined>((id, operation) => {
            if (operation.type === 'workout.complete') return requireBusinessId(operation.workout.id, 'Allenamento completato');
            if (operation.type === 'active-workout.set' && operation.deletedWorkoutId !== undefined) {
                if (operation.workout !== null) throw new Error('Eliminazione workout: stato incompatibile');
                return requireBusinessId(operation.deletedWorkoutId, 'Allenamento eliminato');
            }
            return id;
        }, undefined);
        const newlyClosedIds = effectiveDomainOperations.flatMap(operation =>
            operation.type === 'workout.complete'
                ? [requireBusinessId(operation.workout.id, 'Allenamento completato')]
                : operation.type === 'active-workout.set' && operation.deletedWorkoutId !== undefined
                    ? [requireBusinessId(operation.deletedWorkoutId, 'Allenamento eliminato')]
                    : []
        );
        for (const operation of effectiveDomainOperations) {
            if (operation.type === 'active-workout.set' && operation.workout) {
                assertWorkoutNotClosed(requireBusinessId(operation.workout.id, 'Allenamento attivo'), current);
            }
            if (operation.type === 'workout.complete') {
                assertWorkoutNotClosed(requireBusinessId(operation.workout.id, 'Allenamento completato'), current);
            }
        }
        if (lastClosedWorkoutId && effectiveDomainOperations.some(operation =>
            operation.type === 'active-workout.set' && operation.deletedWorkoutId !== undefined
        ) && base.activeWorkout && base.activeWorkout.id !== lastClosedWorkoutId) {
            throw new Error('Allenamento attivo cambiato prima della cancellazione');
        }
        const desired = applyDomainOperations(base, effectiveDomainOperations);
        const previousClosedIds = current?.closedWorkoutIds ?? [];
        // V5 envelopes written before the additive ledger retain only the last
        // closed ID. Fold it into the ledger before any subsequent closure can
        // replace that marker, without losing the fence for old browser tabs.
        const nextClosedIds = newlyClosedIds.length
            ? [...new Set([...previousClosedIds, ...(current?.lastClosedWorkoutId ? [current.lastClosedWorkoutId] : []), ...newlyClosedIds])]
            : previousClosedIds;
        const closure = {
            ...(lastClosedWorkoutId ? { lastClosedWorkoutId } : {}),
            ...(newlyClosedIds.length ? { closedWorkoutIds: nextClosedIds } : {}),
        };
        const closureChanged = (lastClosedWorkoutId !== undefined && lastClosedWorkoutId !== current?.lastClosedWorkoutId)
            || nextClosedIds.length !== previousClosedIds.length;
        const actorId = current?.actorId ?? generateId('actor');
        const baseSeq = current?.actorSeq ?? 0;
        const provisionalSeq = baseSeq + 1;
        const provisionalClock = { ...(current?.clock ?? {}), [actorId]: provisionalSeq };
        operations = compileDomainOperations(base, desired, effectiveDomainOperations, catalog, actorId, provisionalSeq, provisionalClock);
        savedData = desired;
        // The validated envelope is a newly parsed object. For a genuine
        // no-op return the ORIGINAL record, not the validated copy, so the
        // encrypted IndexedDB gateway can retain the exact ciphertext bytes.
        // Closure evidence is durable even with no journal
        // operations, and unprojected business changes still require a write.
        if (operations.length === 0 && current && !closureChanged
            && equal(current.data, desired)) return raw;
        if (operations.length === 0) return { ...(current ?? { completeMonths: [] }), ...currentEnvelopeVersions(), ...closure, owner, actorId, actorSeq: current?.actorSeq ?? 0, clock: current?.clock ?? {}, data: desired, baseline: current?.baseline ?? fallback(), completeMonths: current?.completeMonths ?? [], pending: current?.pending ?? [], syncMetaByDocument: current?.syncMetaByDocument ?? {}, revision: (current?.revision ?? 0) + (closureChanged ? 1 : 0) };
        const sequenced = sequenceOperationsForBoundedTransactions(operations, actorId, baseSeq, current?.clock ?? {});
        operations = sequenced.operations;
        return { ...(current ?? { completeMonths: [] }), ...currentEnvelopeVersions(), ...closure, owner, actorId, actorSeq: sequenced.actorSeq, clock: sequenced.clock, data: desired, baseline: current?.baseline ?? fallback(), completeMonths: current?.completeMonths ?? [], pending: owner === 'guest' ? [] : [...(current?.pending ?? []), ...operations], syncMetaByDocument: current?.syncMetaByDocument ?? {}, revision: (current?.revision ?? 0) + 1 };
    });
    return { operations, data: savedData };
}

