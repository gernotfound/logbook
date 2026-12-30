import type { NutritionDay, WorkoutSession } from '../../types';
import { getWorkoutDurationSeconds } from './workoutDuration';
import { routineVolumeTrend, sumExerciseVolumes, type RoutineVolumePoint } from './workoutReportVolume';
import {
    computeProgressionEngine,
    type DensityProgressionAnalysis,
    type ExerciseProgressionAnalysis,
    type ProgressionBodyweightContext,
    type ProgressionExerciseRef,
} from './progression';

interface ExerciseComparison {
    exId: string;
    exName: string;
    isPR: boolean;
    progression: ExerciseProgressionAnalysis;
}

export interface WorkoutReport {
    isFirstSession: boolean;
    workoutName: string;
    date: string;
    durationSeconds: number;
    totalVolume: number;
    totalVolumeIsComplete: boolean;
    exerciseComparisons: ExerciseComparison[];
    newPRs: ExerciseComparison[];
    density?: DensityProgressionAnalysis;
    routineVolume?: RoutineVolumePoint[];
}

export interface WorkoutReportContext extends ProgressionBodyweightContext {
    nutrition?: Record<string, NutritionDay>;
}

export function computeWorkoutReport(
    currentWorkout: WorkoutSession,
    history: WorkoutSession[] = [],
    libraryMap?: Map<string, ProgressionExerciseRef> | null,
    userWeight?: number,
    context: WorkoutReportContext = {},
): WorkoutReport {
    const progressionContext: ProgressionBodyweightContext = {
        ...context,
        ...(userWeight !== undefined ? { explicitBodyweightKg: userWeight } : {}),
    };
    const availableExercises = libraryMap ?? new Map<string, ProgressionExerciseRef>();
    const engine = computeProgressionEngine(
        currentWorkout,
        history,
        availableExercises,
        progressionContext,
    );

    const exerciseComparisons: ExerciseComparison[] = engine.exercises.map(progression => ({
        exId: progression.exId,
        exName: progression.exName,
        isPR: progression.isRecord,
        progression,
    }));

    const exposures = engine.exercises.map(progression => progression.current);
    const { total: totalVolume, complete: totalVolumeIsComplete } = sumExerciseVolumes(exposures);
    const routineVolume = routineVolumeTrend(currentWorkout, history, exposures, availableExercises, context.nutrition);

    return {
        isFirstSession: engine.exercises.every(progression => !progression.previousComparable),
        workoutName: currentWorkout.routineName || 'Sessione',
        date: currentWorkout.date || '',
        durationSeconds: getWorkoutDurationSeconds(currentWorkout) ?? 0,
        totalVolume,
        totalVolumeIsComplete,
        exerciseComparisons,
        newPRs: exerciseComparisons.filter(comparison => comparison.isPR),
        ...(routineVolume ? { routineVolume } : {}),
        ...(engine.density ? { density: engine.density } : {}),
    };
}
