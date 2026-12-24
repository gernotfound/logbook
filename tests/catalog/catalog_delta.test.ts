import { describe, expect, it } from 'vitest';
import {
    createExerciseOverride, createFoodOverride, extractCustomExercisesAndOverrides, extractCustomFoodsAndOverrides,
    resolveEffectiveExercises, resolveEffectiveFoods,
} from '../../src/lib/catalog/deltaResolver';
import { CatalogOverridesSchema } from '../../src/lib/schema';
import type { CatalogExercise, CatalogFood, CatalogOverrides, Exercise, Food } from '../../src/types';

const exercises: CatalogExercise[] = [
    { id: 'bench', name: 'Panca piana', muscles: ['chest'], secondaryMuscles: ['triceps'], trackingType: 'weight_reps', setsCount: 4, equipmentWeight: 20 },
    { id: 'plank', name: 'Plank', trackingType: 'time', isBodyweight: true },
    { id: 'squat', name: 'Squat', muscles: ['quads'], trackingType: 'weight_reps' },
];
const foods: CatalogFood[] = [
    { id: 'rice', name: 'Riso', brand: 'Generico', category: 'Cereali', kcal: 350, pro: 7, carbs: 78, fat: 0.5, baseQty: 100, unit: 'g', servingUnit: 'porzione', servingWeight: 80 },
    { id: 7, name: 'Uova', kcal: 143, pro: 12.6, carbs: 0.7, fat: 9.5 },
];
const custom: Exercise = { id: 'mine', name: 'Curl', setsCount: 5, sets: [], isDefault: false };
const customFood: Food = { id: 'shake', name: 'Frullato', kcal: 250, pro: 30, carbs: 10, fat: 2, isCustom: true };
const ids = (items: { id?: unknown }[]) => items.map(item => item.id);

// One change for each field a person can edit, always different from the catalog.
const exerciseChange: Partial<Exercise> = {
    name: 'Panca larga', notes: 'Fermo al petto', trackingType: 'time', isBodyweight: true, equipmentWeight: 25,
    muscles: ['chest', 'shoulders'], secondaryMuscles: [],
};
const foodChange: Partial<Food> = {
    name: 'Riso integrale', brand: 'Mio', category: 'Altro', kcal: 360, pro: 8, carbs: 76, fat: 0,
    baseQty: 50, unit: 'ml', servingUnit: 'tazza', servingWeight: 90,
};

describe('catalog shown to the person', () => {
    it('puts custom items first and completes the catalog exercises', () => {
        const before = structuredClone(exercises);
        const result = resolveEffectiveExercises(exercises, [{ id: 'new', name: 'Nuovo' } as Exercise]);
        expect(result.slice(0, 3)).toEqual([
            { id: 'new', name: 'Nuovo', isDefault: false, setsCount: 3, sets: [] },
            { ...exercises[0], notes: undefined, isDefault: true, isBodyweight: false, sets: [] },
            { ...exercises[1], notes: undefined, setsCount: 3, muscles: [], secondaryMuscles: [], isDefault: true, equipmentWeight: undefined, sets: [] },
        ]);
        result[1].muscles?.push('quads');
        result[1].secondaryMuscles?.push('quads');
        expect(exercises).toEqual(before);
        expect(resolveEffectiveFoods(foods, [customFood])).toEqual([customFood, ...foods.map(food => ({ ...food, isCustom: false }))]);
    });

    it.each(Object.entries(exerciseChange))('applies the personal %s to a catalog exercise', (field, value) => {
        const [plain] = resolveEffectiveExercises(exercises);
        const [changed] = resolveEffectiveExercises(exercises, [], { exercises: { bench: { [field]: value } } });
        expect(changed).toEqual({ ...plain, [field]: value });
    });

    it.each(Object.entries(foodChange))('applies the personal %s to a catalog food', (field, value) => {
        const [changed, other] = resolveEffectiveFoods(foods, [], { foods: { rice: { [field]: value } } });
        expect(changed).toEqual({ ...foods[0], [field]: value, isCustom: false });
        expect(other).toEqual({ ...foods[1], isCustom: false });
    });

    it('hides only the chosen items, also when the ID is a number', () => {
        const hidden = { hiddenExerciseIds: ['squat', 'unknown'], hiddenFoodIds: [7] } as unknown as CatalogOverrides;
        expect(ids(resolveEffectiveExercises(exercises, [], hidden))).toEqual(['bench', 'plank']);
        expect(ids(resolveEffectiveFoods(foods, [], hidden))).toEqual(['rice']);
    });

    it('lets a custom item win over a catalog item with the same ID', () => {
        const mine = { ...custom, id: 'bench' };
        expect(resolveEffectiveExercises(exercises, [mine, { ...mine, name: 'Copia' }])).toHaveLength(3);
        expect(resolveEffectiveExercises(exercises, [mine])[0]).toMatchObject({ name: 'Curl', isDefault: false });
        const egg = { ...customFood, id: '7' };
        expect(resolveEffectiveFoods(foods, [egg]).map(food => food.name)).toEqual(['Frullato', 'Riso']);
    });

    it('ignores catalog copies saved among the custom items', () => {
        expect(ids(resolveEffectiveExercises([], [{ ...custom, isDefault: true }, custom]))).toEqual(['mine']);
        expect(ids(resolveEffectiveFoods([], [{ ...customFood, id: 'copy', isCustom: false }, customFood, { ...customFood, id: 0 }]))).toEqual(['shake', 0]);
    });

    it('does not confuse IDs with names built into JavaScript', () => {
        const named = ['toString', 'constructor', '__proto__'];
        expect(resolveEffectiveExercises(named.map(id => ({ ...exercises[0], id })), [], { exercises: {} }).map(item => item.name))
            .toEqual(['Panca piana', 'Panca piana', 'Panca piana']);
        expect(resolveEffectiveFoods(named.map(id => ({ ...foods[0], id })), [], { foods: {} }).map(item => item.name)).toEqual(['Riso', 'Riso', 'Riso']);
    });

    it.each([null, undefined, 'text', 5, true, {}, [null, undefined, {}, { id: '' }, { id: null }]])('survives %j in place of the lists', wrong => {
        const value = wrong as never;
        expect(resolveEffectiveExercises(value, value, value)).toEqual([]);
        expect(resolveEffectiveFoods(value, value, value).filter(food => food.id)).toEqual([]);
        expect(ids(resolveEffectiveExercises(exercises, value, { exercises: value, hiddenExerciseIds: value }))).toEqual(['bench', 'plank', 'squat']);
        expect(ids(resolveEffectiveFoods(foods, value, { foods: value, hiddenFoodIds: value }))).toEqual(['rice', 7]);
        expect(extractCustomExercisesAndOverrides(value, value)).toEqual({ customExercises: [], overrides: { exercises: {}, hiddenExerciseIds: [] } });
        expect(extractCustomFoodsAndOverrides(value, value).overrides.foods).toEqual({});
    });

    it('falls back to the catalog when a stored change is unreadable', () => {
        const overrides = CatalogOverridesSchema.parse({
            exercises: { bench: { notes: 'Mia nota', equipmentWeight: NaN } },
            foods: { rice: { kcal: 360, pro: Infinity, carbs: 'x', fat: null } },
        });
        expect(resolveEffectiveExercises(exercises, [], overrides)[0]).toMatchObject({ notes: 'Mia nota', equipmentWeight: 20 });
        expect(resolveEffectiveFoods(foods, [], overrides)[0]).toMatchObject({ kcal: 360, pro: 7, carbs: 78, fat: 0.5 });
    });
});

describe('personal part of the catalog', () => {
    it('keeps only the fields that differ', () => {
        expect(createExerciseOverride(exercises[0], { ...exercises[0], ...exerciseChange })).toEqual(exerciseChange);
        expect(createFoodOverride(foods[0], { ...foods[0], ...foodChange })).toEqual(foodChange);
        for (const same of [{}, exercises[0], { muscles: undefined, name: undefined }]) expect(createExerciseOverride(exercises[0], same)).toEqual({});
        for (const same of [{}, foods[0], { name: undefined }]) expect(createFoodOverride(foods[0], same)).toEqual({});
        expect(createExerciseOverride(exercises[1], { muscles: [], secondaryMuscles: [] })).toEqual({});
    });

    it('separates custom items, changes and hidden items, and puts them back together', () => {
        const overrides = { exercises: { bench: exerciseChange }, hiddenExerciseIds: ['squat'] };
        const shown = resolveEffectiveExercises(exercises, [custom], overrides);
        const split = extractCustomExercisesAndOverrides(shown, exercises);
        expect(split).toEqual({ customExercises: [custom], overrides });
        expect(resolveEffectiveExercises(exercises, split.customExercises, split.overrides)).toEqual(shown);

        const foodOverrides = { foods: { rice: foodChange }, hiddenFoodIds: ['7'] };
        const shownFoods = resolveEffectiveFoods(foods, [customFood], foodOverrides);
        const splitFoods = extractCustomFoodsAndOverrides(shownFoods, foods);
        expect(splitFoods).toEqual({ customFoods: [customFood], overrides: foodOverrides });
        expect(resolveEffectiveFoods(foods, splitFoods.customFoods, splitFoods.overrides)).toEqual(shownFoods);
    });

    it('does not hide the whole catalog when only custom items are present', () => {
        expect(extractCustomExercisesAndOverrides([custom], exercises).overrides.hiddenExerciseIds).toEqual([]);
        expect(extractCustomFoodsAndOverrides([customFood], foods).overrides.hiddenFoodIds).toEqual([]);
    });

    it('treats unknown items as custom and skips those without an ID', () => {
        const wrong = [null, undefined, {}, { id: null }];
        const { customExercises } = extractCustomExercisesAndOverrides([...wrong, { id: 'x' }, { id: 'bench', isDefault: false }] as Exercise[], exercises);
        expect(customExercises).toEqual([{ id: 'x', isDefault: false }, { id: 'bench', isDefault: false }]);
        const { customFoods } = extractCustomFoodsAndOverrides([...wrong, { id: 99 }, { id: 7, isCustom: true }] as Food[], foods);
        expect(customFoods).toEqual([{ id: 99, isCustom: true }, { id: 7, isCustom: true }]);
    });
});
