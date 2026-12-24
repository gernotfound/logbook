import { describe, test, expect, vi } from 'vitest';
import { Logic } from '../../../src/lib/logic';

describe('Calendar date and midnight boundaries', () => {
    test('Logic.getLocalDateString correctly formats midnight boundaries', () => {
      const midnight1 = new Date(2026, 6, 26, 0, 0, 0);
      const dateStr1 = Logic.getLocalDateString(midnight1);
      expect(dateStr1).toBe('2026-07-26');

      const endOfDay = new Date(2026, 6, 26, 23, 59, 59, 999);
      const dateStr2 = Logic.getLocalDateString(endOfDay);
      expect(dateStr2).toBe('2026-07-26');

      const dec31 = new Date(2026, 11, 31, 23, 59, 59);
      expect(Logic.getLocalDateString(dec31)).toBe('2026-12-31');

      const jan1 = new Date(2027, 0, 1, 0, 0, 0);
      expect(Logic.getLocalDateString(jan1)).toBe('2027-01-01');

      const leapFeb = new Date(2028, 1, 29);
      expect(Logic.getLocalDateString(leapFeb)).toBe('2028-02-29');
    });

    test.each([2026, 2028])('every month of %i is shown in whole weeks, Monday to Sunday, without gaps', year => {
        const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
        for (let month = 0; month < 12; month++) {
            const grid = Logic.getCalendarMonthGrid(year, month);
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

    test('the calendar marks only today', () => {
        vi.useFakeTimers({ now: new Date(2026, 7, 31, 23, 59) });
        try {
            expect(Logic.getCalendarMonthGrid(2026, 7).filter(day => day.isToday).map(day => day.dateStr)).toEqual(['2026-08-31']);
            expect(Logic.getCalendarMonthGrid(2026, 5).some(day => day.isToday)).toBe(false);
        } finally { vi.useRealTimers(); }
    });
});
