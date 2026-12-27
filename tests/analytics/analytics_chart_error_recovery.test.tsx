import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import WeeklyVolumeChart from '../../src/components/analytics/WeeklyVolumeChart';
import VolumeCaloriesCorrelationChart from '../../src/components/analytics/VolumeCaloriesCorrelationChart';
import {
  generateWeekIntervals,
  type computeWeeklyVolumeSeries,
  type computeVolumeCaloriesCorrelation,
} from '../../src/lib/calc/analytics';
import type { WorkoutSession } from '../../src/types';

const calc = vi.hoisted(() => ({ volume: vi.fn(), correlation: vi.fn() }));

vi.mock('../../src/lib/calc/analytics', async importOriginal => ({
  ...await importOriginal<object>(),
  computeWeeklyVolumeSeries: calc.volume,
  computeVolumeCaloriesCorrelation: calc.correlation,
}));

const validWeeklyResult = {
  points: generateWeekIntervals(8, '2026-11-07').map(({ weekStart, weekEnd, label }, index) => ({
    weekStart, weekEnd, label,
    volumeKg: index === 7 ? 1200 : 0,
    workoutCount: index === 7 ? 1 : 0,
  })),
  stats: {
    hasData: true, avgWeeklyVolumeKg: 150, currentWeekVolumeKg: 1200, percentageChange: null,
  },
} satisfies ReturnType<typeof computeWeeklyVolumeSeries>;

const volumes = [0, 0, 0, 0, 0, 1200, 1600, 2000];
const calories = [0, 0, 0, 0, 0, 1900, 2100, 2100];
const insight = 'Associazione positiva forte osservata nelle settimane disponibili. Non indica un rapporto di causa-effetto.';
const validCorrelationResult = {
  points: generateWeekIntervals(8, '2026-11-07').map(({ weekStart, weekEnd, label }, index) => {
    const volumeKg = volumes[index] ?? 0;
    const avgDailyKcal = calories[index] ?? 0;
    return {
      weekStart, weekEnd, label,
      volumeKg, avgDailyKcal,
      loggedNutritionDays: avgDailyKcal > 0 ? 1 : 0,
      workoutCount: volumeKg > 0 ? 1 : 0,
    };
  }),
  stats: {
    hasData: true, correlationCoefficient: 0.87, correlationInsight: insight,
    validDataPointsCount: 3,
  },
} satisfies ReturnType<typeof computeVolumeCaloriesCorrelation>;

describe('analytics chart failure isolation', () => {
  beforeEach(() => {
    calc.volume.mockReset().mockReturnValue(validWeeklyResult);
    calc.correlation.mockReset().mockReturnValue(validCorrelationResult);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const fail = () => { throw new Error('calculation failed'); };

  it('hides the previous volume when the newly requested period fails, and recovers with the next one', () => {
    render(<WeeklyVolumeChart />);
    expect(screen.getByText(/Attuale:/)).toBeDefined();
    calc.volume.mockImplementationOnce(fail);
    fireEvent.click(screen.getByRole('button', { name: '4 sett' }));
    expect(screen.getByRole('alert').textContent).toContain('Impossibile aggiornare');
    expect(screen.queryByText(/Attuale:/)).toBeNull();
    expect(screen.queryByRole('img', { name: /Volume settimanale/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '8 sett' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/Attuale:/)).toBeDefined();
  });

  it('hides the previous correlation and coefficient when a later period fails', () => {
    render(<VolumeCaloriesCorrelationChart />);
    expect(screen.getByText(/Associazione positiva forte osservata/)).toBeDefined();
    expect(screen.getByText('r = +0,87')).toBeDefined();
    calc.correlation.mockImplementationOnce(fail);
    fireEvent.click(screen.getByRole('button', { name: '4 sett' }));
    expect(screen.getByRole('alert').textContent).toContain('Impossibile aggiornare');
    expect(screen.queryByText(/Associazione positiva forte osservata/)).toBeNull();
    expect(screen.queryByText(/r =/)).toBeNull();
    expect(screen.queryByRole('img', { name: /Volume e calorie/ })).toBeNull();
  });

  it.each([
    ['volume', WeeklyVolumeChart, calc.volume, /Attuale:/],
    ['correlation', VolumeCaloriesCorrelationChart, calc.correlation, /Associazione positiva forte osservata/],
  ] as const)('does not calculate the %s of a hidden page, and shows current data as soon as it returns', (_name, Chart, compute, shown) => {
    const { rerender } = render(<Chart isActive history={[]} />);
    expect(screen.getByText(shown)).toBeDefined();
    expect(compute).toHaveBeenCalledTimes(1);
    const saved: WorkoutSession[] = [{ id: 'w-1', date: '2026-11-07', exercises: [] }];
    rerender(<Chart isActive={false} history={saved} />);
    expect(compute).toHaveBeenCalledTimes(1);
    rerender(<Chart isActive history={saved} />);
    expect(compute).toHaveBeenCalledTimes(2);
    expect(compute.mock.lastCall?.[0]).toBe(saved);
    expect(screen.getByText(shown)).toBeDefined();
  });
});
