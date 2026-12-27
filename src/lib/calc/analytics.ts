export { generateWeekIntervals } from './weekIntervals';
export { computeWeeklyNutritionSeries, computeWeeklyActivitySeries, computeWeeklyWeightSeries } from './weeklyHealthMetrics';

export interface WeeklyVolumePoint {
    weekStart: string;
    weekEnd: string;
    label: string;
    volumeKg: number;
    workoutCount: number;
}

export interface WeeklyVolumeStats {
    avgWeeklyVolumeKg: number;
    currentWeekVolumeKg: number;
    percentageChange: number | null;
    hasData: boolean;
}

export interface WeeklyNutritionPoint {
    avgDailyKcal: number;
    loggedDaysCount: number;
}

export interface WeeklyActivityPoint {
    weekStart: string;
    weekEnd: string;
    label: string;
    averageSteps: number | null;
    totalSteps: number;
    stepDaysCount: number;
    daysConsidered: number;
    cardioMinutes: number;
    cardioSessionsCount: number;
    cardioMinutesByIntensity: { low: number; moderate: number; high: number; unclassified: number };
}

export interface WeeklyActivityStats {
    hasData: boolean;
    totalSteps: number;
    stepDaysCount: number;
    cardioMinutes: number;
    cardioSessionsCount: number;
}

export interface WeeklyWeightPoint {
    weekStart: string;
    weekEnd: string;
    label: string;
    averageWeightKg: number | null;
    recordedDaysCount: number;
    daysConsidered: number;
}

export interface WeeklyWeightStats {
    hasData: boolean;
    latestAverageWeightKg: number | null;
    latestRecordedDaysCount: number;
    latestDaysConsidered: number;
}

export interface VolumeCaloriesPoint {
    weekStart: string;
    weekEnd: string;
    label: string;
    volumeKg: number;
    avgDailyKcal: number;
    workoutCount: number;
    loggedNutritionDays: number;
}

export interface VolumeCaloriesCorrelationStats {
    hasData: boolean;
    correlationCoefficient: number | null;
    correlationInsight: string;
    validDataPointsCount: number;
}

export interface WeekInterval {
    weekStart: string;
    weekEnd: string;
    label: string;
}

export { getWorkoutDateString, computeWeeklyVolumeSeries, computeWeeklyVolumeSeriesCooperative, computeWeeklyTrainingActivityContext } from './analyticsWeeklyVolume';
export interface WeeklyTrainingActivityPoint extends WeeklyActivityPoint {
    workoutCount: number;
    volumeKg: number;
}
export { computeReadinessTrends } from './analyticsReadiness';
interface ReadinessTrendDimension {
    average: number | null;
    latest: number | null;
    deltaFromPrevious: number | null;
    count: number;
}
export interface ReadinessTrendStats {
    energy: ReadinessTrendDimension;
    stress: ReadinessTrendDimension;
    motivation: ReadinessTrendDimension;
    muscleRecovery: ReadinessTrendDimension;
    sessionsWithReadiness: number;
}
export { calculatePearsonCorrelation, computeVolumeCaloriesCorrelationFromVolume, computeVolumeCaloriesCorrelation, computeVolumeCaloriesCorrelationCooperative } from './analyticsCorrelation';
