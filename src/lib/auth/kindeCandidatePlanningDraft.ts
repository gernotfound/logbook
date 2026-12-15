import equal from 'fast-deep-equal';
import { z } from '../zod';
import { getLatestUserWeight } from '../calc/workoutVolume';
import { normalizeNutritionPlanningDraft, planningEditorValues, type PlanningDraftInput } from '../nutrition/planningDraft';
import type { UserData } from '../../types';
import { openKindeCatalogDraft, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const numberInput = z.union([z.number(), z.string()]);
const ratios = z.object({ carbsPerKg: numberInput, proPerKg: numberInput, fatPerKg: numberInput });
const boost = z.object({ carbsPercent: numberInput, proPercent: numberInput, fatPercent: numberInput });
const storedRatios = z.object({ carbsPerKg: z.number(), proPerKg: z.number(), fatPerKg: z.number() });
const valuesSchema = z.object({
    weight: numberInput, onDaysCount: numberInput, notes: z.string().optional(),
    avgMacros: ratios, onBoost: boost,
    onMacros: storedRatios.optional(), offMacros: storedRatios.optional(),
    normocalorica: z.object({ kcal: numberInput.optional(), carbs: numberInput.optional(),
        pro: numberInput.optional(), fat: numberInput.optional() }),
}).catchall(z.json());
const basisSchema = z.strictObject({
    planning: z.json(), origin: z.enum(['generated-default', 'user-edited']).nullable(),
});
const recordSchema = z.strictObject({
    version: z.literal(1), basis: basisSchema, values: valuesSchema, submitted: z.boolean(), dirty: z.boolean(),
});
type RecordDraft = z.infer<typeof recordSchema>;
type PlanningSource = Pick<UserData, 'nutritionPlanning' | 'nutritionPlanningOrigin'>;
const basisFor = (data: PlanningSource) => basisSchema.parse(JSON.parse(JSON.stringify({
    planning: data.nutritionPlanning ?? null, origin: data.nutritionPlanningOrigin ?? null,
})));

export type KindePlanningDraft = PlanningDraftInput & { discard: () => void; close: () => void };

/** Raw inputs, including incomplete numeric strings, are device evidence.
 * Only the shared form normalizer can turn them into a business intent. */
export async function openKindeCandidatePlanningDraft(scope: KindeDraftScope, data: UserData): Promise<KindeCatalogDraftController<KindePlanningDraft>> {
    if (!scope.resolveAttempt) throw new Error('Pianificazione online non disponibile.');
    const device = await openKindeCatalogDraft<RecordDraft>({
        ...scope, key: 'draft_nutrition_planning',
        parse: value => recordSchema.parse(value),
        initialize: () => ({
            version: 1, basis: basisFor(data), values: valuesSchema.parse(planningEditorValues(
                data.nutritionPlanning, getLatestUserWeight(data.nutrition))),
            submitted: false, dirty: false,
        }),
    });
    try {
        const draft = device.current();
        const matchesBasis = (current: PlanningSource) => equal(draft.basis, basisFor(current));
        return {
            handle: {
                initial: { values: structuredClone(draft.values), submitted: draft.submitted, dirty: draft.dirty },
                write: values => device.persist({ ...device.editable(), values: valuesSchema.parse(values), dirty: true }),
                matchesBasis, discard: device.discard, close: device.close,
            },
            prepare: current => {
                const submitted = device.editable();
                if (!matchesBasis(current)) throw new Error('La pianificazione è cambiata: bozza conservata.');
                const value = normalizeNutritionPlanningDraft(submitted.values, getLatestUserWeight(current.nutrition));
                if (!value) throw new Error('Pianificazione non valida: bozza conservata.');
                return device.prepareCommit(submitted, { type: 'nutrition-planning.replace', value, origin: 'user-edited' },
                    envelope => {
                        if (!matchesBasis(envelope.data)) throw new Error('La pianificazione è cambiata: bozza conservata.');
                    }, { dirty: true });
            },
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
