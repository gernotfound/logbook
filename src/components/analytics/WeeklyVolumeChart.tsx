import { useState, useEffect } from 'react';
import { Dumbbell } from 'lucide-react';
import DataChart from '../UI/DataChart';
import { useAnalyticsWorker } from '../../hooks/useAnalyticsWorker';
import { ANALYTICS_WEEK_PERIOD_OPTIONS, formatWeeklyVolumeTooltip, formatWeekIntervalTooltip, formatVolumeAxisTick } from './analyticsChartPresentation';
import type { WorkoutSession, Exercise } from '../../types';
import type { WeeklyVolumePoint, WeeklyVolumeStats } from '../../lib/calc/analytics';
import { formatDecimal } from '../../lib/utils/displayText';

export interface WeeklyVolumeChartProps {
  isActive?: boolean;
  history?: WorkoutSession[];
  library?: Exercise[];
  userWeight?: number;
  defaultWeeks?: number;
  onSelectWeek?: (weekStart: string) => void;
}

const EMPTY_HISTORY: WorkoutSession[] = [];
const EMPTY_LIBRARY: Exercise[] = [];



export default function WeeklyVolumeChart({
  isActive = true,
  history = EMPTY_HISTORY,
  library = EMPTY_LIBRARY,
  userWeight = 80,
  defaultWeeks = 8,
  onSelectWeek
}: WeeklyVolumeChartProps) {
  const [selectedWeeks, setSelectedWeeks] = useState<number>(defaultWeeks);
  const [isCalculating, setIsCalculating] = useState(true);
  const [calcError, setCalcError] = useState(false);
  const { calculateVolumeStats } = useAnalyticsWorker(isActive, true);

  const [calcResult, setCalcResult] = useState<{ points: WeeklyVolumePoint[]; stats: WeeklyVolumeStats }>({
    points: [],
    stats: {
      hasData: false, totalVolumeKg: 0, avgWeeklyVolumeKg: 0,
      currentWeekVolumeKg: 0, previousWeekVolumeKg: 0,
      percentageChange: null, peakWeekVolumeKg: 0,
      activeWeeksCount: 0, totalWorkouts: 0,
    },
  });

  const [prevParams, setPrevParams] = useState({ history, library, userWeight, selectedWeeks, isActive });
  if (isActive !== prevParams.isActive || history !== prevParams.history || library !== prevParams.library || userWeight !== prevParams.userWeight || selectedWeeks !== prevParams.selectedWeeks) {
    setPrevParams({ history, library, userWeight, selectedWeeks, isActive });
    if (isActive) setIsCalculating(true);
  }

  useEffect(() => {
    if (!isActive) return;
    let isMounted = true;

    calculateVolumeStats(history, library, userWeight, selectedWeeks)
      .then(res => {
        if (isMounted) {
          setCalcResult(res);
          setCalcError(false);
          setIsCalculating(false);
        }
      })
      .catch((err: unknown) => {
        if (!isMounted) return;
        console.error("Errore calcolo grafico volume:", err);
        setCalcError(true);
        setIsCalculating(false);
      });

    return () => { isMounted = false; };
  }, [isActive, history, library, userWeight, selectedWeeks, calculateVolumeStats]);

  const { points, stats } = calcResult;

  return (
    <section className="card analytics-card" id="weekly-volume-chart-card" aria-busy={isCalculating}>
      <div className="home-chart-header">
        <div>
          <h2>Volume di allenamento settimanale</h2>
          {!isCalculating && !calcError && stats.hasData && <div className="analytics-stat-line">
            <span>Attuale: <strong>{stats.currentWeekVolumeKg.toLocaleString('it-IT')} kg</strong></span>
            <span>Media: <strong>{stats.avgWeeklyVolumeKg.toLocaleString('it-IT')} kg</strong></span>
            {stats.percentageChange !== null && <span className="analytics-change">{stats.percentageChange > 0 ? '+' : ''}{formatDecimal(stats.percentageChange, 1, 1)}%</span>}
          </div>}
        </div>
        <div className="chart-period-control" role="group" aria-label="Periodo del volume di allenamento">
          {ANALYTICS_WEEK_PERIOD_OPTIONS.map(p => <button key={p.id} type="button" aria-pressed={selectedWeeks === p.id} onClick={() => setSelectedWeeks(p.id)}>{p.label}</button>)}
        </div>
      </div>
      {isCalculating && <div className="analytics-loading" role="status"><div className="spinner" />Aggiornamento grafico...</div>}
      <div className="home-chart-canvas">
        {isCalculating ? null : calcError ? <div role="alert" className="home-chart-empty"><p>Impossibile aggiornare il grafico del volume. Riprova.</p></div> : stats.hasData ? <DataChart
          ariaLabel={`Volume settimanale. Attuale: ${stats.currentWeekVolumeKg} kg; media: ${stats.avgWeeklyVolumeKg} kg.`}
          labels={points.map(p => p.label)}
          titleOf={index => formatWeekIntervalTooltip(points[index])}
          onSelect={index => onSelectWeek?.(points[index].weekStart)}
          series={[{
            kind: 'bar',
            name: 'Volume sollevato (kg)',
            values: points.map(p => p.volumeKg),
            color: 'var(--chart-series)',
            fromZero: true,
            formatTick: formatVolumeAxisTick,
            describe: index => formatWeeklyVolumeTooltip(points[index].volumeKg, points[index].workoutCount),
          }]}
        /> : (
          <div className="home-chart-empty"><Dumbbell size={32} aria-hidden="true" /><p>Nessun dato di allenamento nelle settimane selezionate.</p><p className="text-sm">Completa una sessione per visualizzare il volume di allenamento.</p></div>
        )}
      </div>
    </section>
  );
}
