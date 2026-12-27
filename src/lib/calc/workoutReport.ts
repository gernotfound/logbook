import type { NutritionDay, WorkoutSession } from '../../types';
import { getWorkoutDurationSeconds } from './workoutDuration';
import { finiteSum } from './finiteAnalyticsMath';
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
}

export interface WorkoutReportContext extends ProgressionBodyweightContext {
    nutrition?: Record<string, NutritionDay>;
}

function sumExerciseVolumes(
    exposures: ExerciseProgressionAnalysis['current'][],
): { total: number; complete: boolean } {
    let total = 0;
    let complete = true;
    for (const exposure of exposures) {
        // Cardio and timed sets have no mechanical tonnage to complete.
        if (exposure.trackingType === 'cardio' || exposure.trackingType === 'time') continue;
        if (!exposure.tonnageComplete || exposure.tonnageKg === undefined) {
            complete = false;
            continue;
        }
        const next = finiteSum(total, exposure.tonnageKg);
        if (next === null) {
            complete = false;
            continue;
        }
        total = next;
    }
    return { total, complete };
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
    const engine = computeProgressionEngine(
        currentWorkout,
        history,
        libraryMap ?? new Map<string, ProgressionExerciseRef>(),
        progressionContext,
    );

    const exerciseComparisons: ExerciseComparison[] = engine.exercises.map(progression => ({
        exId: progression.exId,
        exName: progression.exName,
        isPR: progression.isRecord,
        progression,
    }));

    const { total: totalVolume, complete: totalVolumeIsComplete } = sumExerciseVolumes(
        engine.exercises.map(progression => progression.current),
    );

    return {
        isFirstSession: engine.exercises.every(progression => !progression.previousComparable),
        workoutName: currentWorkout.routineName || 'Sessione',
        date: currentWorkout.date || '',
        durationSeconds: getWorkoutDurationSeconds(currentWorkout) ?? 0,
        totalVolume,
        totalVolumeIsComplete,
        exerciseComparisons,
        newPRs: exerciseComparisons.filter(comparison => comparison.isPR),
        ...(engine.density ? { density: engine.density } : {}),
    };
}
