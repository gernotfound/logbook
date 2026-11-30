import { lazy, Suspense, useRef, useState } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { buildHomeWeightChart, selectLatestHomeMeasurements, calculateHomeWeightSeries, summarizeHomeNutrition, type HomeWeightPeriod } from '../../lib/calc/homeHealthMetrics';
import { buildHomeMuscleExposureIndex, calculateHomeWorkoutStreak, getHomeWorkoutDate, getRecentHomeMuscles } from '../../lib/calc/homeTrainingMetrics';
import { getPainMuscleColors } from '../../lib/calc/muscleMapPresentation';
import { useLocalToday } from '../../hooks/useLocalToday';
import { useHomeClock } from '../../hooks/useHomeClock';
import { useDialogStore } from '../../store/useDialogStore';
import HeaderDashboard from './widgets/HeaderDashboard';
import HomeWorkoutWidget from './widgets/HomeWorkoutWidget';
import HomeNutritionWidget from './widgets/HomeNutritionWidget';
import BiometryBentoCard from './widgets/BiometryBentoCard';
import RecoveryBentoCard from './widgets/RecoveryBentoCard';
import ReadinessTrendCard from './widgets/ReadinessTrendCard';
import HomeWeightTrendCard from './HomeWeightTrendCard';
import HomeChartLoading from './HomeChartLoading';
import './home.css';

const WeeklyVolumeChart = lazy(() => import('../analytics/WeeklyVolumeChart'));
const VolumeCaloriesCorrelationChart = lazy(() => import('../analytics/VolumeCaloriesCorrelationChart'));
type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;

/** Account Home uses only the verified realm; the guest Zustand writer stays isolated. */
export function KindeCandidateHome({ realm, onNavigate, onOpenSettings, isActive = true }: {
    realm: Realm;
    onNavigate: (section: 'training' | 'nutrition') => void;
    onOpenSettings: () => void;
    isActive?: boolean;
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

    return (
        <div id="view-home" className="view-section active" aria-label="Home account">
            <div className="home-bento-grid">
                <div className="bento-full">
                    <HeaderDashboard streak={calculateHomeWorkoutStreak(history, new Date(`${today}T12:00:00`).getTime())}
                        totalWorkouts={history.length} onOpenSettings={onOpenSettings} />
                </div>
                <div className="card bento-full home-flush-card">
                    <HomeWorkoutWidget isRestDay={!todaysWorkout} todaysWorkout={todaysWorkout}
                        activeWorkout={data.activeWorkout}
                        onNavigate={() => onNavigate('training')} />
                </div>
                <div className="card bento-full home-flush-card">
                    <HomeNutritionWidget kcalEaten={summary.kcalEaten} kcalTarget={summary.kcalTarget}
                        carbs={summary.carbs} pro={summary.pro} fat={summary.fat}
                        onNavigate={() => onNavigate('nutrition')} />
                </div>
                <div className="card home-biometry-card">
                    <BiometryBentoCard weightStats={weightSeries.stats}
                        lastRecordedWeight={latest.recentWeight ?? null}
                        bf={summary.bf} bfSource={summary.bfSource} />
                </div>
                <div className="card home-recovery-card">
                    <RecoveryBentoCard activePains={activePains} painColors={getPainMuscleColors(activePains)}
                        muscleColors={muscleColors} onTogglePain={id => { void togglePain(id); }} />
                </div>
                <div className="bento-full home-analytics" id="home-analytics-section">
                    <Suspense fallback={<HomeChartLoading />}>
                        <WeeklyVolumeChart isActive={isActive} history={history} library={library}
                            userWeight={summary.userWeight} />
                    </Suspense>
                    <Suspense fallback={<HomeChartLoading />}>
                        <VolumeCaloriesCorrelationChart isActive={isActive} history={history}
                            nutrition={nutrition} library={library} userWeight={summary.userWeight} />
                    </Suspense>
                    <ReadinessTrendCard history={history} />
                    <HomeWeightTrendCard chartData={buildHomeWeightChart(weightSeries)}
                        weightStats={weightSeries.stats} weightPeriod={weightPeriod}
                        setWeightPeriod={setWeightPeriod} />
                </div>
            </div>
        </div>
    );
}
