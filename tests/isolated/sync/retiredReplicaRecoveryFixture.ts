import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { clear, get } from 'idb-keyval';
import { LEGAL_VERSIONS } from '../../../src/lib/legalVersions';
import { UserDataSchema } from '../../../src/lib/schema';
import type { CachedGlobalCatalog, UserData } from '../../../src/types';
import { readAuthenticatedCloudflareCheckpoint } from '../../../src/lib/sync/cloudReplicaCheckpoint';
import { sealCloudDocument } from '../../../src/lib/sync/cloudDocumentCipher';
import type { CloudReplicaControlSnapshot } from '../../../src/lib/sync/cloudReplicaTransport';
import { projectDocuments } from '../../../src/lib/sync/documentProjection';
import { adoptReplicaCheckpoint, commitLocal, initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { validateLocalEnvelope } from '../../../src/lib/sync/localEnvelopeValidation';
import { preflightRetiredReplicaRecovery } from '../../../src/lib/sync/retiredReplicaRecoveryPreflight';
import { createAndMigrateVault } from '../../../src/lib/sync/secureArchiveMigration';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import { updateArchiveRecord } from '../../../src/lib/sync/secureArchiveRepository';
import { diffDocuments } from '../../../src/lib/sync/semanticProjection';
import type { SyncMeta } from '../../../src/lib/sync/semanticProjection';
import { fieldKey } from '../../../src/lib/sync/semanticProjection/metadata';

export const uid = 'k_' + 'A'.repeat(43);
export const owner = `user:${uid}`;
export const storageKey = `logbook:v2:${owner}`;
export const expectedFrontier = { consentRevision: 1, fenceEpoch: 5 };
export const accountKey = new Uint8Array(32).fill(31);
export const replica = { slot: 's03', replicaId: 'old-device-replica', generation: 2,
    leaseUntilMs: Date.now() + 86_400_000, checkpointAtMs: Date.now() };
export const legal = { hasAcceptedTerms: true, hasAcceptedHealthData: true,
    acceptedAt: '2026-11-16T00:00:00.000Z',
    privacyVersion: LEGAL_VERSIONS.privacy, termsVersion: LEGAL_VERSIONS.terms };
export const data = (height: number) => UserDataSchema.parse({ profile: { height: String(height) },
    legalConsent: legal }) as unknown as UserData;
export const emptyMeta: SyncMeta = { protocolVersion: 3, clock: {}, fields: {},
    writer: { slot: replica.slot, replicaId: replica.replicaId,
        generation: replica.generation, seq: 0, consentRevision: 1 } };
export const catalog = {
    manifest: { version: 'preflight-fixture', updatedAt: '2026-11-16T00:00:00.000Z',
        schemaVersion: 1, docRefs: { exercises: 'fixture/e', foods: 'fixture/f' },
        itemCounts: { exercises: 0, foods: 0 } },
    exercises: [], foods: [], cachedAt: 0,
} as CachedGlobalCatalog;
export const control = (entry: Partial<CloudReplicaControlSnapshot['replicas']['s03']> = {}) => ({
    uid, revision: 8, fenceEpoch: 5, consentRevision: 1,
    replicas: { s03: { ...replica, status: 'retired' as const, lastSeq: 0, checkpointClock: {}, ...entry } },
});
export async function checkpoint(business = projectDocuments(data(170), catalog).get('')!,
    meta: SyncMeta = emptyMeta, ownerUid = uid) {
    const encrypted = sealCloudDocument(accountKey, ownerUid, '', business, meta);
    return readAuthenticatedCloudflareCheckpoint(async () => ({
        revision: 8, fenceEpoch: 5, consentRevision: 1,
        documents: [{ path: '', revision: 8, document: encrypted }],
    }), uid, accountKey, 1, () => true);
}

type CompetingVersionsFixture = {
    baseline: UserData;
    desired: UserData;
    remote: UserData;
    changedPath: string[];
    withoutStamp?: boolean;
};
export async function competingEntitySources({ baseline, desired, remote, changedPath, withoutStamp = false }: CompetingVersionsFixture) {
    const saved = (await readLocal(owner))!;
    const seq = saved.actorSeq + 1;
    const before = projectDocuments(baseline, catalog);
    const mine = projectDocuments(desired, catalog);
    const pending = diffDocuments(before, mine, saved.actorId, seq, { ...saved.clock, [saved.actorId]: seq });
    expect(pending.length).toBeGreaterThan(0);
    const local = validateLocalEnvelope({ ...saved, baseline, data: desired,
        actorSeq: seq, clock: { ...saved.clock, [saved.actorId]: seq }, pending,
        syncMetaByDocument: Object.fromEntries([...before.keys()].map(path => [path, emptyMeta])),
    }, owner)!;
    const peer = projectDocuments(remote, catalog);
    const changedDocument = changedPath[0];
    const changedField = changedPath.slice(1);
    const changedMeta: SyncMeta = { ...emptyMeta, clock: { s01: 1 }, fields: withoutStamp ? {} : {
        [fieldKey(changedField)]: { actorId: 's01', seq: 1, clock: { s01: 1 } },
    }, writer: { slot: 's01', replicaId: 'peer-device', generation: 1, seq: 1, consentRevision: 1 } };
    const cloud = await readAuthenticatedCloudflareCheckpoint(async () => ({
        revision: 8, fenceEpoch: 5, consentRevision: 1,
        documents: [...peer].map(([path, business]) => ({ path, revision: 8,
            document: sealCloudDocument(accountKey, uid, path, business,
                path === changedDocument ? changedMeta : emptyMeta) })),
    }), uid, accountKey, 1, () => true);
    const sealed = await get(storageKey);
    const outcome = preflightRetiredReplicaRecovery(uid, local, cloud, control(), catalog);
    expect(await get(storageKey)).toBe(sealed);
    return { outcome, local, cloud };
}
export async function competingEntityPreflight(options: CompetingVersionsFixture) {
    return (await competingEntitySources(options)).outcome;
}

export function registerRetiredReplicaRecoveryFixture(catalogSource: { read: ReturnType<typeof vi.fn> }) {
    beforeEach(async () => {
        await clear();
        lockAllVaults();
        localStorage.clear();
        vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown,
            callback: () => Promise<unknown>) => callback() } });
        catalogSource.read.mockReset().mockResolvedValue(catalog);
        await createAndMigrateVault(owner);
        await initializeLocal(owner, data(170));
        await updateArchiveRecord<unknown>(owner, raw => ({
            ...(raw as Record<string, unknown>), consentRevision: 1,
        }));
        await adoptReplicaCheckpoint(owner, { identity: replica, baseSeq: 0 }, {
            clock: {}, syncMetaByDocument: { '': emptyMeta },
        });
        await commitLocal(owner, data(171), data(170));
    });
    afterEach(() => {
        lockAllVaults();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });
}
