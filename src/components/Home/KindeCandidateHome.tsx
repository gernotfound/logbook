import { useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import type { Exercise, NutritionDay, WorkoutSession } from '../../types';
import { buildHomeWeightChart, selectLatestHomeMeasurements, calculateHomeWeightSeries, summarizeHomeNutrition, type HomeWeightPeriod } from '../../lib/calc/homeHealthMetrics';
import { buildHomeMuscleExposureIndex, calculateHomeWorkoutStreak, getHomeWorkoutDate, getRecentHomeMuscles } from '../../lib/calc/homeTrainingMetrics';
import { getPainMuscleColors } from '../../lib/calc/muscleMapPresentation';
import { useLocalToday } from '../../hooks/useLocalToday';
import { useHomeClock } from '../../hooks/useHomeClock';
import { useDialogStore } from '../../store/useDialogStore';
import { confirmPainRemoval } from '../../hooks/confirmPainRemoval';
import { HomeDashboard } from './HomeDashboard';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;

const EMPTY_HISTORY: WorkoutSession[] = [];
const EMPTY_NUTRITION: Record<string, NutritionDay> = {};
const EMPTY_LIBRARY: Exercise[] = [];
const EMPTY_PAINS: string[] = [];

/** Account Home uses only the verified realm; the guest Zustand writer stays isolated. */
export function KindeCandidateHome({ realm, onNavigate, onOpenSettings, isActive = true, runningWorkout }: {
    realm: Realm;
    onNavigate: (section: 'training' | 'training-history' | 'nutrition') => void;
    onOpenSettings: () => void;
    isActive?: boolean;
    /** A workout is open on this device; the account learns of it only when it ends. */
    runningWorkout?: ComponentProps<typeof HomeDashboard>['activeWorkout'];
}) {
    const [weightPeriod, setWeightPeriod] = useState<HomeWeightPeriod>('7d');
    const submittingPain = useRef(false);
    const showAlert = useDialogStore(state => state.showAlert);
    const today = useLocalToday();
    const homeClockNow = useHomeClock(isActive);
    // Hooks stay unconditional: the same memoization as the guest Home, even before readiness.
    const snapshot = realm.state.phase === 'ready' ? realm.state.snapshot : null;
    const data = snapshot?.data;
    const history = data?.history ?? EMPTY_HISTORY;
    const nutrition = data?.nutrition ?? EMPTY_NUTRITION;
    const library = data?.library ?? EMPTY_LIBRARY;
    const activePains = data?.activePains ?? EMPTY_PAINS;
    const nutritionPlanning = data?.nutritionPlanning;
    // The diary may refresh while the question about a removal is open.
    const latestPains = useRef(activePains);
    useEffect(() => { latestPains.current = activePains; }, [activePains]);

    const painColors = useMemo(() => getPainMuscleColors(activePains), [activePains]);
    const streak = useMemo(
        () => calculateHomeWorkoutStreak(history, new Date(`${today}T12:00:00`).getTime()),
        [history, today],
    );
    const libraryMap = useMemo(() => new Map(library.map(exercise => [exercise.id, exercise])), [library]);
    const exposure = useMemo(
        () => buildHomeMuscleExposureIndex(history, libraryMap),
        [history, libraryMap],
    );
    const muscleColors = useMemo(() => Object.fromEntries(
        [...getRecentHomeMuscles(exposure, homeClockNow)].map(id => [id, 'var(--muscle-recent)']),
    ), [exposure, homeClockNow]);
    const latest = useMemo(() => selectLatestHomeMeasurements(nutrition), [nutrition]);
    const { chartData, weightStats } = useMemo(() => {
        const series = calculateHomeWeightSeries(nutrition, weightPeriod, today);
        return { chartData: buildHomeWeightChart(series), weightStats: series.stats };
    }, [nutrition, weightPeriod, today]);
    const todaysWorkout = useMemo(
        () => history.find(workout => getHomeWorkoutDate(workout) === today),
        [history, today],
    );

    if (!snapshot || !data) return null;
    const summary = summarizeHomeNutrition(nutrition[today], nutritionPlanning, latest);

    const togglePain = async (muscleId: string) => {
        if (submittingPain.current || typeof muscleId !== 'string' || !muscleId) return;
        const witness = realm.captureEditWitness();
        if (!witness?.isCurrent()) return;
        submittingPain.current = true;
        try {
            const removing = activePains.includes(muscleId);
            if (removing && !(await confirmPainRemoval(muscleId))) return;
            const pains = removing ? latestPains.current.filter(id => id !== muscleId) : [...activePains, muscleId];
            if (!witness.isCurrent()) return;
            await realm.submit({ type: 'active-pains.set', pains });
            // The realm owns receipts and recovery; never repeat a pending intent here.
        } catch {
            if (witness.isCurrent()) await showAlert('Il salvataggio dei dolori non è confermato. Controlla i valori e riprova.');
        } finally { submittingPain.current = false; }
    };

    return <HomeDashboard
        state={{
            isRestDay: !todaysWorkout, todaysWorkout,
            kcalEaten: summary.kcalEaten, kcalTarget: summary.kcalTarget,
            carbs: summary.carbs, pro: summary.pro, fat: summary.fat,
            bf: summary.bf, bfSource: summary.bfSource,
            streak,
            totalWorkouts: history.length, chartData,
            weightStats, weightPeriod, setWeightPeriod,
            lastRecordedWeight: latest.recentWeight ?? null,
            activePains, muscleColors, painColors,
            toggleActivePain: id => { void togglePain(id); },
            history, nutrition, library, userWeight: summary.userWeight,
        }}
        activeWorkout={runningWorkout ?? data.activeWorkout} isActive={isActive} ariaLabel="Home account"
        onNavigate={target => {
            if (target === 'training' || target === 'training-history' || target === 'nutrition') onNavigate(target);
        }}
        onOpenSettings={onOpenSettings} />;
}
