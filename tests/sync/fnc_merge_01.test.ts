import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getDocFromServer } from '../fixtures/localDocumentStore';
import { documentMockStore } from '../setup';

// The hydration regressions must exercise the real DB loader, not a mocked return value.
vi.unmock('../fixtures/accountReplica/db');
vi.mock('../../src/lib/catalog/catalogService', async importOriginal => ({
    ...await importOriginal<typeof import('../../src/lib/catalog/catalogService')>(),
    getCachedCatalog: vi.fn(async () => ({ exercises: [], foods: [] })),
}));
vi.mock('../../src/lib/catalog/staticCatalogAdapter', () => ({
    syncStaticCatalog: vi.fn(async () => ({ catalog: { exercises: [], foods: [] }, updated: false })),
}));
import { mergeUserData, hasUserData } from '../../src/lib/merge';
import { createDefaultNutritionPlanning } from '../../src/lib/nutritionDefaults';
import { UserData, NutritionPlanning } from '../../src/types';
import { defaultUserDataFallback } from '../../src/lib/schema';
import { DB } from '../fixtures/accountReplica/db';
import { sealCloudDocument } from '../../src/lib/sync/cloudDocumentCipher';

function buildUserData(
    plan: NutritionPlanning | null,
    origin?: 'generated-default' | 'user-edited'
): UserData {
    return {
        ...defaultUserDataFallback,
        nutritionPlanning: plan || undefined,
        nutritionPlanningOrigin: origin,
        pendingConflicts: undefined
    };
}

describe('Nutrition planning provenance and metadata integrity', () => {
    it('preserves unmarked plans, even default-shaped ones, without guessing provenance', () => {
        const defaults = createDefaultNutritionPlanning();
        const edited = { ...defaults, avgMacros: { ...defaults.avgMacros!, carbsPerKg: 3.8 } };
        expect(hasUserData(buildUserData(defaults))).toBe(true);
        expect(hasUserData(buildUserData(defaults, 'generated-default'))).toBe(false);
        expect(hasUserData(buildUserData(edited))).toBe(true);
        expect(hasUserData(buildUserData({}))).toBe(false);

        const cloud = buildUserData({ ...defaults, weight: 90 }, 'user-edited');
        const guest = buildUserData(edited);
        const merged = mergeUserData(cloud, guest);
        expect(merged.nutritionPlanning?.weight).toBe(90);
        expect(merged.nutritionPlanningOrigin).toBe('user-edited');
        expect(merged.pendingConflicts?.nutritionPlanning?.avgMacros?.carbsPerKg).toBe(3.8);
    });

    it('does not let forward-compatible nutrition keys overwrite merge metadata', () => {
        const cloud = {
            ...createDefaultNutritionPlanning(),
            weight: 90,
            activePlan: null,
            pendingConflict: null,
            activeOrigin: 'untrusted',
        };
        const guest = { ...createDefaultNutritionPlanning(), weight: 75 };
        const merged = mergeUserData(
            buildUserData(cloud, 'user-edited'),
            buildUserData(guest, 'user-edited'),
        );
        expect(merged.nutritionPlanning?.weight).toBe(90);
        expect(merged.pendingConflicts?.nutritionPlanning?.weight).toBe(75);
        expect(merged.nutritionPlanningOrigin).toBe('user-edited');
    });
});

describe('PR 3: FNC-MERGE-01 Nutrition Planning Merge Policy', () => {
    it('does not carry retired pre-launch planning fields into cloud/guest merge or conflict recovery', () => {
        const base = createDefaultNutritionPlanning();
        const cloud = buildUserData({ ...base, weight: 90, lockedMacro: 'fat', carbsPerKg: 7, proPerKg: 9 } as NutritionPlanning, 'user-edited');
        const guest = buildUserData({ ...base, weight: 75, chartPeriod: 14, fatPerKg: 11 } as NutritionPlanning, 'user-edited');
        const merged = mergeUserData(cloud, guest);
        expect(merged.nutritionPlanning?.weight).toBe(90);
        expect(merged.pendingConflicts?.nutritionPlanning?.weight).toBe(75);
        expect(merged.nutritionPlanning).not.toHaveProperty('lockedMacro');
        expect(merged.pendingConflicts?.nutritionPlanning).not.toHaveProperty('chartPeriod');
        for (const field of ['carbsPerKg', 'proPerKg', 'fatPerKg']) {
            expect(merged.nutritionPlanning).not.toHaveProperty(field);
            expect(merged.pendingConflicts?.nutritionPlanning).not.toHaveProperty(field);
        }
    });


    // 1. Guest default + cloud assente
    it('1. Guest default + cloud assente: keeps default locally but should not trigger hasUserData sync', () => {
        const guestPlan = createDefaultNutritionPlanning();
        const guestData = buildUserData(guestPlan, 'generated-default');

        const merged = mergeUserData(null, guestData);
        expect(merged.nutritionPlanningOrigin).toBe('generated-default');
        expect(merged.nutritionPlanning).toBeDefined();
        expect(merged.pendingConflicts?.nutritionPlanning).toBeUndefined();
    });

    // 2. Guest default + cloud esistente
    it('2. Guest default + cloud esistente: cloud plan prevails without conflicts', () => {
        const guestPlan = createDefaultNutritionPlanning();
        const guestData = buildUserData(guestPlan, 'generated-default');

        const cloudPlan = { ...createDefaultNutritionPlanning(), weight: 90 };
        const cloudData = buildUserData(cloudPlan, 'user-edited');

        const merged = mergeUserData(cloudData, guestData);
        expect(merged.nutritionPlanningOrigin).toBe('user-edited');
        expect(merged.nutritionPlanning?.weight).toBe(90);
        expect(merged.pendingConflicts?.nutritionPlanning).toBeUndefined();
    });

    // 3. Utente imposta valori uguali ai default (salvati intenzionalmente)
    it('3. Guest sets default values intentionally: acts as user-edited and promotes to cloud', () => {
        const guestPlan = createDefaultNutritionPlanning();
        const guestData = buildUserData(guestPlan, 'user-edited');

        const merged = mergeUserData(null, guestData);
        expect(merged.nutritionPlanningOrigin).toBe('user-edited');
        expect(merged.nutritionPlanning?.weight).toBe(80);
    });

    // 4. Modifica parziale di un solo campo
    it('4. Guest edits partially: origin becomes user-edited and promotes if cloud absent', () => {
        const guestPlan = { ...createDefaultNutritionPlanning(), weight: 85 };
        const guestData = buildUserData(guestPlan, 'user-edited');

        const merged = mergeUserData(null, guestData);
        expect(merged.nutritionPlanningOrigin).toBe('user-edited');
        expect(merged.nutritionPlanning?.weight).toBe(85);
    });

    // 5. Provenance missing: preserve non-default guest plans
    it('5. Plan without provenance is preserved as user-edited', () => {
        const guestPlan = { ...createDefaultNutritionPlanning(), weight: 88 };
        // Omit origin deliberately
        const guestData = { ...buildUserData(guestPlan, undefined), nutritionPlanningOrigin: undefined };

        const merged = mergeUserData(null, guestData);
        expect(merged.nutritionPlanningOrigin).toBe('user-edited');
        expect(merged.nutritionPlanning?.weight).toBe(88);
    });

    // 6. Provenance missing: default-shaped values may have been user-edited
    it('6. An unmarked default-shaped guest plan is kept as a conflict', () => {
        const guestPlan = createDefaultNutritionPlanning();
        const guestData = { ...buildUserData(guestPlan, undefined), nutritionPlanningOrigin: undefined };

        const cloudPlan = { ...createDefaultNutritionPlanning(), weight: 92 };
        const cloudData = buildUserData(cloudPlan, 'user-edited');

        const merged = mergeUserData(cloudData, guestData);
        expect(merged.nutritionPlanningOrigin).toBe('user-edited');
        expect(merged.nutritionPlanning?.weight).toBe(92);
        expect(merged.pendingConflicts?.nutritionPlanning?.weight).toBe(guestPlan.weight);
        expect(merged.pendingConflicts?.nutritionPlanning?.avgMacros).toEqual(guestPlan.avgMacros);
        expect(merged.pendingConflicts?.nutritionPlanning?.onBoost).toEqual(guestPlan.onBoost);
        expect(merged.pendingConflicts?.nutritionPlanning?.normocalorica).toEqual(guestPlan.normocalorica);
        // An absent block must stay absent: Zod must not manufacture
        // a zero-valued conflict merely by parsing the plan again.
        expect(merged.pendingConflicts?.nutritionPlanning?.offMacros).toBeUndefined();
        expect(merged.pendingConflicts?.nutritionPlanning?.onMacros).toBeUndefined();
    });

    // 7. Guest user-edited + cloud differente
    it('7. Guest user-edited + cloud different: Cloud wins, Guest stored in pendingConflicts', () => {
        const guestPlan = { ...createDefaultNutritionPlanning(), weight: 75 };
        const guestData = buildUserData(guestPlan, 'user-edited');

        const cloudPlan = { ...createDefaultNutritionPlanning(), weight: 85 };
        const cloudData = buildUserData(cloudPlan, 'user-edited');

        const merged = mergeUserData(cloudData, guestData);

        // Cloud wins active
        expect(merged.nutritionPlanningOrigin).toBe('user-edited');
        expect(merged.nutritionPlanning?.weight).toBe(85);

        // Guest stashed in pending conflicts
        expect(merged.pendingConflicts?.nutritionPlanning).toBeDefined();
        expect(merged.pendingConflicts?.nutritionPlanning?.weight).toBe(75);
    });

    // 8. Isolamento metadati (Zod non inquina il domain payload di NutritionPlanning)
    it('8. Metadata isolation: Zod parsing preserves structure', () => {
        const guestPlan = { ...createDefaultNutritionPlanning(), weight: 75 };
        const guestData = buildUserData(guestPlan, 'user-edited');

        const cloudPlan = { ...createDefaultNutritionPlanning(), weight: 85 };
        const cloudData = buildUserData(cloudPlan, 'user-edited');

        const merged = mergeUserData(cloudData, guestData);

        // Assert nutritionPlanning has no origins inside
        expect((merged.nutritionPlanning as any).nutritionPlanningOrigin).toBeUndefined();
        expect((merged.nutritionPlanning as any).pendingConflicts).toBeUndefined();
    });

    // Guest edited + cloud equals
    it('Guest user-edited + cloud equals: No conflict generated', () => {
        const guestPlan = { ...createDefaultNutritionPlanning(), weight: 75 };
        const guestData = buildUserData(guestPlan, 'user-edited');

        const cloudPlan = { ...createDefaultNutritionPlanning(), weight: 75 };
        const cloudData = buildUserData(cloudPlan, 'user-edited');

        const merged = mergeUserData(cloudData, guestData);

        expect(merged.nutritionPlanningOrigin).toBe('user-edited');
        expect(merged.nutritionPlanning?.weight).toBe(75);
        expect(merged.pendingConflicts?.nutritionPlanning).toBeUndefined();
    });
});

// Read real Documenti-root normalization through DB.loadCloudPayload, with only
// the remote Documenti documents stubbed. The transport mock is shared with CI.
describe('Current Documenti nutritionPlanningOrigin hydration', () => {
    const ownerRoot = 'users/test-user-id';
    const accountKey = new Uint8Array(32).fill(18);

    function seedRoot(origin: unknown, includeOrigin = true) {
        const business: Record<string, unknown> = {
            profile: { height: '180' },
            nutritionPlanning: { ...createDefaultNutritionPlanning(), weight: 90 },
        };
        if (includeOrigin) business.nutritionPlanningOrigin = origin;
        documentMockStore[ownerRoot] = sealCloudDocument(accountKey, 'test-user-id', '', business, {
            protocolVersion: 3,
            clock: {},
            fields: {},
            writer: { slot: 's00', replicaId: 'cloud-test', generation: 1, seq: 0 },
        });
    }

    beforeEach(() => {
        vi.clearAllMocks();
        seedRoot('user-edited');
    });

    it('R1. Documenti returns user-edited: real hydration preserves the explicit origin', async () => {
        const result = await DB.loadCloudPayload({ cloudKey: accountKey });
        expect(result?.data.nutritionPlanningOrigin).toBe('user-edited');
        expect(result?.data.nutritionPlanning?.weight).toBe(90);
        expect(result?.cloudDocuments.get('')?.nutritionPlanningOrigin).toBe('user-edited');
        expect(vi.mocked(getDocFromServer).mock.calls.some(([ref]) =>
            (ref as { path?: string }).path === ownerRoot,
        )).toBe(true);
    });

    it('R2. Documenti returns generated-default: real hydration preserves the explicit origin', async () => {
        seedRoot('generated-default');
        const result = await DB.loadCloudPayload({ cloudKey: accountKey });
        expect(result?.data.nutritionPlanningOrigin).toBe('generated-default');
        expect(result?.cloudDocuments.get('')?.nutritionPlanningOrigin).toBe('generated-default');
    });

    it('R3. Documenti root without origin: real hydration leaves origin undefined', async () => {
        seedRoot(undefined, false);
        const result = await DB.loadCloudPayload({ cloudKey: accountKey });
        expect(result?.data.nutritionPlanningOrigin).toBeUndefined();
        expect(result?.data.nutritionPlanning?.weight).toBe(90);
        expect(Object.hasOwn(result?.cloudDocuments.get('') ?? {}, 'nutritionPlanningOrigin')).toBe(false);
    });

    it('R4. Invalid Documenti origin fails closed rather than accepting a lossy normalized root', async () => {
        seedRoot('invalid_value');
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            await expect(DB.loadCloudPayload({ cloudKey: accountKey })).rejects.toThrow();
            expect(vi.mocked(getDocFromServer).mock.calls.some(([ref]) =>
                (ref as { path?: string }).path === ownerRoot,
            )).toBe(true);
        } finally {
            log.mockRestore();
        }
    });

    it('R5. Hydration merge uses rehydrated cloud origin, not just heuristic', () => {
        const defaultPlan = createDefaultNutritionPlanning();
        const cloudData = buildUserData(defaultPlan, 'user-edited');
        const guestData = buildUserData({ ...defaultPlan, weight: 70 }, 'user-edited');
        const merged = mergeUserData(cloudData, guestData);

        expect(merged.nutritionPlanning?.weight).toBe(defaultPlan.weight);
        expect(merged.pendingConflicts?.nutritionPlanning?.weight).toBe(70);
    });
});
