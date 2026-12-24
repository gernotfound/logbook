import { addDays, format } from 'date-fns';
import { describe, expect, it } from 'vitest';
import {
    calculatePearsonCorrelation, computeReadinessTrends, computeVolumeCaloriesCorrelation, computeVolumeCaloriesCorrelationCooperative,
    computeVolumeCaloriesCorrelationFromVolume, computeWeeklyActivitySeries, computeWeeklyNutritionSeries, computeWeeklyTrainingActivityContext,
    computeWeeklyVolumeSeries, computeWeeklyVolumeSeriesCooperative, computeWeeklyWeightSeries, generateWeekIntervals, getWorkoutDateString,
} from '../../src/lib/calc/analytics';
import type { Exercise, NutritionDay, WorkoutSession } from '../../src/types';

// "Today" is Saturday 22 August 2026: its week starts on Monday 17.
const today = '2026-08-22';
const bench = { id: 'bench', name: 'Panca', setsCount: 1, sets: [] };
const library: Exercise[] = [
    { ...bench, equipmentWeight: 99 }, { ...bench, equipmentWeight: 20 }, // the last one with the same ID counts
    { ...bench, id: 'pullup', isBodyweight: true }, { ...bench, id: 'run', trackingType: 'cardio' },
];
const workout = (date: string, kg: string, reps = '10', id = date, exId = 'bench'): WorkoutSession =>
    ({ id, date, exercises: [{ exId, sessionNote: '', sets: [{ id: 's', kg, reps }] }] });
const diary = (days: Record<string, object>) => Object.fromEntries(Object.entries(days)
    .map(([date, fields]) => [date, { date, kcal: 0, carbs: 0, pro: 0, fat: 0, ...fields }])) as Record<string, NutritionDay>;
const volume = (history: WorkoutSession[] | null, weeks = 4, day: string | Date = today, weight = 75) => computeWeeklyVolumeSeries(history, library, weight, weeks, day);

describe('weeks of the charts', () => {
    it.each([
        ['2026-08-22', '2026-08-17', '2026-08-23', '17 ago'],
        ['2026-02-01', '2026-01-26', '2026-02-01', '26 gen'], // across two months
        ['2026-01-02', '2025-12-29', '2026-01-04', '29 dic'], // across two years
        ['2024-02-29', '2024-02-26', '2024-03-03', '26 feb'], // leap year
        ['2026-03-29', '2026-03-23', '2026-03-29', '23 mar'], // clocks forward
        ['2026-10-25', '2026-10-19', '2026-10-25', '19 ott'], // clocks back
    ])('%s belongs to the week from %s to %s', (day, weekStart, weekEnd, label) => {
        expect(generateWeekIntervals(8, day).at(-1)).toMatchObject({ weekIndex: 7, weekStart, weekEnd, label });
    });

    it('follow one another without gaps for a whole year', () => {
        const weeks = generateWeekIntervals(52, today);
        weeks.forEach((week, index) => {
            expect(week.weekIndex).toBe(index);
            expect(week.weekStart).toBe(format(addDays(new Date(2025, 7, 25), index * 7), 'yyyy-MM-dd'));
            expect(week.weekEnd).toBe(format(addDays(new Date(2025, 7, 31), index * 7), 'yyyy-MM-dd'));
        });
    });

    it('shorten the labels in periods longer than 12 weeks', () => {
        expect(generateWeekIntervals(12, today).at(-1)?.label).toBe('17 ago');
        expect(generateWeekIntervals(13, today).at(-1)?.label).toBe('17/08');
    });

    it.each([[1, 1], [2.9, 2], [100, 52], [-3, 1], [0, 8], [NaN, 8], [Infinity, 8]])('turn a request of %s weeks into %s', (asked, given) => {
        expect(generateWeekIntervals(asked, today)).toHaveLength(given);
    });

    it('end today when the reference day is not valid', () => {
        expect(generateWeekIntervals(4, 'ieri')).toEqual(generateWeekIntervals(4, new Date()));
    });

    it.each([
        [{ date: '2026-08-15' }, '2026-08-15'],
        [{ date: ' 2026-08-15T20:15:00.000Z ' }, '2026-08-15'],
        [{ date: '2026-02-30', globalStartTime: new Date(2026, 7, 15, 14).getTime() }, '2026-08-15'],
        [{ globalStartTime: Infinity, globalEndTime: new Date(2026, 7, 16, 1).getTime() }, '2026-08-16'],
        [{ date: '2026-09-15-x' }, null], [{ date: 'ieri' }, null], [{ date: '' }, null],
        [{ globalStartTime: Number.MAX_VALUE, globalEndTime: 'x' }, null], [{}, null], [null, null],
    ])('place the workout %j on %s', (session, day) => {
        expect(getWorkoutDateString(session)).toBe(day);
    });
});

describe('weekly volume', () => {
    it('adds the workouts of each week and compares it with the previous one', () => {
        const mixed: WorkoutSession = { id: 'mixed', date: '2026-08-18', exercises: [
            { exId: 'bench', sessionNote: '', sets: [{ id: 'a', kg: '80', reps: '10' }, { id: 'b', kg: '80', reps: '8', segments: [{ id: 'd', kg: '60', reps: '5' }] }] },
            { exId: 'pullup', sessionNote: '', sets: [{ id: 'c', kg: '10,5', reps: '6' }] },
            { exId: 'run', sessionNote: '', sets: [{ id: 'd', kg: '100', reps: '10', time: '1800' }] },
        ] };
        const history = [workout('2026-08-17', '-30', '2', ''), mixed, workout('2026-08-12', '80'), workout('2026-07-29', '30'), workout('2026-07-26', '80')];
        const { points, stats } = volume(history);
        expect(points.map(({ weekStart, volumeKg, volumeTon, workoutCount, sessionIds }) => [weekStart, volumeKg, volumeTon, workoutCount, sessionIds])).toEqual([
            ['2026-07-27', 500, 0.5, 1, ['2026-07-29']],
            ['2026-08-03', 0, 0, 0, []],
            ['2026-08-10', 1000, 1, 1, ['2026-08-12']],
            ['2026-08-17', 2693, 2.69, 2, ['mixed']],
        ]);
        expect(stats).toEqual({
            hasData: true, totalVolumeKg: 4193, avgWeeklyVolumeKg: 1048, currentWeekVolumeKg: 2693, previousWeekVolumeKg: 1000,
            percentageChange: 169.3, peakWeekVolumeKg: 2693, activeWeeksCount: 3, totalWorkouts: 4,
        });
    });

    it.each([[[]], [null]])('is empty without workouts', history => {
        const { points, stats } = volume(history, 1);
        expect(points).toMatchObject([{ volumeKg: 0, workoutCount: 0, sessionIds: [] }]);
        expect(stats).toEqual({
            hasData: false, totalVolumeKg: 0, avgWeeklyVolumeKg: 0, currentWeekVolumeKg: 0, previousWeekVolumeKg: 0,
            percentageChange: null, peakWeekVolumeKg: 0, activeWeeksCount: 0, totalWorkouts: 0,
        });
    });

    it.each([NaN, 0, -5])('counts 80 kg of body weight when it is %s', weight => {
        expect(volume([workout('2026-08-18', '0', '10', 'w', 'pullup')], 1, today, weight).stats.totalVolumeKg).toBe(800);
    });

    it('leaves out the days after the reference day, without reading them', () => {
        const unread = (date: string) => ({ id: date, date, get exercises(): never { throw new Error('read'); } });
        const history = [unread('2016-01-01'), unread('2026-08-23'), workout(today, '80')] as WorkoutSession[];
        expect(volume(history).stats).toMatchObject({ totalWorkouts: 1, totalVolumeKg: 1000 });
    });

    it('never shows impossible totals', () => {
        const history = [workout('2026-08-18', '1e308', '10', 'huge'), workout('2026-08-18', '80', '10', 'valid'), workout('2026-08-19', 'abc', 'x', 'text')];
        expect(volume(history).points.at(-1)).toMatchObject({ volumeKg: 1000, workoutCount: 3, sessionIds: ['huge', 'valid', 'text'] });
        const { points, stats } = volume([workout('2026-08-11', '1e307'), workout('2026-08-18', '1e307'), workout('2026-08-19', '1e307')]);
        for (const value of [...points.flatMap(point => [point.volumeKg, point.volumeTon]), stats.totalVolumeKg, stats.avgWeeklyVolumeKg]) expect(Number.isFinite(value)).toBe(true);
        expect(volume([workout(today, '80')]).stats.percentageChange).toBeNull();
        expect(volume([workout('2026-08-11', '-19'), workout('2026-08-18', '1e306')]).stats.percentageChange).toBeNull();
    });
});

describe('weekly nutrition, activity and weight', () => {
    it('averages only the days with calories, up to the reference day', () => {
        const nutrition = diary({
            '2026-08-17': { kcal: 2400, carbs: 300, pro: 160, fat: 60 }, '2026-08-18': { kcal: 2601, carbs: Infinity, pro: 181, fat: 70.5 },
            '2026-08-19': { carbs: 900 }, '2026-08-20': { kcal: Infinity, carbs: 900 }, '2026-08-23': { kcal: 9000 }, '2026-08-10': { kcal: 2200, pro: 150 },
        });
        const { points, stats } = computeWeeklyNutritionSeries(nutrition, 3, today);
        expect(points).toMatchObject([
            { weekIndex: 0, loggedDaysCount: 0, avgDailyKcal: 0, totalKcal: 0, avgCarbs: 0, avgPro: 0, avgFat: 0 },
            { weekStart: '2026-08-10', weekEnd: '2026-08-16', label: '10 ago', loggedDaysCount: 1, avgDailyKcal: 2200, avgPro: 150 },
            { loggedDaysCount: 2, avgDailyKcal: 2501, totalKcal: 5001, avgCarbs: 150, avgPro: 170.5, avgFat: 65.3 },
        ]);
        expect(stats).toEqual({ avgDailyKcalOverall: 2400, hasData: true });
    });

    it('sums steps and cardio by intensity', () => {
        const cardio = (durationMinutes: unknown, intensity?: string) => ({ id: 'c', modality: 'bike', durationMinutes, intensity });
        const nutrition = diary({
            '2026-08-17': { steps: 9000, cardioSessions: [cardio(30, 'low'), cardio(20.25, 'high'), cardio(10), cardio(0), cardio('x'), null] },
            '2026-08-18': { steps: 0, cardioSessions: [cardio(15, 'moderate'), cardio(5, 'low')] },
            '2026-08-19': { steps: -5, cardioSessions: 'x' }, '2026-08-20': { steps: NaN }, '2026-08-23': { steps: 90000 }, '2026-08-16': { steps: 1000 },
        });
        const { points, stats } = computeWeeklyActivitySeries(nutrition, 2, today);
        expect(points).toMatchObject([
            { averageSteps: 1000, totalSteps: 1000, stepDaysCount: 1, daysConsidered: 7, cardioMinutes: 0, cardioSessionsCount: 0 },
            { averageSteps: 4500, totalSteps: 9000, stepDaysCount: 2, daysConsidered: 6, cardioMinutes: 80.3, cardioSessionsCount: 5,
                cardioMinutesByIntensity: { low: 35, moderate: 15, high: 20.25, unclassified: 10 } },
        ]);
        expect(stats).toEqual({ hasData: true, totalSteps: 10000, stepDaysCount: 3, cardioMinutes: 80.3, cardioSessionsCount: 5 });
        expect(computeWeeklyTrainingActivityContext([workout('2026-08-18', '80')], nutrition, library, 80, 2, today)[1])
            .toMatchObject({ workoutCount: 1, volumeKg: 1000, averageSteps: 4500, cardioMinutes: 80.3 });
    });

    it.each([{ steps: 10 }, { cardioSessions: [{ id: 'c', modality: 'bike', durationMinutes: 10 }] }])('shows the activity chart with only %j', day => {
        expect(computeWeeklyActivitySeries(diary({ [today]: day }), 1, today).stats.hasData).toBe(true);
    });

    it('averages the recorded weights and reports the latest week that has one', () => {
        const nutrition = diary({
            '2026-08-10': { weight: '79,5' }, '2026-08-12': { weight: 80.5 }, '2026-08-13': { weight: '82kg' }, '2026-08-14': { weight: -3 },
            '2026-08-15': { weight: 81.01 }, '2026-08-23': { weight: 60 },
        });
        const { points, stats } = computeWeeklyWeightSeries(nutrition, 2, today);
        expect(points).toMatchObject([
            { averageWeightKg: 80.34, recordedDaysCount: 3, daysConsidered: 7 }, { averageWeightKg: null, recordedDaysCount: 0, daysConsidered: 6 },
        ]);
        expect(stats).toEqual({ hasData: true, latestAverageWeightKg: 80.34, latestRecordedDaysCount: 3, latestDaysConsidered: 7 });
    });

    it.each([null, undefined, {}])('is empty without a diary: %s', nutrition => {
        expect(computeWeeklyNutritionSeries(nutrition, 1, today).stats).toEqual({ avgDailyKcalOverall: 0, hasData: false });
        const activity = computeWeeklyActivitySeries(nutrition, 1, today);
        expect(activity.points[0].averageSteps).toBeNull();
        expect(activity.stats).toEqual({ hasData: false, totalSteps: 0, stepDaysCount: 0, cardioMinutes: 0, cardioSessionsCount: 0 });
        expect(computeWeeklyWeightSeries(nutrition, 1, today).stats)
            .toEqual({ hasData: false, latestAverageWeightKg: null, latestRecordedDaysCount: 0, latestDaysConsidered: 0 });
    });

    it('skips the values that would make a total impossible', () => {
        const cardioSessions = [1, 2].map(id => ({ id, durationMinutes: 1e308, intensity: 'low' }));
        const huge = { kcal: 1e308, carbs: 1, weight: 1e308, steps: 1e308, cardioSessions };
        const nutrition = diary({ '2026-08-17': huge, '2026-08-18': huge, '2026-08-10': huge });
        expect(computeWeeklyNutritionSeries(nutrition, 1, today).points[0]).toMatchObject({ loggedDaysCount: 1, totalKcal: 1e308, avgCarbs: 1 });
        expect(computeWeeklyWeightSeries(nutrition, 1, today).points[0]).toMatchObject({ averageWeightKg: 1e308, recordedDaysCount: 1 });
        const { points, stats } = computeWeeklyActivitySeries(nutrition, 2, today);
        expect(points[1]).toMatchObject({ totalSteps: 1e308, stepDaysCount: 1, cardioMinutes: 1e308, cardioSessionsCount: 1, cardioMinutesByIntensity: { low: 1e308 } });
        expect(stats).toMatchObject({ totalSteps: 1e308, cardioMinutes: 1e308 });
    });

    it.each(['carbs', 'pro', 'fat'])('omits the average of %s when its total is impossible', macro => {
        const day = { kcal: 2000, carbs: 10, pro: 10, fat: 10, [macro]: 1e308 };
        const names = { carbs: 'avgCarbs', pro: 'avgPro', fat: 'avgFat' } as const;
        const point = computeWeeklyNutritionSeries(diary({ '2026-08-17': day, '2026-08-18': day, '2026-08-19': { ...day, [macro]: 5 } }), 1, today).points[0];
        for (const [key, name] of Object.entries(names)) expect(point[name]).toBe(key === macro ? undefined : 10);
    });
});

describe('association between volume and calories', () => {
    it.each<[string, number[], number[], number | null]>([
        ['grows together', [1, 2, 3], [10, 20, 30], 1],
        ['goes the opposite way', [1, 2, 3], [30, 20, 10], -1],
        ['is partial', [1, 2, 3, 4], [1, 3, 2, 5], 0.83],
        ['has tiny differences', [1000.000000001, 1000.000000002, 1000.000000003], [1, 2, 3], 1],
        ['has huge values', [1e200, 2e200, 3e200], [30, 20, 10], -1],
        ['never changes', [5, 5, 5], [1, 2, 3], 0],
        ['depends on constant calories', [1, 2, 3], [5, 5, 5], 0],
        ['is always zero', [1, 2, 3], [0, 0, 0], 0],
        ['has too few points', [1, 2], [1, 2], null],
        ['has different lengths', [1, 2, 3], [1, 2], null],
        ['has an impossible value', [1, 2, 3], [1, NaN, 3], null],
    ])('when it %s', (_name, x, y, expected) => {
        expect(calculatePearsonCorrelation(x, y)).toBe(expected);
    });

    const history = ['80', '180', '280'].map((kg, week) => workout(`2026-08-${['04', '11', '18'][week]}`, kg));
    const calories = (...kcal: number[]) => diary(Object.fromEntries(kcal.map((value, week) => [`2026-08-${['04', '11', '18'][week]}`, { kcal: value }])));
    const cause = 'osservata nelle settimane disponibili. Non indica un rapporto di causa-effetto.';

    it.each([
        [[2000, 2500, 3000], 1, `Associazione positiva forte ${cause}`],
        [[2000, 2700, 2300], 0.43, `Associazione positiva moderata ${cause}`],
        [[2000, 3000, 2000], 0, 'Nessuna associazione lineare evidente nelle settimane disponibili.'],
        [[2300, 2700, 2000], -0.43, `Associazione inversa moderata ${cause}`],
        [[3000, 2500, 2000], -1, `Associazione inversa forte ${cause}`],
        [[2000, 2500], null, "Servono almeno 3 settimane confrontabili con allenamento e nutrizione registrati per stimare l'associazione lineare."],
        [[], null, 'Dati insufficienti nelle settimane selezionate per stimare una correlazione affidabile.'],
    ])('explains weeks of %j calories in words', (kcal, coefficient, text) => {
        const { stats } = computeVolumeCaloriesCorrelation(history, calories(...kcal), library, 80, 4, today);
        expect(Math.abs((stats.correlationCoefficient ?? 9) - (coefficient ?? 9))).toBe(0);
        expect(stats).toMatchObject({ correlationInsight: text, validDataPointsCount: kcal.length, hasData: kcal.length > 0, avgWeeklyVolumeKg: 1500 });
    });

    it('pairs the same weeks and compares only those with both', async () => {
        const nutrition = calories(0, 2400, 3001);
        const sessions = [history[0], history[2]];
        const result = computeVolumeCaloriesCorrelation(sessions, nutrition, library, 80, 4, today);
        expect(result.points.map(point => [point.weekStart, point.volumeKg, point.volumeTon, point.avgDailyKcal, point.workoutCount, point.loggedNutritionDays])).toEqual([
            ['2026-07-27', 0, 0, 0, 0, 0], ['2026-08-03', 1000, 1, 0, 1, 0], ['2026-08-10', 0, 0, 2400, 0, 1], ['2026-08-17', 3000, 3, 3001, 1, 1],
        ]);
        expect(result.stats).toMatchObject({ validDataPointsCount: 1, avgDailyKcal: 2701 });
        expect(computeVolumeCaloriesCorrelationFromVolume(volume(sessions).points, nutrition, 4, today)).toEqual(result);
        expect(await computeVolumeCaloriesCorrelationCooperative(sessions, nutrition, library, 80, 4, today)).toEqual(result);
    });
});

describe('large archives without a separate worker', () => {
    const history = Array.from({ length: 1500 }, (_, i) => workout(format(addDays(new Date(2026, 7, 22), -((i * 37) % 330)), 'yyyy-MM-dd'), String(i % 9 - 19), '1', `w${i}`));

    it('give the same result as the direct calculation, in order, leaving time to the screen', async () => {
        const result = volume(history, 52);
        result.points.forEach(point => {
            const sessions = history.filter(({ date }) => date! >= point.weekStart && date! <= point.weekEnd);
            expect(point.sessionIds).toEqual(sessions.map(({ id }) => id));
            expect(point.volumeKg).toBe(sessions.reduce((sum, { id }) => sum + Number(id!.slice(1)) % 9 + 1, 0));
        });
        let screen = false;
        setTimeout(() => { screen = true; }, 0);
        expect(await computeWeeklyVolumeSeriesCooperative(history, library, 75, 52, today)).toEqual(result);
        expect(screen).toBe(true);
    });

    it('stop when the view closes', async () => {
        for (const early of [true, false]) {
            const view = new AbortController();
            if (early) view.abort();
            const pending = [
                computeWeeklyVolumeSeriesCooperative(history, library, 80, 52, today, view.signal),
                computeVolumeCaloriesCorrelationCooperative(history, {}, library, 80, 52, today, view.signal),
            ];
            view.abort();
            for (const result of await Promise.allSettled(pending)) expect(result).toMatchObject({ status: 'rejected', reason: { message: 'Calcolo annullato: vista chiusa' } });
        }
    });
});

describe('readiness before the workouts', () => {
    const session = (date: string | undefined, ratings: object, fields: object = {}): WorkoutSession =>
        ({ id: 'r', date, exercises: [], ...fields, readiness: { capturedAt: 1, ...ratings } });

    it('keeps each answer separate and compares the last two', () => {
        const history = [
            session('2026-08-20', { energy: 2, stress: 5, muscleRecovery: 3 }), session('2026-08-21', { energy: 4, stress: 3, motivation: 9 }),
            session('2026-08-19', { energy: 5, stress: 0, motivation: 4, muscleRecovery: '5' }), workout(today, '80'), null,
        ] as WorkoutSession[];
        expect(computeReadinessTrends(history)).toEqual({
            energy: { average: 3.7, latest: 4, previous: 2, deltaFromPrevious: 2, count: 3 },
            stress: { average: 4, latest: 3, previous: 5, deltaFromPrevious: -2, count: 2 },
            motivation: { average: 4, latest: 4, previous: null, deltaFromPrevious: null, count: 1 },
            muscleRecovery: { average: 3, latest: 3, previous: null, deltaFromPrevious: null, count: 1 },
            sessionsWithReadiness: 3,
        });
        expect(computeReadinessTrends(history, 2).energy).toMatchObject({ count: 2, average: 3 });
        expect(computeReadinessTrends(history, 0).energy).toMatchObject({ count: 1, latest: 4 });
        expect(computeReadinessTrends(null).sessionsWithReadiness).toBe(0);
    });

    it.each([
        ['the start of the workout', { globalStartTime: new Date(2026, 7, 20, 8).getTime() }, { globalStartTime: new Date(2026, 7, 20, 18).getTime() }],
        ['its end', { globalEndTime: new Date(2026, 7, 20, 8).getTime() }, { globalEndTime: new Date(2026, 7, 20, 18).getTime() }],
        ['the time of the answers', {}, { readiness: { capturedAt: 2, energy: 5 } }],
    ])('orders the same day by %s', (_name, first, last) => {
        const early = session('2026-08-20', { energy: 1 }, first);
        const late = { ...session('2026-08-20', { energy: 5 }), ...last } as WorkoutSession;
        for (const history of [[early, late], [late, early]]) expect(computeReadinessTrends(history).energy).toMatchObject({ latest: 5, previous: 1 });
    });

    it('places a workout without a date by its time', () => {
        const undated = session(undefined, { energy: 5 }, { globalStartTime: new Date(2026, 7, 20, 10).getTime() });
        expect(computeReadinessTrends([session('2026-08-19', { energy: 1 }), undated]).energy.latest).toBe(5);
    });
});
