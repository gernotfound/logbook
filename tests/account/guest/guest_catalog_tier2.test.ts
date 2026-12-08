import { describe, it, expect, beforeEach, vi } from 'vitest';
import { set as idbSet } from 'idb-keyval';

vi.unmock('../../fixtures/firebaseReplica/db');
import { TestDB as DB } from '../../testUtils';
import {
    getCachedCatalog,
    getSeedCatalog,
    clearCatalogCache,
    CATALOG_CACHE_KEY
} from '../../../src/lib/catalog/catalogService';
import {
    resolveEffectiveExercises,
    resolveEffectiveFoods
} from '../../../src/lib/catalog/deltaResolver';
import { UserDataSchema } from '../../../src/lib/schema';
import { useAppStore } from '../../../src/store/useAppStore';
import type { CatalogExercise, CatalogFood, CatalogOverrides } from '../../../src/types';
import { idbStore } from '../../setup';

describe('Integration Suite: Guest Mode & Global Catalog Resolution', () => {
    beforeEach(async () => {
        vi.clearAllMocks();
        localStorage.clear();
        for (const key in idbStore) {
            delete idbStore[key];
        }
        await clearCatalogCache();
        DB.resetCache();
        useAppStore.getState().resetStore();
    });

    // =========================================================================
    // TIER 2: BOUNDARY & CORNER CASES
    // =========================================================================
    describe('Tier 2: Boundary & Corner Cases (Storage Resilience, Edge Overrides & Defensive Sanitization)', () => {

        it('T2.1: Corrupted IndexedDB catalog data falls back gracefully to seed catalog without throwing', async () => {
            // Write malformed/corrupted non-object string directly to IndexedDB
            await idbSet(CATALOG_CACHE_KEY, 'CORRUPTED_MALFORMED_NON_OBJECT_BINARY_DATA');

            // getCachedCatalog should detect corruption, log warning, and return bundled seed
            const catalog = await getCachedCatalog();
            expect(catalog).toBeDefined();
            expect(catalog.manifest.version).toBe('1.0.0');
            // Fallback returns valid seed catalog arrays
            expect(Array.isArray(catalog.exercises)).toBe(true);
            expect(Array.isArray(catalog.foods)).toBe(true);
            expect(catalog.exercises.length).toBe(0);
            expect(catalog.foods.length).toBe(0);
        });

        it('T2.2: Missing and partial overrides preserve real catalog identities and macro values', () => {
            const globalExercises: CatalogExercise[] = [
                { id: 'squat', name: 'Squat', muscles: ['quads'], trackingType: 'weight_reps' },
                { id: 'row', name: 'Rematore', muscles: ['back'], trackingType: 'weight_reps' },
            ];
            const globalFoods: CatalogFood[] = [
                { id: 'rice', name: 'Riso', kcal: 120, pro: 3, carbs: 25, fat: 1 },
                { id: 'eggs', name: 'Uova', kcal: 150, pro: 12, carbs: 1, fat: 10 },
            ];
            const partial: CatalogOverrides = {
                exercises: {}, foods: {}, hiddenExerciseIds: [], hiddenFoodIds: [],
            };
            for (const overrides of [undefined, {}, partial] as (CatalogOverrides | undefined)[]) {
                const exercises = resolveEffectiveExercises(globalExercises, [], overrides);
                const foods = resolveEffectiveFoods(globalFoods, [], overrides);
                expect(exercises.map(item => [item.id, item.name, item.isDefault])).toEqual([
                    ['squat', 'Squat', true], ['row', 'Rematore', true],
                ]);
                expect(foods.map(item => [item.id, item.kcal, item.pro, item.carbs, item.fat])).toEqual([
                    ['rice', 120, 3, 25, 1], ['eggs', 150, 12, 1, 10],
                ]);
                expect(foods.every(item => item.isCustom === false)).toBe(true);
            }
            expect(globalExercises.map(item => item.name)).toEqual(['Squat', 'Rematore']);
            expect(globalFoods.map(item => item.kcal)).toEqual([120, 150]);
        });

        it('T2.3: Zero custom items returns 100% standard items with deterministic default flags', () => {
            const seed = getSeedCatalog();

            expect(seed.exercises).toEqual([]);
            expect(seed.foods).toEqual([]);
            const exercises = resolveEffectiveExercises([
                { id: 'ex-1', name: 'Squat', trackingType: 'weight_reps' },
                { id: 'ex-2', name: 'Rematore', trackingType: 'weight_reps' },
            ], []);
            expect(exercises.map(e => e.id)).toEqual(['ex-1', 'ex-2']);
            expect(exercises.every(e => e.isDefault === true)).toBe(true);

            const foods = resolveEffectiveFoods([
                { id: 'food-1', name: 'Riso', kcal: 100, pro: 2, carbs: 20, fat: 1 },
            ], []);
            expect(foods.map(f => f.id)).toEqual(['food-1']);
            expect(foods.every(f => f.isCustom === false)).toBe(true);
        });

        it('T2.4: ignores unknown hidden IDs and restores a catalog item when its ID is absent', () => {
            const globalExFixture: CatalogExercise[] = [
                { id: 'panca-piana-bilanciere', name: 'Panca Piana Bilanciere', muscles: ['chest'], trackingType: 'weight_reps', isDefault: true, setsCount: 3 }
            ];
            const withUnknownId: CatalogOverrides = { hiddenExerciseIds: ['non-existent-exercise-id-999'] };
            expect(resolveEffectiveExercises(globalExFixture, [], withUnknownId)).toHaveLength(1);

            const hidden: CatalogOverrides = { hiddenExerciseIds: ['non-existent-exercise-id-999', 'panca-piana-bilanciere'] };
            expect(resolveEffectiveExercises(globalExFixture, [], hidden)).toHaveLength(0);

            const restored: CatalogOverrides = { hiddenExerciseIds: ['non-existent-exercise-id-999'] };
            expect(resolveEffectiveExercises(globalExFixture, [], restored).map(exercise => exercise.id)).toEqual(['panca-piana-bilanciere']);
        });

        it('T2.5: Override with empty strings, undefined fields, and partial macro updates preserves base fields', () => {
            // Local fixture for petto-di-pollo-crudo (seed is empty — commit e61a133)
            const globalFoodsFixture: CatalogFood[] = [
                { id: 'petto-di-pollo-crudo', name: 'Petto di pollo crudo', kcal: 106, pro: 22.5, carbs: 0, fat: 1.9, brand: undefined, isCustom: false }
            ];
            const baseFood = globalFoodsFixture[0];

            // Apply override only updating carbs from 0 to 1, leaving pro/fat/kcal undefined
            const overrides: CatalogOverrides = {
                foods: {
                    'petto-di-pollo-crudo': {
                        carbs: 1
                    }
                }
            };

            const resolvedFoods = resolveEffectiveFoods(globalFoodsFixture, [], overrides);
            const overriddenFood = resolvedFoods.find(f => f.id === 'petto-di-pollo-crudo')!;

            expect(overriddenFood.carbs).toBe(1); // updated
            expect(overriddenFood.kcal).toBe(baseFood.kcal); // base preserved
            expect(overriddenFood.pro).toBe(baseFood.pro); // base preserved
            expect(overriddenFood.fat).toBe(baseFood.fat); // base preserved
            expect(overriddenFood.brand).toBe(baseFood.brand); // base preserved
        });

        it('T2.6: Schema resilience: UserDataSchema parses and sanitizes catalogOverrides safely', () => {
            const rawData = {
                profile: {},
                library: [],
                routines: [],
                customFoods: [],
                catalogOverrides: {
                    exercises: {
                        'panca-piana-bilanciere': { name: 'Panca Piana Pro', notes: 'Grip largo' }
                    },
                    foods: {
                        'petto-di-pollo-crudo': { kcal: 110, pro: 25 }
                    },
                    hiddenExerciseIds: ['panca-declinata-bilanciere'],
                    hiddenFoodIds: ['petto-di-tacchino-crudo']
                }
            };

            const parsed = UserDataSchema.parse(rawData);
            expect(parsed.catalogOverrides?.exercises?.['panca-piana-bilanciere']?.name).toBe('Panca Piana Pro');
            expect(parsed.catalogOverrides?.hiddenExerciseIds).toContain('panca-declinata-bilanciere');
            expect(parsed.catalogOverrides?.hiddenFoodIds).toContain('petto-di-tacchino-crudo');
        });
    });
});
