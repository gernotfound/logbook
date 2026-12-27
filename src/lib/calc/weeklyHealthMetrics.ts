import { addDays, lightFormat as format, parseISO } from 'date-fns';
import { parsePositiveWeight } from './workout';
import type { NutritionDay } from '../../types';
// Public analytics contracts remain on the facade; this dependency is erased at runtime.
import type { WeeklyNutritionPoint, WeeklyActivityPoint, WeeklyActivityStats, WeeklyWeightPoint, WeeklyWeightStats } from './analytics';
import { finiteSum, addFiniteVolume, roundFinite } from './finiteAnalyticsMath';
import { generateWeekIntervals, referenceDayFor } from './weekIntervals';

export function computeWeeklyNutritionSeries(
    nutrition: Record<string, NutritionDay> | null | undefined = {},
    numWeeks: number = 8,
    referenceDate: Date | string = new Date()
): WeeklyNutritionPoint[] {
    const safeNutrition = nutrition && typeof nutrition === 'object' ? nutrition : {};
    const referenceDay = referenceDayFor(referenceDate);

    return generateWeekIntervals(numWeeks, referenceDate).map((interval): WeeklyNutritionPoint => {
        let weekKcalSum = 0;
        let loggedDays = 0;

        let cur = parseISO(interval.weekStart);
        const effectiveEnd = interval.weekEnd < referenceDay ? interval.weekEnd : referenceDay;
        const end = parseISO(effectiveEnd);

        while (cur <= end) {
            const dayData = safeNutrition[format(cur, 'yyyy-MM-dd')];

            if (dayData && Number.isFinite(dayData.kcal) && dayData.kcal > 0) {
                const nextWeeklyKcal = finiteSum(weekKcalSum, dayData.kcal);
                if (nextWeeklyKcal !== null) {
                    weekKcalSum = nextWeeklyKcal;
                    loggedDays++;
                }
            }
            cur = addDays(cur, 1);
        }

        return {
            avgDailyKcal: loggedDays > 0 ? Math.round(weekKcalSum / loggedDays) : 0,
            loggedDaysCount: loggedDays,
        };
    });
}

export function computeWeeklyActivitySeries(
    nutrition: Record<string, NutritionDay> | null | undefined = {},
    numWeeks: number = 8,
    referenceDate: Date | string = new Date()
): { points: WeeklyActivityPoint[]; stats: WeeklyActivityStats } {
    const safeNutrition = nutrition && typeof nutrition === 'object' ? nutrition : {};
    const intervals = generateWeekIntervals(numWeeks, referenceDate);
    const referenceDateStr = referenceDayFor(referenceDate);

    const points = intervals.map((interval): WeeklyActivityPoint => {
        const effectiveEnd = interval.weekEnd < referenceDateStr ? interval.weekEnd : referenceDateStr;
        let totalSteps = 0;
        let stepDaysCount = 0;
        let daysConsidered = 0;
        let cardioMinutes = 0;
        let cardioSessionsCount = 0;
        const cardioMinutesByIntensity = { low: 0, moderate: 0, high: 0, unclassified: 0 };

        if (effectiveEnd >= interval.weekStart) {
            let cur = parseISO(interval.weekStart);
            const end = parseISO(effectiveEnd);
            while (cur <= end) {
                daysConsidered++;
                const dateStr = format(cur, 'yyyy-MM-dd');
                const day = safeNutrition[dateStr];
                if (day && typeof day.steps === 'number' && Number.isFinite(day.steps) && day.steps >= 0) {
                    const nextSteps = finiteSum(totalSteps, day.steps);
                    if (nextSteps !== null) {
                        totalSteps = nextSteps;
                        stepDaysCount++;
                    }
                }
                for (const session of Array.isArray(day?.cardioSessions) ? day.cardioSessions : []) {
                    const duration = Number(session?.durationMinutes);
                    if (!Number.isFinite(duration) || duration <= 0) continue;
                    const nextMinutes = finiteSum(cardioMinutes, duration);
                    if (nextMinutes === null) continue;
                    cardioMinutes = nextMinutes;
                    cardioSessionsCount++;
                    if (session.intensity === 'low' || session.intensity === 'moderate' || session.intensity === 'high') {
                        cardioMinutesByIntensity[session.intensity] += duration;
                    } else {
                        cardioMinutesByIntensity.unclassified += duration;
                    }
                }
                cur = addDays(cur, 1);
            }
        }

        return {
            weekStart: interval.weekStart,
            weekEnd: interval.weekEnd,
            label: interval.label,
            averageSteps: stepDaysCount > 0 ? Math.round(totalSteps / stepDaysCount) : null,
            totalSteps,
            stepDaysCount,
            daysConsidered,
            cardioMinutes: roundFinite(cardioMinutes, 10),
            cardioSessionsCount,
            cardioMinutesByIntensity,
        };
    });

    const stats = points.reduce<WeeklyActivityStats>((acc, point) => ({
        hasData: acc.hasData || point.stepDaysCount > 0 || point.cardioSessionsCount > 0,
        totalSteps: addFiniteVolume(acc.totalSteps, point.totalSteps),
        stepDaysCount: acc.stepDaysCount + point.stepDaysCount,
        cardioMinutes: roundFinite(addFiniteVolume(acc.cardioMinutes, point.cardioMinutes), 10),
        cardioSessionsCount: acc.cardioSessionsCount + point.cardioSessionsCount,
    }), { hasData: false, totalSteps: 0, stepDaysCount: 0, cardioMinutes: 0, cardioSessionsCount: 0 });

    return { points, stats };
}

export function computeWeeklyWeightSeries(
    nutrition: Record<string, NutritionDay> | null | undefined = {},
    numWeeks: number = 8,
    referenceDate: Date | string = new Date()
): { points: WeeklyWeightPoint[]; stats: WeeklyWeightStats } {
    const safeNutrition = nutrition && typeof nutrition === 'object' ? nutrition : {};
    const intervals = generateWeekIntervals(numWeeks, referenceDate);
    const referenceDateStr = referenceDayFor(referenceDate);

    const points = intervals.map((interval): WeeklyWeightPoint => {
        const effectiveEnd = interval.weekEnd < referenceDateStr ? interval.weekEnd : referenceDateStr;
        let sumWeight = 0;
        let recordedDaysCount = 0;
        let daysConsidered = 0;

        if (effectiveEnd >= interval.weekStart) {
            let cur = parseISO(interval.weekStart);
            const end = parseISO(effectiveEnd);
            while (cur <= end) {
                daysConsidered++;
                const dateStr = format(cur, 'yyyy-MM-dd');
                const raw = safeNutrition[dateStr]?.weight;
                const weight = parsePositiveWeight(raw);
                if (weight !== null) {
                    const nextWeight = finiteSum(sumWeight, weight);
                    if (nextWeight !== null) {
                        sumWeight = nextWeight;
                        recordedDaysCount++;
                    }
                }
                cur = addDays(cur, 1);
            }
        }

        return {
            weekStart: interval.weekStart,
            weekEnd: interval.weekEnd,
            label: interval.label,
            averageWeightKg: recordedDaysCount > 0 ? roundFinite(sumWeight / recordedDaysCount, 100) : null,
            recordedDaysCount,
            daysConsidered,
        };
    });

    const latest = [...points].reverse().find(point => point.recordedDaysCount > 0);
    return {
        points,
        stats: {
            hasData: Boolean(latest),
            latestAverageWeightKg: latest?.averageWeightKg ?? null,
            latestRecordedDaysCount: latest?.recordedDaysCount ?? 0,
            latestDaysConsidered: latest?.daysConsidered ?? 0,
        },
    };
}
