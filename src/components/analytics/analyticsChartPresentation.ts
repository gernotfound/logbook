import { formatDecimal } from '../../lib/utils/displayText';
export const ANALYTICS_WEEK_PERIOD_OPTIONS = [
  { id: 4, label: '4 sett' },
  { id: 8, label: '8 sett' },
  { id: 12, label: '12 sett' },
  { id: 24, label: '24 sett' },
] as const;

export function formatWeekIntervalTooltip(week: { weekStart: string; weekEnd: string }): string {
  return `Settimana ${week.weekStart} - ${week.weekEnd}`;
}

export function formatWeeklyVolumeTooltip(volumeKg: number, workoutCount?: number): string {
  const tons = (volumeKg / 1000).toLocaleString('it-IT', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 2,
  });
  const workouts = workoutCount === undefined
    ? ''
    : ` (${workoutCount} ${workoutCount === 1 ? 'sessione' : 'sessioni'})`;
  return `Volume: ${volumeKg.toLocaleString('it-IT')} kg (${tons} t)${workouts}`;
}

export function formatVolumeAxisTick(numeric: number): string {
  return numeric >= 1000 ? `${formatDecimal(numeric / 1000, 1, 1)} t` : `${numeric} kg`;
}
