import { startOfWeek, endOfWeek, subWeeks, lightFormat as format, parseISO, isValid } from 'date-fns';
// Type-only reference to the public facade; no runtime dependency cycle.
import type { WeekInterval } from './analytics';

const MONTHS = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];

export function generateWeekIntervals(
    numWeeks: number = 8,
    referenceDate: Date | string = new Date()
): WeekInterval[] {
    const requestedWeeks = Number.isFinite(numWeeks) ? Math.trunc(numWeeks) : 8;
    const validWeeks = Math.max(1, Math.min(52, requestedWeeks || 8));
    const ref = typeof referenceDate === 'string' ? parseISO(referenceDate) : referenceDate;
    const baseDate = isValid(ref) ? ref : new Date();

    const currentWeekMonday = startOfWeek(baseDate, { weekStartsOn: 1 });
    const intervals: WeekInterval[] = [];

    for (let i = validWeeks - 1; i >= 0; i--) {
        const start = subWeeks(currentWeekMonday, i);
        const end = endOfWeek(start, { weekStartsOn: 1 });
        const weekStartStr = format(start, 'yyyy-MM-dd');
        const weekEndStr = format(end, 'yyyy-MM-dd');

        const label = validWeeks <= 12
            ? `${start.getDate()} ${MONTHS[start.getMonth()]}`
            : format(start, 'dd/MM');

        intervals.push({
            weekIndex: validWeeks - 1 - i,
            startDate: start,
            endDate: end,
            weekStart: weekStartStr,
            weekEnd: weekEndStr,
            label
        });
    }

    return intervals;
}

export function referenceDayFor(referenceDate: Date | string): string {
    const parsed = typeof referenceDate === 'string' ? parseISO(referenceDate) : referenceDate;
    return format(isValid(parsed) ? parsed : new Date(), 'yyyy-MM-dd');
}
