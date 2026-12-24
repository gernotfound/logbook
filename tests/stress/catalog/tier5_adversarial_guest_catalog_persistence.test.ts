import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { clearCatalogCache } from '../../../src/lib/catalog/catalogService';
import { resolveEffectiveExercises, resolveEffectiveFoods } from '../../../src/lib/catalog/deltaResolver';
import { checkDocSize, calculateDocSizeBytes, DOC_SIZE_LIMIT_BYTES } from '../../../src/lib/checkDocSize';
import { useAppStore } from '../../../src/store/useAppStore';
import { clearSyncTimers } from '../../../src/store/slices/createSyncSlice';
import type {
    CachedGlobalCatalog,
    UserData,
    Exercise,
    Food,
    CatalogOverrides,
    WorkoutSession,
    WorkoutRoutine,
    NutritionDay,
} from '../../../src/types';
import { idbStore } from '../../setup';
import { projectDocuments } from '../../../src/lib/sync/documentProjection';


describe('Tier 5: Adversarial Coverage Hardening Suite', () => {
    beforeEach(async () => {
        vi.clearAllMocks();
        clearSyncTimers();
        localStorage.clear();
        for (const k in idbStore) delete idbStore[k];
        await clearCatalogCache();
        useAppStore.getState().resetStore();
    });

    afterEach(() => {
        clearSyncTimers();
    });

    // =========================================================================
    // 5.3: ACCOUNT SNAPSHOT -> ONLINE DOCUMENT PROJECTION
    // =========================================================================
    describe('5.3: Online document projection of a large account', () => {

        it('T5.3.1: Massive user data stress (100 custom exercises, 100 custom foods, 50 routines, 200 history sessions, 180 nutrition days, 50 overrides) strictly excludes seed items and satisfies document size limits', async () => {
            // Generate standard seed catalog fixture explicitly
            const fixtureExercises: import('../../../src/types').CatalogExercise[] = Array.from({ length: 176 }, (_, i) => ({
                id: `std_exercise_${i}`,
                name: `Standard Exercise ${i}`,
                muscles: ['chest'],
                trackingType: 'weight_reps',
                isDefault: true,
                setsCount: 3
            }));
            const fixtureFoods: import('../../../src/types').CatalogFood[] = Array.from({ length: 130 }, (_, i) => ({
                id: `std_food_${i}`,
                name: `Standard Food ${i}`,
                kcal: 100 + i,
                pro: 10,
                carbs: 10,
                fat: 5,
                isCustom: false,
                baseQty: 100,
                unit: 'g'
            }));
            const seed = { manifest: { version: '1.0.0', schemaVersion: 1, docRefs: { exercises: 'exercises_v1', foods: 'foods_v1' } }, exercises: fixtureExercises, foods: fixtureFoods };

            // 1. Generate 100 custom exercises
            const customExercises: Exercise[] = Array.from({ length: 100 }, (_, i) => ({
                id: `stress_custom_ex_${i}`,
                name: `Custom Exercise ${i}`,
                setsCount: 4,
                sets: [],
                muscles: ['chest', 'triceps'],
                isDefault: false
            }));

            // 2. Generate 100 custom foods
            const customFoods: Food[] = Array.from({ length: 100 }, (_, i) => ({
                id: `stress_custom_food_${i}`,
                name: `Custom Food ${i}`,
                kcal: 200 + i,
                pro: 20,
                carbs: 20,
                fat: 5,
                isCustom: true
            }));

            // 3. Generate 50 routines
            const routines: WorkoutRoutine[] = Array.from({ length: 50 }, (_, i) => ({
                id: `stress_routine_${i}`,
                name: `Routine ${i}`,
                exercises: [{ exId: `stress_custom_ex_${i % 100}`, setsCount: 3 }]
            }));

            // 4. Generate 200 history sessions across 10 months (2026-01 to 2026-10)
            const history: WorkoutSession[] = Array.from({ length: 200 }, (_, i) => {
                const monthNum = (i % 10) + 1;
                const monthStr = monthNum < 10 ? `0${monthNum}` : `${monthNum}`;
                const dayNum = (i % 28) + 1;
                const dayStr = dayNum < 10 ? `0${dayNum}` : `${dayNum}`;
                return {
                    id: `stress_session_${i}`,
                    date: `2026-${monthStr}-${dayStr}`,
                    routineName: `Routine ${i % 50}`,
                    exercises: [
                        {
                            id: `se_${i}_1`,
                            exId: `stress_custom_ex_${i % 100}`,
                            sessionNote: 'Good session',
                            sets: [{ id: `s_${i}_1`, kg: '80', reps: '10', done: true }]
                        }
                    ]
                };
            });

            // 5. Generate 180 DISTINCT nutrition days across 6 months (2026-03 to 2026-08).
            // The old modulo-based fixture silently overwrote dates, exercising only 84 days.
            const nutrition: Record<string, NutritionDay> = {};
            const nutritionStart = Date.UTC(2026, 2, 1);
            for (let i = 0; i < 180; i++) {
                const dateKey = new Date(nutritionStart + i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
                nutrition[dateKey] = {
                    date: dateKey,
                    kcal: 2200 + (i % 300),
                    pro: 150 + (i % 30),
                    carbs: 250 + (i % 50),
                    fat: 60 + (i % 15),
                    weight: String(75 + (i % 5) * 0.2),
                    meals: [
                        { id: `m_${i}_1`, name: 'Meal 1', meal: 'pranzo', quantity: 100, kcal: 500, pro: 40, carbs: 50, fat: 15 }
                    ]
                };
            }

            expect(Object.keys(nutrition)).toHaveLength(180);

            // 6. Generate 50 overrides
            const exerciseOverrides: Record<string, any> = {};
            for (let i = 0; i < 50; i++) {
                const baseEx = seed.exercises[i % seed.exercises.length];
                exerciseOverrides[baseEx.id] = { notes: `Override note for ${baseEx.name}` };
            }
            const hiddenExerciseIds = seed.exercises.slice(50, 75).map(e => e.id);

            const catalogOverrides: CatalogOverrides = {
                exercises: exerciseOverrides,
                hiddenExerciseIds
            };

            // Full resolved lists passed to save (containing all 176+ seed items + 100 custom items)
            const fullLibrary = resolveEffectiveExercises(seed.exercises, customExercises, catalogOverrides);
            const fullFoods = resolveEffectiveFoods(seed.foods, customFoods, catalogOverrides);

            expect(fullLibrary.length).toBeGreaterThanOrEqual(200);
            expect(fullFoods.length).toBeGreaterThanOrEqual(200);

            const massiveState: UserData = {
                profile: { height: '185', gender: 'M' },
                library: fullLibrary,
                customFoods: fullFoods,
                catalogOverrides,
                routines,
                history,
                nutrition,
                trainingCycles: [],
                activeCycleId: null,
                supplements: [],
                activeWorkout: null
            };

            const documents = projectDocuments(massiveState, seed as CachedGlobalCatalog);
            const root = documents.get('') as Pick<UserData, 'library' | 'customFoods'>;

            // CRITICAL TEST 1: Library in user doc has length 100 (strictly custom), ZERO seed items!
            expect(root.library!).toHaveLength(100);
            expect(root.library!.every((e: any) => e.isDefault === false)).toBe(true);
            expect(new Set(root.library!.map((e: Exercise) => e.id)))
                .toEqual(new Set(customExercises.map(exercise => exercise.id)));

            // CRITICAL TEST 2: CustomFoods in user doc has length 100 (strictly custom), ZERO seed items!
            expect(root.customFoods!).toHaveLength(100);
            expect(root.customFoods!.every((f: any) => f.isCustom === true)).toBe(true);
            expect(new Set(root.customFoods!.map((food: Food) => food.id)))
                .toEqual(new Set(customFoods.map(food => food.id)));

            // All monthly shards must be delivered. Checking only the root would let
            // the test pass after silently losing the 200 workouts or 180 food days.
            const months = (collection: string) => [...documents]
                .filter(([path]) => path.startsWith(collection + '/')).map(([, document]) => document);
            const historyMonths = months('history_months');
            const nutritionMonths = months('nutrition_months');
            expect(historyMonths).toHaveLength(10);
            expect(nutritionMonths).toHaveLength(6);
            const historyIds = historyMonths.flatMap(month => Object.values(month).map(workout => (workout as WorkoutSession).id));
            const nutritionDates = nutritionMonths.flatMap(month => Object.keys(month));
            expect(historyIds).toHaveLength(200);
            expect(new Set(historyIds).size).toBe(200);
            expect(nutritionDates.sort()).toEqual(Object.keys(nutrition).sort());

            // Counts and IDs alone miss corruption or omission of nested training sets
            // and meal entries. Inspect the business values of every month.
            const savedHistory = Object.assign({}, ...historyMonths) as Record<string, WorkoutSession>;
            for (const session of history) {
                const saved = savedHistory[String(session.id)];
                expect(saved).toMatchObject({
                    id: session.id,
                    date: session.date,
                    exercises: [{
                        id: session.exercises[0].id,
                        exId: session.exercises[0].exId,
                        sets: [{ id: session.exercises[0].sets[0].id, kg: '80', reps: '10', done: true }],
                    }],
                });
                expect(saved.exercises).toHaveLength(1);
                expect(saved.exercises[0].sets).toHaveLength(1);
            }
            const savedNutrition = Object.assign({}, ...nutritionMonths) as Record<string, NutritionDay>;
            for (const [date, day] of Object.entries(nutrition)) {
                const saved = savedNutrition[date];
                expect(saved).toMatchObject({
                    date,
                    // Semantic cloud projection recalculates these daily totals
                    // from the logged meal; the input deliberately has stale totals.
                    kcal: 500,
                    pro: 40,
                    carbs: 50,
                    fat: 15,
                    meals: [{ id: day.meals![0].id, name: 'Meal 1', quantity: 100,
                        kcal: 500, pro: 40, carbs: 50, fat: 15 }],
                });
                expect(saved.meals).toHaveLength(1);
                expect(Number(saved.weight)).toBeCloseTo(Number(day.weight));
            }

            // The size limit applies to each online document, not just the root.
            for (const [path, document] of documents) {
                expect(calculateDocSizeBytes(document)).toBeLessThan(DOC_SIZE_LIMIT_BYTES * 0.20);
                expect(() => checkDocSize(document, path || 'User Profile')).not.toThrow();
            }
        });

        it('counts UTF-8 bytes exactly for current non-ASCII documents', () => {
            const text = 'Aé€😀';
            const document = { note: text };
            expect(calculateDocSizeBytes(text)).toBe(10);
            expect(calculateDocSizeBytes(document)).toBe(new TextEncoder().encode(JSON.stringify(document)).length);
            expect(() => checkDocSize(text, 'Unicode', 10)).not.toThrow();
            expect(() => checkDocSize(text, 'Unicode', 9)).toThrow(/supera il limite/);
            expect(() => calculateDocSizeBytes(() => 1)).toThrow(/non è serializzabile/);
        });

        it('T5.3.3: checkDocSize throws Error if serialized document size exceeds 950KB and passes for normal payloads', () => {
            const smallDoc = { name: 'Mario', count: 42 };
            expect(() => checkDocSize(smallDoc, "Test Small")).not.toThrow();

            // Construct payload larger than 950KB (950 * 1024 = 972,800 bytes)
            const largeString = 'a'.repeat(975000);
            const hugeDoc = { data: largeString };

            expect(() => checkDocSize(hugeDoc, "Test Huge")).toThrow(/supera il limite.*di sicurezza/);
        });
    });
});
