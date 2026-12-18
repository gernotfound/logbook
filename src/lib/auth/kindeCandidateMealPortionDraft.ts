import equal from 'fast-deep-equal';
import { z } from '../zod';
import type { LoggedMealItem, UserData } from '../../types';
import { LoggedMealItemSchema } from '../schemas/schema_nutrition';
import { requireDate } from '../sync/domainOperations/validation';
import { sanitizeDocumentValues } from '../utils/object';
import { matchesMealPortionBasis, mealPortionChanges, mealPortionQuantity, mealPortionValues, type MealPortionValues } from '../nutrition/mealPortionDraft';
import type { DomainOperation } from '../sync/domainOperations';
import { openKindeCatalogDraft, KindeDraftConflictError, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const valuesSchema = z.strictObject({ quantity: z.union([z.number(), z.string()]), meal: z.string() });
// The original item is a witness, not a new domain input: do not normalize
// a corrupt record into an apparently valid base for overwrite/deletion.
const basisSchema = z.custom<LoggedMealItem>(value => {
    const parsed = LoggedMealItemSchema.safeParse(value);
    return parsed.success && equal(sanitizeDocumentValues(parsed.data), value);
});
const dateSchema = z.string().refine(value => { try { return requireDate(value) === value; } catch { return false; } });
const activeSchema = z.strictObject({ date: dateSchema, basis: basisSchema, values: valuesSchema });
const recordSchema = z.strictObject({
    version: z.literal(1), submitted: z.boolean(), active: activeSchema.nullable(), retained: z.array(activeSchema).optional(),
})
    .refine(value => !value.submitted || value.active !== null);
type RecordDraft = z.infer<typeof recordSchema>;
export type ActiveMealPortionDraft = z.infer<typeof activeSchema>;
export type KindeMealPortionDraft = {
    initial: RecordDraft;
    start: (date: string, id: string) => ActiveMealPortionDraft;
    write: (values: MealPortionValues) => ActiveMealPortionDraft;
    matchesBasis: (data: UserData) => boolean;
    reviewRecovery: () => MealPortionRecoveryReview;
    close: () => void;
    discard: () => void;
    discardPristine: () => boolean;
};
export type KindeMealPortionController = KindeCatalogDraftController<KindeMealPortionDraft> & {
    prepareRemoval: KindeCatalogDraftController<KindeMealPortionDraft>['prepare'];
    prepareRecovery: (data: UserData, selection: MealPortionRecoveryReview) => ReturnType<KindeCatalogDraftController<KindeMealPortionDraft>['prepare']>;
};
const findMeal = (data: UserData, date: string, id: string) => data.nutrition?.[date]?.meals?.find(item => item.id === id);
const matches = (active: ActiveMealPortionDraft, data: UserData) =>
    matchesMealPortionBasis(data, active.date, active.basis);

function compatiblePortion(active: ActiveMealPortionDraft, data: UserData): ActiveMealPortionDraft | null {
    if (matches(active, data)) return active;
    const current = sanitizeDocumentValues(findMeal(data, active.date, active.basis.id) ?? null);
    if (!current) return null;
    const { quantity: _oldQuantity, meal: _oldMeal, ...oldContext } = active.basis;
    const { quantity: _newQuantity, meal: _newMeal, ...newContext } = current;
    const before = mealPortionValues(active.basis);
    const now = mealPortionValues(current);
    if (!equal(oldContext, newContext) || (before.meal === 'quick') !== (now.meal === 'quick')
        || (before.meal === 'quick') !== (active.values.meal === 'quick')) return null;
    const quantity = before.quantity === now.quantity && mealPortionQuantity(active.values.quantity) !== now.quantity
        ? active.values.quantity : now.quantity;
    const meal = before.meal === now.meal ? active.values.meal : now.meal;
    if (quantity === now.quantity && meal === now.meal) return null;
    return { ...active, basis: current, values: { quantity, meal } };
}

export type MealPortionRecoveryReview = {
    kind: 'meal-portion-recovery';
    date: string;
    original: LoggedMealItem;
    proposed: MealPortionValues;
    current: LoggedMealItem | null;
    changes: { quantity?: number; meal?: string } | null;
    result: LoggedMealItem | null;
    status: 'available' | 'already-current' | 'conflict' | 'invalid';
};
function reviewPortion(active: ActiveMealPortionDraft, data: UserData): MealPortionRecoveryReview {
    const current = sanitizeDocumentValues(findMeal(data, active.date, active.basis.id) ?? null);
    const changes = mealPortionChanges(active.basis, active.values);
    const review: MealPortionRecoveryReview = {
        kind: 'meal-portion-recovery', date: active.date, original: active.basis, proposed: active.values,
        current, changes: null, result: null, status: 'conflict',
    };
    if (!changes || (changes.quantity === undefined && changes.meal === undefined)) {
        return structuredClone({ ...review, status: 'invalid' });
    }
    if (!current) return structuredClone(review);
    const { quantity: _oldQuantity, meal: _oldMeal, ...oldContext } = active.basis;
    const { quantity: _newQuantity, meal: _newMeal, ...newContext } = current;
    // Quantity and meal label are independently editable only with the
    // same food/serving context. A quick-entry transition can change the
    // implicit serving base, so never merge across that boundary.
    const before = mealPortionValues(active.basis);
    const now = mealPortionValues(current);
    if (!equal(oldContext, newContext)
        || (before.meal === 'quick') !== (now.meal === 'quick')
        || (before.meal === 'quick') !== ((changes.meal ?? before.meal) === 'quick')
        || (changes.quantity !== undefined && now.quantity !== before.quantity && now.quantity !== changes.quantity)
        || (changes.meal !== undefined && now.meal !== before.meal && now.meal !== changes.meal)) {
        return structuredClone(review);
    }
    const patch = {
        ...(changes.quantity !== undefined && now.quantity !== changes.quantity ? { quantity: changes.quantity } : {}),
        ...(changes.meal !== undefined && now.meal !== changes.meal ? { meal: changes.meal } : {}),
    };
    return structuredClone({ ...review, changes: patch, result: { ...current, ...patch },
        status: Object.keys(patch).length ? 'available' : 'already-current' });
}

export async function openKindeCandidateMealPortionDraft(scope: KindeDraftScope, data: UserData): Promise<KindeMealPortionController> {
    if (!scope.resolveAttempt) throw new Error('Editor porzione online non disponibile.');
    const device = await openKindeCatalogDraft<RecordDraft>({
        ...scope, key: 'draft_meal_portion', parse: value => recordSchema.parse(value),
        initialize: () => ({ version: 1, submitted: false, active: null }),
        afterResolution: record => record.retained?.length ? { ...record, submitted: false, active: null } : null,
    });
    try {
        const original = device.current();
        if (!original.submitted) {
            const active = original.active ? compatiblePortion(original.active, data) : null;
            const retained = original.retained?.filter(item => matches(item, data));
            if (active !== original.active || retained?.length !== original.retained?.length) {
                await device.discardConflict({ ...original, active, retained }, Boolean(active || retained?.length));
            }
        }
        const prepare = (current: UserData, removing: boolean, selection?: MealPortionRecoveryReview) => {
            const submitted = device.editable();
            const active = submitted.active;
            if (!active) throw new Error('Pasto cambiato: bozza conservata.');
            const selected = selection && structuredClone(selection);
            const verify = (data: UserData) => {
                if (selected) {
                    const fresh = reviewPortion(active, data);
                    if (removing || (fresh.status !== 'available' && fresh.status !== 'already-current')
                        || !equal(fresh, selected)) throw new KindeDraftConflictError('Pasto cambiato: anteprima non più valida, bozza conservata.');
                } else if (!matches(active, data)) throw new KindeDraftConflictError('Pasto cambiato: bozza conservata.');
            };
            verify(current);
            const changes = selected ? selected.changes : mealPortionChanges(active.basis, active.values);
            if (!removing && !changes) throw new KindeDraftConflictError('Porzione non valida: bozza conservata.');
            const operation: DomainOperation = removing
                ? { type: 'nutrition-meal.delete', date: active.date, mealId: active.basis.id }
                : { type: 'nutrition-meal.edit', date: active.date, mealId: active.basis.id,
                    quantity: changes?.quantity, meal: changes?.meal };
            return device.prepareCommit(submitted, operation, envelope => {
                verify(envelope.data);
            });
        };
        return {
            handle: {
                initial: structuredClone(device.current()),
                start: (date, id) => {
                    const current = device.editable();
                    if (current.active && matches(current.active, data)) {
                        if (current.active.date !== date || current.active.basis.id !== id) {
                            throw new Error('Riprendi la bozza in corso prima di modificare un altro pasto.');
                        }
                        return structuredClone(current.active);
                    }
                    const original = findMeal(data, date, id);
                    if (!original) throw new Error('Alimento non più presente nella giornata.');
                    const active = activeSchema.parse({ date, basis: sanitizeDocumentValues(original), values: mealPortionValues(original) });
                    device.persist({ ...current, active });
                    return structuredClone(active);
                },
                write: values => {
                    const current = device.editable();
                    if (!current.active) throw new Error('Bozza porzione non aperta.');
                    const active = activeSchema.parse({ ...current.active, values });
                    device.persist({ ...current, active });
                    return structuredClone(active);
                },
                matchesBasis: current => {
                    const active = device.current().active;
                    return !!active && matches(active, current);
                },
                reviewRecovery: () => {
                    const active = device.editable().active;
                    if (!active) throw new Error('Bozza porzione non aperta.');
                    return reviewPortion(active, data);
                },
                discardPristine: () => {
                    const current = device.editable();
                    if (!current.active || !matches(current.active, data) || !equal(current.active.values, mealPortionValues(current.active.basis))) return false;
                    // Closing a never-modified editor is not a recovery action.
                    if (current.retained?.length) {
                        device.persist({ ...current, active: null });
                        device.close();
                    } else device.discard();
                    return true;
                },
                close: device.close, discard: device.discard,
            },
            prepare: current => prepare(current, false),
            prepareRemoval: current => prepare(current, true),
            prepareRecovery: (current, selection) => prepare(current, false, selection),
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
