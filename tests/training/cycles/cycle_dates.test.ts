import { describe, expect, it } from 'vitest';
import { calculateCycleSchedule, calculateCycleTimeline, getNextScheduledRoutine } from '../../../src/lib/calc/planning';
import { UserDataSchema } from '../../../src/lib/schema';
import { computeEndDate, computeWeeksFromDates } from '../../../src/lib/trainingCycleForm';
import type { TrainingCycle, WorkoutRoutine } from '../../../src/types';

const cycle = (fields: Partial<TrainingCycle> = {}): TrainingCycle => ({
    id: 'cycle', name: 'Ciclo', durationWeeks: 4, startDate: '2026-09-01', routines: [], ...fields,
});
const routines: WorkoutRoutine[] = ['push', 'pull', 'legs'].map(id => ({ id, name: id, exercises: [] }));

describe('cycle length and end date', () => {
    // Expected dates are written out by hand: the last day is included.
    it.each([
        ['one week', '2026-08-20', 1, '2026-08-26'],
        ['across two months', '2026-08-20', 4, '2026-09-16'],
        ['across New Year', '2026-12-25', 4, '2027-01-21'],
        ['from the last day of the year', '2026-12-31', 1, '2027-01-06'],
        ['a leap February', '2024-02-15', 4, '2024-03-13'],
        ['a normal February', '2025-02-15', 4, '2025-03-14'],
        ['from a leap day', '2024-02-29', 8, '2024-04-24'],
        ['into a leap year', '2027-12-01', 16, '2028-03-21'],
        ['a full year', '2026-01-01', 52, '2026-12-30'],
    ])('%s: the editor and the timeline agree', (_case, start, weeks, end) => {
        expect(computeEndDate(start, weeks)).toBe(end);
        expect(computeWeeksFromDates(start, end)).toBe(weeks);
        expect(calculateCycleTimeline(cycle({ startDate: start, durationWeeks: weeks }), start))
            .toMatchObject({ endDate: end, totalWeeks: weeks });
    });

    it('agrees for every length the editor accepts', () => {
        for (const start of ['2024-02-29', '2026-03-28', '2026-10-24', '2026-12-28']) {
            for (let weeks = 1; weeks <= 52; weeks++) {
                const end = computeEndDate(start, weeks);
                expect(computeWeeksFromDates(start, end), `${start} + ${weeks}`).toBe(weeks);
                expect(calculateCycleTimeline(cycle({ startDate: start, durationWeeks: weeks }), start).endDate).toBe(end);
            }
        }
    });

    it('does not lose or gain a day when the clocks change', () => {
        // CI runs in UTC, which has no clock change.
        const previousZone = process.env.TZ;
        try {
            process.env.TZ = 'Europe/Rome';
            expect(new Date(2026, 2, 28, 12).getTimezoneOffset()).not.toBe(new Date(2026, 2, 30, 12).getTimezoneOffset());
            for (const [start, end] of [['2026-03-15', '2026-04-11'], ['2026-10-15', '2026-11-11']]) {
                expect(computeEndDate(start, 4)).toBe(end);
                expect(computeWeeksFromDates(start, end)).toBe(4);
                expect(calculateCycleTimeline(cycle({ startDate: start }), start).endDate).toBe(end);
            }
        } finally {
            if (previousZone === undefined) delete process.env.TZ;
            else process.env.TZ = previousZone;
        }
    });

    it.each([
        ['2026-09-28', 6], ['2026-09-26', 6], ['2026-08-23', 1], ['2026-08-20', 1],
    ])('counts an incomplete final week: until %s', (end, weeks) => {
        expect(computeWeeksFromDates('2026-08-20', end)).toBe(weeks);
    });

    it.each([
        ['2026-09-15', '2026-09-01'], ['invalid-date', '2026-09-10'], ['2026-09-01', 'bad-date'], ['', ''],
    ])('falls back to one week for the interval %j to %j', (start, end) => {
        expect(computeWeeksFromDates(start, end)).toBe(1);
    });
});

describe('cycle timeline', () => {
    it.each([
        ['2026-08-25', { isStarted: false, isEnded: false, currentWeek: 0, progressPercent: 0, daysRemaining: 7, statusLabel: 'Inizia tra 7 giorni' }],
        ['2026-08-31', { isStarted: false, isEnded: false, daysRemaining: 1, statusLabel: 'Inizia domani' }],
        ['2026-09-01', { isStarted: true, isEnded: false, currentWeek: 1, progressPercent: 4, daysRemaining: 27, statusLabel: 'Settimana 1 di 4' }],
        ['2026-09-16', { isStarted: true, isEnded: false, currentWeek: 3, progressPercent: 57, daysRemaining: 12, statusLabel: 'Settimana 3 di 4' }],
        ['2026-09-28', { isStarted: true, isEnded: false, currentWeek: 4, progressPercent: 100, daysRemaining: 0 }],
        ['2026-09-29', { isStarted: true, isEnded: true, progressPercent: 100, daysRemaining: 0, statusLabel: 'Ciclo completato' }],
    ])('on %s', (today, expected) => {
        expect(calculateCycleTimeline(cycle({ endDate: '2026-09-28' }), today)).toMatchObject(expected);
    });

    it('uses the chosen end date, or the length when that date precedes the start', () => {
        expect(calculateCycleTimeline(cycle({ durationWeeks: 6, endDate: '2026-10-15' }), '2026-09-01')).toMatchObject({
            endDate: '2026-10-15', formattedStartDate: '01/09/2026', formattedEndDate: '15/10/2026',
            formattedRange: 'dal 01/09/2026 al 15/10/2026',
        });
        expect(calculateCycleTimeline(cycle({ startDate: '2026-09-10', endDate: '2026-09-01' }), '2026-09-10')).toMatchObject({
            startDate: '2026-09-10', endDate: '2026-10-07', formattedRange: 'dal 10/09/2026 al 07/10/2026',
        });
    });

    it('shows only the length when there is no start date', () => {
        expect(calculateCycleTimeline(cycle({ startDate: undefined, durationWeeks: 6 }))).toMatchObject({
            formattedRange: '6 settimane', formattedStartDate: '', formattedEndDate: '',
            totalWeeks: 6, currentWeek: 1, isStarted: true, isEnded: false,
        });
    });

    it.each([0, -10, NaN, 520])('asks to correct a stored length of %s weeks without changing it', durationWeeks => {
        const stored = cycle({ durationWeeks });
        const timeline = calculateCycleTimeline(stored, '2026-09-01');
        expect(timeline).toMatchObject({
            totalWeeks: 0, formattedRange: 'Parametri del ciclo non validi', statusLabel: 'Parametri del ciclo da correggere',
        });
        expect(timeline.endDate).toBeUndefined();
        expect(stored.durationWeeks).toBe(durationWeeks);
    });
});

describe('cycle schedule', () => {
    const rotation = routines.map(({ id }) => ({ routineId: id, frequencyPerWeek: 1 }));

    it('gives each week its own dates', () => {
        const schedule = calculateCycleSchedule(cycle({ durationWeeks: 3, sessionsPerWeek: 3, routines: rotation }), routines);
        expect(schedule).toMatchObject({ totalSessions: 9, fullRotationsCount: 3, remainderSessions: 0 });
        expect(schedule.weeks.map(week => [week.startDateStr, week.endDateStr, week.formattedRange])).toEqual([
            ['2026-09-01', '2026-09-07', '01/09 - 07/09'],
            ['2026-09-08', '2026-09-14', '08/09 - 14/09'],
            ['2026-09-15', '2026-09-21', '15/09 - 21/09'],
        ]);
    });

    it('covers a 100-week cycle to its last day', () => {
        const schedule = calculateCycleSchedule(cycle({ startDate: '2026-01-01', durationWeeks: 100, sessionsPerWeek: 3, routines: rotation }), routines);
        expect(schedule.weeks).toHaveLength(100);
        expect(schedule).toMatchObject({ totalSessions: 300, fullRotationsCount: 100, remainderSessions: 0 });
        expect(schedule.weeks[99].endDateStr).toBe('2027-12-01');
    });
});

describe('rotation of the routines', () => {
    const plan = (ids: string[], sessionsPerWeek: number, durationWeeks: number) =>
        cycle({ routines: ids.map(routineId => ({ routineId, frequencyPerWeek: 1 })), sessionsPerWeek, durationWeeks });

    it('continues from one week to the next', () => {
        const { weeks } = calculateCycleSchedule(plan(['push', 'deleted'], 3, 2), routines);
        expect(weeks.map(week => week.weekNumber)).toEqual([1, 2]);
        expect(weeks.map(week => week.sessions.map(session => [
            session.globalSessionIndex, session.sessionInWeekIndex, session.routineName, session.rotationNumber, session.positionInRotation,
        ]))).toEqual([
            [[1, 1, 'push', 1, 1], [2, 2, 'Scheda non disponibile', 1, 2], [3, 3, 'push', 2, 1]],
            [[4, 1, 'Scheda non disponibile', 2, 2], [5, 2, 'push', 3, 1], [6, 3, 'Scheda non disponibile', 3, 2]],
        ]);
    });

    it.each([
        [['push'], 1, 1, '1 scheda in rotazione • 1 seduta/sett. • 1 sett. (1 sedute totali = 1 giro completo)'],
        [['push', 'pull'], 3, 1, '2 schede in rotazione • 3 sedute/sett. • 1 sett. (3 sedute totali = 1 giro completo + 1 seduta)'],
        [['push', 'pull', 'legs'], 4, 2, '3 schede in rotazione • 4 sedute/sett. • 2 sett. (8 sedute totali = 2 giri completi + 2 sedute)'],
        [['push', 'pull', 'legs'], 2, 1, '3 schede in rotazione • 2 sedute/sett. • 1 sett. (2 sedute totali)'],
    ])('describes %j, %s per week for %s weeks', (ids, perWeek, weeks, text) => {
        expect(calculateCycleSchedule(plan(ids, perWeek, weeks), routines).summaryText).toBe(text);
    });

    it('suggests the routine after the latest one, using the day when the time is missing', () => {
        const done = (routineId: string, date: string) => ({ id: date, date, cycleId: 'cycle', routineId, exercises: [] });
        const next = (...history: ReturnType<typeof done>[]) =>
            getNextScheduledRoutine(plan(['push', 'pull', 'legs'], 3, 1), routines, history)?.nextRoutineId;
        expect(next()).toBe('push');
        expect(next(done('pull', '2026-09-03'), done('push', '2026-09-01'))).toBe('legs');
        expect(next(done('push', '2026-09-01'), done('pull', 'not a date'))).toBe('pull');
        // At the same moment the last in the archive counts; removed routines and other cycles do not.
        const other = { ...done('legs', '2026-10-31'), cycleId: 'different' };
        expect(next(other, done('push', '2026-09-01'), done('removed', '2026-09-09'), done('pull', '2026-09-01'))).toBe('legs');
        expect(next(other, done('pull', '2026-09-01'), done('push', '2026-09-01'))).toBe('pull');
    });
});

describe('stored training cycles', () => {
    it('keeps valid dates and drops only the damaged fields', () => {
        const stored = cycle({ durationWeeks: 6, startDate: '2026-05-01', endDate: '2026-06-11' });
        const parsed = UserDataSchema.parse({ trainingCycles: [
            stored,
            { ...stored, id: 'cycle-text-weeks', durationWeeks: '6', endDate: null },
            { ...stored, id: 'cycle-damaged-end', endDate: { invalid: true }, routines: 'not-an-array' },
            { id: 'c', name: 'Ciclo', durationWeeks: 6, routines: [] },
        ] }).trainingCycles;
        expect(parsed.map(item => [item.durationWeeks, item.startDate, item.endDate, item.routines])).toEqual([
            [6, '2026-05-01', '2026-06-11', []],
            [6, '2026-05-01', undefined, []],
            [6, '2026-05-01', undefined, []],
            [6, undefined, undefined, []],
        ]);
    });
});
