import { describe, expect, it } from 'vitest';
import { parseStoredWorkout, type StoredWorkout } from '../../../src/lib/auth/kindeCandidateWorkoutDraft';
import { finishKindeWorkout, prepareKindeWorkout, startKindeWorkout } from '../../../src/lib/auth/kindeLocalWorkout';
import type { UserData } from '../../../src/types';

const startedAt = Date.UTC(2026, 11, 24, 10);
const routine = { id: 'legs', name: 'Gambe', exercises: [{ exId: 'squat', setsCount: 1 }] };
const cycle = (id: string, routineId: string) => ({ id, name: 'Ciclo ' + id, routines: [{ routineId, days: 1 }] });
const data = (change: object = {}) => ({
    routines: [routine], trainingCycles: [cycle('a', 'legs'), cycle('b', 'legs'), cycle('c', 'altra')], activeCycleId: 'a', ...change,
}) as unknown as UserData;
const free = () => prepareKindeWorkout({} as UserData, { kind: 'free' });
const started = () => startKindeWorkout(free(), null, startedAt);
const values = { mood: '4', pump: '', fatigue: '', water: '1,5', pains: ['ginocchio'] };

describe('stored copy of the account workout', () => {
    const closure = { kind: 'complete', writtenAt: startedAt } as const;
    it.each<[string, () => object]>([
        ['an unknown timer', () => ({ ...started(), timer: { version: 2 } })],
        ['a timer with values that would be dropped', () => ({ ...started(), timer: { version: 1, state: 'paused', startTime: 5, accumulated: 0 } })],
        ['the edit of a past workout', () => ({ ...started(), workout: { ...started().workout, isEditingHistory: true } })],
        ['the identity of a past workout', () => ({ ...started(), workout: { ...started().workout, originalHistoryId: 'w0' } })],
        ['a workout without a date', () => ({ ...started(), workout: { ...started().workout, date: undefined } })],
        ['a submission before the end', () => ({ ...started(), submitted: true })],
        ['an end time while still in progress', () => ({ ...started(), workout: { ...started().workout, globalEndTime: startedAt } })],
        ['an end without its time', () => ({ ...started(), closure })],
        ['a review before the start', () => ({ ...started(), review: { endedAt: startedAt - 1, values } })],
        ['a review of a workout never started', () => ({ ...free(), review: { endedAt: startedAt, values } })],
    ])('refuses %s', (_name, build) => {
        expect(() => parseStoredWorkout(build())).toThrow();
    });

    it('accepts a workout in progress, reviewed, finished or removed', () => {
        const review = { endedAt: startedAt, values };
        const finished = finishKindeWorkout(started(), startedAt, startedAt);
        for (const stored of [free(), started(), { ...started(), review }, { ...started(), review: { endedAt: null, values } },
            finished, { ...finished, submitted: true }, { ...started(), closure: { kind: 'delete', writtenAt: startedAt } }] as StoredWorkout[]) {
            expect(parseStoredWorkout(stored)).toMatchObject({ closure: stored.closure, review: stored.review });
        }
    });
});

describe('preparation of the account workout', () => {
    it('starts a routine from the cycle in use and only from that one', () => {
        expect(prepareKindeWorkout(data(), { kind: 'routine', routineId: 'legs', cycleId: 'a' }).workout)
            .toMatchObject({ routineId: 'legs', cycleId: 'a', cycleName: 'Ciclo a' });
        const from = (cycleId: string, activeCycleId: string) => () =>
            prepareKindeWorkout(data({ activeCycleId }), { kind: 'routine', routineId: 'legs', cycleId });
        expect(from('b', 'a')).toThrow('Rotazione del ciclo cambiata.');
        expect(from('c', 'c')).toThrow('Rotazione del ciclo cambiata.');
        expect(from('assente', 'assente')).toThrow('Rotazione del ciclo cambiata.');
    });

    it('starts a routine without a cycle and refuses a deleted one', () => {
        expect(prepareKindeWorkout(data({ activeCycleId: undefined }), { kind: 'routine', routineId: 'legs' }).workout.cycleId).toBeUndefined();
        expect(() => prepareKindeWorkout(data(), { kind: 'routine', routineId: 'eliminata' })).toThrow('Scheda non disponibile.');
    });

    it('records the check-in only when something was answered', () => {
        expect(startKindeWorkout(free(), { energy: undefined }, startedAt).workout).not.toHaveProperty('readiness');
        expect(startKindeWorkout(free(), { energy: undefined, stress: 2 }, startedAt).workout.readiness)
            .toMatchObject({ capturedAt: startedAt, stress: 2 });
    });
});

describe('end of the account workout', () => {
    it('settles duration and answers when it ends', () => {
        const stored = finishKindeWorkout({ ...started(), review: { endedAt: startedAt + 90_000, values } }, startedAt + 90_000, startedAt + 5);
        expect(stored).toMatchObject({ closure: { kind: 'complete', writtenAt: startedAt + 5 },
            workout: { globalEndTime: startedAt + 90_000, globalDurationStr: '00:01:30', moodRating: 4, waterLiters: 1.5, pains: ['ginocchio'] } });
    });

    it.each<[string, () => StoredWorkout, number]>([
        ['never started', free, startedAt],
        ['ended before its start', started, startedAt - 1],
        ['ended at an unreadable time', started, Number.NaN],
        ['ended at a fraction of a millisecond', started, startedAt + 0.5],
    ])('refuses a workout %s', (_name, build, endedAt) => {
        expect(() => finishKindeWorkout(build(), endedAt, startedAt)).toThrow('Non è possibile salvare la durata della seduta.');
    });
});
