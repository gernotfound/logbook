import { beforeEach, afterEach, vi } from 'vitest';
import { render } from '@testing-library/react';
import { useAppStore } from '../../../src/store/useAppStore';
import { useDialogStore } from '../../../src/store/useDialogStore';
import { UserDataSchema } from '../../../src/lib/schema';
import type { WorkoutSession, UserData } from '../../../src/types';
import { captureSession } from '../../../src/lib/sync/session';
import TrainingSession from '../../../src/components/Training/TrainingSession';
import { AuthContext, defaultAuthContext } from '../../../src/contexts/AuthContextDef';
import { persistWorkoutSnapshot } from '../../../src/lib/sync/workoutDeviceSnapshot';

export const renderOwnedWorkoutSession = () => render(
    <AuthContext.Provider value={{ ...defaultAuthContext, isGuest: true }}>
        <TrainingSession />
    </AuthContext.Provider>,
);

export function workout(id: string, started = false): WorkoutSession & { id: string } {
    return {
        id, date: '2026-10-09', routineName: 'Workout',
        ...(started ? { globalStartTime: Date.now() - 60_000 } : {}),
        exercises: [{ id: 'se1', exId: 'bench', sessionNote: '',
            sets: [{ id: 's1', reps: '8', kg: '50' }] }],
    };
}
export function userData(data: Partial<UserData>): UserData {
    return UserDataSchema.parse(data) as unknown as UserData;
}

export const seedCurrentDeviceWorkout = (owner: string, snapshot: WorkoutSession): void =>
    persistWorkoutSnapshot(snapshot, owner);

export let owner: string;

export function installWorkoutLifecycleFixture() {
        beforeEach(() => {
            vi.clearAllMocks();
            // A failed case must not leave one-shot dialog outcomes for later tests.
            vi.mocked(useDialogStore.getState().showConfirm).mockReset().mockResolvedValue(true);
            vi.mocked(useDialogStore.getState().showAlert).mockReset().mockResolvedValue(undefined);
            owner = captureSession().owner;
            useAppStore.setState({
                userData: userData({}), dataOwner: owner, localWorkout: null,
                localPersistenceBlocked: false, syncHealth: 'synced',
                syncPresentation: 'normal', syncing: false, saveError: null,
                compatibilityStatus: 'ok',
            });
        });
        afterEach(() => vi.restoreAllMocks());
}
