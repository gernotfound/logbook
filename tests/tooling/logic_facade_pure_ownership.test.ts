import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Logic } from '../../src/lib/logic';
import { calculateBodyFatByMethod } from '../../src/lib/calc/bodyFat';
import { calculateMacrosFromKg, calculateTDEEAndMacros, validateCustomFood } from '../../src/lib/calc/nutrition';
import { getDetailedMuscleCategory as fromPlanning } from '../../src/lib/calc/planning';
import { getDetailedMuscleCategory as fromPlanningVolume } from '../../src/lib/calc/planningVolume';
import { parsePositiveWeight as fromWorkout } from '../../src/lib/calc/workout';
import { getLatestUserWeight, parsePositiveWeight as fromWorkoutVolume } from '../../src/lib/calc/workoutVolume';
import { formatItalianDate, formatSleepTime, generateId, getLocalDateString } from '../../src/lib/utils/date';

const decoupledConsumers = [
    'src/hooks/useNutritionMeals.ts',
    'src/hooks/useActivityTracking.ts',
    'src/hooks/useNutritionMealEditor.ts',
    'src/hooks/useNutritionMeasurements.ts',
    'src/hooks/useNutritionPlanningEditor.ts',
    'src/components/Data/DataSleep.tsx',
    'src/components/Data/DataMeasurements.tsx',
    'src/components/Data/DataMeasurementFields.tsx',
    'src/components/Data/KindeCandidateActivity.tsx',
    'src/store/slices/createWorkoutSlice.ts',
    'src/lib/export.ts',
    'src/lib/csvExport.ts',
] as const;

const facadeImport = /\b(?:from\s*|import\s*\(\s*)['"][^'"]*\/(?:lib\/)?logic(?:\.[jt]s)?['"]/;

describe('cross-domain helper ownership', () => {
    it('recognizes actual facade imports without rejecting direct helper imports', () => {
        expect("import { Logic } from '../../lib/logic';").toMatch(facadeImport);
        expect("import { Logic } from './logic';").toMatch(facadeImport);
        expect("const logic = await import('../lib/logic.ts')").toMatch(facadeImport);
        expect("import { generateId } from '../../lib/utils/date';").not.toMatch(facadeImport);
    });

    it('keeps the identified consumers independent of the cross-domain facade', () => {
        expect(decoupledConsumers.length).toBe(12);
        for (const file of decoupledConsumers) {
            const source = readFileSync(join(process.cwd(), file), 'utf8');
            expect(source, file).not.toMatch(facadeImport);
        }
    });

    it('uses the same production functions, validation and fallback behavior', () => {
        expect(Logic.getLocalDateString).toBe(getLocalDateString);
        expect(Logic.generateId).toBe(generateId);
        expect(Logic.formatItalianDate).toBe(formatItalianDate);
        expect(Logic.formatSleepTime).toBe(formatSleepTime);
        expect(Logic.getLatestUserWeight).toBe(getLatestUserWeight);
        expect(Logic.calculateBodyFatByMethod).toBe(calculateBodyFatByMethod);
        expect(Logic.calculateTDEEAndMacros).toBe(calculateTDEEAndMacros);
        expect(Logic.calculateMacrosFromKg).toBe(calculateMacrosFromKg);
        expect(Logic.validateCustomFood).toBe(validateCustomFood);
        expect(fromWorkout).toBe(fromWorkoutVolume);
        expect(fromPlanning).toBe(fromPlanningVolume);
        expect(getLatestUserWeight({ '2026-02-31': { weight: '99' } })).toBe(80);
        expect(formatSleepTime('25:01')).toBe('');
    });
});
