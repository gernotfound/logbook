// Keep the existing workout calculation API stable for UI, hooks and analytics callers.
export { createExerciseLibrarySearcher } from './workoutSearch';
export { searchMuscles } from './workoutMuscleSearch';
export {
    parsePositiveWeight,
    calculateSetVolume,
    calculateWorkoutVolume,
} from './workoutVolume';
