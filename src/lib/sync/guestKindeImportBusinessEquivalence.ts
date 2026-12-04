import equal from 'fast-deep-equal';
import { createDefaultNutritionPlanning } from '../nutritionDefaults';
import { NutritionPlanningSchema } from '../schemas/schema_nutrition';
import type { DocumentData } from './documentProjection';

/**
 * Both partial-prefix and final readbacks use the same narrow exceptions:
 * D1 may omit root legal consent (the trusted Kinde/D1 row stays authoritative)
 * or materialize an untouched default nutrition plan instead of null. An
 * edited plan, a non-root document, or any other difference is never repaired.
 */
export function normalizeGuestImportReadbackBusiness(
    path: string, remote: DocumentData, original: DocumentData,
): DocumentData {
    const root = path === '' && remote.legalConsent === null
        ? { ...remote, legalConsent: original.legalConsent }
        : remote;
    if (path !== ''
        || original.nutritionPlanningOrigin === 'user-edited'
        || root.nutritionPlanningOrigin === 'user-edited') return root;

    const harmlessPlan = (value: unknown) =>
        equal(value, NutritionPlanningSchema.parse({}))
        || equal(value, NutritionPlanningSchema.parse(createDefaultNutritionPlanning()));
    const defaultVsNull =
        (original.nutritionPlanning === null && harmlessPlan(root.nutritionPlanning))
        || (root.nutritionPlanning === null && harmlessPlan(original.nutritionPlanning));
    return defaultVsNull
        ? { ...root, nutritionPlanning: original.nutritionPlanning }
        : root;
}
