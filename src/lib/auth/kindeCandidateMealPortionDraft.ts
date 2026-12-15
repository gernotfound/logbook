import equal from 'fast-deep-equal';
import { z } from '../zod';
import type { LoggedMealItem, UserData } from '../../types';
import { LoggedMealItemSchema } from '../schemas/schema_nutrition';
import { requireDate } from '../sync/domainOperations/validation';
import { sanitizeDocumentValues } from '../utils/object';
import { matchesMealPortionBasis, mealPortionChanges, mealPortionValues, type MealPortionValues } from '../nutrition/mealPortionDraft';
import type { DomainOperation } from '../sync/domainOperations';
import { openKindeCatalogDraft, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const valuesSchema = z.strictObject({ quantity: z.union([z.number(), z.string()]), meal: z.string() });
// The original item is a witness, not a new domain input: do not normalize
// a corrupt record into an apparently valid base for overwrite/deletion.
const basisSchema = z.custom<LoggedMealItem>(value => {
    const parsed = LoggedMealItemSchema.safeParse(value);
    return parsed.success && equal(sanitizeDocumentValues(parsed.data), value);
});
const dateSchema = z.string().refine(value => { try { return requireDate(value) === value; } catch { return false; } });
const activeSchema = z.strictObject({ date: dateSchema, basis: basisSchema, values: valuesSchema });
const recordSchema = z.strictObject({ version: z.literal(1), submitted: z.boolean(), active: activeSchema.nullable() })
    .refine(value => !value.submitted || value.active !== null);
type RecordDraft = z.infer<typeof recordSchema>;
export type ActiveMealPortionDraft = z.infer<typeof activeSchema>;
export type KindeMealPortionDraft = {
    initial: RecordDraft;
    start: (date: string, id: string) => ActiveMealPortionDraft;
    write: (values: MealPortionValues) => ActiveMealPortionDraft;
    matchesBasis: (data: UserData) => boolean;
    close: () => void;
    discard: () => void;
    discardPristine: () => boolean;
};
export type KindeMealPortionController = KindeCatalogDraftController<KindeMealPortionDraft> & {
    prepareRemoval: KindeCatalogDraftController<KindeMealPortionDraft>['prepare'];
};
const findMeal = (data: UserData, date: string, id: string) => data.nutrition?.[date]?.meals?.find(item => item.id === id);
const matches = (active: ActiveMealPortionDraft, data: UserData) =>
    matchesMealPortionBasis(data, active.date, active.basis);

export async function openKindeCandidateMealPortionDraft(scope: KindeDraftScope, data: UserData): Promise<KindeMealPortionController> {
    if (!scope.resolveAttempt) throw new Error('Editor porzione online non disponibile.');
    const device = await openKindeCatalogDraft<RecordDraft>({
        ...scope, key: 'draft_meal_portion', parse: value => recordSchema.parse(value),
        initialize: () => ({ version: 1, submitted: false, active: null }),
    });
    try {
        const prepare = (current: UserData, removing: boolean) => {
            const submitted = device.editable();
            const active = submitted.active;
            if (!active || !matches(active, current)) throw new Error('Pasto cambiato: bozza conservata.');
            const changes = mealPortionChanges(active.basis, active.values);
            if (!removing && !changes) throw new Error('Porzione non valida: bozza conservata.');
            const operation: DomainOperation = removing
                ? { type: 'nutrition-meal.delete', date: active.date, mealId: active.basis.id }
                : { type: 'nutrition-meal.edit', date: active.date, mealId: active.basis.id,
                    quantity: changes?.quantity, meal: changes?.meal };
            return device.prepareCommit(submitted, operation, envelope => {
                if (!matches(active, envelope.data)) throw new Error('Pasto cambiato: bozza conservata.');
            });
        };
        return {
            handle: {
                initial: structuredClone(device.current()),
                start: (date, id) => {
                    const current = device.editable();
                    if (current.active) {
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
                discardPristine: () => {
                    const current = device.editable();
                    if (!current.active || !equal(current.active.values, mealPortionValues(current.active.basis))) return false;
                    // Closing a never-modified editor is not a recovery action.
                    device.discard();
                    return true;
                },
                close: device.close, discard: device.discard,
            },
            prepare: current => prepare(current, false),
            prepareRemoval: current => prepare(current, true),
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
