import type { KindeCandidateFitnessSnapshot } from '../../lib/auth/kindeCandidateFitnessRealm';
import { selectLatestHomeMeasurements, calculateHomeWeightSeries, summarizeHomeNutrition } from '../../lib/calc/homeHealthMetrics';
import { calculateHomeWorkoutStreak, getHomeWorkoutDate } from '../../lib/calc/homeTrainingMetrics';
import { useLocalToday } from '../../hooks/useLocalToday';
import HeaderDashboard from './widgets/HeaderDashboard';
import HomeWorkoutWidget from './widgets/HomeWorkoutWidget';
import HomeNutritionWidget from './widgets/HomeNutritionWidget';
import BiometryBentoCard from './widgets/BiometryBentoCard';
import './home.css';

/** Read-only projection of the verified Kinde realm. No guest-store hooks or writers. */
export function KindeCandidateHome({ snapshot, onNavigate, onOpenSettings }: {
    snapshot: KindeCandidateFitnessSnapshot;
    onNavigate: (section: 'training' | 'nutrition') => void;
    onOpenSettings: () => void;
}) {
    const { data } = snapshot;
    const today = useLocalToday();
    const history = data.history ?? [];
    const nutrition = data.nutrition ?? {};
    const latest = selectLatestHomeMeasurements(nutrition);
    const summary = summarizeHomeNutrition(nutrition[today], data.nutritionPlanning, latest);
    const weightStats = calculateHomeWeightSeries(nutrition, '7d', today).stats;
    const todaysWorkout = history.find(workout => getHomeWorkoutDate(workout) === today);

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
                    <BiometryBentoCard weightStats={weightStats}
                        lastRecordedWeight={latest.recentWeight ?? null}
                        bf={summary.bf} bfSource={summary.bfSource} />
                </div>
            </div>
        </div>
    );
}
