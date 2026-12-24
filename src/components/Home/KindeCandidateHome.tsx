import { useRef, useState, type ComponentProps } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { buildHomeWeightChart, selectLatestHomeMeasurements, calculateHomeWeightSeries, summarizeHomeNutrition, type HomeWeightPeriod } from '../../lib/calc/homeHealthMetrics';
import { buildHomeMuscleExposureIndex, calculateHomeWorkoutStreak, getHomeWorkoutDate, getRecentHomeMuscles } from '../../lib/calc/homeTrainingMetrics';
import { getPainMuscleColors } from '../../lib/calc/muscleMapPresentation';
import { useLocalToday } from '../../hooks/useLocalToday';
import { useHomeClock } from '../../hooks/useHomeClock';
import { useDialogStore } from '../../store/useDialogStore';
import { HomeDashboard } from './HomeDashboard';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;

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
    if (realm.state.phase !== 'ready') return null;
    const { data } = realm.state.snapshot;
    const history = data.history ?? [];
    const nutrition = data.nutrition ?? {};
    const library = data.library ?? [];
    const activePains = data.activePains ?? [];
    const latest = selectLatestHomeMeasurements(nutrition);
    const summary = summarizeHomeNutrition(nutrition[today], data.nutritionPlanning, latest);
    const weightSeries = calculateHomeWeightSeries(nutrition, weightPeriod, today);
    const todaysWorkout = history.find(workout => getHomeWorkoutDate(workout) === today);
    const exposure = buildHomeMuscleExposureIndex(history, new Map(library.map(exercise => [exercise.id, exercise])));
    const muscleColors = Object.fromEntries(
        [...getRecentHomeMuscles(exposure, homeClockNow)].map(id => [id, 'var(--muscle-recent)']),
    );

    const togglePain = async (muscleId: string) => {
        if (submittingPain.current || typeof muscleId !== 'string' || !muscleId) return;
        const witness = realm.captureEditWitness();
        if (!witness?.isCurrent()) return;
        submittingPain.current = true;
        try {
            const pains = activePains.includes(muscleId)
                ? activePains.filter(id => id !== muscleId) : [...activePains, muscleId];
            if (!witness.isCurrent()) return;
            await realm.submit({ type: 'active-pains.set', pains });
            // The realm owns receipts and recovery; never repeat a pending intent here.
        } catch {
            if (witness.isCurrent()) await showAlert('Impossibile salvare i dolori. Verifica l’archivio account.');
        } finally { submittingPain.current = false; }
    };

    return <HomeDashboard
        state={{
            isRestDay: !todaysWorkout, todaysWorkout,
            kcalEaten: summary.kcalEaten, kcalTarget: summary.kcalTarget,
            carbs: summary.carbs, pro: summary.pro, fat: summary.fat,
            bf: summary.bf, bfSource: summary.bfSource,
            streak: calculateHomeWorkoutStreak(history, new Date(`${today}T12:00:00`).getTime()),
            totalWorkouts: history.length, chartData: buildHomeWeightChart(weightSeries),
            weightStats: weightSeries.stats, weightPeriod, setWeightPeriod,
            lastRecordedWeight: latest.recentWeight ?? null,
            activePains, muscleColors, painColors: getPainMuscleColors(activePains),
            toggleActivePain: id => { void togglePain(id); },
            history, nutrition, library, userWeight: summary.userWeight,
        }}
        activeWorkout={runningWorkout ?? data.activeWorkout} isActive={isActive} ariaLabel="Home account"
        onNavigate={target => {
            if (target === 'training' || target === 'training-history' || target === 'nutrition') onNavigate(target);
        }}
        onOpenSettings={onOpenSettings} />;
}
