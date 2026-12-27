import { getCycleVolumeFrequencies, isRepresentableCycleVolume } from './cycleLimits';
import type { TrainingCycle, WorkoutRoutine, Exercise } from '../../types';
import type { CycleVolumeResult } from './planning';

export function getDetailedMuscleCategory(mId: string): { key: string; label: string } {
    if (!mId) return { key: 'other', label: 'Altro' };
    const low = mId.toLowerCase();

    if (low.includes('pett') || low.includes('chest')) return { key: 'chest', label: 'Petto' };
    if (low.includes('trap')) return { key: 'traps', label: 'Trapezi' };
    if (low.includes('lomb') || low.includes('lower_back') || low.includes('lower-back')) return { key: 'core', label: 'Addome e Core' };
    if (low === 'lats' || low.startsWith('lats_') || low.includes('dors') || low.includes('schien') || low.includes('back') || low.includes('rhomboid')) {
        return { key: 'back', label: 'Dorso' };
    }
    if (low.includes('delt') || low.includes('spall') || low.includes('shoulder')) return { key: 'shoulders', label: 'Spalle' };
    if (low.includes('quad')) return { key: 'quads', label: 'Quadricipiti' };
    if (low.includes('femoral') || low.includes('hamstring')) return { key: 'hamstrings', label: 'Femorali' };
    if (low.includes('glute') || low.includes('abductor')) return { key: 'glutes', label: 'Glutei' };
    if (low.includes('adductor') || low.includes('addutt')) return { key: 'adductors', label: 'Adduttori' };
    if (low.includes('bicip') || low.includes('biceps') || low.includes('brachial')) return { key: 'biceps', label: 'Bicipiti' };
    if (low.includes('tricip') || low.includes('triceps')) return { key: 'triceps', label: 'Tricipiti' };
    if (low.includes('polp') || low.includes('calv')) return { key: 'calves', label: 'Polpacci' };
    if (low.includes('avambr') || low.includes('forearm') || low.includes('hand_flexors')) return { key: 'forearms', label: 'Avambracci' };
    if (low.includes('addom') || low.includes('abs') || low.includes('core') || low.includes('obliq')) return { key: 'core', label: 'Addome e Core' };
    if (low.includes('leg') || low.includes('gamb')) return { key: 'legs', label: 'Gambe (generale)' };

    return { key: 'other', label: 'Altro' };
}

export function calculateCycleVolume(
    cycle: TrainingCycle | null | undefined,
    routines: WorkoutRoutine[] = [],
    library: Exercise[] = []
): CycleVolumeResult {
    const routineMap = new Map<string, WorkoutRoutine>();
    routines.forEach(r => {
        if (r?.id) routineMap.set(r.id, r);
    });

    const libraryMap = new Map<string, Exercise>();
    library.forEach(e => {
        if (e?.id) libraryMap.set(e.id, e);
    });

    if (!cycle || !Array.isArray(cycle.routines) || cycle.routines.length === 0) {
        return {
            totalWorkoutsPerWeek: 0,
            totalSetsPerWeek: 0,
            highlightedMuscles: []
        };
    }

    const validRoutines = cycle.routines.filter(item => item && item.routineId && routineMap.has(item.routineId));
    if (validRoutines.length === 0) {
        return {
            totalWorkoutsPerWeek: 0,
            totalSetsPerWeek: 0,
            highlightedMuscles: []
        };
    }

    // Do not redistribute a missing routine's share onto other routines.
    const counts = getCycleVolumeFrequencies(cycle.routines, cycle.sessionsPerWeek);
    if (!counts) return {
        totalWorkoutsPerWeek: 0, totalSetsPerWeek: 0,
        highlightedMuscles: [],
    };
    const sessionsPerWeek = counts.sessionsPerWeek;

    const totalWorkoutsPerWeek = sessionsPerWeek;
    let totalSetsPerWeek = 0;
    let invalidVolume = false;
    const highlightedMusclesSet = new Set<string>();

    cycle.routines.forEach((item, index) => {
        const routine = routineMap.get(item.routineId);
        if (!routine) return;

        const effectiveFreq = counts.frequencies[index];

        (routine.exercises || []).forEach(routineEx => {
            if (!routineEx || !routineEx.exId) return;
            const libEx = libraryMap.get(routineEx.exId);
            if (!libEx) return;

            const sets = Number(routineEx.setsCount);
            if (!Number.isSafeInteger(sets) || sets < 1) { invalidVolume = true; return; }
            const weeklySetsForEx = sets * effectiveFreq;
            if (!isRepresentableCycleVolume(weeklySetsForEx)) { invalidVolume = true; return; }
            totalSetsPerWeek += weeklySetsForEx;

            // Process primary muscles only (as chosen by user)
            for (const mId of Array.isArray(libEx.muscles) ? libEx.muscles : []) {
                if (mId && typeof mId === 'string') highlightedMusclesSet.add(mId);
            }
        });
    });

    if (invalidVolume || !isRepresentableCycleVolume(totalSetsPerWeek)) {
        return { totalWorkoutsPerWeek: 0, totalSetsPerWeek: 0, highlightedMuscles: [] };
    }

    return {
        totalWorkoutsPerWeek,
        totalSetsPerWeek: Math.round(totalSetsPerWeek),
        highlightedMuscles: Array.from(highlightedMusclesSet)
    };
}
