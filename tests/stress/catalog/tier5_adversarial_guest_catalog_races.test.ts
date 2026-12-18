import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { set as idbSet } from 'idb-keyval';
import { doc } from '../../fixtures/localDocumentStore';

vi.unmock('../../fixtures/accountReplica/db');
import { ConsentedTestDB as DB } from '../../testUtils';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { getCachedCatalog, clearCatalogCache } from '../../../src/lib/catalog/catalogService';
import { storageOwner } from '../../../src/lib/sync/session';
import { mergeUserData } from '../../../src/lib/merge';
import { useAppStore } from '../../../src/store/useAppStore';
import { clearSyncTimers } from '../../../src/store/slices/createSyncSlice';
import type { UserData, SyncResult } from '../../../src/types';
import { idbStore } from '../../setup';

vi.mock('../../fixtures/accountReplica/accountClient', () => ({
    auth: {
        currentUser: { uid: 'test-user-id', email: 'test@example.com' },
        signOut: vi.fn().mockResolvedValue(undefined),
    },
    db: { type: 'document_mock' },
    getDb: vi.fn().mockReturnValue({}),
    ensureAppCheck: vi.fn().mockResolvedValue(undefined),
    waitForPendingWrites: vi.fn().mockResolvedValue(undefined),
    deleteUser: vi.fn().mockResolvedValue(undefined),
    isAppCheckFallbackOffline: vi.fn().mockReturnValue(false),
}));

vi.mock('../../../src/lib/sync/session', async () => {
    const actual = await vi.importActual<typeof import('../../../src/lib/sync/session')>('../../../src/lib/sync/session');
    return {
        ...actual,
        storageOwner: () => {
            let guest = false;
            try { guest = localStorage.getItem('logbook_is_guest') === 'true'; } catch {}
            return !guest ? 'user:test-user-id' : 'guest';
        }
    };
});

describe('Tier 5: Adversarial Coverage Hardening Suite', () => {
    beforeEach(async () => {
        vi.clearAllMocks();
        clearSyncTimers();
        localStorage.clear();
        for (const k in idbStore) delete idbStore[k];
        vi.mocked(doc).mockImplementation((_db: any, ...parts: string[]) => ({
            path: parts.join('/'),
            toString: () => parts.join('/')
        } as any));
        await clearCatalogCache();
        DB.resetCache();
        useAppStore.getState().resetStore();
    });

    afterEach(() => {
        clearSyncTimers();
        vi.useRealTimers();
    });

    // =========================================================================
    // 5.5: RACE CONDITIONS DURING BOOTSTRAP, DEBOUNCED WRITES & CONCURRENT SYNC
    // =========================================================================
    describe('5.5: Race Conditions During Fast Bootstrap, Debounced Writes & Concurrent Sync', () => {

        it('T5.5.1: 50 concurrent getCachedCatalog() calls resolve cleanly without race conditions or cache corruption', async () => {
            await clearCatalogCache(); // Clears both in-memory and IDB

            // Populate IDB directly to force concurrent read races without hitting the empty seed fallback
            const fixtureCatalog = {
                manifest: {
                    version: '1.0.0', schemaVersion: 1, docRefs: { exercises: 'exercises_v1', foods: 'foods_v1' },
                    itemCounts: { exercises: 1, foods: 1 }
                },
                exercises: [{ id: 'ex_race_1', name: 'Race Ex 1', isDefault: true, setsCount: 3, trackingType: 'weight_reps', muscles: ['chest'] }],
                foods: [{ id: 'food_race_1', name: 'Race Food 1', kcal: 100, pro: 10, carbs: 10, fat: 5, isCustom: false, baseQty: 100, unit: 'g' }]
            } as any;
            await idbSet('logbook_cached_global_catalog', fixtureCatalog);

            const promises = Array.from({ length: 50 }, () => getCachedCatalog());
            const results = await Promise.all(promises);

            expect(results).toHaveLength(50);
            
            const firstCat = results[0];
            expect(firstCat).toBeDefined();
            expect(firstCat.exercises).toHaveLength(1);
            expect(firstCat.foods).toHaveLength(1);
            
            for (const cat of results) {
                expect(cat).toBeDefined();
                expect(cat.manifest.version).toBe('1.0.0');
                // Ensure all 50 calls resolved the exact same coherent result without race condition corruption
                expect(cat).toStrictEqual(firstCat);
                expect(cat.exercises.length).toBe(1);
                expect(cat.foods.length).toBe(1);
            }
        });

        it('T5.5.2: Ten rapid store saves resolve and durably retain the latest state', async () => {
            const owner = storageOwner();
            await prepareUnlockedTestArchive(owner);
            vi.useFakeTimers();

            const createMockData = (i: number): UserData => ({
                profile: { height: String(170 + i) },
                library: [],
                customFoods: [],
                catalogOverrides: {},
                routines: [],
                history: [],
                nutrition: {},
                trainingCycles: [],
                activeCycleId: null,
                supplements: [],
                activeWorkout: null
            });

            useAppStore.getState().setUserData(createMockData(0));

            // Trigger 10 rapid mutations
            const promises: Promise<SyncResult>[] = [];
            for (let i = 1; i <= 10; i++) {
                promises.push(useAppStore.getState().saveUserData(createMockData(i)));
            }

            expect(useAppStore.getState().syncing).toBe(true);

            const settledPromise = Promise.allSettled(promises);

            // Fast forward timers to trigger debounce
            await vi.advanceTimersByTimeAsync(1100);

            // Wait for all 10 promises to resolve
            const results = await settledPromise;

            expect(results).toHaveLength(10);
            for (const result of results) {
                expect(result.status).toBe('fulfilled');
                if (result.status === 'fulfilled') {
                    // A fulfilled Promise can still carry a rejected SyncResult.
                    // Offline local-pending is allowed only because the sealed archive is checked below.
                    expect(['synced', 'local-pending']).toContain(result.value.status);
                }
            }

            expect(useAppStore.getState().syncing).toBe(false);
            expect(useAppStore.getState().userData?.profile?.height).toBe('180');
            // A ciphertext record alone does not prove that the final mutation was
            // persisted. Reopen the real owner archive and inspect its business data.
            expect(idbStore['logbook:v2:' + owner]).toMatch(/^tlb-sealed:v1:/);
            const persisted = await readLocal(owner);
            expect(persisted?.data.profile?.height).toBe('180');

            vi.useRealTimers();
        });

        it('T5.5.3: Coalesced store saves all reject when their local durable commits fail', async () => {
            const initial: UserData = {
                profile: { height: '175' }, library: [], customFoods: [], catalogOverrides: {},
                routines: [], history: [], nutrition: {}, trainingCycles: [], activeCycleId: null,
                supplements: [], activeWorkout: null,
            };
            const owner = storageOwner();
            await prepareUnlockedTestArchive(owner);
            await initializeLocal(owner, initial);
            useAppStore.setState({ userData: initial, dataOwner: owner });

            const key = `logbook:v2:${owner}`;
            const previousEnvelope = idbStore[key];
            expect(previousEnvelope).toBeDefined();
            const error = new Error('Simulated IndexedDB write failure');
            // The UI setup mocks idb-keyval.update by assigning into this record.
            // A rejecting setter fails the same production local commit boundary
            // without replacing the DB object already captured by the store.
            Object.defineProperty(idbStore, key, {
                configurable: true,
                enumerable: true,
                get: () => previousEnvelope,
                set: () => { throw error; },
            });
            try {
                const calls = [1, 2, 3].map(i => useAppStore.getState().saveUserData(previous => ({
                    ...previous!, profile: { height: String(175 + i) },
                })));
                const settled = Promise.allSettled(calls);
                await useAppStore.getState().flushPendingSyncs();
                const results = await settled;
                expect(results.map(result => result.status)).toEqual(['rejected', 'rejected', 'rejected']);
                for (const result of results) {
                    if (result.status === 'rejected') expect(result.reason).toBe(error);
                }
                expect(useAppStore.getState().saveError).toBe(error.message);
                expect(useAppStore.getState().syncHealth).toBe('failed');
                expect(useAppStore.getState().syncing).toBe(false);
                expect(idbStore[key]).toBe(previousEnvelope);
            } finally {
                delete idbStore[key];
                idbStore[key] = previousEnvelope;
            }
        });

        it('T5.5.4: Pure guest/cloud merge uses the freshest supplied guest snapshot', () => {
            const cloudData: UserData = {
                profile: { height: '173' },
                library: [{ id: 'cloud_ex_1', name: 'Cloud Ex', setsCount: 3, sets: [], isDefault: false }],
                customFoods: [],
                catalogOverrides: {},
                routines: [],
                history: [],
                nutrition: {},
                trainingCycles: [],
                activeCycleId: null,
                supplements: [],
                activeWorkout: null
            };

            // Guest performs multiple state updates in memory
            const initialGuestState: UserData = {
                profile: { height: '174' },
                library: [{ id: 'guest_ex_1', name: 'Guest Ex Initial', setsCount: 3, sets: [], isDefault: false }],
                customFoods: [{ id: 'guest_food_1', name: 'Guest Food Initial', kcal: 100, pro: 10, carbs: 10, fat: 2, isCustom: true }],
                catalogOverrides: {},
                routines: [],
                history: [],
                nutrition: {},
                trainingCycles: [],
                activeCycleId: null,
                supplements: [],
                activeWorkout: null
            };

            useAppStore.getState().setUserData(initialGuestState);

            // Latest in-flight mutation in memory before link completes
            const freshestGuestState: UserData = {
                ...initialGuestState,
                library: [
                    { id: 'guest_ex_1', name: 'Guest Ex Updated In-Flight', setsCount: 4, sets: [], isDefault: false },
                    { id: 'guest_ex_2', name: 'Guest Ex Added Last Second', setsCount: 3, sets: [], isDefault: false }
                ]
            };
            useAppStore.getState().setUserData(freshestGuestState);

            // Account link captures the latest in-memory state
            const capturedGuestData = useAppStore.getState().userData;
            const merged = mergeUserData(cloudData, capturedGuestData);

            expect(merged.library).toHaveLength(3);
            expect(merged.library?.find(e => e.id === 'guest_ex_1')?.name).toBe('Guest Ex Updated In-Flight');
            expect(merged.library?.find(e => e.id === 'guest_ex_2')).toBeDefined();
            expect(merged.library?.find(e => e.id === 'cloud_ex_1')).toBeDefined();
        });

        it('T5.5.5: resetStore cancels pending store save promises and clears the UI without late republishing', async () => {
            vi.useFakeTimers();

            useAppStore.getState().setUserData({
                profile: { height: '175' },
                library: [],
                customFoods: [],
                catalogOverrides: {},
                routines: [],
                history: [],
                nutrition: {},
                trainingCycles: [],
                activeCycleId: null,
                supplements: [],
                activeWorkout: null
            });

            // Start a debounced save
            const pending = useAppStore.getState().saveUserData(prev => ({
                ...prev!,
                profile: { height: '176' }
            }));
            const settled = Promise.allSettled([pending]);

            expect(useAppStore.getState().syncing).toBe(true);

            // User immediately clicks logout / resetStore() at 500ms
            await vi.advanceTimersByTimeAsync(500);
            useAppStore.getState().resetStore();

            expect(useAppStore.getState().userData).toBeNull();
            expect(useAppStore.getState().syncing).toBe(false);

            // Fast forward past debounce interval (1500ms)
            await vi.advanceTimersByTimeAsync(1500);

            expect((await settled)[0].status).toBe('rejected');
            expect(useAppStore.getState().userData).toBeNull();
            expect(useAppStore.getState().syncing).toBe(false);
            vi.useRealTimers();
        });
    });
});
