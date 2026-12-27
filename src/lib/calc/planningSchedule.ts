import { isValid, parseISO } from 'date-fns';
import { getCycleVolumeFrequencies, isBoundedCycleCount, MAX_CALCULATED_CYCLE_WEEKS, MAX_CYCLE_SESSIONS_PER_WEEK } from './cycleLimits';
import { calculateCycleTimeline } from './planningTimeline';
import type { TrainingCycle, WorkoutRoutine, WorkoutSession } from '../../types';
import type { NextScheduledRoutineResult } from './planning';

interface ScheduledCycleSession {
    globalSessionIndex: number; // 1, 2, 3...
    routineName: string;
}

interface WeeklyCycleSchedule {
    weekNumber: number;
    sessions: ScheduledCycleSession[];
}

export interface CycleScheduleResult {
    weeks: WeeklyCycleSchedule[];
    totalSessions: number;
    sessionsPerWeek: number;
    summaryText: string;
}

export function calculateCycleSchedule(
    cycle: TrainingCycle | null | undefined,
    routines: WorkoutRoutine[] = [],
    includeWeeks = true,
): CycleScheduleResult {
    const emptyResult: CycleScheduleResult = {
        weeks: [],
        totalSessions: 0,
        sessionsPerWeek: 0,
        summaryText: ''
    };

    if (!cycle || !Array.isArray(cycle.routines) || cycle.routines.length === 0) {
        return emptyResult;
    }

    const routineMap = new Map<string, WorkoutRoutine>();
    routines.forEach(r => {
        if (r?.id) routineMap.set(r.id, r);
    });

    const orderedNames = cycle.routines
        .filter(item => item && item.routineId)
        .map(item => routineMap.get(item.routineId)?.name ?? 'Scheda non disponibile');

    const N = orderedNames.length;
    if (N === 0) return emptyResult;

    const durationWeeks = cycle.durationWeeks;
    if (!isBoundedCycleCount(durationWeeks, MAX_CALCULATED_CYCLE_WEEKS)) {
        return { ...emptyResult, summaryText: 'Parametri del ciclo da correggere' };
    }
    
    const counts = getCycleVolumeFrequencies(cycle.routines, cycle.sessionsPerWeek);
    if (!counts) return { ...emptyResult, summaryText: 'Parametri del ciclo da correggere' };
    const sessionsPerWeek = counts.sessionsPerWeek;

    if (!isBoundedCycleCount(sessionsPerWeek, MAX_CYCLE_SESSIONS_PER_WEEK)) {
        return { ...emptyResult, summaryText: 'Parametri del ciclo da correggere' };
    }
    // The explicit end date defines the period when present; durationWeeks
    // remains a compatible fallback for undated or historical cycles.
    const effectiveWeeks = calculateCycleTimeline(cycle).totalWeeks;
    if (!isBoundedCycleCount(effectiveWeeks, MAX_CALCULATED_CYCLE_WEEKS)) {
        return { ...emptyResult, summaryText: 'Parametri del ciclo da correggere' };
    }
    const totalSessions = effectiveWeeks * sessionsPerWeek;
    const fullRotationsCount = Math.floor(totalSessions / N);
    const remainderSessions = totalSessions % N;

    const weeks: WeeklyCycleSchedule[] = [];

    for (let w = 1; includeWeeks && w <= effectiveWeeks; w++) {
        const weekSessions: ScheduledCycleSession[] = [];
        for (let s = 0; s < sessionsPerWeek; s++) {
            const globalIdx = (w - 1) * sessionsPerWeek + s;
            weekSessions.push({
                globalSessionIndex: globalIdx + 1,
                routineName: orderedNames[globalIdx % N]
            });
        }

        weeks.push({
            weekNumber: w,
            sessions: weekSessions
        });
    }

    let summaryText = `${N} ${N === 1 ? 'scheda' : 'schede'} in rotazione • ${sessionsPerWeek} ${sessionsPerWeek === 1 ? 'seduta' : 'sedute'}/sett. • ${effectiveWeeks} sett. (${totalSessions} sedute totali`;
    if (fullRotationsCount > 0) {
        summaryText += ` = ${fullRotationsCount} ${fullRotationsCount === 1 ? 'giro completo' : 'giri completi'}`;
        if (remainderSessions > 0) {
            summaryText += ` + ${remainderSessions} ${remainderSessions === 1 ? 'seduta' : 'sedute'}`;
        }
    }
    summaryText += ')';

    return {
        weeks,
        totalSessions,
        sessionsPerWeek,
        summaryText
    };
}

export function getNextScheduledRoutine(
    cycle: TrainingCycle | null | undefined,
    routines: WorkoutRoutine[] = [],
    history: WorkoutSession[] = []
): NextScheduledRoutineResult | null {
    if (!cycle || !Array.isArray(cycle.routines) || cycle.routines.length === 0) {
        return null;
    }

    const routineMap = new Map<string, WorkoutRoutine>();
    routines.forEach(r => {
        if (r?.id) routineMap.set(r.id, r);
    });

    const validCycleRoutines = cycle.routines.filter(r => r && r.routineId);
    if (validCycleRoutines.length === 0) return null;

    // The persisted plan may reference a deleted routine: keep its numeric target,
    // but never suggest a routine which no longer exists in the library.
    const availableCycleRoutines = validCycleRoutines.filter(item => routineMap.has(item.routineId));
    if (availableCycleRoutines.length === 0) return null;
    const N = availableCycleRoutines.length;
    const durationWeeks = cycle.durationWeeks;
    if (!isBoundedCycleCount(durationWeeks, MAX_CALCULATED_CYCLE_WEEKS)) return null;
    const counts = getCycleVolumeFrequencies(validCycleRoutines, cycle.sessionsPerWeek);
    if (!counts) return null;
    const sessionsPerWeek = counts.sessionsPerWeek;
    const effectiveWeeks = calculateCycleTimeline(cycle).totalWeeks;
    if (!isBoundedCycleCount(effectiveWeeks, MAX_CALCULATED_CYCLE_WEEKS)) return null;
    const totalSessions = effectiveWeeks * sessionsPerWeek;

    // Suggestions follow the last performed planned routine, not a compulsory
    // order. A cycle ID without a routine ID does not prove a planned session.
    let completedCount = 0;
    let lastRoutineIndex: number | undefined;
    let lastTime = Number.NEGATIVE_INFINITY;
    const routineIndexById = new Map(availableCycleRoutines.map((item, index) => [item.routineId, index]));
    for (const workout of Array.isArray(history) ? history : []) {
        if (workout?.cycleId !== cycle.id || !workout.routineId) continue;
        completedCount++;
        const routineIndex = routineIndexById.get(workout.routineId ?? '');
        if (routineIndex === undefined) continue;
        const recordedTime = [workout.globalEndTime, workout.globalStartTime]
            .find(time => typeof time === 'number' && Number.isFinite(time) && isValid(new Date(time)));
        const parsedDate = typeof workout.date === 'string' ? parseISO(workout.date) : null;
        const time = recordedTime ?? (parsedDate && isValid(parsedDate) ? parsedDate.getTime() : 0);
        // For equal timestamps, the later entry in history still wins.
        if (time >= lastTime) {
            lastTime = time;
            lastRoutineIndex = routineIndex;
        }
    }

    const nextSessionIndex = completedCount + 1;
    const isCycleCompleted = completedCount >= totalSessions;

    const routineIdx = lastRoutineIndex === undefined ? completedCount % N : (lastRoutineIndex + 1) % N;
    const nextItem = availableCycleRoutines[routineIdx];
    const nextRoutine = nextItem ? routineMap.get(nextItem.routineId) : undefined;

    return {
        nextRoutine,
        nextRoutineName: nextRoutine ? nextRoutine.name : 'Scheda',
        nextSessionIndex,
        totalSessions,
        positionInRotation: routineIdx + 1,
        totalRoutinesInCycle: N,
        isCycleCompleted
    };
}
