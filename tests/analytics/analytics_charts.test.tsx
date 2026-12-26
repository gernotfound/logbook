import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import VolumeCaloriesCorrelationChart from '../../src/components/analytics/VolumeCaloriesCorrelationChart';
import WeeklyVolumeChart from '../../src/components/analytics/WeeklyVolumeChart';
import { computeVolumeCaloriesCorrelation, computeWeeklyVolumeSeries, generateWeekIntervals } from '../../src/lib/calc/analytics';
import { getLocalDateString, shiftDateString } from '../../src/lib/utils/date';
import type { Exercise, NutritionDay, WorkoutSession } from '../../src/types';

const library: Exercise[] = [{ id: 'bench', name: 'Panca piana', setsCount: 3, sets: [] }];
const weeksAgo = (weeks: number) => shiftDateString(getLocalDateString(), -7 * weeks);
const workout = (date: string, kg: number, reps = 10): WorkoutSession =>
    ({ id: date, date, exercises: [{ exId: 'bench', sessionNote: '', sets: [{ id: date, kg: String(kg), reps: String(reps) }] }] });
const day = (date: string, kcal: number): [string, NutritionDay] => [date, { date, kcal, carbs: 0, pro: 0, fat: 0 }];

const noVolume = 'Nessun dato di allenamento nelle settimane selezionate.';
const noCorrelation = 'Dati insufficienti per calcolare la correlazione.';
const marks = (shape: 'rect' | 'circle') => [...document.querySelectorAll<SVGElement>(`svg[role="img"] ${shape}`)];
const plotted = () => marks('rect').map(mark => Number(mark.dataset.value));
/** Centre of a drawn bar, in the coordinates a tap would have. */
const centreOf = (bar: SVGElement) => {
    const value = (name: string) => Number(bar.getAttribute(name));
    return { clientX: value('x') + value('width') / 2, clientY: value('y') + value('height') / 2 };
};
const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);

describe('weekly volume chart', () => {
    const history = [workout(weeksAgo(0), 100), workout(weeksAgo(6), 200), workout(weeksAgo(20), 300)];

    it('draws one bar per week of the chosen period, with only its workouts', async () => {
        render(<WeeklyVolumeChart history={history} library={library} userWeight={80} defaultWeeks={8} />);
        for (const [weeks, kg] of [[8, 3000], [4, 1000], [12, 3000], [24, 6000]]) {
            const period = screen.getByRole('button', { name: weeks + ' sett' });
            fireEvent.click(period);
            await waitFor(() => expect([plotted().length, total(plotted())]).toEqual([weeks, kg]));
            expect(screen.getAllByRole('button', { pressed: true })).toEqual([period]);
        }
        expect(plotted().at(-1)).toBe(1000);
    });

    it('shows the last period after a quick series of taps', async () => {
        render(<WeeklyVolumeChart history={history} library={library} userWeight={80} />);
        for (const weeks of [4, 24, 8, 12, 4]) fireEvent.click(screen.getByRole('button', { name: weeks + ' sett' }));
        await waitFor(() => expect(plotted()).toEqual([0, 0, 0, 1000]));
    });

    it('opens the tapped week and ignores taps outside the bars', async () => {
        const onSelectWeek = vi.fn();
        render(<WeeklyVolumeChart history={history} library={library} userWeight={80} defaultWeeks={4} onSelectWeek={onSelectWeek} />);
        await waitFor(() => expect(plotted()).toHaveLength(4));
        const chart = screen.getByRole('img');
        const bar = centreOf(marks('rect')[3]);
        fireEvent.click(chart, { ...bar, clientX: 0 });
        fireEvent.click(chart, centreOf(marks('rect')[1]));
        expect(onSelectWeek).not.toHaveBeenCalled();
        fireEvent.click(chart, bar);
        expect(onSelectWeek).toHaveBeenCalledExactlyOnceWith(generateWeekIntervals(4).at(-1)!.weekStart);
    });

    it.each<[string, ComponentProps<typeof WeeklyVolumeChart>]>([
        ['there is no data', {}],
        ['the only workout has no volume', { history: [workout(weeksAgo(0), 0, 0)], library, userWeight: 80 }],
    ])('explains the empty chart when %s', async (_case, props) => {
        render(<WeeklyVolumeChart {...props} />);
        expect(await screen.findByText(noVolume)).toBeDefined();
    });

    it('counts a workout without volume, without treating it as chart data', () => {
        expect(computeWeeklyVolumeSeries([workout(weeksAgo(0), 0, 0)], library, 80, 8).stats)
            .toMatchObject({ totalWorkouts: 1, totalVolumeKg: 0, hasData: false });
    });
});

describe('volume and calories chart', () => {
    const history = [workout(weeksAgo(3), 100), workout(weeksAgo(2), 200), workout(weeksAgo(1), 300)];
    const nutrition = Object.fromEntries([day(weeksAgo(3), 2000), day(weeksAgo(2), 2500), day(weeksAgo(1), 3000)]);

    it('draws the chosen period and names the relation', async () => {
        render(<VolumeCaloriesCorrelationChart history={history} nutrition={nutrition} library={library} userWeight={80} defaultWeeks={8} />);
        for (const weeks of [8, 4, 24, 12]) {
            fireEvent.click(screen.getByRole('button', { name: weeks + ' sett' }));
            await waitFor(() => expect(plotted()).toHaveLength(weeks));
        }
        expect(marks('circle').map(mark => Number(mark.dataset.value))).toEqual([2000, 2500, 3000]);
        expect(await screen.findByText(/r = \+1,00/)).toBeDefined();
        expect(screen.getByText(/Associazione positiva forte/)).toBeDefined();
    });

    it.each<[string, ComponentProps<typeof VolumeCaloriesCorrelationChart>]>([
        ['nothing', {}],
        ['workouts without meals', { history, nutrition: {}, library, userWeight: 80 }],
        ['meals without workouts', { history: [], nutrition, library, userWeight: 80 }],
    ])('asks for more data with %s', async (_case, props) => {
        render(<VolumeCaloriesCorrelationChart {...props} />);
        expect(await screen.findByText(noCorrelation)).toBeDefined();
    });

    it('pairs volume and calories of the same week, and never claims a cause', () => {
        const staggered = computeVolumeCaloriesCorrelation(
            [workout('2026-08-04', 100), workout('2026-08-18', 110)],
            Object.fromEntries([day('2026-08-11', 2500), day('2026-08-18', 2700)]), library, 80, 4, '2026-08-22');
        expect(staggered.points.map(point => [point.weekStart, point.volumeKg, point.avgDailyKcal])).toEqual([
            ['2026-07-27', 0, 0], ['2026-08-03', 1000, 0], ['2026-08-10', 0, 2500], ['2026-08-17', 1100, 2700],
        ]);
        const inverse = Object.fromEntries([day(weeksAgo(3), 3000), day(weeksAgo(2), 2500), day(weeksAgo(1), 2000)]);
        expect(computeVolumeCaloriesCorrelation(history, inverse, library, 80, 8).stats.correlationInsight)
            .toMatch(/^Associazione inversa forte osservata.*Non indica un rapporto di causa-effetto\.$/);
    });
});

it('shortens the week labels on long periods', () => {
    expect(generateWeekIntervals(8, '2026-08-22').at(-1)!.label).toBe('17 ago');
    expect(generateWeekIntervals(24, '2026-08-22').at(-1)!.label).toBe('17/08');
});
