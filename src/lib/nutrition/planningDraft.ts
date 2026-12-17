import type { NutritionPlanning, UserData } from '../../types';
import { parseFiniteNumericInput } from '../calc/nutrition';
import { createDefaultNutritionPlanning, normalizeOnDaysCount, parseOnDaysCount } from '../nutritionDefaults';

// Form inputs have intermediate strings (including an empty field), while only
// normalized numeric values may enter the persisted NutritionPlanning schema.
type EditableNumber = number | string;
export type NutritionPlanningDraft = Omit<NutritionPlanning, 'weight' | 'onDaysCount' | 'avgMacros' | 'onBoost' | 'normocalorica'> & {
    weight?: EditableNumber;
    onDaysCount?: EditableNumber;
    avgMacros?: { carbsPerKg: EditableNumber; proPerKg: EditableNumber; fatPerKg: EditableNumber };
    onBoost?: { carbsPercent: EditableNumber; proPercent: EditableNumber; fatPercent: EditableNumber };
    normocalorica?: Partial<Record<'kcal' | 'carbs' | 'pro' | 'fat', EditableNumber>>;
};

export type PlanningDraftInput = {
    initial: { values: NutritionPlanningDraft; submitted: boolean; dirty: boolean };
    write: (values: NutritionPlanningDraft) => void;
    matchesBasis: (data: Pick<UserData, 'nutritionPlanning' | 'nutritionPlanningOrigin'>) => boolean;
};

export function numericInput(value: unknown, fallback = 0): number {
    if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return fallback;
    return parseFiniteNumericInput(value) ?? Number.NaN;
}

export function deriveMacroSplit(avgValue: unknown, boostPercentValue: unknown, onDaysCount: unknown) {
    const avg = numericInput(avgValue);
    const boostPercent = numericInput(boostPercentValue);
    const onDays = parseOnDaysCount(onDaysCount);
    if (onDays === null || !Number.isFinite(avg) || avg < 0 || !Number.isFinite(boostPercent) || boostPercent < -100) {
        return { on: 0, off: 0, valid: false };
    }

    if (onDays === 0 || onDays === 7) {
        return { on: avg, off: avg, valid: true };
    }

    const offDays = 7 - onDays;
    const multiplier = 1 + (boostPercent / 100);
    const denominator = (onDays * multiplier) + offDays;
    if (!Number.isFinite(multiplier) || multiplier < 0 || !Number.isFinite(denominator) || denominator <= 0) {
        return { on: 0, off: 0, valid: false };
    }

    const off = (7 * avg) / denominator;
    const on = off * multiplier;
    if (!Number.isFinite(on) || on < 0 || !Number.isFinite(off) || off < 0) {
        return { on: 0, off: 0, valid: false };
    }
    return { on, off, valid: true };
}

export function planningEditorValues(base: NutritionPlanningDraft | undefined, latestWeight: number, draft = false): NutritionPlanningDraft {
    const defaultPlanning: NutritionPlanningDraft = { ...createDefaultNutritionPlanning(), weight: latestWeight };
    const basePlanning = base ?? defaultPlanning;
    return {
        ...basePlanning,
        avgMacros: basePlanning.avgMacros ? { ...defaultPlanning.avgMacros, ...basePlanning.avgMacros } : defaultPlanning.avgMacros,
        onBoost: basePlanning.onBoost ? { ...defaultPlanning.onBoost, ...basePlanning.onBoost } : defaultPlanning.onBoost,
        onDaysCount: draft ? basePlanning.onDaysCount : normalizeOnDaysCount(basePlanning.onDaysCount),
        weight: basePlanning.weight ?? latestWeight,
        normocalorica: basePlanning.normocalorica ? { ...defaultPlanning.normocalorica, ...basePlanning.normocalorica } : defaultPlanning.normocalorica,
    };
}

export function normalizeNutritionPlanningDraft(planning: NutritionPlanningDraft, latestWeight: number): NutritionPlanning | null {
    if (!planning.avgMacros || !planning.onBoost) return null;
    const weight = numericInput(planning.weight, latestWeight);
    const onDaysCount = parseOnDaysCount(planning.onDaysCount);
    const avgMacros = {
        carbsPerKg: numericInput(planning.avgMacros.carbsPerKg),
        proPerKg: numericInput(planning.avgMacros.proPerKg),
        fatPerKg: numericInput(planning.avgMacros.fatPerKg),
    };
    const onBoost = {
        carbsPercent: numericInput(planning.onBoost.carbsPercent),
        proPercent: numericInput(planning.onBoost.proPercent),
        fatPercent: numericInput(planning.onBoost.fatPercent),
    };
    const sanitizedNormo = {
        kcal: numericInput(planning.normocalorica?.kcal),
        carbs: numericInput(planning.normocalorica?.carbs),
        pro: numericInput(planning.normocalorica?.pro),
        fat: numericInput(planning.normocalorica?.fat),
    };

    const carbsSplit = deriveMacroSplit(avgMacros.carbsPerKg, onBoost.carbsPercent, planning.onDaysCount);
    const proteinSplit = deriveMacroSplit(avgMacros.proPerKg, onBoost.proPercent, planning.onDaysCount);
    const fatSplit = deriveMacroSplit(avgMacros.fatPerKg, onBoost.fatPercent, planning.onDaysCount);
    const currentOnMacros = { carbsPerKg: carbsSplit.on, proPerKg: proteinSplit.on, fatPerKg: fatSplit.on };
    const currentOffMacros = { carbsPerKg: carbsSplit.off, proPerKg: proteinSplit.off, fatPerKg: fatSplit.off };
    const nonNegativeValues = [
        ...Object.values(avgMacros),
        ...Object.values(sanitizedNormo),
    ];
    const boostValues = Object.values(onBoost);
    const splitValues = [
        ...Object.values(currentOnMacros),
        ...Object.values(currentOffMacros),
    ];
    const invalid = !Number.isFinite(weight)
        || weight <= 0
        || nonNegativeValues.some(value => !Number.isFinite(value) || value < 0)
        || boostValues.some(value => !Number.isFinite(value) || value < -100)
        || !carbsSplit.valid
        || !proteinSplit.valid
        || !fatSplit.valid
        || splitValues.some(value => !Number.isFinite(value) || value < 0);

    if (onDaysCount === null || invalid) {
        return null;
    }

    return {
        ...planning,
        weight,
        onDaysCount,
        normocalorica: sanitizedNormo,
        avgMacros,
        onBoost,
        onMacros: currentOnMacros,
        offMacros: currentOffMacros
    };
}
