import equal from 'fast-deep-equal';
import { z } from '../zod';
import { normalizeBusinessId } from '../businessIdentity';
import { validateCustomFood } from '../calc/nutrition';
import { customFoodDraftFrom, customFoodValidationInput, emptyCustomFoodDraft, type CustomFoodDraft } from '../nutrition/customFoodDraft';
import { generateId } from '../utils/date';
import type { Food, UserData } from '../../types';
import { openKindeCatalogDraft, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const idSchema = z.union([z.string(), z.number()]).refine(id => normalizeBusinessId(id) !== null);
const rawNumber = z.union([z.string(), z.number()]);
const valuesSchema = z.strictObject({
    name: z.string(), unit: z.string(), brand: z.string().optional(), pieceWeight: rawNumber.optional(),
    kcal: rawNumber.optional(), carbs: rawNumber.optional(), pro: rawNumber.optional(), fat: rawNumber.optional(),
});
const activeSchema = z.strictObject({
    id: idSchema, basis: z.union([z.null(), z.record(z.string(), z.json())]), location: z.enum(['meals', 'archive']), values: valuesSchema,
}).refine(record => record.basis === null || normalizeBusinessId(record.basis.id) === normalizeBusinessId(record.id));
const recordSchema = z.strictObject({ version: z.literal(1), submitted: z.boolean(), active: activeSchema.nullable() })
    .refine(record => !record.submitted || record.active !== null);
type RecordDraft = z.infer<typeof recordSchema>;
export type ActiveCustomFoodDraft = z.infer<typeof activeSchema>;
export type CustomFoodLocation = ActiveCustomFoodDraft['location'];
export type KindeCustomFoodDraft = {
    initial: RecordDraft;
    start: (location: CustomFoodLocation, editingId?: string | number) => ActiveCustomFoodDraft;
    write: (values: CustomFoodDraft) => ActiveCustomFoodDraft;
    matchesBasis: (foods: Food[] | undefined) => boolean;
    close: () => void;
    discard: () => void;
    discardPristine: () => boolean;
};

const findFood = (foods: Food[] | undefined, id: string | number) =>
    foods?.find(food => normalizeBusinessId(food.id) === normalizeBusinessId(id));
const basisFor = (food: Food | undefined) => food ? z.record(z.string(), z.json()).parse(JSON.parse(JSON.stringify(food))) : null;
const matches = (active: ActiveCustomFoodDraft, foods: Food[] | undefined) =>
    equal(active.basis, basisFor(findFood(foods, active.id)));

/** Both food entry points use one slot. New IDs and the original food are
 * captured before any raw input can be displayed or a batch prepared. */
export async function openKindeCandidateCustomFoodDraft(scope: KindeDraftScope, data: UserData): Promise<KindeCatalogDraftController<KindeCustomFoodDraft>> {
    if (!scope.resolveAttempt) throw new Error('Editor alimenti online non disponibile.');
    const device = await openKindeCatalogDraft<RecordDraft>({
        ...scope, key: 'draft_custom_food', parse: value => recordSchema.parse(value),
        initialize: () => ({ version: 1, submitted: false, active: null }),
    });
    try {
        return {
            handle: {
                initial: structuredClone(device.current()),
                start: (location, editingId) => {
                    const current = device.editable();
                    if (current.active) {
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
                discardPristine: () => {
                    const current = device.editable();
                    if (!current.active) return false;
                    const { basis, values } = current.active;
                    const initial = basis === null ? emptyCustomFoodDraft() : customFoodDraftFrom(basis as unknown as Food);
                    if (!equal(values, initial)) return false;
                    device.discard();
                    return true;
                },
                close: device.close, discard: device.discard,
            },
            prepare: current => {
                const submitted = device.editable();
                const active = submitted.active;
                if (!active || !matches(active, current.customFoods)) throw new Error('Alimento cambiato: bozza conservata.');
                const validation = validateCustomFood(customFoodValidationInput(active.values));
                if (!validation.isValid || !validation.cleanData) throw new Error('Alimento non valido: bozza conservata.');
                return device.prepareCommit(submitted, {
                    type: active.basis === null ? 'food.upsert' : 'food.edit',
                    food: { ...validation.cleanData, id: active.id },
                }, envelope => {
                    if (!matches(active, envelope.data.customFoods)) throw new Error('Alimento cambiato: bozza conservata.');
                });
            },
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
