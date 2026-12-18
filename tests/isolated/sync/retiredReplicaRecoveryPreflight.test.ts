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
import { preflightRetiredReplicaRecovery } from '../../../src/lib/sync/retiredReplicaRecoveryPreflight';
import type { SyncMeta } from '../../../src/lib/sync/semanticProjection';
import { fieldKey } from '../../../src/lib/sync/semanticProjection/metadata';
import { registerRetiredReplicaRecoveryFixture, uid, owner, storageKey, accountKey, replica, legal, data, emptyMeta, catalog, control, checkpoint, competingEntityPreflight } from './retiredReplicaRecoveryFixture';

registerRetiredReplicaRecoveryFixture(catalogSource);

describe('retired replica recovery preflight, no mutation or new causal identity', () => {
    it('distinguishes a matching authenticated cloud baseline from permission to replay', async () => {
        const sealed = await get(storageKey);
        const local = (await readLocal(owner))!;
        expect(local.pending.length).toBeGreaterThan(0);
        const result = preflightRetiredReplicaRecovery(uid, local, await checkpoint(), control(), catalog);
        expect(result).toEqual({ kind: 'baseline-unchanged', cloudRevision: 8,
            pendingOperations: local.pending.length });
        expect(await get(storageKey)).toBe(sealed);
        expect((await readLocal(owner))?.replica).toEqual(replica);
    });

    it('rejects an unchanged business value with a newer causal stamp (ABA)', async () => {
        const meta: SyncMeta = { ...emptyMeta, clock: { s01: 4 }, fields: {} };
        expect(preflightRetiredReplicaRecovery(uid, (await readLocal(owner))!,
            await checkpoint(undefined, meta), control(), catalog)).toEqual({
            kind: 'reconciliation-required', reason: 'cloud-diverged',
            evidence: { changedCloudFieldStamps: 0,
                pendingWithOverlappingCloudStamps: 0, unclassifiedDocuments: 1, entitiesWithCompetingVersions: 0 },
        });
    });

    it('treats a writer-only metadata change as unclassified instead of evidence of independence', async () => {
        const meta: SyncMeta = { ...emptyMeta, writer: { ...emptyMeta.writer!, seq: 1 } };
        expect(preflightRetiredReplicaRecovery(uid, (await readLocal(owner))!,
            await checkpoint(undefined, meta), control(), catalog)).toEqual({
            kind: 'reconciliation-required', reason: 'cloud-diverged',
            evidence: { changedCloudFieldStamps: 0,
                pendingWithOverlappingCloudStamps: 0, unclassifiedDocuments: 1, entitiesWithCompetingVersions: 0 },
        });
    });

    it('detects a remote business conflict without reducing it to local-last-write', async () => {
        expect(preflightRetiredReplicaRecovery(uid, (await readLocal(owner))!,
            await checkpoint(projectDocuments(data(173), catalog).get('')!), control(), catalog))
            .toEqual({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
                changedCloudFieldStamps: 0, pendingWithOverlappingCloudStamps: 0,
                unclassifiedDocuments: 1, entitiesWithCompetingVersions: 0,
            } });
    });

    it('counts same-field and ancestor causal overlap without selecting a winner or revealing values', async () => {
        const local = (await readLocal(owner))!;
        expect(local.pending.some(op => op.path.join('/') === 'profile/height')).toBe(true);
        for (const path of [['profile', 'height'], ['profile']]) {
            const meta: SyncMeta = { ...emptyMeta, clock: { s01: 1 }, fields: {
                [fieldKey(path)]: { actorId: 's01', seq: 1, clock: { s01: 1 } },
            } };
            const original = await get(storageKey);
            const result = preflightRetiredReplicaRecovery(uid, local,
                await checkpoint(projectDocuments(data(173), catalog).get('')!, meta), control(), catalog);
            expect(result).toEqual({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
                changedCloudFieldStamps: 1, pendingWithOverlappingCloudStamps: 1,
                unclassifiedDocuments: 0, entitiesWithCompetingVersions: 0,
            } });
            expect(await get(storageKey)).toBe(original);
        }
    });

    it('detects competing versions of the same nutrition day despite disjoint field stamps', async () => {
        const baseline = UserDataSchema.parse({ ...data(170), nutrition: {
            '2026-11-13': { date: '2026-11-13', weight: 70, sleepHours: '07:00' },
        } }) as unknown as UserData;
        const desired = UserDataSchema.parse({ ...baseline, nutrition: {
            '2026-11-13': { ...baseline.nutrition!['2026-11-13'], weight: 71 },
        } }) as unknown as UserData;
        const remote = UserDataSchema.parse({ ...baseline, nutrition: {
            '2026-11-13': { ...baseline.nutrition!['2026-11-13'], sleepHours: '08:00' },
        } }) as unknown as UserData;
        const outcome = await competingEntityPreflight({ baseline, desired, remote,
            changedPath: ['nutrition_months/2026-11', '2026-11-13', 'sleepHours'] });
        expect(outcome).toMatchObject({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
            changedCloudFieldStamps: 1, pendingWithOverlappingCloudStamps: 0,
            unclassifiedDocuments: 0, entitiesWithCompetingVersions: 1,
        } });
    });

    it('detects a competing workout version despite independent edited fields', async () => {
        const workout = { id: 'session-1', date: '2026-11-13', sessionNote: 'prima',
            exercises: [{ id: 'row-1', exId: 'bench', sets: [{ id: 'set-1', kg: '40', reps: '8' }] }] };
        const baseline = UserDataSchema.parse({ ...data(170), history: [workout] }) as unknown as UserData;
        const desired = UserDataSchema.parse({ ...baseline, history: [{ ...workout, sessionNote: 'locale' }] }) as unknown as UserData;
        const remote = UserDataSchema.parse({ ...baseline, history: [{ ...workout, exercises: [
            { ...workout.exercises[0], sets: [{ id: 'set-1', kg: '45', reps: '8' }] },
        ] }] }) as unknown as UserData;
        const outcome = await competingEntityPreflight({ baseline, desired, remote,
            changedPath: ['history_months/2026-11', 'session-1', 'exercises'] });
        expect(outcome).toMatchObject({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
            pendingWithOverlappingCloudStamps: 0, entitiesWithCompetingVersions: 1,
        } });
    });

    it('follows a workout ID across months instead of hiding a date move as independent', async () => {
        const workout = { id: 'session-move', date: '2026-11-13', sessionNote: 'base', exercises: [] };
        const baseline = UserDataSchema.parse({ ...data(170), history: [workout] }) as unknown as UserData;
        const desired = UserDataSchema.parse({ ...baseline, history: [
            { ...workout, sessionNote: 'locale' },
        ] }) as unknown as UserData;
        const remote = UserDataSchema.parse({ ...baseline, history: [
            { ...workout, date: '2026-12-01' },
        ] }) as unknown as UserData;
        const outcome = await competingEntityPreflight({ baseline, desired, remote,
            changedPath: ['history_months/2026-12', 'session-move'] });
        expect(outcome).toMatchObject({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
            entitiesWithCompetingVersions: 1,
        } });
    });

    it('does not invent two business versions when both devices reached the same value', async () => {
        const baseline = UserDataSchema.parse({ ...data(170), nutrition: {
            '2026-11-13': { date: '2026-11-13', weight: 70 },
        } }) as unknown as UserData;
        const same = UserDataSchema.parse({ ...baseline, nutrition: {
            '2026-11-13': { date: '2026-11-13', weight: 71 },
        } }) as unknown as UserData;
        const outcome = await competingEntityPreflight({ baseline, desired: same, remote: same,
            changedPath: ['nutrition_months/2026-11', '2026-11-13', 'weight'] });
        expect(outcome).toMatchObject({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
            entitiesWithCompetingVersions: 0,
        } });
    });

    it('counts a remote deletion of the edited day even without a surviving stamp', async () => {
        const baseline = UserDataSchema.parse({ ...data(170), nutrition: {
            '2026-11-13': { date: '2026-11-13', weight: 70 },
        } }) as unknown as UserData;
        const desired = UserDataSchema.parse({ ...baseline, nutrition: {
            '2026-11-13': { date: '2026-11-13', weight: 71 },
        } }) as unknown as UserData;
        const remote = UserDataSchema.parse({ ...baseline, nutrition: {} }) as unknown as UserData;
        const outcome = await competingEntityPreflight({ baseline, desired, remote,
            changedPath: ['nutrition_months/2026-11', '2026-11-13'], withoutStamp: true });
        expect(outcome).toMatchObject({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
            entitiesWithCompetingVersions: 1, unclassifiedDocuments: 1,
        } });
    });

    it('does not report a collision when edits concern two different nutrition days', async () => {
        const baseline = UserDataSchema.parse({ ...data(170), nutrition: {
            '2026-11-13': { date: '2026-11-13', weight: 70 },
            '2026-11-14': { date: '2026-11-14', weight: 80 },
        } }) as unknown as UserData;
        const desired = UserDataSchema.parse({ ...baseline, nutrition: {
            ...baseline.nutrition, '2026-11-13': { date: '2026-11-13', weight: 71 },
        } }) as unknown as UserData;
        const remote = UserDataSchema.parse({ ...baseline, nutrition: {
            ...baseline.nutrition, '2026-11-14': { date: '2026-11-14', weight: 81 },
        } }) as unknown as UserData;
        const outcome = await competingEntityPreflight({ baseline, desired, remote,
            changedPath: ['nutrition_months/2026-11', '2026-11-14', 'weight'] });
        expect(outcome).toMatchObject({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
            entitiesWithCompetingVersions: 0, pendingWithOverlappingCloudStamps: 0,
        } });
    });

    it('reports remote changes to a different field without claiming they are safe to replay', async () => {
        const local = (await readLocal(owner))!;
        const withGender = UserDataSchema.parse({ profile: { height: '170', gender: 'other' },
            legalConsent: legal }) as unknown as UserData;
        const meta: SyncMeta = { ...emptyMeta, clock: { s01: 1 }, fields: {
            [fieldKey(['profile', 'gender'])]: { actorId: 's01', seq: 1, clock: { s01: 1 } },
        } };
        expect(preflightRetiredReplicaRecovery(uid, local,
            await checkpoint(projectDocuments(withGender, catalog).get('')!, meta), control(), catalog))
            .toEqual({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
                changedCloudFieldStamps: 1, pendingWithOverlappingCloudStamps: 0,
                unclassifiedDocuments: 0, entitiesWithCompetingVersions: 0,
            } });
    });

    it('requires every document from the complete AEAD scan, including remote-only months', async () => {
        const root = sealCloudDocument(accountKey, uid, '',
            projectDocuments(data(170), catalog).get('')!, emptyMeta);
        const remoteMonth = sealCloudDocument(accountKey, uid, 'nutrition_months/2026-11', {}, {
            ...emptyMeta, clock: { s01: 2 }, writer: {
                slot: 's01', replicaId: 'other-device', generation: 1,
                seq: 2, consentRevision: 1,
            },
        });
        const cloud = await readAuthenticatedCloudflareCheckpoint(async () => ({
            revision: 8, fenceEpoch: 5, consentRevision: 1,
            documents: [
                { path: '', revision: 8, document: root },
                { path: 'nutrition_months/2026-11', revision: 8, document: remoteMonth },
            ],
        }), uid, accountKey, 1, () => true);
        expect(preflightRetiredReplicaRecovery(uid, (await readLocal(owner))!, cloud, control(), catalog))
            .toEqual({ kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
                changedCloudFieldStamps: 0, pendingWithOverlappingCloudStamps: 0,
                unclassifiedDocuments: 1, entitiesWithCompetingVersions: 0,
            } });
    });

});
