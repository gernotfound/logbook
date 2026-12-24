import { parseRoutineSetCount, previewRoutineSets } from '../../lib/routineSessionLimits';
import type { PlannedSetTechnique, ProgressionContract, RoutineExercise, SetTechnique } from '../../types';

function validIndex(index: number, length: number): boolean {
    return Number.isSafeInteger(index) && index >= 0 && index < length;
}

// parseInt would silently turn '8.5' or '8e2' into eight repetitions.
function parseExactInteger(value: string): number | null {
    if (!/^[+-]?\d+$/.test(value.trim())) return null;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
}

export function routineExerciseEditorActions(setRoutineExercises: (update: (current: RoutineExercise[]) => RoutineExercise[]) => void) {
    const handleAddExerciseToRoutine = (exId: string) => {
        if (!exId) return;
        setRoutineExercises(prev => [...prev, { exId, setsCount: 3 }]);
    };

    const handleUpdateSetsCount = (index: number, count: string | number) => {
        setRoutineExercises(prev => {
            if (!validIndex(index, prev.length)) return prev;
            const newExs = [...prev];
            const currentExercise = newExs[index];

            if (count === '' || count === undefined || count === null) {
                newExs[index] = { ...currentExercise, setsCount: '' };
                return newExs;
            }

            const parsed = parseRoutineSetCount(count);
            if (parsed === null) {
                // Keep the uncommitted input and set plans intact until the user
                // corrects it; truncating it would silently change the workout.
                newExs[index] = { ...currentExercise, setsCount: String(count) };
                return newExs;
            }

            const normalizedCount = parsed;
            const currentPlans = Array.isArray(currentExercise.setPlans) ? currentExercise.setPlans : [];
            const setPlans: PlannedSetTechnique[] = Array.from({ length: normalizedCount }, (_, setIndex) => ({
                ...(currentPlans[setIndex] || { technique: 'straight' as const }),
            }));

            newExs[index] = {
                ...currentExercise,
                setsCount: normalizedCount,
                setPlans,
            };
            return newExs;
        });
    };

    const handleUpdateReps = (index: number, field: 'minReps' | 'maxReps', value: string) => {
        setRoutineExercises(prev => {
            if (!validIndex(index, prev.length)) return prev;
            const newExs = [...prev];
            if (value.trim() === '') {
                const ex = { ...newExs[index] };
                delete ex[field];
                newExs[index] = ex;
            } else {
                const parsed = parseExactInteger(value);
                // Invalid intermediate input is not a request to erase a valid target.
                if (parsed === null) return prev;
                newExs[index] = { ...newExs[index], [field]: parsed };
            }
            return newExs;
        });
    };

    const handleUpdateSetPlan = (
        exerciseIndex: number,
        setIndex: number,
        technique: SetTechnique,
    ) => {
        setRoutineExercises(prev => {
            if (!validIndex(exerciseIndex, prev.length)) return prev;
            const exercises = [...prev];
            const exercise = { ...exercises[exerciseIndex] };
            const count = previewRoutineSets(exercise.setsCount, exercise.setPlans ?? []);
            if (!validIndex(setIndex, count)) return prev;
            const plans: PlannedSetTechnique[] = Array.from({ length: count }, (_, index) => ({
                ...(exercise.setPlans?.[index] || { technique: 'straight' as const }),
            }));
            plans[setIndex] = { technique };
            exercise.setPlans = plans;
            exercises[exerciseIndex] = exercise;
            return exercises;
        });
    };

    const handleUpdateSetPlanField = (
        exerciseIndex: number,
        setIndex: number,
        field: 'restSeconds' | 'segmentCount' | 'targetReps',
        value: string,
    ) => {
        setRoutineExercises(prev => {
            if (!validIndex(exerciseIndex, prev.length)) return prev;
            const exercises = [...prev];
            const exercise = { ...exercises[exerciseIndex] };
            const count = previewRoutineSets(exercise.setsCount, exercise.setPlans ?? []);
            if (!validIndex(setIndex, count)) return prev;
            const plans: PlannedSetTechnique[] = Array.from({ length: count }, (_, index) => ({
                ...(exercise.setPlans?.[index] || { technique: 'straight' as const }),
            }));
            const plan = { ...plans[setIndex] };
            const parsed = value.trim() === '' ? undefined : parseExactInteger(value);
            if (parsed === null) return prev;

            // A lone 1 is the start of 10-20 segments: it stays while typing, and saving refuses it.
            if (field === 'targetReps') {
                if (parsed === undefined || !Number.isFinite(parsed) || parsed < 1) delete plan.target;
                else plan.target = { type: 'reps', reps: parsed };
            } else if (parsed === undefined || !Number.isFinite(parsed) || parsed < (field === 'restSeconds' ? 0 : 1)) {
                delete plan[field];
            } else {
                plan[field] = parsed;
            }
            plans[setIndex] = plan;
            exercise.setPlans = plans;
            exercises[exerciseIndex] = exercise;
            return exercises;
        });
    };

    const handleUpdateExerciseMetadata = (
        index: number,
        field: 'technicalStandard' | keyof ProgressionContract,
        value: string,
    ) => {
        setRoutineExercises(prev => {
            if (!validIndex(index, prev.length)) return prev;
            const exercises = [...prev];
            const exercise = { ...exercises[index] };
            if (field === 'technicalStandard') {
                const normalized = value.trim();
                if (normalized) exercise.technicalStandard = value;
                else delete exercise.technicalStandard;
            } else {
                const contract: ProgressionContract = { ...(exercise.progressionContract || {}) };
                const normalized = value.trim();
                if (normalized) (contract as Record<string, unknown>)[field] = value;
                else delete (contract as Record<string, unknown>)[field];
                exercise.progressionContract = Object.keys(contract).length ? contract : undefined;
            }
            exercises[index] = exercise;
            return exercises;
        });
    };

    const handleRemoveExerciseFromRoutine = (indexToRemove: number, expected?: RoutineExercise) => {
        setRoutineExercises(prev => {
            let resolvedIndex = indexToRemove;
            if (expected) {
                // A dialog can settle after reorder or edit: identify the exact
                // draft snapshot shown when it was opened, not the old index.
                resolvedIndex = prev.indexOf(expected);
                if (resolvedIndex === -1 || prev.lastIndexOf(expected) !== resolvedIndex) return prev;
            }
            if (!validIndex(resolvedIndex, prev.length)) return prev;
            return prev.filter((_, idx) => idx !== resolvedIndex);
        });
    };

    const moveExercise = (index: number, direction: number) => {
        setRoutineExercises(prev => {
            if (!validIndex(index, prev.length) || !validIndex(index + direction, prev.length)
                || (direction !== -1 && direction !== 1)) return prev;
            const newExs = [...prev];
            if (direction === -1 && index > 0) {
                [newExs[index], newExs[index - 1]] = [newExs[index - 1], newExs[index]];
            } else if (direction === 1 && index < newExs.length - 1) {
                [newExs[index], newExs[index + 1]] = [newExs[index + 1], newExs[index]];
            }
            return newExs;
        });
    };

    return {
        handleAddExerciseToRoutine, handleUpdateSetsCount, handleUpdateReps, handleUpdateSetPlan,
        handleUpdateSetPlanField, handleUpdateExerciseMetadata,
        handleRemoveExerciseFromRoutine, moveExercise,
    };
}
