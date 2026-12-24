import { describe, expect, it } from 'vitest';
import { resolveEffectiveExercises, resolveEffectiveFoods } from '../../src/lib/catalog/deltaResolver';
import { calculateDocSizeBytes, checkDocSize, DOC_SIZE_LIMIT_BYTES } from '../../src/lib/checkDocSize';
import { projectDocuments } from '../../src/lib/sync/documentProjection';
import type { CachedGlobalCatalog, CatalogExercise, CatalogFood, NutritionDay, UserData, WorkoutSession } from '../../src/types';

describe('size of the saved documents', () => {
    it('counts bytes, not characters', () => {
        expect(calculateDocSizeBytes('Aé€😀')).toBe(10);
        expect(calculateDocSizeBytes({ note: 'é' })).toBe(13);
        expect(calculateDocSizeBytes(null)).toBe(0);
        expect(calculateDocSizeBytes(undefined)).toBe(0);
        expect(() => calculateDocSizeBytes(() => 1)).toThrow('non è serializzabile');
    });

    it('accepts a document up to the limit and explains a larger one', () => {
        const text = 'a'.repeat(DOC_SIZE_LIMIT_BYTES);
        expect(() => checkDocSize(text)).not.toThrow();
        expect(() => checkDocSize(text + 'a', 'principale')).toThrow('Il documento principale supera il limite di dimensione di sicurezza del documento (927.7 KB / limite 927.7 KB)');
        expect(() => checkDocSize('Aé€😀', 'breve', 9)).toThrow('(10 B / limite 9 B)');
        expect(() => checkDocSize('a'.repeat(1.5 * 1024 * 1024))).toThrow('(1.50 MB');
    });

    it('splits a large account by month without losing anything or copying the catalog', () => {
        const many = <T>(count: number, make: (index: number) => T) => Array.from({ length: count }, (_, index) => make(index));
        const exercises = many(170, (i): CatalogExercise => ({ id: `ex${i}`, name: `Esercizio ${i}`, trackingType: 'weight_reps' }));
        const foods = many(130, (i): CatalogFood => ({ id: `food${i}`, name: `Alimento ${i}`, kcal: i, pro: 1, carbs: 1, fat: 1 }));
        const catalog = { exercises, foods } as CachedGlobalCatalog;
        const customExercises = many(100, i => ({ id: `mine${i}`, name: `Mio ${i}`, setsCount: 3, sets: [] }));
        const customFoods = many(100, i => ({ id: `own${i}`, name: `Mio ${i}`, kcal: i, pro: 1, carbs: 1, fat: 1 }));
        const day = (index: number) => new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10);
        const history = many(300, (i): WorkoutSession => ({
            id: `workout${i}`, date: day(i), exercises: [{ id: `se${i}`, exId: 'ex1', sessionNote: '', sets: [{ id: `set${i}`, kg: '80', reps: String(i), done: true }] }],
        }));
        const nutrition = Object.fromEntries(many(181, (i): [string, NutritionDay] => [day(i), {
            date: day(i), kcal: 500, pro: 40, carbs: 50, fat: 15,
            meals: [{ id: `meal${i}`, name: 'Pasto', meal: 'pranzo', quantity: i, kcal: 500, pro: 40, carbs: 50, fat: 15 }],
        }]));
        const documents = projectDocuments({
            library: resolveEffectiveExercises(exercises, customExercises), customFoods: resolveEffectiveFoods(foods, customFoods), history, nutrition,
        } as UserData, catalog);

        const root = documents.get('') as UserData;
        expect(root.library?.map(item => item.id)).toEqual(customExercises.map(item => item.id));
        expect(root.customFoods?.map(item => item.id)).toEqual(customFoods.map(item => item.id));
        const months = (name: string) => [...documents].filter(([path]) => path.startsWith(name));
        expect(months('history_months/')).toHaveLength(10);
        expect(months('nutrition_months/')).toHaveLength(6);
        const savedHistory: Record<string, WorkoutSession> = Object.assign({}, ...months('history_months/').map(([, month]) => month));
        expect(Object.keys(savedHistory)).toHaveLength(300);
        for (const workout of history) expect(savedHistory[String(workout.id)]).toMatchObject(workout);
        const savedDays: Record<string, NutritionDay> = Object.assign({}, ...months('nutrition_months/').map(([, month]) => month));
        expect(Object.keys(savedDays)).toHaveLength(181);
        for (const [date, value] of Object.entries(nutrition)) expect(savedDays[date]).toMatchObject(value);
        for (const [path, document] of documents) expect(() => checkDocSize(document, path)).not.toThrow();
    });
});
