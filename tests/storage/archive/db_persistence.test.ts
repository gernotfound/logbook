import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getDocFromServer, writeBatch } from '../../fixtures/localDocumentStore';

vi.unmock('../../fixtures/accountReplica/db');

// This legacy hydration fixture has no published static catalog. Read the
// existing durable catalog through the same provider-independent cache path,
// without teaching the test harness that arbitrary network requests succeed.
vi.mock('../../../src/lib/catalog/staticCatalogAdapter', () => ({
    syncStaticCatalog: vi.fn(async () => {
        const { getCachedCatalog } = await import('../../../src/lib/catalog/catalogService');
        return { catalog: await getCachedCatalog(), updated: false };
    }),
}));

import { ConsentedTestDB as DB, openTestCloudBusiness } from '../../testUtils';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { sealCloudDocument } from '../../../src/lib/sync/cloudDocumentCipher';


describe('DB Persistence for Training Cycles and Planning', () => {
    let mockBatch: any;
    const accountKey = new Uint8Array(32).fill(18);
    const sealedRoot = (business: Record<string, unknown>) => sealCloudDocument(
        accountKey, 'test-user-id', '', business, {
            protocolVersion: 3, clock: {}, fields: {},
            writer: { slot: 's00', replicaId: 'test-replica', generation: 1, seq: 0 },
        },
    );

    beforeEach(async () => {
        vi.clearAllMocks();
        DB.resetCache();
        await prepareUnlockedTestArchive('user:test-user-id');

        mockBatch = {
            set: vi.fn(),
            delete: vi.fn(),
            commit: vi.fn().mockResolvedValue(undefined),
        };
        vi.mocked(writeBatch).mockReturnValue(mockBatch);
    });

    it('DB.saveUserData includes trainingCycles and activeCycleId in user document write', async () => {
        const stateToSave = {
            profile: { name: 'Mario' },
            library: [],
            routines: [],
            history: [],
            nutrition: {},
            customFoods: [],
            activeWorkout: null,
            trainingCycles: [
                {
                    id: 'cycle_test',
                    name: 'Mesociclo Massa',
                    durationWeeks: 8,
                    strategy: {
                        intent: 'development',
                        progressionFocus: 'volume',
                        primaryMuscles: ['quads'],
                        secondaryMuscles: ['triceps']
                    },
                    routines: [{ routineId: 'r1', frequencyPerWeek: 2 }]
                }
            ],
            activeCycleId: 'cycle_test',
            nutritionPlanning: null
        };

        expect(await DB.saveUserData(stateToSave)).toEqual({ ok: true, status: 'synced' });

        expect(mockBatch.set).toHaveBeenCalled();
        const setCalls = mockBatch.set.mock.calls;
        const userDocCall = setCalls.find((call: any) => call[0]?.path === 'users/test-user-id' && call[1]?._sealed);
        expect(userDocCall).toBeDefined();
        const business = openTestCloudBusiness(userDocCall[1]);
        expect(business.trainingCycles).toHaveLength(1);
        expect(business.trainingCycles[0].name).toBe('Mesociclo Massa');
        expect(business.trainingCycles[0].strategy).toEqual({
            intent: 'development',
            progressionFocus: 'volume',
            primaryMuscles: ['quads'],
            secondaryMuscles: ['triceps']
        });
        expect(business.activeCycleId).toBe('cycle_test');
        expect(mockBatch.commit).toHaveBeenCalled();
    });

    it('DB.loadCloudPayload retrieves trainingCycles and activeCycleId from a sealed Documenti root', async () => {
        const mockDocumentiDoc = sealedRoot({
            profile: { name: 'Mario' },
            library: [],
            routines: [],
            customFoods: [],
            trainingCycles: [
                {
                    id: 'cycle_loaded',
                    name: 'Ciclo Forza',
                    durationWeeks: 6,
                    strategy: {
                        intent: 'maintenance',
                        primaryMuscles: ['chest']
                    },
                    routines: []
                }
            ],
            activeCycleId: 'cycle_loaded'
        });

        vi.mocked(getDocFromServer).mockImplementation(async (ref: any) => {
                if (typeof ref?.path !== 'string' || ref.path.endsWith('/sync_control/state')
                    || ref.path.includes('/history_months/') || ref.path.includes('/nutrition_months/')) {
                    return { exists: () => false, data: () => undefined } as any;
                }
                return {
            exists: () => true,
            data: () => mockDocumentiDoc
        } as any;
            });

        const loadedData = (await DB.loadCloudPayload({ cloudKey: accountKey }))?.data;

        expect(loadedData).not.toBeNull();
        const loadedCycles = loadedData?.trainingCycles ?? [];
        expect(loadedCycles).toHaveLength(1);
        expect(loadedCycles[0].id).toBe('cycle_loaded');
        expect(loadedCycles[0].strategy).toEqual({
            intent: 'maintenance',
            primaryMuscles: ['chest']
        });
        expect(loadedData?.activeCycleId).toBe('cycle_loaded');
    });

    it('DB.loadCloudPayload defaults trainingCycles to [] and activeCycleId to null if absent', async () => {
        vi.mocked(getDocFromServer).mockImplementation(async (ref: any) => {
                if (typeof ref?.path !== 'string' || ref.path.endsWith('/sync_control/state')
                    || ref.path.includes('/history_months/') || ref.path.includes('/nutrition_months/')) {
                    return { exists: () => false, data: () => undefined } as any;
                }
                return {
            exists: () => true,
            data: () => sealedRoot({ profile: { name: 'Mario' } })
        } as any;
            });

        const loadedData = (await DB.loadCloudPayload({ cloudKey: accountKey }))?.data;

        expect(loadedData).not.toBeNull();
        expect(loadedData?.trainingCycles).toEqual([]);
        expect(loadedData?.activeCycleId).toBeNull();
    });
});
