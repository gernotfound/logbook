import { beforeEach, describe, expect, it } from 'vitest';
import { abortMarkedArchiveWrite, editBase, firstPartySession, owner, principal, serializeAccountLocks, switchedAccount, uid } from './kindeOnlineAccountFixture';
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { submitKindeOnlineDomainIntent } from '../../../src/lib/auth/kindeOnlineFitnessReadiness';
import { unlockVaultForOwner } from '../../../src/lib/sync/secureArchiveSession';
import { openKindeOnlineFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { deviceCopies } from './deviceCopiesFixture';
import type { UserData } from '../../../src/types';
import { protectedDeviceKey } from '../../../src/lib/sync/deviceStorageKeys';
import { KindeDraftDiscarded } from '../../../src/lib/auth/kindeCandidateCatalogDraft';
import { KindeCandidateBoundaryError } from '../../../src/lib/auth/kindeCandidateClient';

describe('online account: routines, exercises and cycles', () => {
    beforeEach(serializeAccountLocks);

    it.each([false, true])('uses the verified routine and discards earlier conflicting edits when the routine changes (deleted: %s)', async deleted => {
        const f = await createCloudKeyHttpFixture([uid]);
        const name = 'draft_routine';
        const slot = protectedDeviceKey(name, owner);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const exercise = { id: 'existing-exercise', name: 'Rematore sintetico', setsCount: 3, sets: [] };
            const original = { id: 'existing-routine', name: 'Scheda originale', exercises: [{ exId: exercise.id, setsCount: 3 }] };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'exercise.upsert', exercise },
            })).toEqual({ kind: 'acknowledged' });
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: { type: 'routine.create', routine: original },
            })).toEqual({ kind: 'acknowledged' });
            const first = await openKindeOnlineFitnessRealm(options);
            let sealed: string | null;
            try {
                const earlier = await first.openRoutineDraft(original.id);
                earlier.write({ name: 'Scheda in bozza', exercises: [{ exId: exercise.id, setsCount: 2 }] });
                sealed = localStorage.getItem(slot);
                expect(sealed).toMatch(/^tlb-sealed:v1:/);
            } finally { first.close(); }

            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 3),
                operation: deleted ? { type: 'routine.delete', id: original.id }
                    : { type: 'routine.edit', id: original.id, name: 'Scheda attuale', exercises: [{ exId: exercise.id, setsCount: 4 }] },
            })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const draft = await next.openRoutineDraft(deleted ? undefined : original.id);
                expect(draft.initial).toMatchObject(deleted ? { editing: false, name: '', exercises: [] } : {
                    editing: true, routineId: original.id, name: 'Scheda attuale', exercises: [{ exId: exercise.id, setsCount: 4 }],
                });
                expect(draft.hasRetainedInput).toBe(false);
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(3);

                draft.write({ name: 'Scheda confermata', exercises: draft.initial.exercises });
                expect(await next.saveRoutineDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                const routines = next.snapshot()?.data.routines;
                const saved = routines?.find(item => item.name === 'Scheda confermata');
                expect(saved).toBeDefined();
                if (deleted) {
                    expect(saved?.id).not.toBe(original.id);
                    expect(routines?.some(item => item.id === original.id)).toBe(false);
                } else expect(saved).toMatchObject({ id: original.id, exercises: [{ exId: exercise.id, setsCount: 4 }] });
                expect(f.count('online_sync_receipts', uid)).toBe(4);
            } finally { next.close(); }

            expect(localStorage.getItem(slot)).toBeNull();
        } finally { f.close(); }
    });

    it.each([false, true])('discards conflicting personal exercise edits after a verified account change (deleted: %s)', async deleted => {
        const f = await createCloudKeyHttpFixture([uid]);
        const name = 'draft_exercise';
        const slot = protectedDeviceKey(name, owner);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const original = { id: 'existing-exercise', name: 'Rematore sintetico', setsCount: 3, sets: [] };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'exercise.upsert', exercise: original },
            })).toEqual({ kind: 'acknowledged' });
            const first = await openKindeOnlineFitnessRealm(options);
            let sealed: string | null;
            try {
                const earlier = await first.openExerciseDraft(original.id);
                earlier.write({ ...earlier.initial.values, name: 'Bozza precedente', notes: 'Nota locale' });
                sealed = localStorage.getItem(slot);
                expect(sealed).toMatch(/^tlb-sealed:v1:/);
            } finally { first.close(); }

            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: deleted ? { type: 'exercise.delete', id: original.id, expectedRoutineIds: [] }
                    : { type: 'exercise.edit', id: original.id, fields: { name: 'Rematore attuale', notes: 'Nota server' } },
            })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const draft = await next.openExerciseDraft(deleted ? undefined : original.id);
                expect(draft.initial).toMatchObject({ editingId: deleted ? null : original.id,
                    values: deleted ? { name: '', notes: '' } : { name: 'Rematore attuale', notes: 'Nota server' } });
                expect(draft.hasRetainedInput).toBe(false);
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(2);

                draft.write({ ...draft.initial.values, name: 'Rematore aggiornato' });
                expect(await next.saveExerciseDraft(draft)).toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                });
                const saved = next.snapshot()?.data.library?.find(item => item.name === 'Rematore aggiornato');
                expect(saved).toBeDefined();
                if (deleted) {
                    expect(saved?.id).not.toBe(original.id);
                    expect(next.snapshot()?.data.library?.some(item => item.id === original.id)).toBe(false);
                } else expect(saved).toMatchObject({ id: original.id, notes: 'Nota server' });
                expect(f.count('online_sync_receipts', uid)).toBe(3);
                const fresh = await next.openExerciseDraft();
                expect(fresh.initial).toMatchObject({ editingId: null, values: { name: '' } });
                expect(fresh.hasRetainedInput).toBe(false);
            } finally { next.close(); }

            expect(localStorage.getItem(slot)).toBeNull();
        } finally { f.close(); }
    });

    it.each([false, true])('discards a conflicting history draft without overwriting or recreating a workout (deleted: %s)', async deleted => {
        const f = await createCloudKeyHttpFixture([uid]);
        const name = 'draft:history-workout';
        const slot = protectedDeviceKey(name, owner);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const original = { id: 'existing-history', date: '2026-11-20', routineName: 'Seduta originale',
                globalDurationStr: '00:30:00', exercises: [] };
            const other = { ...original, id: 'other-history', date: '2026-11-21', routineName: 'Altra seduta' };
            const active = { id: 'kept-active-workout', date: '2026-11-22', routineName: 'Seduta corrente', exercises: [] };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'history.upsert', workout: original },
            })).toEqual({ kind: 'acknowledged' });
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: { type: 'history.upsert', workout: other },
            })).toEqual({ kind: 'acknowledged' });
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 3),
                operation: { type: 'active-workout.set', workout: active },
            })).toEqual({ kind: 'acknowledged' });

            const first = await openKindeOnlineFitnessRealm(options);
            let sealed: string | null;
            try {
                const earlier = await first.openHistoryWorkoutDraft(original.id);
                earlier.write({ workout: earlier.initial.workout, ratings: { ...earlier.initial.ratings, water: '0.5' } });
                sealed = localStorage.getItem(slot);
                expect(sealed).toMatch(/^tlb-sealed:v1:/);
            } finally { first.close(); }
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 4),
                operation: deleted ? { type: 'history.delete', id: original.id }
                    : { type: 'history.upsert', workout: { ...original, waterLiters: 1.5 } },
            })).toEqual({ kind: 'acknowledged' });

            const next = await openKindeOnlineFitnessRealm(options);
            try {
                if (deleted) await expect(next.openHistoryWorkoutDraft()).rejects.toBeInstanceOf(KindeDraftDiscarded);
                const target = deleted ? other.id : original.id;
                const draft = await next.openHistoryWorkoutDraft(target);
                expect(draft.initial).toMatchObject({ stale: false, workout: { id: target },
                    ratings: { water: deleted ? '' : '1.5' } });
                expect(draft.hasRetainedInput).toBe(false);
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(4);

                draft.write({ workout: draft.initial.workout, ratings: { ...draft.initial.ratings, mood: '4' } });
                expect(await next.saveHistoryWorkoutDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                const data = next.snapshot()?.data;
                expect(data?.activeWorkout).toMatchObject(active);
                expect(data?.history?.find(workout => workout.id === target)).toMatchObject({ moodRating: 4 });
                if (deleted) expect(data?.history?.some(workout => workout.id === original.id)).toBe(false);
                else expect(data?.history?.find(workout => workout.id === original.id)).toMatchObject({ waterLiters: 1.5 });
                expect(f.count('online_sync_receipts', uid)).toBe(5);
            } finally { next.close(); }

            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = await deviceCopies(owner);
                expect(evidence.recovery[name]).toBeUndefined();
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it.each([false, true])('uses current cycle values and discards conflicting input (deleted: %s)', async deleted => {
        const f = await createCloudKeyHttpFixture([uid]);
        const name = 'draft_training_cycle';
        const slot = protectedDeviceKey(name, owner);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const routine = { id: 'existing-routine', name: 'Scheda sintetica', exercises: [] };
            const original = {
                id: 'existing-cycle', name: 'Ciclo originale', durationWeeks: 4, sessionsPerWeek: 2,
                startDate: '2026-10-12', endDate: '2026-11-08', notes: 'Prima nota',
                routines: [{ routineId: routine.id, frequencyPerWeek: 2 }],
            };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'routine.create', routine },
            })).toEqual({ kind: 'acknowledged' });
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: { type: 'training-cycle.upsert', expected: null, cycle: original },
            })).toEqual({ kind: 'acknowledged' });
            const first = await openKindeOnlineFitnessRealm(options);
            const verified = first.snapshot()!.data;
            const expected = verified.trainingCycles!.find(item => item.id === original.id)!;
            let sealed: string | null;
            try {
                const earlier = await first.openCycleDraft(original.id);
                earlier.write({ ...earlier.initial.values, name: 'Ciclo in bozza', notes: 'Nota locale' });
                sealed = localStorage.getItem(slot);
                expect(sealed).toMatch(/^tlb-sealed:v1:/);
            } finally { first.close(); }

            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 3),
                operation: deleted ? { type: 'training-cycle.remove', expected, expectedActiveId: verified.activeCycleId ?? null }
                    : { type: 'training-cycle.upsert', expected, cycle: { ...expected, name: 'Ciclo attuale', notes: 'Nota server' } },
            })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const draft = await next.openCycleDraft(deleted ? undefined : original.id);
                expect(draft.initial).toMatchObject({
                    cycle: deleted ? null : { id: original.id },
                    values: deleted ? { name: '', notes: '', cycleRoutines: [] } : { name: 'Ciclo attuale', notes: 'Nota server' },
                });
                expect(draft.hasRetainedInput).toBe(false);
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(3);

                draft.write({ ...draft.initial.values, name: 'Ciclo confermato',
                    cycleRoutines: original.routines });
                expect(await next.saveCycleDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                const data = next.snapshot()?.data;
                const saved = data?.trainingCycles?.find(item => item.name === 'Ciclo confermato');
                expect(saved).toMatchObject({ routines: original.routines });
                expect(data?.activeCycleId).toBe(saved?.id);
                if (deleted) {
                    expect(saved?.id).not.toBe(original.id);
                    expect(data?.trainingCycles?.some(item => item.id === original.id)).toBe(false);
                } else expect(saved).toMatchObject({ id: original.id, notes: 'Nota server' });
                expect(f.count('online_sync_receipts', uid)).toBe(4);
            } finally { next.close(); }

            expect(localStorage.getItem(slot)).toBeNull();
        } finally { f.close(); }
    });
});
