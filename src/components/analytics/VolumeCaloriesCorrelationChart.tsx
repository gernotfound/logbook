import { useState, useEffect } from 'react';
import { ChartNoAxesCombined } from 'lucide-react';
import DataChart from '../UI/DataChart';
import { useAnalyticsWorker } from '../../hooks/useAnalyticsWorker';
import { ANALYTICS_WEEK_PERIOD_OPTIONS, formatWeeklyVolumeTooltip, formatWeekIntervalTooltip, formatVolumeAxisTick } from './analyticsChartPresentation';
import type { WorkoutSession, NutritionDay, Exercise } from '../../types';
import type { VolumeCaloriesPoint, VolumeCaloriesCorrelationStats } from '../../lib/calc/analytics';
import { formatDecimal } from '../../lib/utils/displayText';

export interface VolumeCaloriesCorrelationChartProps {
  isActive?: boolean;
  history?: WorkoutSession[];
  nutrition?: Record<string, NutritionDay>;
  library?: Exercise[];
  userWeight?: number;
  defaultWeeks?: number;
}

const EMPTY_HISTORY: WorkoutSession[] = [];
const EMPTY_LIBRARY: Exercise[] = [];
const EMPTY_NUTRITION: Record<string, NutritionDay> = {};



export default function VolumeCaloriesCorrelationChart({
  isActive = true,
  history = EMPTY_HISTORY,
  nutrition = EMPTY_NUTRITION,
  library = EMPTY_LIBRARY,
  userWeight = 80,
  defaultWeeks = 8
}: VolumeCaloriesCorrelationChartProps) {
  const [selectedWeeks, setSelectedWeeks] = useState<number>(defaultWeeks);
  const [isCalculating, setIsCalculating] = useState(true);
  const [calcError, setCalcError] = useState(false);
  const { calculateCorrelationStats } = useAnalyticsWorker(isActive, true);

  const [calcResult, setCalcResult] = useState<{ points: VolumeCaloriesPoint[]; stats: VolumeCaloriesCorrelationStats }>({
    points: [],
    stats: {
      hasData: false, correlationCoefficient: null, correlationInsight: '',
      avgWeeklyVolumeKg: 0, avgDailyKcal: 0, validDataPointsCount: 0,
    },
  });

  const [prevParams, setPrevParams] = useState({ history, nutrition, library, userWeight, selectedWeeks, isActive });
  if (isActive !== prevParams.isActive || history !== prevParams.history || nutrition !== prevParams.nutrition || library !== prevParams.library || userWeight !== prevParams.userWeight || selectedWeeks !== prevParams.selectedWeeks) {
    setPrevParams({ history, nutrition, library, userWeight, selectedWeeks, isActive });
    if (isActive) setIsCalculating(true);
  }

  useEffect(() => {
    if (!isActive) return;
    let isMounted = true;

    calculateCorrelationStats(history, nutrition, library, userWeight, selectedWeeks)
      .then(res => {
        if (isMounted) {
          setCalcResult(res);
          setCalcError(false);
          setIsCalculating(false);
        }
      })
      .catch((err: unknown) => {
        if (!isMounted) return;
        console.error("Errore calcolo grafico correlazione:", err);
        setCalcError(true);
        setIsCalculating(false);
      });

    return () => { isMounted = false; };
  }, [isActive, history, nutrition, library, userWeight, selectedWeeks, calculateCorrelationStats]);

  const { points, stats } = calcResult;

  return (
    <section className="card analytics-card" id="volume-calories-correlation-card" aria-busy={isCalculating}>
      <div className="home-chart-header">
        <div>
          <h2>Correlazione volume vs calorie</h2>
          {!isCalculating && !calcError && stats.correlationCoefficient !== null && (
            <div className="analytics-stat-line">
              <span>r = {stats.correlationCoefficient > 0 ? '+' : ''}{formatDecimal(stats.correlationCoefficient, 2)}</span>
              <span>{stats.validDataPointsCount} settimane confrontabili</span>
            </div>
          )}
          {!isCalculating && !calcError && <p className="analytics-insight">{stats.correlationInsight}</p>}
        </div>
        <div className="chart-period-control" role="group" aria-label="Periodo della correlazione volume e calorie">
          {ANALYTICS_WEEK_PERIOD_OPTIONS.map(p => <button key={p.id} type="button" aria-pressed={selectedWeeks === p.id} onClick={() => setSelectedWeeks(p.id)}>{p.label}</button>)}
        </div>
      </div>
      {isCalculating && <div className="analytics-loading" role="status"><div className="spinner" />Aggiornamento grafico...</div>}
      <div className="home-chart-canvas">
        {isCalculating ? null : calcError ? <div role="alert" className="home-chart-empty"><p>Impossibile aggiornare la correlazione volume e calorie. Riprova.</p></div> : stats.hasData ? <DataChart
          ariaLabel={`Volume e calorie nelle ultime ${selectedWeeks} settimane. ${stats.correlationInsight}`}
          labels={points.map(p => p.label)}
          titleOf={index => formatWeekIntervalTooltip(points[index])}
          series={[{
            kind: 'bar',
            name: 'Volume di allenamento (kg)',
            values: points.map(p => p.volumeKg),
            color: 'var(--chart-bar)',
            fromZero: true,
            formatTick: formatVolumeAxisTick,
            describe: index => formatWeeklyVolumeTooltip(points[index].volumeKg, points[index].workoutCount),
          }, {
            kind: 'line',
            name: 'Calorie medie giornaliere (kcal)',
            values: points.map(p => (p.avgDailyKcal > 0 ? p.avgDailyKcal : null)),
            color: 'var(--chart-line)',
            fromZero: true,
            formatTick: value => `${value} kcal`,
            describe: index => `Calorie medie: ${points[index].avgDailyKcal.toLocaleString('it-IT')} kcal/giorno (${points[index].loggedNutritionDays}/7 gg registrati)`,
          }]}
        /> : (
          <div className="home-chart-empty"><ChartNoAxesCombined size={32} aria-hidden="true" /><p>Dati insufficienti per calcolare la correlazione.</p><p className="text-sm">Registra allenamenti e pasti per visualizzare la relazione tra apporto energetico e carichi.</p></div>
        )}
      </div>
    </section>
  );
}
