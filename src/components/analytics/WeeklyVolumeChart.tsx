import { useState, useMemo, useEffect } from 'react';
import { Bar } from 'react-chartjs-2';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  Title,
  Tooltip,
  Legend,
  type ChartData,
  type ChartOptions,
} from 'chart.js';
import { Dumbbell } from 'lucide-react';
import { useChartAppearance } from '../../hooks/useChartAppearance';
import { useAnalyticsWorker } from '../../hooks/useAnalyticsWorker';
import { ANALYTICS_WEEK_PERIOD_OPTIONS, formatWeeklyVolumeTooltip, formatWeekIntervalTooltip, formatVolumeAxisTick } from './analyticsChartPresentation';
import type { WorkoutSession, Exercise } from '../../types';
import type { WeeklyVolumePoint, WeeklyVolumeStats } from '../../lib/calc/analytics';
import { formatDecimal } from '../../lib/utils/displayText';

ChartJS.register(CategoryScale, LinearScale, BarElement, Title, Tooltip, Legend);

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
  const { colors, reducedMotion } = useChartAppearance();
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

  const chartData = useMemo<ChartData<'bar'>>(() => {
    return {
      labels: points.map(p => p.label),
      datasets: [
        {
          label: 'Volume sollevato (kg)',
          data: points.map(p => p.volumeKg),
          backgroundColor: colors.series,
          hoverBackgroundColor: colors.series,
          borderColor: colors.series,
          borderWidth: 1.5,
          borderRadius: 0,
          borderSkipped: false
        }
      ]
    };
  }, [points, colors]);

  const chartOptions = useMemo<ChartOptions<'bar'>>(() => {
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: {
        duration: reducedMotion ? 0 : 350,
        easing: 'easeOutQuart' as const
      },
      onClick: (_event, elements) => {
        if (elements && elements.length > 0 && onSelectWeek) {
          const index = elements[0].index;
          if (points[index]) {
            onSelectWeek(points[index].weekStart);
          }
        }
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: colors.surface,
          titleColor: colors.text,
          bodyColor: colors.series,
          borderColor: colors.grid,
          borderWidth: 1,
          padding: 10,
          cornerRadius: 8,
          boxPadding: 4,
          callbacks: {
            title: items => {
              if (!items || items.length === 0) return '';
              return formatWeekIntervalTooltip(points[items[0].dataIndex], items[0].label);
            },
            label: ctx => {
              const idx = ctx.dataIndex;
              const p = points[idx];
              return formatWeeklyVolumeTooltip(ctx.parsed.y || 0, p?.workoutCount);
            }
          }
        }
      },
      scales: {
        y: {
          beginAtZero: true,
          grid: { color: colors.grid },
          ticks: {
            color: colors.muted,
            font: { size: 11, family: colors.font },
            callback: val => {
              return formatVolumeAxisTick(val);
            }
          }
        },
        x: {
          grid: { display: false },
          ticks: { color: colors.muted, font: { size: 11, family: colors.font } }
        }
      }
    };
  }, [points, onSelectWeek, colors, reducedMotion]);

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
        {isCalculating ? null : calcError ? <div role="alert" className="home-chart-empty"><p>Impossibile aggiornare il grafico del volume. Riprova.</p></div> : stats.hasData ? <Bar data={chartData} options={chartOptions} role="img" aria-label={`Volume settimanale. Attuale: ${stats.currentWeekVolumeKg} kg; media: ${stats.avgWeeklyVolumeKg} kg.`} /> : (
          <div className="home-chart-empty"><Dumbbell size={32} aria-hidden="true" /><p>Nessun dato di allenamento nelle settimane selezionate.</p><p className="text-sm">Completa una sessione per visualizzare il volume di allenamento.</p></div>
        )}
      </div>
    </section>
  );
}
