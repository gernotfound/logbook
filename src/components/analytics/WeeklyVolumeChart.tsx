import { useMemo, useState } from 'react';
import { Dumbbell } from 'lucide-react';
import DataChart from '../UI/DataChart';
import { computeWeeklyVolumeSeries } from '../../lib/calc/analytics';
import { getLocalDateString } from '../../lib/utils/date';
import { ANALYTICS_WEEK_PERIOD_OPTIONS, formatWeeklyVolumeTooltip, formatWeekIntervalTooltip, formatVolumeAxisTick } from './analyticsChartPresentation';
import type { WorkoutSession, Exercise } from '../../types';
import { formatDecimal } from '../../lib/utils/displayText';

export interface WeeklyVolumeChartProps {
  isActive?: boolean;
  history?: WorkoutSession[];
  library?: Exercise[];
  userWeight?: number;
}

const EMPTY_HISTORY: WorkoutSession[] = [];
const EMPTY_LIBRARY: Exercise[] = [];

export default function WeeklyVolumeChart({
  isActive = true,
  history = EMPTY_HISTORY,
  library = EMPTY_LIBRARY,
  userWeight = 80
}: WeeklyVolumeChartProps) {
  const [selectedWeeks, setSelectedWeeks] = useState<number>(8);
  const today = getLocalDateString();
  // A few milliseconds even with years of data. A hidden page does not calculate.
  const result = useMemo(() => {
    if (!isActive) return null;
    try {
      return computeWeeklyVolumeSeries(history, library, userWeight, selectedWeeks, today);
    } catch (error) {
      console.error('Errore calcolo grafico volume:', error);
      return 'failed' as const;
    }
  }, [isActive, history, library, userWeight, selectedWeeks, today]);
  const { points, stats } = result && result !== 'failed' ? result : { points: [], stats: null };

  return (
    <section className="card analytics-card" id="weekly-volume-chart-card">
      <div className="home-chart-header">
        <div>
          <h2>Volume di allenamento settimanale</h2>
          {stats?.hasData && <div className="analytics-stat-line">
            <span>Attuale: <strong>{stats.currentWeekVolumeKg.toLocaleString('it-IT')} kg</strong></span>
            <span>Media: <strong>{stats.avgWeeklyVolumeKg.toLocaleString('it-IT')} kg</strong></span>
            {stats.percentageChange !== null && <span className="analytics-change">{stats.percentageChange > 0 ? '+' : ''}{formatDecimal(stats.percentageChange, 1, 1)}%</span>}
          </div>}
        </div>
        <div className="chart-period-control" role="group" aria-label="Periodo del volume di allenamento">
          {ANALYTICS_WEEK_PERIOD_OPTIONS.map(p => <button key={p.id} type="button" aria-pressed={selectedWeeks === p.id} onClick={() => setSelectedWeeks(p.id)}>{p.label}</button>)}
        </div>
      </div>
      <div className="home-chart-canvas">
        {result === null ? null : !stats ? <div role="alert" className="home-chart-empty"><p>Impossibile aggiornare il grafico del volume. Riprova.</p></div> : stats.hasData ? <DataChart
          ariaLabel={`Volume settimanale. Attuale: ${stats.currentWeekVolumeKg} kg; media: ${stats.avgWeeklyVolumeKg} kg.`}
          labels={points.map(p => p.label)}
          titleOf={index => formatWeekIntervalTooltip(points[index])}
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
