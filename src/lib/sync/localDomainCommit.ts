import equal from 'fast-deep-equal';
import { currentEnvelopeVersions, newLocalEnvelope, updateLocal } from './localArchiveBootstrap';
import { assertWorkoutNotClosed } from './localSnapshotCommit';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { normalizeStorageOwner } from './owner';
import { requireBusinessId } from '../businessIdentity';
import {
    applyDomainOperations,
    normalizeDomainOperationBatch,
    type DomainOperationBatch,
} from './domainOperations';
import type { LocalEnvelope } from './localEnvelopeValidation';

export type LocalWriteGuard = (current: LocalEnvelope | undefined) => boolean;

const parse = (value: unknown) => UserDataSchema.parse(value) as unknown as UserData;

export async function commitDomainOperations(owner: string, batch: DomainOperationBatch, initialBase: UserData, guard?: LocalWriteGuard,
): Promise<UserData> {
    owner = normalizeStorageOwner(owner);
    const domainOperations = normalizeDomainOperationBatch(batch);
    let fallbackData: UserData | undefined;
    const fallback = (): UserData => fallbackData ??= structuredClone(parse(initialBase));
    let savedData = initialBase;
    await updateLocal(owner, current => {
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
        const nextClosedIds = newlyClosedIds.length
            ? [...new Set([...previousClosedIds, ...newlyClosedIds])]
            : previousClosedIds;
        const closure = {
            ...(lastClosedWorkoutId ? { lastClosedWorkoutId } : {}),
            ...(newlyClosedIds.length ? { closedWorkoutIds: nextClosedIds } : {}),
        };
        const closureChanged = (lastClosedWorkoutId !== undefined && lastClosedWorkoutId !== current?.lastClosedWorkoutId)
            || nextClosedIds.length !== previousClosedIds.length;
        savedData = desired;
        // For a genuine no-op return the observed envelope itself, so the
        // encrypted IndexedDB gateway can retain the exact ciphertext bytes.
        // Closure evidence is durable even without a business change.
        if (current && !closureChanged && equal(current.data, desired)) return current;
        return { ...(current ?? newLocalEnvelope(owner, fallback())), ...currentEnvelopeVersions(), ...closure,
            data: desired, pending: [], revision: (current?.revision ?? 0) + 1 };
    });
    return savedData;
}

