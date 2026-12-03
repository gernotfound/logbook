import { InvalidRoutineSessionPlanError, MAX_ROUTINE_SEGMENTS, MAX_ROUTINE_SETS, requireRoutineSessionCount } from '../../lib/routineSessionLimits';
import { generateId, getLocalDateString } from '../../lib/utils/date';
import { formatDuration, normalizeDuration } from '../../lib/utils/duration';
import { validateWorkoutRatings } from '../../lib/calc/workoutSession';
import type { UserData, WorkoutRoutine, WorkoutSession } from '../../types';
import { assertWorkoutClockHealthy } from '../../lib/workoutClockGuard';

export interface WorkoutCycleInfo {
    cycleId?: string;
    cycleName?: string;
}

export interface WorkoutCompletionDraft {
    mood: string;
    pump: string;
    fatigue: string;
    water: string;
    pains: string[];
}

export interface WorkoutPreparationRuntime {
    generateId: (prefix: string) => string;
    getLocalDateString: (value?: Date | string | number) => string;
    now: () => number;
}

const defaultRuntime: WorkoutPreparationRuntime = {
    generateId: (prefix) => generateId(prefix),
    getLocalDateString: (value) => getLocalDateString(value),
    now: () => new Date().getTime(),
};

function repairWorkoutInstanceIdentities(
    workout: WorkoutSession,
    runtime: WorkoutPreparationRuntime,
): WorkoutSession {
    const unique = (raw: unknown, prefix: string, seen: Set<string>): string => {
        let id = typeof raw === 'string' ? raw.trim() : '';
        if (!id || id === 'undefined' || id === 'null' || id.includes('/') || seen.has(id)) {
            do { id = runtime.generateId(prefix); } while (seen.has(id));
        }
        seen.add(id);
        return id;
    };

    const exerciseIds = new Set<string>();
    return {
        ...workout,
        exercises: (workout.exercises ?? []).map(exercise => {
            const setIds = new Set<string>();
            return {
                ...exercise,
                id: unique(exercise.id, 'se', exerciseIds),
                sets: (exercise.sets ?? []).map(set => {
                    const segmentIds = new Set<string>();
                    return {
                        ...set,
                        id: unique(set.id, 's', setIds),
                        ...(set.segments !== undefined ? { segments: set.segments?.map(segment => ({
                            ...segment,
                            id: unique(segment.id, 'seg', segmentIds),
                        })) } : {}),
                    };
                }),
            };
        }),
    };
}

export function parseOptionalWaterLiters(value: unknown): number | undefined {
    if (typeof value !== 'string' && typeof value !== 'number') return undefined;
    const raw = String(value).trim();
    // Number/parseFloat alone accept partial or non-decimal values.
    if (!/^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(raw)) return undefined;
    const parsed = Number(raw.replace(',', '.'));
    return Number.isFinite(parsed) ? parsed : undefined;
}

export function buildRoutineWorkout(
    userData: UserData | null | undefined,
    routine: WorkoutRoutine,
    cycleInfo?: WorkoutCycleInfo,
    runtime: WorkoutPreparationRuntime = defaultRuntime,
): WorkoutSession {
    const activeCycleId = userData?.activeCycleId;
    const activeCycle = activeCycleId ? (userData?.trainingCycles || []).find(c => c.id === activeCycleId) : null;
    const belongsToActiveCycle = activeCycle && (activeCycle.routines || []).some(r => r.routineId === routine.id);

    const assignedCycleId = cycleInfo?.cycleId || (belongsToActiveCycle ? activeCycle.id : undefined);
    const assignedCycle = assignedCycleId
        ? (userData?.trainingCycles || []).find(cycle => cycle.id === assignedCycleId)
        : undefined;
    const assignedCycleName = cycleInfo?.cycleName || assignedCycle?.name || (belongsToActiveCycle ? activeCycle.name : undefined);
    const assignedCycleStrategy = assignedCycle?.strategy ? structuredClone(assignedCycle.strategy) : undefined;

    const libraryMap = new Map((userData?.library ?? []).map(exercise => [exercise.id, exercise]));

    return {
        id: runtime.generateId('w'),
        routineId: routine.id,
        routineName: routine.name,
        cycleId: assignedCycleId,
        cycleName: assignedCycleName,
        ...(assignedCycleStrategy ? { cycleStrategy: assignedCycleStrategy } : {}),
        date: runtime.getLocalDateString(),
        ratingScale: 5,
        exercises: (routine.exercises || []).map((ex: any) => {
            // Imported plans may contain unused huge arrays; reject them
            // before allocating sets or cloning their nested contents.
            if (Array.isArray(ex.setPlans) && ex.setPlans.length > MAX_ROUTINE_SETS) {
                throw new InvalidRoutineSessionPlanError();
            }
            const libDef = libraryMap.get(ex.exId);
            const isCardio = libDef?.trackingType === 'cardio';
            // A routine with no usable set count must be corrected, not silently
            // converted into a different workout.
            const setsCount = isCardio ? 1 : requireRoutineSessionCount(Number(ex.setsCount), MAX_ROUTINE_SETS);
            const sets = [];
            for (let i = 0; i < setsCount; i++) {
                const setObj: any = { id: runtime.generateId('s'), kg: '', reps: '' };
                const plan = ex.setPlans?.[i];
                const plannedTechnique = plan?.technique || ex.defaultTechnique;
                if (plannedTechnique === 'dropset' || ['rest_pause', 'cluster', 'rep_match', 'diminishing'].includes(plannedTechnique)) {
                    setObj.technique = plannedTechnique;
                    const extraSegments = plan?.segmentCount === undefined
                        ? 1
                        : Math.max(1, requireRoutineSessionCount(plan.segmentCount, MAX_ROUTINE_SEGMENTS) - 1);
                    setObj.segments = Array.from({ length: extraSegments }, () => ({
                        id: runtime.generateId('seg'),
                        kg: '',
                        reps: '',
                        ...(plan?.restSeconds !== undefined ? { restBeforeSeconds: plan.restSeconds } : {}),
                    }));
                    if (plan?.target) setObj.target = structuredClone(plan.target);
                } else if (plannedTechnique === 'isometrics') {
                    setObj.segments = [{ id: runtime.generateId('seg'), kg: '', reps: '', time: '', technique: 'isometry' }];
                }
                sets.push(setObj);
            }
            const result: any = { id: runtime.generateId('se'), exId: ex.exId, sets, sessionNote: '' };
            if (ex.defaultTechnique) result.defaultTechnique = ex.defaultTechnique;
            if (ex.setPlans) result.setPlans = structuredClone(ex.setPlans);
            if (ex.minReps) result.minReps = ex.minReps;
            if (ex.maxReps) result.maxReps = ex.maxReps;
            if (ex.technicalStandard) result.technicalStandard = ex.technicalStandard;
            if (ex.progressionContract) result.progressionContract = structuredClone(ex.progressionContract);
            return result;
        }),
    };
}

export function buildFreeWorkout(runtime: WorkoutPreparationRuntime = defaultRuntime): WorkoutSession {
    return {
        id: runtime.generateId('w'),
        routineName: 'Allenamento libero',
        date: runtime.getLocalDateString(),
        ratingScale: 5,
        exercises: [],
    };
}

export function prepareHistoricalWorkoutForEditing(
    workout: WorkoutSession,
    runtime: WorkoutPreparationRuntime = defaultRuntime,
): WorkoutSession {
    let durationStr = workout.globalDurationStr || workout.manualDurationStr;
    if (!durationStr && workout.globalStartTime && workout.globalEndTime) {
        const diff = Math.max(0, Math.floor((workout.globalEndTime - workout.globalStartTime) / 1000));
        durationStr = formatDuration(diff);
    } else {
        durationStr = normalizeDuration(durationStr);
    }

    const sanitizedExercises = (workout.exercises || []).map((ex: any) => ({
        ...ex,
        id: ex.id || runtime.generateId('se'),
        sets: (ex.sets || []).map((s: any) => ({
            ...s,
            id: s.id || runtime.generateId('s'),
            kg: s.kg !== undefined && s.kg !== null ? String(s.kg) : '',
            reps: s.reps !== undefined && s.reps !== null ? String(s.reps) : '',
            time: s.time !== undefined && s.time !== null ? String(s.time) : '',
            segments: Array.isArray(s.segments) ? s.segments.map((segment: any) => ({
                ...segment,
                id: segment.id || runtime.generateId('seg'),
                kg: segment.kg !== undefined && segment.kg !== null ? String(segment.kg) : '',
                reps: segment.reps !== undefined && segment.reps !== null ? String(segment.reps) : '',
                ...(segment.time !== undefined && segment.time !== null ? { time: String(segment.time) } : {}),
            })) : undefined,
        })),
    }));

    return {
        ...workout,
        exercises: sanitizedExercises,
        isEditingHistory: true,
        originalHistoryId: workout.id,
        manualDurationStr: durationStr,
    };
}

export function prepareHistoricalWorkoutForSave(
    currentWorkout: WorkoutSession,
    targetId: string,
    ratings: { mood: string; pump: string; fatigue: string },
    water: string,
    manualDuration: string,
    runtime: WorkoutPreparationRuntime = defaultRuntime,
): WorkoutSession {
    const valRes = validateWorkoutRatings(ratings.mood, ratings.pump, ratings.fatigue);
    const durationStr = normalizeDuration(
        manualDuration?.trim() || currentWorkout.manualDurationStr || currentWorkout.globalDurationStr || '00:00:00',
    );

    const updatedWorkout: WorkoutSession = {
        ...currentWorkout,
        id: targetId,
        globalDurationStr: durationStr,
        manualDurationStr: durationStr,
        moodRating: valRes.mood,
        pumpRating: valRes.pump,
        fatigueRating: valRes.fatigue,
        waterLiters: parseOptionalWaterLiters(water),
        pains: Array.isArray(currentWorkout.pains) ? currentWorkout.pains : [],
        date: currentWorkout.date || (currentWorkout.globalStartTime ? runtime.getLocalDateString(currentWorkout.globalStartTime) : runtime.getLocalDateString()),
    };

    if (updatedWorkout.waterLiters === undefined) delete updatedWorkout.waterLiters;
    delete updatedWorkout.isEditingHistory;
    delete updatedWorkout.originalHistoryId;
    return updatedWorkout;
}

export function applyWorkoutCompletionDraft(
    currentWorkout: WorkoutSession,
    draft: WorkoutCompletionDraft,
): WorkoutSession {
    const valRes = validateWorkoutRatings(draft.mood, draft.pump, draft.fatigue);
    const waterValue = parseOptionalWaterLiters(draft.water);

    const nextWorkout: WorkoutSession = {
        ...currentWorkout,
        moodRating: valRes.mood,
        pumpRating: valRes.pump,
        fatigueRating: valRes.fatigue,
        pains: [...draft.pains],
    };

    if (waterValue !== undefined) {
        nextWorkout.waterLiters = waterValue;
    } else {
        delete nextWorkout.waterLiters;
    }

    return nextWorkout;
}

export function prepareCompletedWorkout(
    currentWorkout: WorkoutSession,
    endTime: number,
    runtime: WorkoutPreparationRuntime = defaultRuntime,
): {
    finishedWorkout: WorkoutSession;
    diff: number;
    durationStr: string;
    sessionPains: string[];
} {
    const normalizedWorkout = repairWorkoutInstanceIdentities(currentWorkout, runtime);
    const valRes = validateWorkoutRatings(
        String(normalizedWorkout.moodRating ?? ''),
        String(normalizedWorkout.pumpRating ?? ''),
        String(normalizedWorkout.fatigueRating ?? ''),
    );
    const startTime = normalizedWorkout.globalStartTime || endTime;
    if (normalizedWorkout.globalStartTime && normalizedWorkout.id) {
        assertWorkoutClockHealthy(String(normalizedWorkout.id), normalizedWorkout.globalStartTime, endTime);
    }
    const diff = Math.max(0, Math.floor((endTime - startTime) / 1000));
    const durationStr = formatDuration(diff);
    const sessionPains = Array.isArray(normalizedWorkout.pains) ? normalizedWorkout.pains : [];

    const finishedWorkout: WorkoutSession = {
        ...normalizedWorkout,
        globalEndTime: endTime,
        globalDurationStr: durationStr,
        moodRating: valRes.mood,
        pumpRating: valRes.pump,
        fatigueRating: valRes.fatigue,
        waterLiters: parseOptionalWaterLiters(normalizedWorkout.waterLiters),
        pains: sessionPains,
        date: normalizedWorkout.date || runtime.getLocalDateString(startTime),
    };

    if (finishedWorkout.waterLiters === undefined) delete finishedWorkout.waterLiters;
    delete finishedWorkout.isEditingHistory;
    delete finishedWorkout.originalHistoryId;

    return { finishedWorkout, diff, durationStr, sessionPains };
}
