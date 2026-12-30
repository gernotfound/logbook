import type { NutritionDay, WorkoutSession } from '../../types';
import { finiteSum } from './finiteAnalyticsMath';
import { compareExposureCompatibility } from './progressionComparisons';
import { createHistoricalBodyweightLookup, normalizeExerciseExposureWithWeight } from './progressionExposure';
import { orderedEarlierSessions } from './progressionHistory';
import type { NormalizedExposure, ProgressionExerciseRef } from './progression';

export interface RoutineVolumePoint {
    id?: string;
    date: string;
    volume: number | null;
    previousVolume?: number;
    changes?: { higher: number; unchanged: number; lower: number };
    comparison: 'first' | 'different' | 'incomplete' | 'comparable';
}

export function sumExerciseVolumes(
    exposures: NormalizedExposure[],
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

const strengthExposures = (exposures: NormalizedExposure[]) =>
    exposures.filter(exposure => exposure.trackingType === 'weight_reps');

function volumeChanges(
    current: NormalizedExposure[],
    previous: NormalizedExposure[],
): RoutineVolumePoint['changes'] {
    const byId = new Map(previous.map(exposure => [exposure.exId, exposure]));
    if (current.length !== previous.length || byId.size !== previous.length
        || new Set(current.map(exposure => exposure.exId)).size !== current.length) return undefined;
    const counts = { higher: 0, unchanged: 0, lower: 0 };
    for (const exposure of current) {
        const earlier = byId.get(exposure.exId);
        // Missing RIR limits a performance claim, while the recorded workload is still measurable.
        if (!earlier || compareExposureCompatibility(exposure, earlier, false).level !== 'high'
            || earlier.tonnageKg === undefined || exposure.tonnageKg === undefined) return undefined;
        if (exposure.tonnageKg > earlier.tonnageKg) counts.higher++;
        else if (exposure.tonnageKg < earlier.tonnageKg) counts.lower++;
        else counts.unchanged++;
    }
    return counts;
}

export function routineVolumeTrend(
    workout: WorkoutSession,
    history: WorkoutSession[],
    current: NormalizedExposure[],
    library: Map<string, ProgressionExerciseRef>,
    nutrition: Record<string, NutritionDay> | undefined,
): RoutineVolumePoint[] | undefined {
    if (!workout.routineId) return undefined;
    // Keep an extra preceding session to compare the first visible point without shifting the graph.
    const earlier = orderedEarlierSessions(history.filter(session => session.routineId === workout.routineId), workout)
        .slice(-4);
    const usesBodyweight = earlier.some(session => (session.exercises ?? []).some(exercise => library.get(exercise.exId)?.isBodyweight));
    const weightAtDate = usesBodyweight ? createHistoricalBodyweightLookup(nutrition) : undefined;
    const exposures = earlier.map(session => strengthExposures((session.exercises ?? []).map(exercise => {
        const reference = library.get(exercise.exId);
        return normalizeExerciseExposureWithWeight(session, exercise, reference,
            reference?.isBodyweight ? weightAtDate?.(session.date ?? '') : undefined);
    })));
    exposures.push(strengthExposures(current));
    if (exposures.every(items => items.length === 0)) return undefined;

    const volumes = exposures.map(items => {
        const { total, complete } = sumExerciseVolumes(items);
        return complete && items.length > 0 && items.every(item => item.referenceSet && (item.tonnageKg ?? -1) >= 0)
            ? total : null;
    });
    return [...earlier, workout].map((session, index): RoutineVolumePoint => {
        const point = { id: session.id, date: session.date ?? '', volume: volumes[index] };
        if (index === 0) return { ...point, comparison: point.volume === null ? 'incomplete' : 'first' };
        const previousVolume = volumes[index - 1];
        if (point.volume === null || previousVolume === null) return { ...point, comparison: 'incomplete' };
        const changes = volumeChanges(exposures[index], exposures[index - 1]);
        if (!changes) return { ...point, comparison: 'different' };
        return { ...point, previousVolume, changes, comparison: 'comparable' };
    }).slice(-4);
}
