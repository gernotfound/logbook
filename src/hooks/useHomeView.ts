import { useState, useMemo, useCallback } from 'react';
import type { Exercise, NutritionDay, WorkoutSession } from '../types';
import { buildHomeWeightChart, calculateHomeWeightSeries, selectLatestHomeMeasurements, summarizeHomeNutrition, type HomeWeightPeriod, type HomeWeightStats } from '../lib/calc/homeHealthMetrics';
import { useAppStore } from '../store/useAppStore';
import { captureCurrentSessionCheck } from '../lib/sync/session';
import { confirmPainRemoval } from './confirmPainRemoval';
import { getPainMuscleColors } from '../lib/calc/muscleMapPresentation';
import { useLocalToday } from './useLocalToday';
import { useHomeClock } from './useHomeClock';
import { buildHomeMuscleExposureIndex, calculateHomeWorkoutStreak, getHomeWorkoutDate, getRecentHomeMuscles } from '../lib/calc/homeTrainingMetrics';

export type HomeViewState = 
    | { loading: true }
    | {
        loading: false;
        isRestDay: boolean;
        todaysWorkout: WorkoutSession | undefined;
        kcalEaten: number;
        carbs: number;
        pro: number;
        fat: number;
        kcalTarget: number;
        bf: string;
        bfSource: string | null;
        streak: number;
        totalWorkouts: number;
        chartData: ReturnType<typeof buildHomeWeightChart>;
        weightPeriod: HomeWeightPeriod;
        setWeightPeriod: (p: HomeWeightPeriod) => void;
        weightStats: HomeWeightStats;
        lastRecordedWeight: number | null;
        muscleColors: Record<string, string>;
        activePains: string[];
        painColors: Record<string, string>;
        toggleActivePain: (muscleId: string) => void;
        history: WorkoutSession[];
        nutrition: Record<string, NutritionDay>;
        library: Exercise[];
        userWeight: number;
    };

const EMPTY_HISTORY: WorkoutSession[] = [];
const EMPTY_NUTRITION: Record<string, NutritionDay> = {};
const EMPTY_LIBRARY: Exercise[] = [];
const EMPTY_PAINS: string[] = [];

export function useHomeView(isActive = true): HomeViewState {
    const hasUserData = useAppStore(state => !!state.userData);
    const history = useAppStore(state => state.userData?.history || EMPTY_HISTORY);
    const nutrition = useAppStore(state => state.userData?.nutrition || EMPTY_NUTRITION);
    const library = useAppStore(state => state.userData?.library || EMPTY_LIBRARY);
    const activePains = useAppStore(state => state.userData?.activePains || EMPTY_PAINS);
    const dispatchDomainOperation = useAppStore(state => state.dispatchDomainOperation);
    const nutritionPlanning = useAppStore(state => state.userData?.nutritionPlanning);
    const homeClockNow = useHomeClock(isActive);
    const homeDay = useLocalToday();

    const painColors = useMemo(() => getPainMuscleColors(activePains), [activePains]);

    const toggleActivePain = useCallback((muscleId: string) => {
        if (!muscleId || typeof muscleId !== 'string') return;
        const save = (pains: string[]) => {
            void dispatchDomainOperation({ type: 'active-pains.set', pains }).catch(() => {
                // The sync slice reconciles the optimistic state and exposes saveError/syncHealth.
                // Attach a rejection handler here so a failed local commit never becomes unhandled.
            });
        };
        if (!activePains.includes(muscleId)) { save([...activePains, muscleId]); return; }
        const isCurrent = captureCurrentSessionCheck();
        void confirmPainRemoval(muscleId).then(confirmed => {
            if (!confirmed || !isCurrent()) return;
            // Another tab may have changed the list while the question was open.
            const latest = useAppStore.getState().userData?.activePains ?? EMPTY_PAINS;
            if (latest.includes(muscleId)) save(latest.filter(id => id !== muscleId));
        });
    }, [activePains, dispatchDomainOperation]);

    // useMemo hooks MUST be called unconditionally (before any conditional return)
    const streak = useMemo(() => calculateHomeWorkoutStreak(history, new Date(`${homeDay}T12:00:00`).getTime()), [history, homeDay]);
    const totalWorkouts = history.length;

    // Pre-calcola una Map per cercare gli esercizi in O(1) invece di O(n) ad ogni iterazione dello storico
    const libraryMap = useMemo(() => new Map(library.map((l): [string, Exercise] => [l.id, l])), [library]);

    const exposureIndex = useMemo(
        () => buildHomeMuscleExposureIndex(history, libraryMap),
        [history, libraryMap],
    );
    const muscleColors = useMemo(() => {
        const colors: Record<string, string> = {};
        for (const id of getRecentHomeMuscles(exposureIndex, homeClockNow)) {
            colors[id] = 'var(--muscle-recent)';
        }
        return colors;
    }, [exposureIndex, homeClockNow]);

    const latestMeasurements = useMemo(() => selectLatestHomeMeasurements(nutrition), [nutrition]);

    // Chart Logic (Configured period: 7d, 30d, 180d, 365d)
    const [weightPeriod, setWeightPeriod] = useState<HomeWeightPeriod>('7d');

    const { chartData, weightStats } = useMemo(() => {
        const series = calculateHomeWeightSeries(nutrition, weightPeriod, homeDay);
        return { chartData: buildHomeWeightChart(series), weightStats: series.stats };
    }, [nutrition, weightPeriod, homeDay]);

    const todaysWorkout = useMemo(
        () => history.find(s => getHomeWorkoutDate(s) === homeDay),
        [history, homeDay]
    );

    // Early return AFTER all hooks
    if (!hasUserData) {
        return { loading: true };
    }

    const isRestDay = !todaysWorkout;
    const { kcalEaten, carbs, pro, fat, kcalTarget, bf, bfSource, userWeight } =
        summarizeHomeNutrition(nutrition[homeDay], nutritionPlanning, latestMeasurements);

    return {
        loading: false,
        isRestDay, todaysWorkout,
        kcalEaten, carbs, pro, fat, kcalTarget,
        bf, bfSource, streak, totalWorkouts,
        chartData,
        weightPeriod, setWeightPeriod, weightStats,
        lastRecordedWeight: latestMeasurements.recentWeight ?? null,
        muscleColors,
        activePains, painColors, toggleActivePain,
        history, nutrition, library,
        userWeight
    };
}
