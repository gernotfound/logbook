import { describe, it, expect, beforeEach, vi } from 'vitest';

import { clearCatalogCache } from '../../../src/lib/catalog/catalogService';
import { extractCustomExercisesAndOverrides } from '../../../src/lib/catalog/deltaResolver';
import { useAppStore } from '../../../src/store/useAppStore';
import type { Exercise, CatalogExercise } from '../../../src/types';
import { hasUserData } from '../../../src/lib/userDataPresence';
import { idbStore } from '../../setup';

describe('Integration Suite: Guest Mode & Global Catalog Resolution', () => {
    beforeEach(async () => {
        vi.clearAllMocks();
        localStorage.clear();
        for (const key in idbStore) {
            delete idbStore[key];
        }
        await clearCatalogCache();
        useAppStore.getState().resetStore();
    });

    // =========================================================================
    // TIER 4: USER DATA PRESENCE & CUSTOM ITEM EXTRACTION
    // =========================================================================
    describe('Tier 4: User data presence and custom item extraction', () => {

        it('T4.4: hasUserData accurately distinguishes pristine cold start from real user deltas', () => {
            // Cold start with empty/default collections
            expect(hasUserData(null)).toBe(false);
            expect(hasUserData(undefined)).toBe(false);
            expect(hasUserData({})).toBe(false);
            expect(hasUserData({
                profile: {},
                library: [],
                customFoods: [],
                routines: [],
                history: [],
                nutrition: {},
                trainingCycles: [],
                supplements: [],
                catalogOverrides: {}
            })).toBe(false);

            // Single custom exercise triggers hasUserData = true
            expect(hasUserData({
                library: [{ id: 'c1', name: 'Custom Cable Fly', setsCount: 3, sets: [] }]
            })).toBe(true);

            // Single custom food triggers hasUserData = true
            expect(hasUserData({
                customFoods: [{ id: 'cf1', name: 'Custom Whey', kcal: 120, pro: 24, carbs: 1, fat: 1 }]
            })).toBe(true);

            // Routine or workout history triggers hasUserData = true
            expect(hasUserData({ routines: [{ id: 'r1', name: 'Push', exercises: [] }] })).toBe(true);
            expect(hasUserData({ history: [{ id: 'h1', date: '2026-08-23', exercises: [] }] })).toBe(true);

            // Nutrition day entry triggers hasUserData = true
            expect(hasUserData({ nutrition: { '2026-08-23': { date: '2026-08-23', kcal: 2000, pro: 150, carbs: 200, fat: 60 } } })).toBe(true);

            // Filled profile field triggers hasUserData = true
            expect(hasUserData({ profile: { height: '175' } })).toBe(true);
        });

        it('T4.5: The delta resolver extracts custom items and overrides from monolithic arrays', () => {
            // Use an explicit in-memory fixture instead of getSeedCatalog().
            // seedExercises.json is intentionally empty (commit e61a133); the migrator
            // requires a populated globalExercises array to distinguish standard from custom items.
            const globalFixture: CatalogExercise[] = [
                {
                    id: 'panca-piana-bilanciere',
                    name: 'Panca Piana Bilanciere',
                    muscles: ['chest'],
                    secondaryMuscles: ['triceps', 'shoulders'],
                    trackingType: 'weight_reps',
                    isDefault: true,
                    setsCount: 3
                },
                {
                    id: 'panca-inclinata-bilanciere',
                    name: 'Panca Inclinata Bilanciere',
                    muscles: ['chest'],
                    secondaryMuscles: ['triceps'],
                    trackingType: 'weight_reps',
                    isDefault: true,
                    setsCount: 3
                }
            ];

            // Simulate legacy library where 1 standard exercise was modified, 1 standard was deleted, and 1 custom was added
            const legacyLibrary: Exercise[] = [
                {
                    id: 'custom_legacy_ex_1',
                    name: 'My Special Deadlift',
                    setsCount: 5,
                    sets: [],
                    isDefault: false
                },
                {
                    id: 'panca-piana-bilanciere',
                    name: 'Panca Piana Bilanciere',
                    notes: 'Fermo al petto 3s',
                    setsCount: 3,
                    sets: [],
                    isDefault: true
                }
                // 'panca-inclinata-bilanciere' was removed by user
            ];

            const { customExercises, overrides } = extractCustomExercisesAndOverrides(legacyLibrary, globalFixture);

            // Custom exercise correctly separated
            expect(customExercises).toHaveLength(1);
            expect(customExercises[0].id).toBe('custom_legacy_ex_1');

            // Overrides correctly extracted
            expect(overrides.exercises?.['panca-piana-bilanciere']?.notes).toBe('Fermo al petto 3s');

            // Missing standard exercises identified as hidden
            expect(overrides.hiddenExerciseIds).toContain('panca-inclinata-bilanciere');
        });
    });
});
