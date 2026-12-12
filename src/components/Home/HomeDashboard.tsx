import { lazy, Suspense } from 'react';
import type { HomeViewState } from '../../hooks/useHomeView';
import type { WorkoutSession } from '../../types';
import HomeWorkoutWidget from './widgets/HomeWorkoutWidget';
import HomeNutritionWidget from './widgets/HomeNutritionWidget';
import HeaderDashboard from './widgets/HeaderDashboard';
import BiometryBentoCard from './widgets/BiometryBentoCard';
import RecoveryBentoCard from './widgets/RecoveryBentoCard';
import ReadinessTrendCard from './widgets/ReadinessTrendCard';
import HomeWeightTrendCard from './HomeWeightTrendCard';
import HomeChartLoading from './HomeChartLoading';
import './home.css';

const WeeklyVolumeChart = lazy(() => import('../analytics/WeeklyVolumeChart'));
const VolumeCaloriesCorrelationChart = lazy(() => import('../analytics/VolumeCaloriesCorrelationChart'));

const CHART_LOADING = <HomeChartLoading />;

type Props = {
    state: Omit<Extract<HomeViewState, { loading: false }>, 'loading'>;
    activeWorkout?: WorkoutSession | null;
    onNavigate: (view: string) => void;
    onOpenSettings?: () => void;
    isActive: boolean;
    ariaLabel?: string;
};

// The pre-migration dashboard composition is shared; each owner adapter supplies its own data and actions.
export function HomeDashboard({ state, activeWorkout, onNavigate, onOpenSettings, isActive, ariaLabel }: Props) {
  const {
      isRestDay, todaysWorkout,
      kcalEaten, carbs, pro, fat, kcalTarget,
      bf, bfSource, streak, totalWorkouts,
      chartData,
      weightPeriod, setWeightPeriod, weightStats, lastRecordedWeight,
      activePains, painColors, muscleColors, toggleActivePain,
      history, nutrition, library, userWeight
  } = state;

  return (
    <div id="view-home" className="view-section active" aria-label={ariaLabel}>
      
      <div className="home-bento-grid">
        {/* Header - Full Width */}
        <div className="bento-full">
            <HeaderDashboard streak={streak} totalWorkouts={totalWorkouts} onOpenSettings={onOpenSettings} />
        </div>

        {/* Workout Hero - Full Width */}
            <div className="card bento-full home-flush-card">
                <HomeWorkoutWidget
                    isRestDay={isRestDay}
                    todaysWorkout={todaysWorkout}
                    activeWorkout={activeWorkout}
                    onNavigate={onNavigate}
                />
            </div>

        {/* Nutrition - Full Width */}
        <div className="card bento-full home-flush-card">
            <HomeNutritionWidget
                kcalEaten={kcalEaten}
                kcalTarget={kcalTarget}
                carbs={carbs}
                pro={pro}
                fat={fat}
                onNavigate={onNavigate}
            />
        </div>

        {/* Biometria + Recovery - Half Width Each */}
        <div className="card home-biometry-card">
            <BiometryBentoCard weightStats={weightStats} lastRecordedWeight={lastRecordedWeight} bf={bf} bfSource={bfSource} />
        </div>

        <div className="card home-recovery-card">
            <RecoveryBentoCard 
                activePains={activePains} 
                painColors={painColors} 
                muscleColors={muscleColors} 
                onTogglePain={toggleActivePain} 
            />
        </div>

        {/* Analytics & Progression Dashboard - Full Width */}
        <div className="bento-full home-analytics" id="home-analytics-section">
            <Suspense fallback={CHART_LOADING}>
                <WeeklyVolumeChart
                    isActive={isActive}
                    history={history}
                    library={library}
                    userWeight={userWeight}
                />
            </Suspense>

            <Suspense fallback={CHART_LOADING}>
                <VolumeCaloriesCorrelationChart
                    isActive={isActive}
                    history={history}
                    nutrition={nutrition}
                    library={library}
                    userWeight={userWeight}
                />
            </Suspense>

            <ReadinessTrendCard history={history} />
            
            <HomeWeightTrendCard chartData={chartData} weightStats={weightStats} weightPeriod={weightPeriod} setWeightPeriod={setWeightPeriod} />
        </div>

      </div>
    </div>
  );
}
