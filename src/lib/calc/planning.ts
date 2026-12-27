import type { WorkoutRoutine } from '../../types';

// Keep the established planning API stable for UI, domain consumers and existing callers.
export { calculateCycleTimeline } from './planningTimeline';
export interface CycleTimelineInfo {
    startDate?: string;
    endDate?: string;
    formattedRange: string;
    totalWeeks: number;
    isEnded: boolean;
    progressPercent: number;
    statusLabel: string;
}
export { calculateCycleSchedule, getNextScheduledRoutine } from './planningSchedule';
export type { CycleScheduleResult } from './planningSchedule';
export interface NextScheduledRoutineResult {
    nextRoutine: WorkoutRoutine | undefined;
    nextRoutineName: string;
    nextSessionIndex: number; // 1-based (es. 1, 2, 3...)
    totalSessions: number;
    positionInRotation: number; // 1-based (es. Scheda 3 di 6)
    totalRoutinesInCycle: number;
    isCycleCompleted: boolean;
}
export { calculateCycleVolume, getDetailedMuscleCategory } from './planningVolume';
export interface CycleVolumeResult {
    totalWorkoutsPerWeek: number;
    totalSetsPerWeek: number;
    highlightedMuscles: string[];
}
