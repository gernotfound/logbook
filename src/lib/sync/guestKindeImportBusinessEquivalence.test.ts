import { describe, expect, it } from 'vitest';
import { createDefaultNutritionPlanning } from '../nutritionDefaults';
import { NutritionPlanningSchema } from '../schemas/schema_nutrition';
import { normalizeGuestImportReadbackBusiness } from './guestKindeImportBusinessEquivalence';

const defaultPlan = NutritionPlanningSchema.parse(createDefaultNutritionPlanning());
const emptyPlan = NutritionPlanningSchema.parse({});

describe('guest import readback business equivalence', () => {
    it('uses the account consent only for the root null sentinel', () => {
        const expected = { legalConsent: { acceptedAt: '2026-12-04T00:00:00.000Z' } };
        expect(normalizeGuestImportReadbackBusiness('', { legalConsent: null }, expected))
            .toEqual(expected);
        expect(normalizeGuestImportReadbackBusiness('history_months/2026-12',
            { legalConsent: null }, expected)).toEqual({ legalConsent: null });
        expect(normalizeGuestImportReadbackBusiness('',
            { legalConsent: { invalid: true } }, expected))
            .not.toEqual(expected);
    });

    it.each([emptyPlan, defaultPlan])('permits only an exact factory/empty plan opposite null', plan => {
        const original = { nutritionPlanning: null, nutritionPlanningOrigin: null };
        expect(normalizeGuestImportReadbackBusiness('',
            { nutritionPlanning: plan, nutritionPlanningOrigin: null }, original))
            .toEqual(original);
        const reversed = { nutritionPlanning: plan, nutritionPlanningOrigin: null };
        expect(normalizeGuestImportReadbackBusiness('',
            { nutritionPlanning: null, nutritionPlanningOrigin: null }, reversed))
            .toEqual(reversed);
    });

    it('never normalizes an edited, customized or monthly plan', () => {
        const original = { nutritionPlanning: null, nutritionPlanningOrigin: null };
        const custom = { ...defaultPlan, weight: 99 };
        const remote = { nutritionPlanning: custom, nutritionPlanningOrigin: null };
        expect(normalizeGuestImportReadbackBusiness('', remote, original)).toEqual(remote);
        expect(normalizeGuestImportReadbackBusiness('',
            { nutritionPlanning: defaultPlan, nutritionPlanningOrigin: 'user-edited' },
            { ...original, nutritionPlanningOrigin: 'user-edited' },
        )).not.toEqual({ ...original, nutritionPlanningOrigin: 'user-edited' });
        expect(normalizeGuestImportReadbackBusiness('history_months/2026-12',
            { nutritionPlanning: defaultPlan, nutritionPlanningOrigin: null }, original))
            .not.toEqual(original);
        expect(remote.nutritionPlanning.weight).toBe(99);
    });
});
