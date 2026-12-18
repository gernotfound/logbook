import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({ getCachedCatalog: catalogSource.read }));

import { clear, get } from 'idb-keyval';
import { readAuthenticatedCloudflareCheckpoint } from '../../../src/lib/sync/cloudReplicaCheckpoint';
import { stageCloudflareReplicaClaim } from '../../../src/lib/sync/cloudReplicaClaimRecovery';
import { stageCloudflareReplicaRetirement } from '../../../src/lib/sync/cloudReplicaRetirementRecovery';
import { adoptReplicaCheckpoint, initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { updateArchiveRecord } from '../../../src/lib/sync/secureArchiveRepository';
import { UserDataSchema } from '../../../src/lib/schema';
import { createAndMigrateVault } from '../../../src/lib/sync/secureArchiveMigration';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import type { CachedGlobalCatalog, UserData } from '../../../src/types';

const uid = 'a';
const owner = 'user:' + uid;
const storage = 'logbook:v2:' + owner;
const catalog: CachedGlobalCatalog = {
    manifest: { version: 'retirement-fixture', updatedAt: '2026-11-13T00:00:00.000Z',
        schemaVersion: 1, docRefs: { exercises: 'fixture/e', foods: 'fixture/f' },
        itemCounts: { exercises: 0, foods: 0 } },
    exercises: [], foods: [], cachedAt: 0,
};
const data = (height: number) =>
    UserDataSchema.parse({ profile: { height: String(height) } }) as unknown as UserData;

async function resetRetirementFixture(catalogRead: ReturnType<typeof vi.fn>): Promise<void> {
    await clear();
    lockAllVaults();
    localStorage.clear();
    vi.stubGlobal('navigator', { locks: {
        request: async (_name: string, _opts: unknown, callback: () => Promise<unknown>) => callback(),
    } });
    localStorage.setItem('logbook:v2:' + owner + ':health-consent-generation', '1');
    catalogRead.mockReset().mockResolvedValue(catalog);
    await createAndMigrateVault(owner);
    await initializeLocal(owner, data(170));
}
function cleanupRetirementFixture(): void {
    lockAllVaults();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
}

async function stagedRetirement() {
    const now = Date.now();
    const target = {
        slot: 's02', replicaId: 'expired-synthetic-device', generation: 1,
        leaseUntilMs: now - 600000, checkpointAtMs: now - 86400000,
    };
    const control = {
        uid, revision: 0, fenceEpoch: 5, consentRevision: 1,
        replicas: {
            s02: { ...target, status: 'active' as const,
                lastSeq: 8, checkpointClock: { s00: 4 } },
        },
    };
    const intent = await stageCloudflareReplicaRetirement(owner, control, target, () => true);
    return { control, intent };
}

beforeEach(() => resetRetirementFixture(catalogSource.read));
afterEach(cleanupRetirementFixture);

describe('archive guards for a historical retirement record', () => {
    it('blocks simultaneous claim and checkpoint mutation while retirement is unresolved', async () => {
        const { control } = await stagedRetirement();
        const sealed = await get(storage);
        const verified = await readAuthenticatedCloudflareCheckpoint(
            async () => ({ revision: 0, fenceEpoch: 5, consentRevision: 1, documents: [] }),
            uid, new Uint8Array(32).fill(5), 1, () => true,
        );
        await expect(stageCloudflareReplicaClaim(owner, verified, control, 'new-device-id', () => true))
            .rejects.toThrow('Claim D1 non installabile');
        await expect(adoptReplicaCheckpoint(owner, {
            identity: { slot: 's00', replicaId: 'new-device-id', generation: 1,
                leaseUntilMs: Date.now() + 86400000, checkpointAtMs: Date.now() },
            baseSeq: 0,
        }, { clock: {}, syncMetaByDocument: {} }))
            .rejects.toThrow('Intento D1');
        expect(await get(storage)).toBe(sealed);
    });

    it('rejects invalid retirement intent from the encrypted archive without erasing the original', async () => {
        const { intent } = await stagedRetirement();
        const original = await get(storage);
        await updateArchiveRecord<unknown>(owner, raw => {
            const saved = raw as { cloudflareReplicaRetirement: {
                replica: { slot: string; replicaId: string; generation: number };
            } };
            return { ...saved, cloudflareReplicaRetirement: { ...saved.cloudflareReplicaRetirement,
                replica: { ...saved.cloudflareReplicaRetirement.replica, slot: 's99' } } };
        });
        const tamperedCiphertext = await get(storage);
        expect(tamperedCiphertext).toMatch(/^tlb-sealed:v1:/);
        expect(tamperedCiphertext).not.toBe(original);
        expect(JSON.stringify(tamperedCiphertext)).not.toContain(intent.replica.replicaId);

        await expect(readLocal(owner)).rejects.toThrow('Intento retirement D1 non valido');
        expect(await get(storage)).toBe(tamperedCiphertext);
    });
});
