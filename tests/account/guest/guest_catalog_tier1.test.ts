import { describe, it, expect, beforeEach, vi } from 'vitest';
import { get as idbGet } from 'idb-keyval';
import { createHash } from 'node:crypto';

vi.unmock('../../fixtures/firebaseReplica/db');
import { TestDB as DB } from '../../testUtils';
import {
    getCachedCatalog,
    getSeedCatalog,
    saveCatalogToCache,
    clearCatalogCache,
    getInMemoryCatalog,
    CATALOG_CACHE_KEY
} from '../../../src/lib/catalog/catalogService';
import { syncStaticCatalog } from '../../../src/lib/catalog/staticCatalogAdapter';
import {
    resolveEffectiveExercises,
    resolveEffectiveFoods
} from '../../../src/lib/catalog/deltaResolver';
import { useAppStore } from '../../../src/store/useAppStore';
import { idbStore } from '../../setup';

function arrangeStaticCatalog(exercises: unknown[], foods: unknown[], version: string) {
    const document = (items: unknown[]) => JSON.stringify({ items });
    const payload = { exercises: document(exercises), foods: document(foods) };
    const digest = (body: string) => createHash('sha256').update(body).digest('hex');
    const hashes = { exercises: digest(payload.exercises), foods: digest(payload.foods) };
    const manifest = {
        version, schemaVersion: 1, updatedAt: '2026-12-08T09:00:00.000Z',
        docRefs: {
            exercises: 'exercises_' + version + '_' + hashes.exercises + '.json',
            foods: 'foods_' + version + '_' + hashes.foods + '.json',
        },
        itemCounts: { exercises: exercises.length, foods: foods.length },
        digests: hashes,
    };
    const mapping = new Map([
        ['/catalog/manifest.json', JSON.stringify(manifest)],
        ['/catalog/' + manifest.docRefs.exercises, payload.exercises],
        ['/catalog/' + manifest.docRefs.foods, payload.foods],
    ]);
    const fetchMock = vi.fn(async (url: string) => {
        const body = mapping.get(url);
        return new Response(body ?? '{}', {
            status: body === undefined ? 404 : 200,
            headers: { 'content-type': 'application/json' },
        });
    });
    vi.stubGlobal('fetch', fetchMock);
    return { manifest, fetchMock };
}

describe('Integration Suite: Guest Mode & Global Catalog Resolution', () => {
    beforeEach(async () => {
        vi.unstubAllGlobals();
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
    // TIER 1: FEATURE COVERAGE
    // =========================================================================
    describe('Tier 1: Feature Coverage (Cold Start, Seed Fallback, Item Verification & Contract)', () => {

        it('T1.1: Cold start guest session with completely empty storage resolves bundled seed catalog immediately', async () => {
            // Pre-condition: Storage is completely empty
            expect(await idbGet(CATALOG_CACHE_KEY)).toBeUndefined();
            expect(await idbGet('logbook_cached_user_data')).toBeUndefined();
            expect(localStorage.getItem('logbook_is_guest')).toBeNull();

            // Action: Retrieve catalog on cold start
            const catalog = await getCachedCatalog();

            // Assertions: Catalog is valid, non-null, and comes from standard seed catalog
            expect(catalog).toBeDefined();
            expect(catalog.manifest.version).toBe('1.0.0');
            expect(Array.isArray(catalog.exercises)).toBe(true);
            expect(Array.isArray(catalog.foods)).toBe(true);
            expect(catalog.exercises.length).toBe(0);
            expect(catalog.foods.length).toBe(0);
            expect(catalog.manifest.itemCounts.exercises).toBe(0);
            expect(catalog.manifest.itemCounts.foods).toBe(0);

            // In-memory catalog is now warm
            expect(getInMemoryCatalog()).not.toBeNull();
        });

        it('T1.2: Resolves real catalog exercise fields to a usable workout library without mutating the source', () => {
            const globalExercises: import('../../../src/types').CatalogExercise[] = [
                {
                    id: 'bench', name: 'Panca Piana Bilanciere', muscles: ['chest'],
                    secondaryMuscles: ['triceps'], trackingType: 'weight_reps',
                    setsCount: 4, isDefault: true,
                },
            ];
            const resolved = resolveEffectiveExercises(globalExercises);

            expect(resolved).toEqual([{
                id: 'bench', name: 'Panca Piana Bilanciere', notes: undefined,
                muscles: ['chest'], secondaryMuscles: ['triceps'],
                trackingType: 'weight_reps', setsCount: 4,
                isDefault: true, isBodyweight: false, equipmentWeight: undefined, sets: [],
            }]);
            expect(globalExercises[0]).not.toHaveProperty('sets');
        });

        it('T1.3: Resolves foods with custom-ID precedence while preserving standard macros', () => {
            const globalFoods: import('../../../src/types').CatalogFood[] = [
                { id: 'chicken', name: 'Petto di pollo', kcal: 103, pro: 23, carbs: 0, fat: 1.2 },
                { id: 'rice', name: 'Riso', kcal: 130, pro: 2.7, carbs: 28, fat: 0.3 },
            ];
            const customFoods: import('../../../src/types').Food[] = [
                { id: 'chicken', name: 'Ricetta personale', kcal: 220, pro: 17, carbs: 12, fat: 9, isCustom: true },
            ];

            const resolved = resolveEffectiveFoods(globalFoods, customFoods);

            expect(resolved.map(food => food.id)).toEqual(['chicken', 'rice']);
            expect(resolved[0]).toMatchObject({
                name: 'Ricetta personale', kcal: 220, pro: 17, isCustom: true,
            });
            expect(resolved[1]).toMatchObject({
                name: 'Riso', kcal: 130, pro: 2.7, carbs: 28, fat: 0.3, isCustom: false,
            });
            expect(globalFoods[0].name).toBe('Petto di pollo');
        });

        it('T1.4: Flat store contract: resolveEffectiveExercises and resolveEffectiveFoods produce ready-to-consume lists', () => {
            const catalog = getSeedCatalog();

            expect(catalog.exercises).toHaveLength(0);
            expect(catalog.foods).toHaveLength(0);
            const populatedExercises = [{ id: 'std-ex', name: 'Panca', trackingType: 'weight_reps' as const }];
            const populatedFoods = [{ id: 'std-food', name: 'Riso', kcal: 100, pro: 2, carbs: 20, fat: 1 }];
            const effectiveExercises = resolveEffectiveExercises(populatedExercises);
            const effectiveFoods = resolveEffectiveFoods(populatedFoods);

            expect(effectiveExercises.map(e => e.id)).toEqual(['std-ex']);
            expect(effectiveFoods.map(f => f.id)).toEqual(['std-food']);

            // All global exercises have isDefault = true and sets = []
            expect(effectiveExercises.every(e => e.isDefault === true)).toBe(true);
            expect(effectiveExercises.every(e => Array.isArray(e.sets))).toBe(true);

            // All global foods have isCustom = false
            expect(effectiveFoods.every(f => f.isCustom === false)).toBe(true);

            // Store state assignment test
            const store = useAppStore.getState();
            store.setUserData({
                library: effectiveExercises,
                customFoods: effectiveFoods,
                catalogOverrides: {}
            });

            const currentData = useAppStore.getState().userData;
            expect(currentData?.library?.map(e => e.id)).toEqual(['std-ex']);
            expect(currentData?.customFoods?.map(f => f.id)).toEqual(['std-food']);
        });

        it('T1.5: Catalog snapshots stay available across local cache and remote manifest no-op', async () => {
            // Step 1: Initial Cold State (using a populated fixture since seed is empty)
            const stage1Catalog = {
                manifest: { version: '1.0.0', schemaVersion: 1, docRefs: { exercises: 'exercises_v1', foods: 'foods_v1' }, itemCounts: { exercises: 5, foods: 5 } },
                exercises: Array.from({ length: 5 }, (_, i) => ({
                    id: `ex-${i}`, name: `Ex ${i}`, isDefault: true, setsCount: 3,
                    trackingType: 'weight_reps', muscles: ['chest'],
                })),
                foods: Array.from({ length: 5 }, (_, i) => ({
                    id: `food-${i}`, name: `Food ${i}`, isCustom: false,
                    kcal: 100 + i, pro: 10 + i, carbs: 20 + i, fat: 5 + i,
                }))
            } as any;

            let visibleExercises = resolveEffectiveExercises(stage1Catalog.exercises);
            let visibleFoods = resolveEffectiveFoods(stage1Catalog.foods);
            expect(visibleExercises.length).toBeGreaterThan(0);
            expect(visibleFoods.length).toBeGreaterThan(0);

            // Step 2: A verified static manifest with these exact immutable files
            // already exists in the local cache; another hydration must not reset it.
            const { manifest, fetchMock } = arrangeStaticCatalog(stage1Catalog.exercises, stage1Catalog.foods, '1.0.0');
            stage1Catalog.manifest = manifest;
            await saveCatalogToCache(stage1Catalog);
            const stage2Catalog = await getCachedCatalog();
            visibleExercises = resolveEffectiveExercises(stage2Catalog.exercises);
            visibleFoods = resolveEffectiveFoods(stage2Catalog.foods);
            expect(visibleExercises.length).toBe(stage1Catalog.exercises.length);
            expect(visibleFoods.map(food => [food.id, food.kcal])).toEqual(
                stage1Catalog.foods.map((food: { id: string; kcal: number }) => [food.id, food.kcal])
            );

            // Step 3: Same immutable refs: only the manifest is read, no empty flash.
            const syncResult = await syncStaticCatalog();
            expect(syncResult.updated).toBe(false);
            expect(fetchMock).toHaveBeenCalledTimes(1);

            visibleExercises = resolveEffectiveExercises(syncResult.catalog.exercises);
            visibleFoods = resolveEffectiveFoods(syncResult.catalog.foods);
            // Verify that the previously visible items didn't disappear during the sync check
            expect(visibleExercises.length).toBe(stage1Catalog.exercises.length);
            expect(visibleFoods.map(food => [food.id, food.kcal])).toEqual(
                stage1Catalog.foods.map((food: { id: string; kcal: number }) => [food.id, food.kcal])
            );
        });

        it('T1.6: Remote sync updates catalog seamlessly when a newer manifest version is detected', async () => {
            const initialCatalog = getSeedCatalog();
            await saveCatalogToCache(initialCatalog);

            const updatedExercises = [
                ...initialCatalog.exercises,
                { id: 'new-remote-ex-999', name: 'Bulgarian Split Squat Smith', muscles: ['quads'], trackingType: 'weight_reps' as const, isDefault: true }
            ];

            const updatedFoods = [{ id: 'static-food-1', name: 'Riso', kcal: 125, pro: 3, carbs: 27, fat: 0.3 }];
            const { fetchMock } = arrangeStaticCatalog(updatedExercises, updatedFoods, '1.1.0');
            const syncResult = await syncStaticCatalog();
            expect(fetchMock).toHaveBeenCalledTimes(3);
            expect(syncResult.updated).toBe(true);
            expect(syncResult.catalog.manifest.version).toBe('1.1.0');
            expect(syncResult.catalog.exercises.length).toBe(initialCatalog.exercises.length + 1);

            const resolved = resolveEffectiveExercises(syncResult.catalog.exercises);
            expect(resolved.find(e => e.id === 'new-remote-ex-999')).toBeDefined();
        });
    });
});
