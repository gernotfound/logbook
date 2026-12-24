import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useWorkoutSession } from '../../../src/hooks/useWorkoutSession';
import { initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { useAppStore } from '../../../src/store/useAppStore';
import type { WorkoutSession } from '../../../src/types';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { installWorkoutLifecycleFixture, owner, userData, workout } from './workoutLifecycleFixture';

const mounted = () => renderHook(() => useWorkoutSession()).result;
const current = () => useAppStore.getState().localWorkout;

describe('workouts with missing or damaged data', () => {
    installWorkoutLifecycleFixture();
    beforeEach(() => prepareUnlockedTestArchive(owner));

    it('starts and ends a routine without exercises', async () => {
        const initial = userData({ routines: [{ id: 'empty', name: 'Vuota', exercises: [] }] });
        await initializeLocal(owner, initial);
        useAppStore.setState({ userData: initial });
        const session = mounted();
        await act(async () => { await session.current.startWorkout('empty'); });
        expect(current()?.exercises).toEqual([]);
        await act(async () => { await session.current.endWorkout(); });
        expect(current()).toBeNull();
        expect((await readLocal(owner))?.data.activeWorkout).toBeNull();
    });

    it.each([
        ['exercises and pains', { exercises: null, pains: null }],
        ['ratings and water', { moodRating: 'alto', pumpRating: 'x', fatigueRating: 'x', waterLiters: 'x' }],
    ])('ends a workout with damaged %s', async (_name, damage) => {
        useAppStore.setState({ localWorkout: { ...workout('damaged', true), ...damage } as unknown as WorkoutSession });
        const session = mounted();
        await act(async () => { await session.current.endWorkout(); });
        expect(current()).toBeNull();
    });

    it('repairs an incomplete past workout when opening it', async () => {
        const past = {
            ...workout('past', true), globalEndTime: Date.now(),
            exercises: [{ id: 'a', exId: 'bench', sets: [{ kg: 80, reps: 8 }, { kg: null, segments: null }] }, { id: 'b', exId: 'squat', sets: null }],
        } as unknown as WorkoutSession;
        useAppStore.setState({ userData: { ...userData({}), history: [past] } });
        const session = mounted();
        await act(async () => { expect(await session.current.startEditHistoricalWorkout(past)).toBe(true); });
        expect(current()).toMatchObject({
            isEditingHistory: true, originalHistoryId: 'past',
            exercises: [{ sets: [{ id: expect.any(String), kg: '80', reps: '8' }, { id: expect.any(String) }] }, { sets: [] }],
        });
    });

    it('does not save a normal workout as a change to the history', async () => {
        const live = workout('live', true);
        useAppStore.setState({ localWorkout: live });
        const session = mounted();
        await act(async () => { expect(await session.current.saveHistoryEdit()).toBe(false); });
        expect(current()).toBe(live);
        expect(useAppStore.getState().userData?.history).toEqual([]);
    });
});
