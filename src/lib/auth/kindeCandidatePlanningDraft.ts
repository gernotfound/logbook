import equal from 'fast-deep-equal';
import { z } from '../zod';
import { getLatestUserWeight } from '../calc/workoutVolume';
import { normalizeNutritionPlanningDraft, planningEditorValues, type PlanningDraftInput } from '../nutrition/planningDraft';
import type { UserData } from '../../types';
import { openKindeCatalogDraft, KindeDraftConflictError, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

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
    retained: z.array(z.strictObject({ basis: basisSchema, values: valuesSchema })).optional(),
});
type RecordDraft = z.infer<typeof recordSchema>;
type PlanningSource = Pick<UserData, 'nutritionPlanning' | 'nutritionPlanningOrigin'>;
const basisFor = (data: PlanningSource) => basisSchema.parse(JSON.parse(JSON.stringify({
    planning: data.nutritionPlanning ?? null, origin: data.nutritionPlanningOrigin ?? null,
})));

export type KindePlanningDraft = PlanningDraftInput & {
    hasRetainedInput: boolean;
    discard: () => void; close: () => void;
};
export type KindePlanningController = KindeCatalogDraftController<KindePlanningDraft>;

/** Raw inputs, including incomplete numeric strings, are device evidence.
 * Only the shared form normalizer can turn them into a business intent. */
export async function openKindeCandidatePlanningDraft(scope: KindeDraftScope, data: UserData): Promise<KindePlanningController> {
    const initialize = (): RecordDraft => ({
        version: 1, basis: basisFor(data), values: valuesSchema.parse(planningEditorValues(
            data.nutritionPlanning, getLatestUserWeight(data.nutrition))),
        submitted: false, dirty: false,
    });
    const device = await openKindeCatalogDraft<RecordDraft>({
        ...scope, key: 'draft_nutrition_planning',
        parse: value => recordSchema.parse(value),
        initialize,
        afterResolution: record => record.retained?.length ? { ...initialize(), retained: record.retained } : null,
    });
    try {
        const original = device.current();
        const observed = initialize();
        if (!original.submitted) {
            const diverged = original.dirty && !equal(original.basis, observed.basis);
            const retained = original.retained?.filter(item => equal(item.basis, observed.basis));
            if (diverged || retained?.length !== original.retained?.length) {
                const next = { ...(diverged ? observed : original), retained };
                await device.discardConflict(next, Boolean(next.dirty || retained?.length));
            }
        }
        const draft = device.current();
        const matchesBasis = (current: PlanningSource) => {
            const active = device.current();
            return equal(active.dirty ? active.basis : observed.basis, basisFor(current));
        };
        const prepare = (current: UserData) => {
            const submitted = device.editable();
            const value = normalizeNutritionPlanningDraft(submitted.values, getLatestUserWeight(current.nutrition));
            const verify = (data: UserData) => {
                if (!matchesBasis(data)) throw new KindeDraftConflictError('La pianificazione è cambiata: bozza conservata.');
            };
            verify(current);
            if (!value) throw new KindeDraftConflictError('Pianificazione non valida: bozza conservata.');
            return device.prepareCommit(submitted, { type: 'nutrition-planning.replace', value, origin: 'user-edited' },
                envelope => verify(envelope.data), { dirty: true });
        };
        return {
            handle: {
                initial: { values: structuredClone(draft.values), submitted: draft.submitted, dirty: draft.dirty },
                hasRetainedInput: Boolean(draft.retained?.length),
                write: values => {
                    const active = device.editable();
                    device.persist({ ...observed, values: valuesSchema.parse(values), dirty: true, retained: active.retained });
                },
                discard: device.discard, close: device.close,
            },
            prepare,
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
