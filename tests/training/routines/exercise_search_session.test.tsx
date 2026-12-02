import React from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent } from '@testing-library/react';
import { renderWithAuthenticatedTestOwner } from '../../setup';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import TrainingSession from '../../../src/components/Training/TrainingSession';
import { Logic } from '../../../src/lib/logic';
import type { WorkoutSession } from '../../../src/types';
import { useAppStore } from '../../../src/store/useAppStore';
import { mockLibrary } from './exerciseSearchTestFixture';
import { UserDataSchema } from '../../../src/lib/schema';
import { captureSession } from '../../../src/lib/sync/session';
import { initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';

    describe('4. TrainingSession Ad-Hoc Extra Exercise Integration', () => {
        beforeEach(async () => {
            await prepareUnlockedTestArchive('user:test-user-id');
        });

        it('4.1: TrainingSession renders ExerciseSearchDropdown for extra exercises', async () => {
            const activeWorkout: WorkoutSession = {
                id: 'w_test_1',
                routineId: 'rot_push',
                routineName: 'Scheda Spinta Base',
                date: Logic.getLocalDateString(),
                globalStartTime: Date.now(),
                exercises: [
                    {
                        id: 'se_bench',
                        exId: 'ex_bench',
                        sessionNote: '',
                        sets: [{ id: 's_1', kg: '80', reps: '8', done: true }]
                    }
                ]
            };

            const initialUserData = UserDataSchema.parse({
                profile: {} as any,
                library: mockLibrary as any,
                routines: [
                    {
                        id: 'rot_push',
                        name: 'Scheda Spinta Base',
                        exercises: [{ exId: 'ex_bench', setsCount: 3 }]
                    }
                ],
                trainingCycles: [],
                customFoods: [],
                supplements: [],
                history: [],
                nutrition: {},
                nutritionPlanning: {} as any,
                activeWorkout,
                activeCycleId: null
            });
            const owner = captureSession().owner;
            await initializeLocal(owner, initialUserData);

            const { container } = renderWithAuthenticatedTestOwner(<TrainingSession />, {
                localWorkout: activeWorkout,
                userData: initialUserData,
                dataOwner: owner
            });

            // Extra exercise section has search dropdown
            expect(container.textContent).toContain('Aggiungi esercizio');
            const searchInput = (container.querySelector('.exercise-search-container input') ||
                container.querySelector('input[role="combobox"]')) as HTMLInputElement;
            expect(searchInput).not.toBeNull();

            // Search for extra exercise
            fireEvent.change(searchInput, { target: { value: 'plank' } });
            const item = container.querySelector('.exercise-dropdown-item') as HTMLElement;
            expect(item).not.toBeNull();
            expect(item.textContent).toContain('Plank');

            // Click to add extra exercise
            await act(async () => {
                fireEvent.click(item);
                await useAppStore.getState().flushPendingSyncs();
            });

            // localWorkout should have 2 exercises
            const state = useAppStore.getState();
            expect(state.localWorkout?.exercises.length).toBe(2);
            expect(state.localWorkout?.exercises[1].exId).toBe('ex_plank');

            // Routine blueprint in userData.routines must remain strictly unchanged
            const blueprint = state.userData?.routines?.find(r => r.id === 'rot_push');
            expect(blueprint?.exercises.length).toBe(1);
            expect(blueprint?.exercises[0].exId).toBe('ex_bench');

            // The UI update is not enough: the production domain commit must survive in IndexedDB.
            const durable = await readLocal(owner);
            expect(durable?.data.activeWorkout?.exercises.map(exercise => exercise.exId))
                .toEqual(['ex_bench', 'ex_plank']);
            expect(durable?.data.routines?.find(routine => routine.id === 'rot_push')?.exercises)
                .toHaveLength(1);
            expect(state.localPersistenceBlocked).toBe(false);
        });

    })
