import equal from 'fast-deep-equal';
import { z } from '../zod';
import { normalizeBusinessId } from '../businessIdentity';
import { validateCustomFood } from '../calc/nutrition';
import { customFoodDraftFrom, customFoodValidationInput, emptyCustomFoodDraft, type CustomFoodDraft } from '../nutrition/customFoodDraft';
import { generateId } from '../utils/date';
import { sanitizeDocumentValues } from '../utils/object';
import { reconcileDraftGroups } from './kindeDraftRecovery';
import type { Food, UserData } from '../../types';
import { openKindeCatalogDraft, KindeDraftConflictError, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const idSchema = z.union([z.string(), z.number()]).refine(id => normalizeBusinessId(id) !== null);
const rawNumber = z.union([z.string(), z.number()]);
const valuesSchema = z.strictObject({
    name: z.string(), unit: z.string(), brand: z.string().optional(), pieceWeight: rawNumber.optional(), baseQty: z.number().positive().optional(),
    kcal: rawNumber.optional(), carbs: rawNumber.optional(), pro: rawNumber.optional(), fat: rawNumber.optional(),
});
const activeSchema = z.strictObject({
    id: idSchema, basis: z.union([z.null(), z.record(z.string(), z.json())]), location: z.enum(['meals', 'archive']), values: valuesSchema,
}).refine(record => record.basis === null || normalizeBusinessId(record.basis.id) === normalizeBusinessId(record.id));
const recordSchema = z.strictObject({
    version: z.literal(1), submitted: z.boolean(), active: activeSchema.nullable(), retained: z.array(activeSchema).optional(),
})
    .refine(record => !record.submitted || record.active !== null);
type RecordDraft = z.infer<typeof recordSchema>;
export type ActiveCustomFoodDraft = z.infer<typeof activeSchema>;
export type CustomFoodLocation = ActiveCustomFoodDraft['location'];
export type KindeCustomFoodDraft = {
    initial: RecordDraft;
    start: (location: CustomFoodLocation, editingId?: string | number) => ActiveCustomFoodDraft;
    write: (values: CustomFoodDraft) => ActiveCustomFoodDraft;
    matchesBasis: (foods: Food[] | undefined) => boolean;
    reviewRecovery: () => CustomFoodRecoveryReview;
    close: () => void;
    discard: () => void;
    discardPristine: () => boolean;
};

const findFood = (foods: Food[] | undefined, id: string | number) =>
    foods?.find(food => normalizeBusinessId(food.id) === normalizeBusinessId(id));
const basisFor = (food: Food | undefined) => food ? z.record(z.string(), z.json()).parse(JSON.parse(JSON.stringify(food))) : null;
const matches = (active: ActiveCustomFoodDraft, foods: Food[] | undefined) =>
    equal(active.basis, basisFor(findFood(foods, active.id)));
type IdentifiedFood = Food & { id: string | number };
const foodNutritionKeys = (original: Food, proposed: Food, current: Food) =>
    [...new Set([...Object.keys(original), ...Object.keys(proposed), ...Object.keys(current)])]
        .filter(key => !['id', 'isCustom', 'category', 'name', 'brand'].includes(key)).sort();
const sameFoodKeys = (left: Food, right: Food, keys: readonly string[]) =>
    keys.every(key => Object.hasOwn(left, key) === Object.hasOwn(right, key)
        && equal((left as unknown as Record<string, unknown>)[key], (right as unknown as Record<string, unknown>)[key]));
const foodFormSignature = (values: CustomFoodDraft) => ({
    name: values.name, brand: values.brand ?? '', unit: values.unit, pieceWeight: values.pieceWeight ?? '',
    baseQty: values.baseQty, kcal: String(values.kcal ?? ''), carbs: String(values.carbs ?? ''),
    pro: String(values.pro ?? ''), fat: String(values.fat ?? ''),
});

/** Keep only independently compatible groups. A hidden nutrient change is
 * not a reason to drop a still-compatible name, and the reverse is also true. */
function compatibleCustomFood(active: ActiveCustomFoodDraft, foods: Food[] | undefined): ActiveCustomFoodDraft | null {
    if (matches(active, foods)) return active;
    const currentFood = findFood(foods, active.id);
    if (active.basis === null) return currentFood ? null : active;
    if (!currentFood) return null;
    const original = active.basis as unknown as IdentifiedFood;
    const current = sanitizeDocumentValues(currentFood) as IdentifiedFood;
    if (current.id !== original.id) return null;
    const now = customFoodDraftFrom(current);
    const proposed = proposedFood(active);
    const nutrition = foodNutritionKeys(original, proposed ?? original, current);
    const nameBrandServerSame = (original.name || '') === (current.name || '')
        && (original.brand || '') === (current.brand || '');
    const nutritionServerSame = sameFoodKeys(original, current, nutrition);
    const values: CustomFoodDraft = {
        ...active.values,
        name: nameBrandServerSame ? active.values.name : now.name,
        brand: nameBrandServerSame ? active.values.brand : now.brand,
    };
    if (!nutritionServerSame) {
        values.unit = now.unit;
        values.pieceWeight = now.pieceWeight;
        values.kcal = now.kcal;
        values.carbs = now.carbs;
        values.pro = now.pro;
        values.fat = now.fat;
        if (now.baseQty !== undefined) values.baseQty = now.baseQty;
        else delete values.baseQty;
    }
    if (equal(foodFormSignature(values), foodFormSignature(now))) return null;
    return { ...active, basis: basisFor(current), values };
}
export type CustomFoodRecoveryReview = {
    kind: 'food-recovery';
    original: ActiveCustomFoodDraft['basis'];
    proposed: CustomFoodDraft;
    current: Food | null;
    result: IdentifiedFood | null;
    status: 'available' | 'already-current' | 'conflict' | 'invalid';
};
export type KindeCustomFoodController = KindeCatalogDraftController<KindeCustomFoodDraft> & {
    prepareRecovery: (data: UserData, selection: CustomFoodRecoveryReview) => ReturnType<KindeCatalogDraftController<KindeCustomFoodDraft>['prepare']>;
};

function proposedFood(active: ActiveCustomFoodDraft): IdentifiedFood | null {
    const { isValid, cleanData } = validateCustomFood(customFoodValidationInput(active.values));
    if (!isValid || !cleanData) return null;
    if (active.basis === null) return { ...cleanData, id: active.id, isCustom: true };
    const original = active.basis as unknown as IdentifiedFood;
    const initial = customFoodDraftFrom(original);
    if (initial.baseQty !== active.values.baseQty) return null;
    // The validator supplies creation defaults for invisible fields. On
    // edit those defaults are NOT user changes (including null nutrients).
    const result = { ...original, id: active.id, isCustom: original.isCustom ?? true };
    for (const field of ['name', 'brand', 'kcal', 'carbs', 'pro', 'fat'] as const) {
        if (!equal(initial[field], active.values[field])) Object.assign(result, { [field]: cleanData[field] });
    }
    if (initial.unit !== active.values.unit) {
        result.unit = cleanData.unit;
        result.servingUnit = cleanData.servingUnit;
        result.servingWeight = cleanData.servingWeight;
    } else if (active.values.unit === 'pezzo' && !equal(initial.pieceWeight, active.values.pieceWeight)) {
        result.servingWeight = cleanData.servingWeight;
    }
    return sanitizeDocumentValues(result);
}

function reviewFood(active: ActiveCustomFoodDraft, data: UserData): CustomFoodRecoveryReview {
    const current = sanitizeDocumentValues(findFood(data.customFoods, active.id) ?? null);
    const proposed = proposedFood(active);
    const review: CustomFoodRecoveryReview = {
        kind: 'food-recovery', original: active.basis, proposed: active.values, current, result: null, status: 'conflict',
    };
    if (!proposed) return structuredClone({ ...review, status: 'invalid' });
    let result: IdentifiedFood | null;
    if (active.basis === null) result = current === null || equal(current, proposed) ? proposed : null;
    else {
        const original = active.basis as unknown as IdentifiedFood;
        if (!current || current.id !== original.id) return structuredClone(review);
        // Keep calorie/macronutrient changes, reference unit and any other
        // nutritional metadata together; a new name alone need not reset them.
        const nutrition = foodNutritionKeys(original, proposed, current);
        const merged = reconcileDraftGroups<Food>(original, proposed, current, [['name', 'brand'], nutrition]);
        result = merged ? { ...merged, id: active.id, isCustom: current.isCustom ?? true } : null;
        if (equal(original, proposed)) return structuredClone({ ...review, status: 'invalid' });
    }
    return structuredClone(result ? { ...review, result, status: equal(current, result) ? 'already-current' : 'available' } : review);
}

/** Both food entry points use one slot. New IDs and the original food are
 * captured before any raw input can be displayed or a batch prepared. */
export async function openKindeCandidateCustomFoodDraft(scope: KindeDraftScope, data: UserData): Promise<KindeCustomFoodController> {
    if (!scope.resolveAttempt) throw new Error('Editor alimenti online non disponibile.');
    const device = await openKindeCatalogDraft<RecordDraft>({
        ...scope, key: 'draft_custom_food', parse: value => recordSchema.parse(value),
        initialize: () => ({ version: 1, submitted: false, active: null }),
        afterResolution: record => record.retained?.length ? { ...record, submitted: false, active: null } : null,
    });
    try {
        const original = device.current();
        if (!original.submitted) {
            const active = original.active ? compatibleCustomFood(original.active, data.customFoods) : null;
            const retained = original.retained?.filter(item => matches(item, data.customFoods));
            if (!equal(active, original.active) || retained?.length !== original.retained?.length) {
                await device.discardConflict({ ...original, active, retained }, Boolean(active || retained?.length));
            }
        }
        const prepare = (current: UserData, selection?: CustomFoodRecoveryReview) => {
            const submitted = device.editable();
            const active = submitted.active;
            if (!active) throw new Error('Alimento cambiato: bozza conservata.');
            const selected = selection && structuredClone(selection);
            const verify = (data: UserData) => {
                if (selected) {
                    const fresh = reviewFood(active, data);
                    if ((fresh.status !== 'available' && fresh.status !== 'already-current') || !equal(fresh, selected)) {
                        throw new KindeDraftConflictError('Alimento cambiato: anteprima non più valida, bozza conservata.');
                    }
                } else if (!matches(active, data.customFoods)) throw new KindeDraftConflictError('Alimento cambiato: bozza conservata.');
            };
            verify(current);
            const food = selected ? selected.result : proposedFood(active);
            if (!food) throw new KindeDraftConflictError('Alimento non valido: bozza conservata.');
            return device.prepareCommit(submitted, {
                type: findFood(current.customFoods, active.id) ? 'food.edit' : 'food.upsert', food,
            }, envelope => verify(envelope.data));
        };
        return {
            handle: {
                initial: structuredClone(device.current()),
                start: (location, editingId) => {
                    const current = device.editable();
                    if (current.active && matches(current.active, data.customFoods)) {
                        if (editingId !== undefined && (current.active.basis === null
                            || normalizeBusinessId(current.active.id) !== normalizeBusinessId(editingId))) {
                            throw new Error('Riprendi la bozza in corso prima di aprire un altro alimento.');
                        }
                        return structuredClone(current.active);
                    }
                    const food = editingId === undefined ? undefined : findFood(data.customFoods, editingId);
                    if (editingId !== undefined && !food) throw new Error('Alimento non più presente.');
                    const active = activeSchema.parse({
                        id: editingId ?? generateId('food'), basis: basisFor(food), location,
                        values: food ? customFoodDraftFrom(food) : emptyCustomFoodDraft(),
                    });
                    device.persist({ ...current, active });
                    return structuredClone(active);
                },
                write: values => {
                    const current = device.editable();
                    if (!current.active) throw new Error('Bozza alimento non aperta.');
                    const active = activeSchema.parse({ ...current.active, values });
                    device.persist({ ...current, active });
                    return structuredClone(active);
                },
                matchesBasis: foods => {
                    const active = device.current().active;
                    return !!active && matches(active, foods);
                },
                reviewRecovery: () => {
                    const active = device.editable().active;
                    if (!active) throw new Error('Bozza alimento non aperta.');
                    return reviewFood(active, data);
                },
                discardPristine: () => {
                    const current = device.editable();
                    if (!current.active || !matches(current.active, data.customFoods)) return false;
                    const { basis, values } = current.active;
                    const initial = basis === null ? emptyCustomFoodDraft() : customFoodDraftFrom(basis as unknown as Food);
                    if (!equal(values, initial)) return false;
                    if (current.retained?.length) {
                        device.persist({ ...current, active: null });
                        device.close();
                    } else device.discard();
                    return true;
                },
                close: device.close, discard: device.discard,
            },
            prepare: current => prepare(current),
            prepareRecovery: (current, selection) => prepare(current, selection),
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
