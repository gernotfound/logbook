import type { WorkoutSession } from '../../types';
import { persistWorkoutSnapshot } from './workoutDeviceSnapshot';
import { readDeviceValueStrict } from './deviceStorage';
import { captureSession, isCurrentSession } from './session';
import { equivalentWorkoutSnapshot } from './workoutSnapshotEquality';

type SessionSnapshot = ReturnType<typeof captureSession>;

export function persistOwnerBoundWorkoutSnapshot(
    session: SessionSnapshot,
    dataOwner: string | null,
    localWorkout: WorkoutSession | null,
    beforeFlush?: WorkoutSession | null,
): void {
    if (!isCurrentSession(session)) throw new Error('Sessione cambiata durante il salvataggio del workout.');

    // A missing/mismatched dataset owner means Zustand cannot prove ownership of the
    // device-critical workout. Never move or clear data under another owner's key.
    if (dataOwner !== session.owner) {
        if (localWorkout) throw new Error('Workout locale non attribuibile con sicurezza alla sessione corrente.');
        return;
    }

    if (beforeFlush !== undefined) {
        const raw = readDeviceValueStrict('workout', session.owner);
        // Malformed evidence must never become an empty baseline.
        const stored = raw === null ? null : JSON.parse(raw) as WorkoutSession | null;
        // No redundant write when the current workout is already durable.
        if (equivalentWorkoutSnapshot(stored, localWorkout)) return;
        // A flush may introduce a new local edit; only its preceding device
        // state is evidence that a competing tab has not advanced the workout.
        if (!equivalentWorkoutSnapshot(stored, beforeFlush)) {
            throw new Error('Workout modificato da un’altra scheda: copia condivisa preservata.');
        }
    }
    // OAuth return rechecks the guest after its transfer reservation exists.
    // An absent workout has nothing to flush: do not turn an empty no-op into a
    // forbidden device write. Existing/corrupt snapshots still take the normal
    // checked path and cannot be silently removed during a transfer.
    if (beforeFlush === undefined && localWorkout === null
        && readDeviceValueStrict('workout', session.owner) === null) {
        if (!isCurrentSession(session)) throw new Error('Sessione cambiata durante il salvataggio del workout.');
        return;
    }
    persistWorkoutSnapshot(localWorkout, session.owner);

    if (!isCurrentSession(session)) throw new Error('Sessione cambiata durante il salvataggio del workout.');
}
