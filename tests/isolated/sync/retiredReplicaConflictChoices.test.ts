import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({ getCachedCatalog: catalogSource.read }));
vi.mock('../../fixtures/accountReplica/accountClient', () => { throw Error('Recovery preflight must not load Account'); });
import { get } from 'idb-keyval';
import { UserDataSchema } from '../../../src/lib/schema';
import type { UserData } from '../../../src/types';
import { commitLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { buildRetiredReplicaConflictCapsule, stageRetiredReplicaConflictCapsule } from '../../../src/lib/sync/retiredReplicaConflictCapsule';
import { materializeRetiredReplicaConflictChoices, previewRetiredReplicaSelectedDocuments } from '../../../src/lib/sync/retiredReplicaConflictMaterialization';
import { recordRetiredReplicaConflictDecision } from '../../../src/lib/sync/retiredReplicaConflictDecisions';
import { updateArchiveRecord } from '../../../src/lib/sync/secureArchiveRepository';
import { parseSyncMeta } from '../../../src/lib/sync/semanticProjection';
import { registerRetiredReplicaRecoveryFixture, uid, owner, storageKey, expectedFrontier, replica, legal, data, catalog, control, competingEntitySources } from './retiredReplicaRecoveryFixture';

registerRetiredReplicaRecoveryFixture(catalogSource);

describe('retired replica conflict choices as non-authoritative materialized candidates', () => {
    async function fixture(sameField = false) {
        const date = '2026-11-13';
        const baseline = UserDataSchema.parse({ ...data(170), nutrition: {
            [date]: { date, weight: 70, sleepHours: '07:00' },
        } }) as unknown as UserData;
        const desired = UserDataSchema.parse({ ...baseline, nutrition: {
            [date]: { ...baseline.nutrition![date], weight: 71 },
        } }) as unknown as UserData;
        const remote = UserDataSchema.parse({ ...baseline, nutrition: {
            [date]: { ...baseline.nutrition![date], ...(sameField ? { weight: 72 } : { sleepHours: '08:00' }) },
        } }) as unknown as UserData;
        const { local, cloud } = await competingEntitySources({ baseline, desired, remote,
            changedPath: ['nutrition_months/2026-11', date, sameField ? 'weight' : 'sleepHours'] });
        await updateArchiveRecord(owner, () => local);
        const capsule = buildRetiredReplicaConflictCapsule(uid, local, cloud, control(), catalog);
        await stageRetiredReplicaConflictCapsule(owner, local, capsule, () => true);
        return { date, local, cloud, capsule };
    }

    it('requires every explicit choice and revalidates the exact signed remote alternative', async () => {
        const { date, cloud, capsule } = await fixture();
        const initial = (await readLocal(owner))!;
        expect(() => materializeRetiredReplicaConflictChoices(initial, cloud, control(), catalog)).toThrow(/tutti/);
        const choice = { kind: 'nutrition' as const, entityId: date, choice: 'combined' as const };
        await recordRetiredReplicaConflictDecision(owner, initial.revision, choice,
            choice, legal, expectedFrontier, () => true);
        const saved = (await readLocal(owner))!;
        const ciphertext = await get(storageKey);
        const originalCloud = structuredClone([...cloud.documents]);
        const selected = materializeRetiredReplicaConflictChoices(saved, cloud, control(), catalog);
        expect(selected).toEqual([expect.objectContaining({ kind: 'nutrition', entityId: date,
            choice: 'combined', docPath: 'nutrition_months/2026-11',
            value: expect.objectContaining({ weight: 71, sleepHours: '08:00' }) })]);
        const proposed = previewRetiredReplicaSelectedDocuments(saved, cloud, control(), catalog);
        expect(proposed.get('nutrition_months/2026-11')?.[date]).toMatchObject({ weight: 71, sleepHours: '08:00' });
        expect(capsule.entries[0].device?.value).toMatchObject({ weight: 71, sleepHours: '07:00' });
        expect(capsule.entries[0].cloud?.value).toMatchObject({ weight: 70, sleepHours: '08:00' });
        expect([...cloud.documents]).toEqual(originalCloud);
        expect(await get(storageKey)).toBe(ciphertext);

        const altered = { ...cloud, documents: new Map(cloud.documents) };
        const path = 'nutrition_months/2026-11';
        const old = cloud.documents.get(path)!;
        altered.documents.set(path, { ...old, business: { [date]: { ...old.business[date] as object, weight: 200 } } });
        expect(() => materializeRetiredReplicaConflictChoices(saved, altered, control(), catalog)).toThrow(/cloud/);
        expect(() => materializeRetiredReplicaConflictChoices(saved, cloud,
            control({ lastSeq: saved.pending[0].seq }), catalog))
            .toThrow(/causale/);
        expect(() => materializeRetiredReplicaConflictChoices(saved, cloud, { ...control(), revision: 9 }, catalog))
            .toThrow(/snapshot/);
    });

    it('keeps manual winner choices separate from ACK, and rejects later local editing', async () => {
        const { date, cloud } = await fixture(true);
        const first = (await readLocal(owner))!;
        const selection = { kind: 'nutrition' as const, entityId: date, choice: 'device' as const };
        await recordRetiredReplicaConflictDecision(owner, first.revision, selection,
            selection, legal, expectedFrontier, () => true);
        const saved = (await readLocal(owner))!;
        expect(materializeRetiredReplicaConflictChoices(saved, cloud, control(), catalog))
            .toEqual([expect.objectContaining({ choice: 'device', value: expect.objectContaining({ weight: 71 }) })]);
        expect(saved.replica).toEqual(replica);
        expect(saved.pending.length).toBeGreaterThan(0);

        await commitLocal(owner, data(180), saved.data);
        const changed = (await readLocal(owner))!;
        expect(changed.retiredReplicaConflictDecisions).toEqual([selection]);
        expect(() => materializeRetiredReplicaConflictChoices(changed, cloud, control(), catalog))
            .toThrow(/Provenienza/);
        expect(() => materializeRetiredReplicaConflictChoices({ ...saved,
            retiredReplicaConflictDecisions: undefined }, cloud, control(), catalog)).toThrow(/tutti/);
        expect(() => materializeRetiredReplicaConflictChoices(saved, cloud,
            { ...control(), fenceEpoch: 6 }, catalog)).toThrow(/snapshot/);
    });

    it('previews either side of a historical workout month move without deleting the original capsule', async () => {
        const workout = { id: 'session-move', date: '2026-11-13', sessionNote: 'old', exercises: [] };
        const baseline = UserDataSchema.parse({ ...data(170), history: [workout] }) as unknown as UserData;
        const desired = UserDataSchema.parse({ ...baseline,
            history: [{ ...workout, sessionNote: 'device' }] }) as unknown as UserData;
        const remote = UserDataSchema.parse({ ...baseline,
            history: [{ ...workout, date: '2026-12-01', sessionNote: 'cloud' }] }) as unknown as UserData;
        const { local, cloud } = await competingEntitySources({ baseline, desired, remote,
            changedPath: ['history_months/2026-12', 'session-move'], withoutStamp: true });
        await updateArchiveRecord(owner, () => local);
        const capsule = buildRetiredReplicaConflictCapsule(uid, local, cloud, control(), catalog);
        await stageRetiredReplicaConflictCapsule(owner, local, capsule, () => true);
        const saved = (await readLocal(owner))!;
        const identity = { kind: 'history' as const, entityId: 'session-move' };
        await recordRetiredReplicaConflictDecision(owner, saved.revision,
            { ...identity, choice: 'device' }, identity, legal, expectedFrontier, () => true);
        const device = previewRetiredReplicaSelectedDocuments((await readLocal(owner))!, cloud, control(), catalog);
        expect(device.get('history_months/2026-11')?.['session-move']).toMatchObject({ sessionNote: 'device' });
        expect(device.get('history_months/2026-12')?.['session-move']).toBeUndefined();
        const revised = (await readLocal(owner))!;
        await recordRetiredReplicaConflictDecision(owner, revised.revision,
            { ...identity, choice: 'cloud' }, identity, legal, expectedFrontier, () => true);
        const chosenCloud = previewRetiredReplicaSelectedDocuments((await readLocal(owner))!, cloud, control(), catalog);
        expect(chosenCloud.get('history_months/2026-11')?.['session-move']).toBeUndefined();
        expect(chosenCloud.get('history_months/2026-12')?.['session-move']).toMatchObject({ sessionNote: 'cloud' });
        expect((await readLocal(owner))!.retiredReplicaConflictCapsule).toEqual(capsule);
        expect(cloud.documents.get('history_months/2026-12')?.business['session-move'])
            .toMatchObject({ sessionNote: 'cloud' });
    });

    it('rejects changed causal metadata even if the cloud business values remain equal', async () => {
        const { date, cloud } = await fixture();
        const observed = (await readLocal(owner))!;
        const identity = { kind: 'nutrition' as const, entityId: date };
        await recordRetiredReplicaConflictDecision(owner, observed.revision,
            { ...identity, choice: 'cloud' }, identity, legal, expectedFrontier, () => true);
        const chosen = (await readLocal(owner))!;
        const path = 'nutrition_months/2026-11';
        const old = cloud.documents.get(path)!;
        const tampered = { ...cloud, documents: new Map(cloud.documents) };
        tampered.documents.set(path, { ...old, sync: { ...parseSyncMeta(old.sync), clock: { s01: 2 } } });
        expect(() => materializeRetiredReplicaConflictChoices(chosen, tampered, control(), catalog))
            .toThrow(/cloud/);
        expect(materializeRetiredReplicaConflictChoices(chosen, cloud, control(), catalog))
            .toEqual([expect.objectContaining({ choice: 'cloud', value: old.business[date] })]);
        expect((await readLocal(owner))!.pending).toEqual(chosen.pending);
    });
});
