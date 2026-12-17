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

type PlanningBasis = z.infer<typeof basisSchema>;
export type PlanningRecoveryReview = {
    kind: 'planning-recovery';
    original: PlanningBasis;
    proposed: RecordDraft['values'];
    current: PlanningBasis;
    normalized: ReturnType<typeof normalizeNutritionPlanningDraft>;
    result: PlanningBasis | null;
    status: 'available' | 'already-current' | 'conflict' | 'invalid';
};
export type KindePlanningDraft = PlanningDraftInput & {
    hasRetainedInput: boolean;
    reviewRecovery: () => PlanningRecoveryReview;
    discard: () => void; close: () => void;
};
export type KindePlanningController = KindeCatalogDraftController<KindePlanningDraft> & {
    prepareRecovery: (data: UserData, selection: PlanningRecoveryReview) => ReturnType<KindeCatalogDraftController<KindePlanningDraft>['prepare']>;
};

function reviewPlanning(draft: RecordDraft, data: UserData): PlanningRecoveryReview {
    const current = basisFor(data);
    const normalized = normalizeNutritionPlanningDraft(draft.values, getLatestUserWeight(data.nutrition));
    // The existing journal recovery treats the plan and origin as one unit.
    // In particular, derived ON/OFF macros must never be merged fieldwise.
    const result = normalized ? basisFor({ nutritionPlanning: normalized, nutritionPlanningOrigin: 'user-edited' }) : null;
    const status = !draft.dirty || !result ? 'invalid'
        : equal(current, result) ? 'already-current'
            : equal(current, draft.basis) ? 'available' : 'conflict';
    return structuredClone({ kind: 'planning-recovery', original: draft.basis, proposed: draft.values, current, normalized, result, status });
}

/** Raw inputs, including incomplete numeric strings, are device evidence.
 * Only the shared form normalizer can turn them into a business intent. */
export async function openKindeCandidatePlanningDraft(scope: KindeDraftScope, data: UserData): Promise<KindePlanningController> {
    if (!scope.resolveAttempt) throw new Error('Pianificazione online non disponibile.');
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
        const draft = device.current();
        const observed = initialize();
        const diverges = (record: RecordDraft) => record.dirty && !equal(record.basis, observed.basis);
        // A reopened local form carries its original base, not an edit order
        // relative to an unseen server change. Keep the saved view current
        // and preserve the original bytes until an actual new input arrives.
        const showOriginal = draft.submitted || (draft.dirty && !diverges(draft));
        const matchesBasis = (current: PlanningSource) => {
            const active = device.current();
            return equal(active.dirty ? active.basis : observed.basis, basisFor(current));
        };
        const prepare = (current: UserData, selection?: PlanningRecoveryReview) => {
            const submitted = device.editable();
            const observed = reviewPlanning(submitted, current);
            const value = observed.normalized;
            const selected = selection && structuredClone(selection);
            const verify = (data: UserData) => {
                if (selected) {
                    const fresh = reviewPlanning(submitted, data);
                    if ((fresh.status !== 'available' && fresh.status !== 'already-current') || !equal(selected, fresh)) {
                        throw new KindeDraftConflictError('La pianificazione è cambiata: anteprima non più valida, bozza conservata.');
                    }
                } else if (!matchesBasis(data)) throw new KindeDraftConflictError('La pianificazione è cambiata: bozza conservata.');
            };
            verify(current);
            if (!value) throw new KindeDraftConflictError('Pianificazione non valida: bozza conservata.');
            return device.prepareCommit(submitted, { type: 'nutrition-planning.replace', value, origin: 'user-edited' },
                envelope => verify(envelope.data), { dirty: true });
        };
        return {
            handle: {
                initial: { values: structuredClone(showOriginal ? draft.values : observed.values),
                    submitted: draft.submitted, dirty: draft.dirty && showOriginal },
                hasRetainedInput: Boolean(draft.retained?.length || (!draft.submitted && diverges(draft))),
                write: values => {
                    const active = device.editable();
                    const retained = diverges(active)
                        ? [...(active.retained ?? []), { basis: active.basis, values: active.values }]
                        : active.retained;
                    // A fresh user edit is based on the verified view. A
                    // reopen alone never changes or promotes the older input.
                    device.persist({ ...observed, values: valuesSchema.parse(values), dirty: true,
                        ...(retained ? { retained } : {}) });
                },
                matchesBasis, reviewRecovery: () => reviewPlanning(device.editable(), data), discard: device.discard, close: device.close,
            },
            prepare: current => prepare(current),
            prepareRecovery: (current, selection) => prepare(current, selection),
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
