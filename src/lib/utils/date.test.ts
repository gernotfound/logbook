import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    formatItalianDate, formatSleepTime, getCalendarMonthGrid, getLocalDateString, isSleepTimeValid, parseDateInput, parseSleepInput, shiftDateString,
} from './date';

afterEach(() => { vi.useRealTimers(); });
const today = () => { vi.useFakeTimers({ now: new Date(2026, 7, 31, 23, 59) }); };

describe('calendar day on the device', () => {
    it('does not move at midnight, whatever the input', () => {
        const late = new Date(2026, 11, 31, 23, 59, 59, 999);
        expect(getLocalDateString(late)).toBe('2026-12-31');
        expect(getLocalDateString(late.getTime())).toBe('2026-12-31');
        expect(getLocalDateString(late.toISOString())).toBe('2026-12-31');
        expect(getLocalDateString(new Date(2027, 0, 1))).toBe('2027-01-01');
        expect(getLocalDateString('2028-02-29')).toBe('2028-02-29');
        expect(getLocalDateString('Aug 5, 2026')).toBe('2026-08-05');
    });

    it('is today without a readable date', () => {
        today();
        for (const input of [undefined, 'testo', new Date(NaN), NaN, null]) expect(getLocalDateString(input as string)).toBe('2026-08-31');
    });

    it('moves by days across months, years, leap days and clock changes', () => {
        expect(shiftDateString('2026-07-31', 1)).toBe('2026-08-01');
        expect(shiftDateString('2027-01-01', -1)).toBe('2026-12-31');
        expect(shiftDateString('2028-02-28', 1)).toBe('2028-02-29');
        expect(shiftDateString('2026-03-28', 2)).toBe('2026-03-30');
        expect(shiftDateString('2026-10-24', 2)).toBe('2026-10-26');
        today();
        expect(shiftDateString('testo', -1)).toBe('2026-08-30');
    });
});

describe('dates shown in Italian', () => {
    it.each<[unknown, string]>([
        ['2026-08-08', '08/08/2026'], [' 08/08/2026 ', '08/08/2026'], [new Date(2026, 8, 15), '15/09/2026'], [new Date(2026, 8, 15).getTime(), '15/09/2026'],
        [new Date(2026, 8, 15, 12).toISOString(), '15/09/2026'], ['Aug 5, 2026', '05/08/2026'], ['29/02/2024', '29/02/2024'], ['2024-02-29', '29/02/2024'],
        [0, new Date(0).getHours() < 12 ? '01/01/1970' : '31/12/1969'],
        ...['', null, undefined, {}, NaN, new Date(NaN), 'testo', '29/02/2026', '31/04/2026', '00/00/2026', '2026-02-31', '2026-04-31'].map(input => [input, ''] as [unknown, string]),
    ])('%j is "%s"', (input, expected) => {
        expect(formatItalianDate(input as string)).toBe(expected);
    });
});

describe('typed dates', () => {
    it.each([
        ['08/08/2026', '2026-08-08'], ['8/8/2026', '2026-08-08'], ['15-09-2026', '2026-09-15'], ['15.09.2026', '2026-09-15'],
        [' 2026-09-15 ', '2026-09-15'], ['2026-9-5', '2026-09-05'], ['29/02/2028', '2028-02-29'], ['1/1/1900', '1900-01-01'], ['31/12/2100', '2100-12-31'],
        ...['31/02/2026', '2026-02-31', '2026-13-01', '1/13/2026', '1/0/2026', '0/1/2026', '32/1/2026', '1/1/1899', '1/1/2101', 'x2026-09-15', '2026-09-15x', '1/1/2026x', 'x1/1/2026', 'testo', ' ', '', null, undefined, 20260915]
            .map(input => [input, null]),
    ])('%j is read as %j', (input, expected) => {
        expect(parseDateInput(input as string)).toBe(expected);
    });
});

describe('month calendar', () => {
    it.each([2026, 2028])('every month of %i is shown in whole weeks, Monday to Sunday, without gaps', year => {
        const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
        for (let month = 0; month < 12; month++) {
            const grid = getCalendarMonthGrid(year, month);
            const prefix = `${year}-${String(month + 1).padStart(2, '0')}-`;
            const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
            expect([35, 42]).toContain(grid.length);
            expect(new Date(grid[0].dateStr).getUTCDay()).toBe(1);
            expect(grid.map(day => day.dateStr)).toEqual(grid.map((_, index) => addDays(grid[0].dateStr, index)));
            expect(grid.map(day => day.dayNum)).toEqual(grid.map(day => Number(day.dateStr.slice(-2))));
            expect(grid.filter(day => day.isCurrentMonth).map(day => day.dateStr))
                .toEqual(Array.from({ length: daysInMonth }, (_, index) => prefix + String(index + 1).padStart(2, '0')));
        }
    });

    it('fills five weeks even when the month needs four', () => {
        expect(getCalendarMonthGrid(2027, 1)).toHaveLength(35);
    });

    it('marks only today', () => {
        today();
        expect(getCalendarMonthGrid(2026, 7).filter(day => day.isToday).map(day => day.dateStr)).toEqual(['2026-08-31']);
        expect(getCalendarMonthGrid(2026, 5).some(day => day.isToday)).toBe(false);
    });
});

it.each<[unknown, string]>([
    ['08:30', '08:30'], ['8:30', '08:30'], [' 8:5 ', '08:05'], ['00:00', '00:00'], ['23:59', '23:59'],
    ...['', ' ', null, undefined, 830, 'testo', '24:00', '12:60', '108:30', '08:300', '08:30x', 'x08:30'].map(input => [input, ''] as [unknown, string]),
])('the sleep time %j becomes "%s"', (input, expected) => {
    expect(formatSleepTime(input)).toBe(expected);
    expect(parseSleepInput(input)).toBe(expected || null);
    expect(isSleepTimeValid(input as string)).toBe(expected !== '');
});
