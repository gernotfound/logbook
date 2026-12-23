import type { WorkoutSession } from '../../types';
import { writeDeviceValue } from './deviceStorage';
import { storageOwner } from './session';

/** Synchronous device copy of the workout in progress, sealed by the owner's vault. */
export function persistWorkoutSnapshot(workout: WorkoutSession | null, owner = storageOwner()): void {
    writeDeviceValue('workout', workout === null ? null : JSON.stringify(workout), owner);
}
