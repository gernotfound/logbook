import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({ getCachedCatalog: catalogSource.read }));
vi.mock('../../fixtures/accountReplica/accountClient', () => { throw Error('Recovery preflight must not load Account'); });
import { get } from 'idb-keyval';
import { UserDataSchema } from '../../../src/lib/schema';
import type { UserData } from '../../../src/types';
import { readAuthenticatedCloudflareCheckpoint } from '../../../src/lib/sync/cloudReplicaCheckpoint';
import { sealCloudDocument } from '../../../src/lib/sync/cloudDocumentCipher';
import { projectDocuments } from '../../../src/lib/sync/documentProjection';
import { readLocal } from '../../../src/lib/sync/localRepository';
import { validateLocalEnvelope } from '../../../src/lib/sync/localEnvelopeValidation';
import { preflightRetiredReplicaRecovery } from '../../../src/lib/sync/retiredReplicaRecoveryPreflight';
import { REPLICA_CLOCK_SKEW_MARGIN_MS } from '../../../src/lib/sync/replicaProtocol';
import { updateArchiveRecord } from '../../../src/lib/sync/secureArchiveRepository';
import { applySemanticOperations, diffDocuments } from '../../../src/lib/sync/semanticProjection';
import type { SyncMeta } from '../../../src/lib/sync/semanticProjection';
import { fieldKey } from '../../../src/lib/sync/semanticProjection/metadata';
import { registerRetiredReplicaRecoveryFixture, uid, owner, storageKey, accountKey, replica, legal, data, emptyMeta, catalog, control, checkpoint } from './retiredReplicaRecoveryFixture';

registerRetiredReplicaRecoveryFixture(catalogSource);

describe('retired replica recovery preflight, no mutation or new causal identity', () => {
    it('never promotes a live original slot or an apparent lost ACK to a new writer', async () => {
        const local = (await readLocal(owner))!;
        expect(preflightRetiredReplicaRecovery(uid, local, await checkpoint(),
            control({ status: 'active', leaseUntilMs: Date.now() + 3600000 }), catalog))
            .toEqual({ kind: 'reconciliation-required', reason: 'replica-active' });
        expect(preflightRetiredReplicaRecovery(uid, local, await checkpoint(),
            control({ lastSeq: local.pending[0].seq }), catalog))
            .toEqual({ kind: 'reconciliation-required', reason: 'possible-lost-ack' });
    });

    it('keeps lost-ACK uncertainty after a slot is reused with an inherited sequence', async () => {
        const local = (await readLocal(owner))!;
        const sealed = await get(storageKey);
        const cloud = await checkpoint();
        for (const status of ['active', 'retired'] as const) {
            expect(preflightRetiredReplicaRecovery(uid, local, cloud, control({
                replicaId: 'new-device', generation: replica.generation + 1,
                status, lastSeq: local.pending[0].seq,
            }), catalog)).toEqual({ kind: 'reconciliation-required', reason: 'possible-lost-ack' });
        }
        expect(await get(storageKey)).toBe(sealed);
    });

    it('respects the D1 membership grace at the nominal lease boundary without permitting replay', async () => {
        const local = (await readLocal(owner))!;
        const cloud = await checkpoint();
        const nowMs = Date.now();
        for (const leaseUntilMs of [nowMs, nowMs - 60_000,
            nowMs - REPLICA_CLOCK_SKEW_MARGIN_MS]) {
            expect(preflightRetiredReplicaRecovery(uid, local, cloud,
                control({ status: 'active', leaseUntilMs }), catalog, nowMs))
                .toEqual({ kind: 'reconciliation-required', reason: 'replica-active' });
        }
        expect(preflightRetiredReplicaRecovery(uid, local, cloud, control({
            status: 'active', leaseUntilMs: nowMs - REPLICA_CLOCK_SKEW_MARGIN_MS - 1,
        }), catalog, nowMs)).toEqual({ kind: 'baseline-unchanged',
            pendingOperations: local.pending.length, cloudRevision: 8 });
        // An explicitly retired incarnation never inherits the active grace.
        expect(preflightRetiredReplicaRecovery(uid, local, cloud, control({
            status: 'retired', leaseUntilMs: nowMs + 60_000,
        }), catalog, nowMs).kind).toBe('baseline-unchanged');
    });

    it('accepts a monotone replacement only as a provisional unchanged baseline', async () => {
        const local = (await readLocal(owner))!;
        const cloud = await checkpoint();
        expect(preflightRetiredReplicaRecovery(uid, local, cloud,
            control({ replicaId: 'replacement', generation: 3, status: 'active' }), catalog))
            .toEqual({ kind: 'baseline-unchanged', pendingOperations: local.pending.length,
                cloudRevision: 8 });
    });

    it('rejects missing, regressed or contradictory lineage without changing encrypted pending', async () => {
        const local = (await readLocal(owner))!;
        const sealed = await get(storageKey);
        const cloud = await checkpoint();
        for (const register of [
            { ...control(), replicas: {} },
            control({ replicaId: 'other-same-generation' }),
            control({ replicaId: 'old-generation', generation: 1 }),
        ]) {
            expect(preflightRetiredReplicaRecovery(uid, local, cloud, register, catalog))
                .toEqual({ kind: 'reconciliation-required', reason: 'unverifiable-lineage' });
        }
        expect(await get(storageKey)).toBe(sealed);
        expect(await readLocal(owner)).toEqual(local);
    });

    it('rejects a reused replica ID in a newer generation, forbidden by the D1 history ledger', async () => {
        const local = (await readLocal(owner))!;
        const sealed = await get(storageKey);
        expect(preflightRetiredReplicaRecovery(uid, local, await checkpoint(), control({
            generation: replica.generation + 1,
        }), catalog)).toEqual({ kind: 'reconciliation-required', reason: 'unverifiable-lineage' });
        expect(await get(storageKey)).toBe(sealed);
    });

    it('requires the slot counter to cover the already authenticated baseline frontier', async () => {
        const original = (await readLocal(owner))!;
        const sealed = await get(storageKey);
        for (const meta of [
            { ...emptyMeta, clock: { s03: 2 }, writer: { ...emptyMeta.writer!, seq: 2 } },
            { ...emptyMeta, clock: { s03: 1 }, writer: { ...emptyMeta.writer!, seq: 2 } },
        ] satisfies SyncMeta[]) {
            const local = validateLocalEnvelope({
                ...original,
                actorSeq: 3, clock: { s03: 3 },
                pending: original.pending.map(operation => ({
                    ...operation, seq: 3, clock: { s03: 3 },
                })),
                syncMetaByDocument: { '': meta },
            }, owner)!;
            const cloud = await checkpoint(undefined, meta);

            expect(preflightRetiredReplicaRecovery(uid, local, cloud,
                control({ lastSeq: 1 }), catalog)).toEqual({
                kind: 'reconciliation-required', reason: 'unverifiable-lineage',
            });
            expect(preflightRetiredReplicaRecovery(uid, local, cloud,
                control({ lastSeq: 2 }), catalog)).toEqual({
                kind: 'baseline-unchanged', pendingOperations: local.pending.length, cloudRevision: 8,
            });
        }
        expect(await get(storageKey)).toBe(sealed);
    });

    it('rejects owner/fence mismatch, bad ciphertext and unfinished mutation before recovery', async () => {
        const local = (await readLocal(owner))!;
        const cloud = await checkpoint();
        expect(() => preflightRetiredReplicaRecovery(uid, local, cloud,
            { ...control(), uid: 'another-owner' }, catalog)).toThrow();
        expect(() => preflightRetiredReplicaRecovery(uid, local, cloud,
            { ...control(), revision: 9 }, catalog)).toThrow();
        await expect(checkpoint(undefined, emptyMeta, 'different-owner')).rejects.toThrow();
        await updateArchiveRecord<unknown>(owner, raw => ({ ...(raw as Record<string, unknown>),
            cloudflareReplicaClaim: {
                mutationId: 'held-mutation-id-123', expectedRevision: 8, expectedFenceEpoch: 5,
                consentRevision: 1, candidateReplicaId: 'another-device', currentReplica: {
                    slot: replica.slot, replicaId: replica.replicaId, generation: replica.generation,
                }, checkpointClock: {},
            },
        }));
        expect(preflightRetiredReplicaRecovery(uid, (await readLocal(owner))!, cloud, control(), catalog))
            .toEqual({ kind: 'reconciliation-required', reason: 'transition' });
    });

    it('rejects a locally altered result that no longer replays from the authenticated base', async () => {
        const local = (await readLocal(owner))!;
        const changed = { ...local, data: data(172) };
        expect(preflightRetiredReplicaRecovery(uid, changed, await checkpoint(), control(), catalog))
            .toEqual({ kind: 'reconciliation-required', reason: 'local-replay-diverged' });
    });

    it('refuses to attribute a corrupt offline journal to a cloud conflict even when both copies changed', async () => {
        const original = (await readLocal(owner))!;
        const sealed = await get(storageKey);
        const changedLocal = { ...original, data: data(172) };
        const changedRemote = projectDocuments(data(173), catalog).get('')!;
        const cloudMeta: SyncMeta = { ...emptyMeta, clock: { s01: 1 }, fields: {
            [fieldKey(['profile', 'height'])]: { actorId: 's01', seq: 1, clock: { s01: 1 } },
        } };
        const cloud = await checkpoint(changedRemote, cloudMeta);

        expect(preflightRetiredReplicaRecovery(uid, changedLocal, cloud, control(), catalog))
            .toEqual({ kind: 'reconciliation-required', reason: 'local-replay-diverged' });
        expect(preflightRetiredReplicaRecovery(uid, original, cloud, control(), catalog))
            .toEqual({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
                changedCloudFieldStamps: 1, pendingWithOverlappingCloudStamps: 1,
                unclassifiedDocuments: 0, entitiesWithCompetingVersions: 0,
            } });
        expect(await get(storageKey)).toBe(sealed);
    });

    it('does not let a disjoint causal stamp conceal an unstamped edit of the pending field', async () => {
        const local = (await readLocal(owner))!;
        const remote = UserDataSchema.parse({ profile: { height: '173', gender: 'other' },
            legalConsent: legal }) as unknown as UserData;
        const meta: SyncMeta = { ...emptyMeta, clock: { s01: 1 }, fields: {
            [fieldKey(['profile', 'gender'])]: { actorId: 's01', seq: 1, clock: { s01: 1 } },
        } };
        expect(preflightRetiredReplicaRecovery(uid, local,
            await checkpoint(projectDocuments(remote, catalog).get('')!, meta), control(), catalog))
            .toEqual({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
                changedCloudFieldStamps: 1, pendingWithOverlappingCloudStamps: 0,
                unclassifiedDocuments: 1, entitiesWithCompetingVersions: 0,
            } });
    });

    it('counts unstamped changes alongside a stamped conflict, not just the stamped field', async () => {
        const local = (await readLocal(owner))!;
        const remote = UserDataSchema.parse({ profile: { height: '173', gender: 'other' },
            legalConsent: legal }) as unknown as UserData;
        const meta: SyncMeta = { ...emptyMeta, clock: { s01: 1 }, fields: {
            [fieldKey(['profile', 'height'])]: { actorId: 's01', seq: 1, clock: { s01: 1 } },
        } };
        expect(preflightRetiredReplicaRecovery(uid, local,
            await checkpoint(projectDocuments(remote, catalog).get('')!, meta), control(), catalog))
            .toEqual({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
                changedCloudFieldStamps: 1, pendingWithOverlappingCloudStamps: 1,
                unclassifiedDocuments: 1, entitiesWithCompetingVersions: 0,
            } });
    });

    it('treats an extra causal frontier without a field witness as unclassified', async () => {
        const local = (await readLocal(owner))!;
        const remote = UserDataSchema.parse({ profile: { height: '170', gender: 'other' },
            legalConsent: legal }) as unknown as UserData;
        const meta: SyncMeta = { ...emptyMeta, clock: { s01: 1, s02: 3 }, fields: {
            [fieldKey(['profile', 'gender'])]: { actorId: 's01', seq: 1, clock: { s01: 1 } },
        } };
        expect(preflightRetiredReplicaRecovery(uid, local,
            await checkpoint(projectDocuments(remote, catalog).get('')!, meta), control(), catalog))
            .toEqual({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
                changedCloudFieldStamps: 1, pendingWithOverlappingCloudStamps: 0,
                unclassifiedDocuments: 1, entitiesWithCompetingVersions: 0,
            } });
    });

    it('does not classify a lost causal field stamp as explained by a matching document clock', async () => {
        const original = (await readLocal(owner))!;
        const previousMeta: SyncMeta = { ...emptyMeta, clock: { s01: 1 }, fields: {
            [fieldKey(['profile', 'height'])]: { actorId: 's01', seq: 1, clock: { s01: 1 } },
        } };
        const local = validateLocalEnvelope({ ...original, clock: { ...original.clock, s01: 1 },
            syncMetaByDocument: { '': previousMeta },
        }, owner)!;
        const cloud = await checkpoint(undefined, { ...previousMeta, fields: {} });
        const sealed = await get(storageKey);
        expect(preflightRetiredReplicaRecovery(uid, local, cloud, control(), catalog))
            .toEqual({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
                changedCloudFieldStamps: 1, pendingWithOverlappingCloudStamps: 1,
                unclassifiedDocuments: 1, entitiesWithCompetingVersions: 0,
            } });
        expect(await get(storageKey)).toBe(sealed);
    });

    it('does not let another valid stamp conceal the loss of a previous causal witness', async () => {
        const original = (await readLocal(owner))!;
        const previousMeta: SyncMeta = { ...emptyMeta, clock: { s01: 1 }, fields: {
            [fieldKey(['profile', 'height'])]: { actorId: 's01', seq: 1, clock: { s01: 1 } },
        } };
        const local = validateLocalEnvelope({ ...original, clock: { ...original.clock, s01: 1 },
            syncMetaByDocument: { '': previousMeta },
        }, owner)!;
        const remote = UserDataSchema.parse({ profile: { height: '170', gender: 'other' },
            legalConsent: legal }) as unknown as UserData;
        const cloudMeta: SyncMeta = { ...emptyMeta, clock: { s01: 1, s02: 1 }, fields: {
            [fieldKey(['profile', 'gender'])]: { actorId: 's02', seq: 1, clock: { s02: 1 } },
        } };
        expect(preflightRetiredReplicaRecovery(uid, local,
            await checkpoint(projectDocuments(remote, catalog).get('')!, cloudMeta), control(), catalog))
            .toEqual({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
                changedCloudFieldStamps: 2, pendingWithOverlappingCloudStamps: 1,
                unclassifiedDocuments: 1, entitiesWithCompetingVersions: 0,
            } });
    });

    it('does not hide an ignored nutrition total behind another valid monthly field stamp', async () => {
        const original = (await readLocal(owner))!;
        const baseline = UserDataSchema.parse({ ...data(170), nutrition: {
            '2026-11-13': { date: '2026-11-13', weight: 70, kcal: 0 },
        } }) as unknown as UserData;
        const desired = UserDataSchema.parse({ ...baseline, profile: { height: '171' } }) as unknown as UserData;
        const pending = diffDocuments(projectDocuments(baseline, catalog), projectDocuments(desired, catalog),
            original.actorId, original.actorSeq, original.clock);
        const local = validateLocalEnvelope({ ...original, baseline, data: desired, pending,
            syncMetaByDocument: { ...original.syncMetaByDocument, 'nutrition_months/2026-11': emptyMeta },
        }, owner)!;
        const expected = projectDocuments(local.data, catalog);
        const actual = applySemanticOperations(projectDocuments(local.baseline, catalog),
            local.pending, local.syncMetaByDocument).documents;
        expect([...actual]).toEqual([...expected]);
        const remote = UserDataSchema.parse({ ...baseline, nutrition: {
            '2026-11-13': { date: '2026-11-13', weight: 71, kcal: 101 },
        } }) as unknown as UserData;
        const documents = projectDocuments(remote, catalog);
        const monthMeta: SyncMeta = { ...emptyMeta, clock: { s01: 1 }, fields: {
            [fieldKey(['2026-11-13', 'weight'])]: { actorId: 's01', seq: 1, clock: { s01: 1 } },
        } };
        const cloud = await readAuthenticatedCloudflareCheckpoint(async () => ({
            revision: 8, fenceEpoch: 5, consentRevision: 1, documents: [
                { path: '', revision: 8,
                    document: sealCloudDocument(accountKey, uid, '', documents.get('')!, emptyMeta) },
                { path: 'nutrition_months/2026-11', revision: 8,
                    document: sealCloudDocument(accountKey, uid, 'nutrition_months/2026-11',
                        documents.get('nutrition_months/2026-11')!, monthMeta) },
            ],
        }), uid, accountKey, 1, () => true);
        expect(preflightRetiredReplicaRecovery(uid, local, cloud, control(), catalog))
            .toEqual({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
                changedCloudFieldStamps: 1, pendingWithOverlappingCloudStamps: 0,
                unclassifiedDocuments: 1, entitiesWithCompetingVersions: 0,
            } });
    });

    it('classifies ignored totals when a stamped nutrition day is newly created', async () => {
        const original = (await readLocal(owner))!;
        const baseline = UserDataSchema.parse({ ...data(170), nutrition: {
            '2026-11-12': { date: '2026-11-12', weight: 70, kcal: 0 },
        } }) as unknown as UserData;
        const desired = UserDataSchema.parse({
            ...baseline, profile: { height: '171' },
        }) as unknown as UserData;
        const pending = diffDocuments(projectDocuments(baseline, catalog), projectDocuments(desired, catalog),
            original.actorId, original.actorSeq, original.clock);
        const local = validateLocalEnvelope({ ...original, baseline, data: desired, pending,
            syncMetaByDocument: { ...original.syncMetaByDocument, 'nutrition_months/2026-11': emptyMeta },
        }, owner)!;
        const remote = UserDataSchema.parse({ ...baseline, nutrition: {
            ...baseline.nutrition,
            '2026-11-13': { date: '2026-11-13', weight: 71, kcal: 101 },
        } }) as unknown as UserData;
        const documents = projectDocuments(remote, catalog);
        const monthMeta: SyncMeta = { ...emptyMeta, clock: { s01: 1 }, fields: {
            [fieldKey(['2026-11-13'])]: { actorId: 's01', seq: 1, clock: { s01: 1 } },
        } };
        const cloud = await readAuthenticatedCloudflareCheckpoint(async () => ({
            revision: 8, fenceEpoch: 5, consentRevision: 1, documents: [
                { path: '', revision: 8,
                    document: sealCloudDocument(accountKey, uid, '', documents.get('')!, emptyMeta) },
                { path: 'nutrition_months/2026-11', revision: 8,
                    document: sealCloudDocument(accountKey, uid, 'nutrition_months/2026-11',
                        documents.get('nutrition_months/2026-11')!, monthMeta) },
            ],
        }), uid, accountKey, 1, () => true);
        expect(preflightRetiredReplicaRecovery(uid, local, cloud, control(), catalog))
            .toEqual({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
                changedCloudFieldStamps: 1, pendingWithOverlappingCloudStamps: 0,
                unclassifiedDocuments: 1, entitiesWithCompetingVersions: 0,
            } });
    });

});
