import 'fake-indexeddb/auto';
import equal from 'fast-deep-equal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clear, del, get, set } from 'idb-keyval';
import { createAndMigrateVault } from '../../../src/lib/sync/secureArchiveMigration';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import { updateArchiveRecord } from '../../../src/lib/sync/secureArchiveRepository';
import * as cipher from '../../../src/lib/sync/secureArchiveCipher';
import { LEGAL_VERSIONS } from '../../../src/lib/legalVersions';
import { UserDataSchema } from '../../../src/lib/schema';
import { projectDocuments } from '../../../src/lib/sync/documentProjection';
import { calculateLoggedMealTotals } from '../../../src/lib/nutrition/calculateLoggedMealTotals';
import type { DomainOperation } from '../../../src/lib/sync/domainOperations';
import type { OnlineDraftAttempt } from '../../../src/lib/sync/onlineDraftAttempt';
import { sealOnlineCloudDocument } from '../../../src/lib/sync/cloudDocumentCipher';
import {
    assertOnlineLocalArchiveDurable, captureOnlineLocalSession, OnlineDeliveryUnavailableError, readOnlineLocalArchive, type OnlineSessionTransport,
} from '../../../src/lib/sync/onlineSessionLocal';
import { inspectOnlineDraftAttempt } from '../../../src/lib/sync/onlineSessionRecovery';
import {
    prepareOnlineFitnessArchive, readCompleteOnlineSnapshot, readOnlineFitnessSnapshot, readOnlineHeadAhead,
} from '../../../src/lib/sync/onlineSessionRefresh';
import { stageOnlineLocalSave } from '../../../src/lib/sync/onlineSessionDelivery';
import { submitOnlineDomainOperations, submitOnlinePortableSnapshot } from '../../../src/lib/sync/onlineSessionSave';
import type { CachedGlobalCatalog, LegalConsent, UserData, WorkoutSession } from '../../../src/types';

type Pending = Awaited<ReturnType<typeof stageOnlineLocalSave>>;
type Batch = Pending['batch'];
type BulkInput = Parameters<NonNullable<OnlineSessionTransport['bulk']>>[0];

const uid = 'k_' + 'S'.repeat(43);
const owner = 'user:' + uid;
const storageKey = 'logbook:v2:' + owner;
const key = new Uint8Array(32).fill(23);
const legalConsent: LegalConsent = {
    hasAcceptedTerms: true, hasAcceptedHealthData: true, acceptedAt: '2026-12-14T10:00:00.000Z',
    privacyVersion: LEGAL_VERSIONS.privacy, termsVersion: LEGAL_VERSIONS.terms,
};
const catalog: CachedGlobalCatalog = {
    manifest: { version: 'saving-fixture', updatedAt: '2026-12-14T00:00:00.000Z', schemaVersion: 1,
        docRefs: { exercises: 'fixture/exercises', foods: 'fixture/foods' }, itemCounts: { exercises: 0, foods: 0 } },
    exercises: [], foods: [], cachedAt: 0,
};
const cookie = '__Host-logbook_csrf=' + 'A'.repeat(43);
const userData = (data: Partial<UserData>) => UserDataSchema.parse({ legalConsent, ...data }) as unknown as UserData;
const workout = (id: string, date = '2026-12-10'): WorkoutSession => ({ id, date, exercises: [], pains: [] });

let online: boolean;
let scope: Awaited<ReturnType<typeof captureOnlineLocalSession>>;

/** One authoritative head with compare-and-swap commits and durable receipts. */
function server(initial: Partial<UserData>) {
    let revision = 7;
    const seal = (path: string, business: Parameters<typeof sealOnlineCloudDocument>[3]) =>
        ({ path, revision, document: sealOnlineCloudDocument(key, uid, path, business, revision, 1) });
    const documents = new Map([...projectDocuments(userData(initial), catalog)].map(([path, value]) => [path, seal(path, value)]));
    const receipts = new Map<string, number>();
    const staged = new Map<string, Batch['documents']>();
    const receipt = (query: { batchId: string; requestHash: string; expectedRevision: number }) => {
        const committedRevision = receipts.get(query.batchId);
        const proof = { batchId: query.batchId, requestHash: query.requestHash, currentRevision: revision, sameSession: true, recoveryGeneration: 2 };
        return committedRevision === undefined
            ? { ...proof, outcome: revision === query.expectedRevision ? 'retryable' : 'recovery-only' }
            : { ...proof, outcome: 'committed', committedRevision };
    };
    const apply = (batchId: string, entries: Batch['documents']) => {
        revision += 1;
        for (const { path, document } of entries) documents.set(path, { path, revision, document });
        receipts.set(batchId, revision);
    };
    const pending = async () => (await readOnlineLocalArchive(scope)).pending!;
    const transport = {
        inspect: vi.fn(async (query: Parameters<typeof receipt>[0]): Promise<unknown> => receipt(query)),
        commit: vi.fn(async (batch: Batch): Promise<unknown> => {
            apply(batch.batchId, batch.documents);
            return receipt({ ...batch, requestHash: (await pending()).requestHash });
        }),
        bulk: vi.fn(async (input: BulkInput): Promise<unknown> => {
            if (input.phase === 'finish') {
                apply(input.batchId, staged.get(input.batchId)!);
                return receipt({ ...input, requestHash: (await pending()).requestHash });
            }
            staged.set(input.batchId, [...(input.start ? [] : staged.get(input.batchId)!), ...input.documents]);
            return { outcome: 'staged', batchId: input.batchId, requestHash: input.requestHash,
                recoveryGeneration: 2, paths: input.documents.map(entry => entry.path) };
        }),
        page: vi.fn(async (query: { after: string | null }): Promise<unknown> => {
            const rest = [...documents.values()].sort((a, b) => a.path < b.path ? -1 : 1)
                .filter(entry => query.after === null || entry.path > query.after);
            const complete = rest.length <= 8;
            const entries = rest.slice(0, 8);
            return { uid, revision, fenceEpoch: 5, consentRevision: 1, recoveryGeneration: 2, complete,
                nextAfter: complete ? null : entries[7].path, documents: entries };
        }),
        protocolStatus: vi.fn(async (): Promise<unknown> => ({
            uid, writeProtocol: 4, revision, fenceEpoch: 5, consentRevision: 1, recoveryGeneration: 2,
        })),
    };
    return { transport, apply, receipts, revision: () => revision };
}
type Server = ReturnType<typeof server>;

const open = (cloud: Server) => prepareOnlineFitnessArchive(scope, legalConsent, catalog, key, cloud.transport);
const reuse = (cloud: Server) => prepareOnlineFitnessArchive(scope, legalConsent, catalog, key, cloud.transport,
    undefined, { reuseVerifiedArchive: true });
const snapshot = () => readOnlineFitnessSnapshot(scope, legalConsent, catalog);
const submit = async (cloud: Server, operation: DomainOperation | DomainOperation[], ...guard: [Parameters<typeof submitOnlineDomainOperations>[7]?]) =>
    submitOnlineDomainOperations(scope, (await snapshot()).revision, operation, legalConsent, catalog, key, cloud.transport, ...guard);
const start = (value: WorkoutSession): DomainOperation => ({ type: 'active-workout.set', workout: value });
const complete = (value: WorkoutSession): DomainOperation =>
    ({ type: 'workout.complete', workout: value, expectedActiveWorkoutId: value.id!, activePains: [] });

beforeEach(async () => {
    lockAllVaults();
    await clear();
    localStorage.clear();
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, run: () => Promise<unknown>) => run() } });
    online = true;
    await createAndMigrateVault(owner);
    scope = await captureOnlineLocalSession({ uid, fenceEpoch: 5, healthConsentRevision: 1, recoveryGeneration: 2 },
        () => true, () => cookie, () => online);
});
afterEach(() => {
    lockAllVaults();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('workout identity in the account archive', () => {
    it('completes the active workout once and never reopens or completes it again', async () => {
        const cloud = server({});
        await open(cloud);
        expect(await submit(cloud, start(workout('w1')))).toBe('acknowledged');
        expect(await submit(cloud, complete(workout('w1')))).toBe('acknowledged');
        const { data } = await snapshot();
        expect(data.activeWorkout).toBeNull();
        expect(data.history?.map(item => item.id)).toEqual(['w1']);
        expect((await readOnlineLocalArchive(scope)).closedWorkoutIds).toEqual(['w1']);
        const bytes = await get(storageKey);
        for (const operation of [start(workout('w1')), complete(workout('w1'))]) {
            await expect(submit(cloud, operation)).rejects.toThrow('copia locale preservata');
        }
        expect(await get(storageKey)).toBe(bytes);
        expect(cloud.revision()).toBe(9);
    });

    it('does not complete a different workout or replace the active one', async () => {
        const cloud = server({ activeWorkout: workout('w1') });
        await open(cloud);
        await expect(submit(cloud, complete(workout('w2')))).rejects.toThrow('copia locale preservata');
        await expect(submit(cloud, start(workout('w2')))).rejects.toThrow('copia locale preservata');
        await expect(submit(cloud, { type: 'active-workout.set', workout: null, deletedWorkoutId: 'w2' })).rejects.toThrow('copia locale preservata');
        expect(cloud.transport.commit).not.toHaveBeenCalled();
        expect((await snapshot()).data.activeWorkout?.id).toBe('w1');
    });

    it('keeps a deleted workout closed after a new full download', async () => {
        const cloud = server({ activeWorkout: workout('w1') });
        await open(cloud);
        expect(await submit(cloud, { type: 'active-workout.set', workout: null })).toBe('acknowledged');
        await open(cloud);
        await expect(submit(cloud, start(workout('w1')))).rejects.toThrow('copia locale preservata');
        expect(await submit(cloud, start(workout('w2')))).toBe('acknowledged');
    });

    it('keeps a deleted workout closed when only the confirmation was lost', async () => {
        const cloud = server({ activeWorkout: workout('w1') });
        await open(cloud);
        cloud.transport.commit.mockRejectedValueOnce(new OnlineDeliveryUnavailableError(503));
        expect(await submit(cloud, { type: 'active-workout.set', workout: null })).toBe('pending');
        const { batch } = (await readOnlineLocalArchive(scope)).pending!;
        cloud.apply(batch.batchId, batch.documents);
        expect(await open(cloud)).toMatchObject({ kind: 'ready' });
        await expect(submit(cloud, start(workout('w1')))).rejects.toThrow('copia locale preservata');
    });

    it('closes an explicitly deleted workout and refuses contradictions inside one save', async () => {
        const cloud = server({});
        await open(cloud);
        await submit(cloud, start(workout('w1')));
        await expect(submit(cloud, { type: 'active-workout.set', workout: workout('w1'), deletedWorkoutId: 'w1' })).rejects.toThrow('copia locale preservata');
        await expect(submit(cloud, [{ type: 'history.upsert', workout: workout('w1') }, complete(workout('w1'))])).rejects.toThrow('copia locale preservata');
        await expect(submit(cloud, [{ type: 'active-workout.set', workout: null }, start(workout('w1'))])).rejects.toThrow('copia locale preservata');
        expect(cloud.revision()).toBe(8);
        expect(await submit(cloud, { type: 'active-workout.set', workout: null, deletedWorkoutId: 'w1' })).toBe('acknowledged');
        expect((await readOnlineLocalArchive(scope)).closedWorkoutIds).toEqual(['w1']);
    });

    it('does not restart a workout that is already in history', async () => {
        const cloud = server({ history: [workout('w1')] });
        await open(cloud);
        await expect(submit(cloud, start(workout('w1')))).rejects.toThrow('copia locale preservata');
        expect(cloud.transport.commit).not.toHaveBeenCalled();
    });
});

describe('reopening the account with an unfinished save', () => {
    const steps: DomainOperation = { type: 'activity-steps.set', date: '2026-12-14', steps: 1234 };

    async function interrupted() {
        const cloud = server({});
        await open(cloud);
        cloud.transport.commit.mockRejectedValueOnce(new OnlineDeliveryUnavailableError(503));
        expect(await submit(cloud, steps)).toBe('pending');
        return { cloud, intent: (await readOnlineLocalArchive(scope)).pending! };
    }

    it('delivers the same sealed save once and shows it', async () => {
        const { cloud, intent } = await interrupted();
        await expect(snapshot()).rejects.toThrow('copia locale preservata');
        const opened = await open(cloud);
        expect(opened).toMatchObject({ kind: 'ready', snapshot: { revision: 8 } });
        expect(opened.kind === 'ready' && opened.snapshot.data.nutrition?.['2026-12-14'].steps).toBe(1234);
        expect(cloud.transport.commit).toHaveBeenCalledTimes(2);
        expect(cloud.transport.commit.mock.lastCall![0]).toEqual(intent.batch);
    });

    it('stays pending with the same bytes while the server cannot confirm', async () => {
        const { cloud, intent } = await interrupted();
        cloud.transport.commit.mockRejectedValueOnce(new OnlineDeliveryUnavailableError());
        expect(await open(cloud)).toEqual({ kind: 'pending' });
        expect((await readOnlineLocalArchive(scope)).pending).toEqual(intent);
        expect(cloud.revision()).toBe(7);
    });

    it('does not resend a save that the server had already stored', async () => {
        const { cloud, intent } = await interrupted();
        cloud.apply(intent.batch.batchId, intent.batch.documents);
        expect(await open(cloud)).toMatchObject({ kind: 'ready', snapshot: { revision: 8 } });
        expect(cloud.transport.commit).toHaveBeenCalledOnce();
        expect((await readOnlineLocalArchive(scope)).pending).toBeUndefined();
    });

    it('refuses new saves until the unfinished one is resolved', async () => {
        const { cloud, intent } = await interrupted();
        await expect(submitOnlineDomainOperations(scope, 7, { ...steps, steps: 1 } as DomainOperation,
            legalConsent, catalog, key, cloud.transport)).rejects.toThrow('copia locale preservata');
        expect((await readOnlineLocalArchive(scope)).pending).toEqual(intent);
    });
});

describe('preparing a save on the device', () => {
    it('refuses another revision or session, an empty or repeated change and a second save', async () => {
        await open(server({}));
        const root = projectDocuments(userData({ profile: { height: '171' } }), catalog).get('')!;
        const change = { path: '', business: root };
        const bytes = await get(storageKey);
        const refused: Array<[Partial<typeof scope>, number, Array<typeof change>]> = [
            [{}, 6, [change]], [{}, 7, []], [{}, 7, [change, change]],
            [{ sessionWitness: 'f'.repeat(64) }, 7, [change]], [{ consentRevision: 2 }, 7, [change]],
            [{ fenceEpoch: 6 }, 7, [change]], [{ recoveryGeneration: 3 }, 7, [change]],
        ];
        for (const [other, revision, changes] of refused) {
            await expect(stageOnlineLocalSave({ ...scope, ...other }, revision, changes, key)).rejects.toThrow();
        }
        expect(await get(storageKey)).toBe(bytes);
        const first = await stageOnlineLocalSave(scope, 7, [change], key);
        await expect(stageOnlineLocalSave(scope, 7, [change], key)).rejects.toThrow('copia locale preservata');
        expect((await readOnlineLocalArchive(scope)).pending).toEqual(first);
    });

    it('decrypts the local envelope once for a whole verified operation', async () => {
        const cloud = server({});
        await open(cloud);
        const decrypt = vi.spyOn(cipher, 'openLocalJson');
        const opened = () => decrypt.mock.calls.filter(call => call[2] === storageKey).length;
        // Every trusted operation captures its own scope, as this one.
        scope = { ...scope };
        const { revision } = await snapshot();
        expect(await submitOnlineDomainOperations(scope, revision, { type: 'profile.patch', patch: { height: '181' } },
            legalConsent, catalog, key, cloud.transport)).toBe('acknowledged');
        expect((await snapshot()).data.profile?.height).toBe('181');
        expect(opened()).toBe(1);
        // The copy kept by the operation is exactly the one on the device.
        const kept = await readOnlineLocalArchive(scope);
        expect(await readOnlineLocalArchive({ ...scope })).toEqual(kept);
        expect(await readOnlineFitnessSnapshot({ ...scope }, legalConsent, catalog)).toEqual(await snapshot());
    });

    it('never answers from the copy it opened once the device record is another one', async () => {
        const cloud = server({});
        await open(cloud);
        const before = await readOnlineLocalArchive(scope);
        await updateArchiveRecord<typeof before>(owner, current => ({ ...current!, revision: current!.revision + 1 }));
        expect((await readOnlineLocalArchive(scope)).revision).toBe(before.revision + 1);
        const invalid = { ...before, documents: before.documents.map(doc => ({ ...doc, business: { ...doc.business, profile: 3 } })) };
        await updateArchiveRecord<unknown>(owner, () => invalid);
        await expect(readOnlineLocalArchive(scope)).rejects.toThrow();
        const bytes = await get<string>(storageKey);
        await set(storageKey, bytes!.slice(0, -4) + 'AAAA');
        await expect(readOnlineLocalArchive(scope)).rejects.toThrow();
        await del(storageKey);
        await expect(readOnlineLocalArchive(scope)).rejects.toThrow('copia locale preservata');
    });

    it('fails closed if the local envelope changes before the locked write', async () => {
        const cloud = server({});
        await open(cloud);
        const before = await readOnlineLocalArchive(scope);
        vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, run: () => Promise<unknown>) => {
            await updateArchiveRecord<typeof before>(owner, current => ({ ...current!, revision: current!.revision + 1 }));
            return run();
        } } });
        await expect(submit(cloud, { type: 'profile.patch', patch: { height: '181' } })).rejects.toThrow('copia locale preservata');
        expect((await readOnlineLocalArchive(scope)).revision).toBe(before.revision + 1);
        expect((await snapshot()).data.profile?.height).not.toBe('181');
        expect(cloud.transport.commit).not.toHaveBeenCalled();
    });
});

describe('saves larger than one request', () => {
    const history = Array.from({ length: 9 }, (_, month) => workout('w' + month, `2026-0${month + 1}-10`));
    const importHistory = async (cloud: Server) => submitOnlinePortableSnapshot(scope, 7, (await snapshot()).data,
        userData({ history }), legalConsent, catalog, key, cloud.transport);

    it('sends every part before one final commit', async () => {
        const cloud = server({});
        await open(cloud);
        expect(await importHistory(cloud)).toBe('acknowledged');
        expect(cloud.transport.bulk.mock.calls.map(([input]) => input.phase)).toEqual(['stage', 'stage', 'finish']);
        expect((await snapshot()).data.history).toHaveLength(9);
        expect(cloud.revision()).toBe(8);
    });

    it('accepts the final receipt when another tab finished the same save', async () => {
        const cloud = server({});
        await open(cloud);
        cloud.transport.bulk.mockImplementationOnce(async input => {
            const intent = (await readOnlineLocalArchive(scope)).pending!;
            cloud.apply(input.batchId, intent.batch.documents);
            return { outcome: 'committed', batchId: input.batchId, requestHash: intent.requestHash,
                currentRevision: 8, committedRevision: 8, sameSession: true, recoveryGeneration: 2 };
        });
        expect(await importHistory(cloud)).toBe('acknowledged');
        expect(cloud.transport.bulk).toHaveBeenCalledOnce();
    });

    it.each([
        ['another save', { batchId: 'x'.repeat(32) }], ['another content', { requestHash: 'a'.repeat(64) }],
        ['another generation', { recoveryGeneration: 4 }], ['other documents', { paths: ['history_months/2020-01'] }],
    ])('never commits after a part confirmed for %s', async (_name, change) => {
        const cloud = server({});
        await open(cloud);
        const stage = cloud.transport.bulk.getMockImplementation()!;
        cloud.transport.bulk.mockImplementationOnce(async input => ({ ...await stage(input) as object, ...change }));
        expect(await importHistory(cloud)).toBe('pending');
        expect(cloud.transport.bulk).toHaveBeenCalledOnce();
        expect(cloud.revision()).toBe(7);
    });
});

describe('replacing the whole account content', () => {
    it('refuses a preview that no longer matches, altered consent and unresolved conflicts', async () => {
        const cloud = server({ profile: { height: '170' } });
        await open(cloud);
        const { data } = await snapshot();
        const replace = (base: UserData, desired: UserData, revision = 7) =>
            submitOnlinePortableSnapshot(scope, revision, base, desired, legalConsent, catalog, key, cloud.transport);
        const desired = { ...data, profile: { ...data.profile, height: '180' } };
        await expect(replace({ ...data, profile: { height: '171' } }, desired)).rejects.toThrow('copia locale preservata');
        await expect(replace(data, desired, 6)).rejects.toThrow('copia locale preservata');
        await expect(replace(data, { ...desired, legalConsent: { ...legalConsent, acceptedAt: '2026-12-15T10:00:00.000Z' } }))
            .rejects.toThrow('copia locale preservata');
        await expect(replace(data, { ...desired, pendingConflicts: {} })).rejects.toThrow('copia locale preservata');
        expect(cloud.transport.commit).not.toHaveBeenCalled();
        expect(await replace(data, data)).toBe('unchanged');
        expect(await replace(data, desired)).toBe('acknowledged');
    });

    it('cannot reopen a closed workout, and closes the ones it removes', async () => {
        const cloud = server({ activeWorkout: workout('w1'), history: [workout('w0')] });
        await open(cloud);
        const { data } = await snapshot();
        const replace = async (desired: UserData) => submitOnlinePortableSnapshot(scope, (await snapshot()).revision,
            (await snapshot()).data, desired, legalConsent, catalog, key, cloud.transport);
        await expect(replace({ ...data, activeWorkout: workout('w0') })).rejects.toThrow('già chiuso');
        await expect(replace({ ...data, activeWorkout: workout('w0'), history: [] })).rejects.toThrow('già chiuso');
        expect(await replace({ ...data, activeWorkout: null, history: [] })).toBe('acknowledged');
        expect([...(await readOnlineLocalArchive(scope)).closedWorkoutIds!].sort()).toEqual(['w0', 'w1']);
        await expect(replace(data)).rejects.toThrow('già chiuso');
    });
});

describe('evidence that a draft reached the account', () => {
    const name = 'draft:activity-steps:2026-12-14';
    const date = '2026-12-14';

    it('recognises the saved value and stops when it changes', async () => {
        const cloud = server({});
        await open(cloud);
        let marker!: OnlineDraftAttempt;
        expect(await submit(cloud, { type: 'activity-steps.set', date, steps: 1234 }, (_current, register) => {
            register!(name, value => { marker = value; });
            return true;
        })).toBe('acknowledged');
        const inspect = async () => inspectOnlineDraftAttempt(scope, name, marker, await snapshot());
        expect(await inspect()).toBe('equivalent');
        await submit(cloud, { type: 'profile.patch', patch: { height: '180' } });
        expect(await inspect()).toBe('equivalent');
        await submit(cloud, { type: 'activity-steps.set', date, steps: 99 });
        expect(await inspect()).toBe('superseded');
        const stale = await snapshot();
        await expect(inspectOnlineDraftAttempt(scope, name, marker, { ...stale, revision: stale.revision - 1 })).rejects.toThrow();
        await expect(inspectOnlineDraftAttempt({ ...scope, recoveryGeneration: 4 }, name, marker, stale)).rejects.toThrow();
    });

    it('stores nothing when the draft no longer matches its base', async () => {
        const cloud = server({});
        await open(cloud);
        const bytes = await get(storageKey);
        await expect(submit(cloud, { type: 'activity-steps.set', date, steps: 1 }, () => false)).rejects.toThrow('copia locale preservata');
        expect(await get(storageKey)).toBe(bytes);
        expect(cloud.transport.commit).not.toHaveBeenCalled();
    });
});

describe('damaged or mismatched account data', () => {
    type Archive = Awaited<ReturnType<typeof readOnlineLocalArchive>>;
    const withPending = (archive: Archive, change: (pending: Pending) => Partial<Pending>) =>
        ({ ...archive, pending: { ...archive.pending!, ...change(archive.pending!) } });
    const withBatch = (archive: Archive, change: Partial<Batch>) =>
        withPending(archive, pending => ({ batch: { ...pending.batch, ...change } }));

    it.each<[string, (archive: Archive) => unknown]>([
        ['another owner', archive => ({ ...archive, owner: 'user:other' })],
        ['a duplicated document', archive => ({ ...archive, documents: [...archive.documents, archive.documents[0]] })],
        ['a document newer than the archive', archive => ({ ...archive, documents: archive.documents.map(doc => ({ ...doc, revision: 8 })) })],
        ['a month without the main document', archive => ({ ...archive, documents: [{ path: 'nutrition_months/2026-12', revision: 7, business: {} }] })],
        ['a save for another revision', archive => withBatch(archive, { expectedRevision: 6 })],
        ['a save for another epoch', archive => withBatch(archive, { expectedFenceEpoch: 4 })],
        ['a save for another generation', archive => withBatch(archive, { expectedRecoveryGeneration: 4 })],
        ['a save of another session', archive => withBatch(archive, { sessionWitness: 'a'.repeat(64) })],
        ['a save under another consent', archive => withBatch(archive, { consentRevision: 3 })],
        ['a save without its readable copy', archive => withPending(archive, pending => ({ changes: [...pending.changes, { path: 'nutrition_months/2026-12', business: {} }] }))],
        ['a save whose copy is for another document', archive => withPending(archive, () => ({ changes: [{ path: 'nutrition_months/2026-12', business: {} }] }))],
        ['an unknown field', archive => ({ ...archive, extra: true })],
    ])('refuses an archive with %s without rewriting it', async (_name, damage) => {
        const cloud = server({});
        await open(cloud);
        const { data } = await snapshot();
        const root = projectDocuments({ ...data, profile: { height: '171' } }, catalog).get('')!;
        await stageOnlineLocalSave(scope, 7, [{ path: '', business: root }], key);
        const archive = await readOnlineLocalArchive(scope);
        await updateArchiveRecord(owner, () => damage(archive));
        const bytes = await get(storageKey);
        await expect(readOnlineLocalArchive(scope)).rejects.toThrow();
        await expect(open(cloud)).rejects.toThrow();
        expect(await get(storageKey)).toBe(bytes);
        expect(cloud.transport.commit).not.toHaveBeenCalled();
    });

    it('never delivers a save whose sealed bytes, readable copy and hash disagree', async () => {
        const cloud = server({});
        await open(cloud);
        cloud.transport.commit.mockRejectedValueOnce(new OnlineDeliveryUnavailableError());
        await submit(cloud, { type: 'profile.patch', patch: { height: '171' } });
        cloud.transport.commit.mockClear();
        const archive = await readOnlineLocalArchive(scope);
        const other = projectDocuments(userData({ profile: { height: '199' } }), catalog).get('')!;
        for (const damaged of [
            withPending(archive, () => ({ requestHash: 'b'.repeat(64) })),
            withPending(archive, pending => ({ changes: pending.changes.map(entry => ({ ...entry, business: other })) })),
        ]) {
            await updateArchiveRecord(owner, () => damaged);
            await expect(open(cloud)).rejects.toThrow();
        }
        expect(cloud.transport.commit).not.toHaveBeenCalled();
    });

    it('confirms durability only for the exact session that saved', async () => {
        await open(server({}));
        await expect(assertOnlineLocalArchiveDurable(scope)).resolves.toBeUndefined();
        for (const change of [{ consentRevision: 3 }, { fenceEpoch: 6 }, { sessionWitness: 'a'.repeat(64) }, { recoveryGeneration: 4 }]) {
            await expect(assertOnlineLocalArchiveDurable({ ...scope, ...change })).rejects.toThrow('copia locale preservata');
        }
    });

    it('refuses a download with repeated, unordered or future documents, or without the main one', async () => {
        const cloud = server({ history: [workout('w1')], nutrition: {} });
        const page = await cloud.transport.page({ after: null }) as { revision: number; documents: Array<{ path: string; revision: number }> };
        expect(page.documents.map(doc => doc.path)).toEqual(['', 'history_months/2026-12']);
        const [root, month] = page.documents;
        for (const documents of [[root, root], [month, root], [root, { ...month, revision: page.revision + 1 }], [month]]) {
            cloud.transport.page.mockResolvedValueOnce({ ...page, documents });
            await expect(readCompleteOnlineSnapshot(scope, key, cloud.transport)).rejects.toThrow();
        }
        expect((await readCompleteOnlineSnapshot(scope, key, cloud.transport)).documents).toHaveLength(2);
    });

    it('does not start anything while offline', async () => {
        const cloud = server({});
        await open(cloud);
        cloud.transport.page.mockClear();
        online = false;
        await expect(open(cloud)).rejects.toBeInstanceOf(OnlineDeliveryUnavailableError);
        await expect(submitOnlineDomainOperations(scope, 7, { type: 'profile.patch', patch: { height: '1' } },
            legalConsent, catalog, key, cloud.transport)).rejects.toBeInstanceOf(OnlineDeliveryUnavailableError);
        expect(cloud.transport.page).not.toHaveBeenCalled();
    });
});

describe('ordinary save reuses a verified archive only while the head still matches', () => {
    it('keeps the already verified documents when session, Recovery and revision still match', async () => {
        const cloud = server({ profile: { height: '170' } });
        await open(cloud);
        cloud.transport.page.mockClear();
        cloud.transport.protocolStatus.mockClear();
        const ready = await reuse(cloud);
        expect(ready).toMatchObject({ kind: 'ready', snapshot: { revision: 7, data: { profile: { height: '170' } } } });
        expect(cloud.transport.page).not.toHaveBeenCalled();
        // Costs less than the scan it replaces, even for a one-page diary.
        expect(cloud.transport.protocolStatus).toHaveBeenCalledTimes(1);
        expect(await submit(cloud, { type: 'profile.patch', patch: { height: '181' } })).toBe('acknowledged');
        cloud.transport.page.mockClear();
        expect(await reuse(cloud)).toMatchObject({ kind: 'ready', snapshot: { revision: 8, data: { profile: { height: '181' } } } });
        expect(cloud.transport.page).not.toHaveBeenCalled();
    });

    it('downloads the archive again when the head revision has moved', async () => {
        const cloud = server({ profile: { height: '170' } });
        await open(cloud);
        const other = projectDocuments(userData({ profile: { height: '190' } }), catalog).get('')!;
        cloud.apply('other-tab', [{ path: '', document: sealOnlineCloudDocument(key, uid, '', other, 8, 1) }]);
        cloud.transport.page.mockClear();
        expect(await reuse(cloud)).toMatchObject({ kind: 'ready', snapshot: { revision: 8, data: { profile: { height: '190' } } } });
        expect(cloud.transport.page).toHaveBeenCalled();
    });

    it('downloads the archive again when another tab saves after the head was requested', async () => {
        const cloud = server({ profile: { height: '170' } });
        await open(cloud);
        const head = readOnlineHeadAhead(scope, await readOnlineLocalArchive(scope), cloud.transport);
        expect(await head).toMatchObject({ revision: 7 });
        expect(await submit(cloud, { type: 'profile.patch', patch: { height: '181' } })).toBe('acknowledged');
        cloud.transport.page.mockClear();
        cloud.transport.protocolStatus.mockClear();
        expect(await prepareOnlineFitnessArchive(scope, legalConsent, catalog, key, cloud.transport, undefined,
            { reuseVerifiedArchive: true, head })).toMatchObject({ kind: 'ready', snapshot: { revision: 8, data: { profile: { height: '181' } } } });
        expect(cloud.transport.page).toHaveBeenCalled();
        expect(cloud.transport.protocolStatus).not.toHaveBeenCalled();
    });

    it('does not request the head in advance for an archive with an unfinished save', async () => {
        const cloud = server({ profile: { height: '170' } });
        await open(cloud);
        cloud.transport.commit.mockRejectedValueOnce(new OnlineDeliveryUnavailableError(503));
        expect(await submit(cloud, { type: 'profile.patch', patch: { height: '181' } })).toBe('pending');
        cloud.transport.protocolStatus.mockClear();
        expect(readOnlineHeadAhead(scope, await readOnlineLocalArchive(scope), cloud.transport)).toBeUndefined();
        expect(cloud.transport.protocolStatus).not.toHaveBeenCalled();
    });

    it('downloads the archive again when another writer advances the head during the reuse check', async () => {
        const cloud = server({ profile: { height: '170' } });
        await open(cloud);
        const other = projectDocuments(userData({ profile: { height: '170', neck: '37' } }), catalog).get('')!;
        let moved = false;
        cloud.transport.protocolStatus.mockImplementation(async () => {
            if (!moved) {
                moved = true;
                cloud.apply('other-tab', [{ path: '', document: sealOnlineCloudDocument(key, uid, '', other, 8, 1) }]);
            }
            return { uid, writeProtocol: 4, revision: cloud.revision(), fenceEpoch: 5, consentRevision: 1, recoveryGeneration: 2 };
        });
        cloud.transport.page.mockClear();
        expect(await reuse(cloud)).toMatchObject({
            kind: 'ready', snapshot: { revision: 8, data: { profile: { height: '170', neck: '37' } } },
        });
        expect(cloud.transport.page).toHaveBeenCalled();
    });

    it('downloads the archive again when the head cannot be read', async () => {
        const cloud = server({ profile: { height: '170' } });
        await open(cloud);
        cloud.transport.protocolStatus.mockRejectedValueOnce(new Error('head unavailable'));
        cloud.transport.page.mockClear();
        expect(await reuse(cloud)).toMatchObject({ kind: 'ready', snapshot: { revision: 7, data: { profile: { height: '170' } } } });
        expect(cloud.transport.page).toHaveBeenCalled();
    });

    it('does not reuse the archive while a receipt is still pending', async () => {
        const cloud = server({ profile: { height: '170' } });
        await open(cloud);
        cloud.transport.commit.mockRejectedValueOnce(new OnlineDeliveryUnavailableError(503));
        expect(await submit(cloud, { type: 'profile.patch', patch: { height: '181' } })).toBe('pending');
        cloud.transport.page.mockClear();
        cloud.transport.inspect.mockClear();
        const outcome = await reuse(cloud);
        expect(cloud.transport.inspect).toHaveBeenCalled();
        expect(['ready', 'pending']).toContain(outcome.kind);
    });

    it('scans again when the local archive still belongs to a previous fence', async () => {
        const cloud = server({ profile: { height: '170' } });
        await open(cloud);
        const archive = await readOnlineLocalArchive(scope);
        await updateArchiveRecord(owner, () => ({ ...archive, fenceEpoch: 4 }));
        cloud.transport.page.mockClear();
        expect(await reuse(cloud)).toMatchObject({ kind: 'ready', snapshot: { revision: 7, data: { profile: { height: '170' } } } });
        expect(cloud.transport.page).toHaveBeenCalled();
        expect((await readOnlineLocalArchive(scope)).fenceEpoch).toBe(5);
    });

    it('still scans on ordinary opening even if the local archive already matches the head', async () => {
        const cloud = server({ profile: { height: '170' } });
        await open(cloud);
        cloud.transport.page.mockClear();
        expect(await open(cloud)).toMatchObject({ kind: 'ready', snapshot: { revision: 7 } });
        expect(cloud.transport.page).toHaveBeenCalled();
    });
});

describe('ordinary account saves project only the touched documents', () => {
    const day = (date: string, fields: Record<string, unknown> = {}) => ({
        date, kcal: 0, carbs: 0, pro: 0, fat: 0, meals: [], supplementsIntake: [], ...fields,
    });
    const committedPaths = (cloud: Server) =>
        [...cloud.transport.commit.mock.lastCall![0].documents.map(entry => entry.path)].sort();
    const replacementsFromFullProjection = (current: UserData, desired: UserData) => {
        const before = projectDocuments(current, catalog);
        const after = projectDocuments(desired, catalog);
        return [...new Set([...before.keys(), ...after.keys()])]
            .filter(path => !equal(before.get(path) ?? {}, after.get(path) ?? {}))
            .sort();
    };

    it('writes the same documents as a full projection and leaves other months untouched', async () => {
        const cloud = server({
            history: [workout('w-nov', '2026-11-10'), workout('w-dec', '2026-12-10')],
            nutrition: {
                '2026-11-11': day('2026-11-11', { steps: 10 }),
                '2026-12-10': day('2026-12-10', { weight: 80 }),
                '2026-12-11': day('2026-12-11', { steps: 20 }),
            },
        });
        await open(cloud);
        const current = (await snapshot()).data;
        const beforeArchive = await readOnlineLocalArchive(scope);
        expect(await submit(cloud, { type: 'activity-steps.set', date: '2026-12-14', steps: 1234 })).toBe('acknowledged');
        const desired = (await snapshot()).data;
        expect(committedPaths(cloud)).toEqual(replacementsFromFullProjection(current, desired));
        expect(committedPaths(cloud)).toEqual(['nutrition_months/2026-12']);
        const afterArchive = await readOnlineLocalArchive(scope);
        for (const path of ['', 'history_months/2026-11', 'history_months/2026-12', 'nutrition_months/2026-11']) {
            expect(afterArchive.documents.find(doc => doc.path === path)?.business)
                .toEqual(beforeArchive.documents.find(doc => doc.path === path)?.business);
        }
        expect(desired.nutrition?.['2026-12-10'].weight).toBe(80);
        expect(desired.nutrition?.['2026-12-11'].steps).toBe(20);
        expect(desired.nutrition?.['2026-12-14'].steps).toBe(1234);
        expect(desired.history?.map(item => item.id).sort()).toEqual(['w-dec', 'w-nov']);
    });

    it('moves a workout across months without dropping the other sessions', async () => {
        const cloud = server({ history: [workout('w1', '2026-11-10'), workout('w2', '2026-11-11')] });
        await open(cloud);
        const current = (await snapshot()).data;
        expect(await submit(cloud, { type: 'history.upsert', workout: workout('w1', '2026-12-02') })).toBe('acknowledged');
        const desired = (await snapshot()).data;
        expect(committedPaths(cloud)).toEqual(replacementsFromFullProjection(current, desired));
        expect(committedPaths(cloud)).toEqual(['history_months/2026-11', 'history_months/2026-12']);
        expect(desired.history?.map(item => item.id).sort()).toEqual(['w1', 'w2']);
        expect((await readOnlineLocalArchive(scope)).documents.find(doc => doc.path === 'history_months/2026-11')?.business)
            .toEqual({ w2: expect.objectContaining({ id: 'w2' }) });
    });

    it('adds the first month of an opened account without rewriting the existing root', async () => {
        const cloud = server({});
        await open(cloud);
        const before = await readOnlineLocalArchive(scope);
        expect(before.documents.map(doc => doc.path)).toEqual(['']);
        expect(await submit(cloud, { type: 'activity-steps.set', date: '2026-12-14', steps: 50 })).toBe('acknowledged');
        expect(committedPaths(cloud)).toEqual(['nutrition_months/2026-12']);
        expect((await snapshot()).data.nutrition?.['2026-12-14'].steps).toBe(50);
        expect((await readOnlineLocalArchive(scope)).documents.find(doc => doc.path === '')?.business)
            .toEqual(before.documents.find(doc => doc.path === '')?.business);
    });

    it('merges a stale editor against later data in the same month', async () => {
        const cloud = server({ nutrition: { '2026-12-10': day('2026-12-10', { steps: 10, weight: 80 }) } });
        await open(cloud);
        const shown = (await snapshot()).data;
        expect(await submit(cloud, { type: 'activity-steps.set', date: '2026-12-10', steps: 99 })).toBe('acknowledged');
        expect(await submitOnlineDomainOperations(scope, (await snapshot()).revision,
            { type: 'nutrition-day.patch', date: '2026-12-10', patch: { weight: 81 } },
            legalConsent, catalog, key, cloud.transport, undefined, { shown })).toBe('acknowledged');
        const saved = (await snapshot()).data.nutrition?.['2026-12-10'];
        expect(saved).toMatchObject({ steps: 99, weight: 81 });
    });

    it('empties a month shard when its last workout is removed and keeps the other month', async () => {
        const cloud = server({ history: [workout('w1', '2026-11-10'), workout('w2', '2026-12-10')] });
        await open(cloud);
        const current = (await snapshot()).data;
        expect(await submit(cloud, { type: 'history.delete', id: 'w1' })).toBe('acknowledged');
        const desired = (await snapshot()).data;
        expect(committedPaths(cloud)).toEqual(replacementsFromFullProjection(current, desired));
        expect(committedPaths(cloud)).toEqual(['history_months/2026-11']);
        expect(desired.history?.map(item => item.id)).toEqual(['w2']);
        expect((await readOnlineLocalArchive(scope)).documents.find(doc => doc.path === 'history_months/2026-11')?.business)
            .toEqual({});
    });

    it('saves a meal without dropping the other day or recomputing another month', async () => {
        const meal = { id: 'meal-1', name: 'Riso', meal: 'pranzo', quantity: 100, baseQty: 100, kcal: 350, carbs: 75, pro: 7, fat: 1 };
        const other = { id: 'meal-2', name: 'Pane', meal: 'pranzo', quantity: 50, baseQty: 100, kcal: 100, carbs: 20, pro: 4, fat: 1 };
        const cloud = server({
            nutrition: {
                '2026-11-11': day('2026-11-11', { steps: 10 }),
                '2026-12-10': day('2026-12-10', { meals: [other], ...calculateLoggedMealTotals([other]) }),
                '2026-12-11': day('2026-12-11', { weight: 80 }),
            },
        });
        await open(cloud);
        const current = (await snapshot()).data;
        expect(await submit(cloud, { type: 'nutrition-meal.upsert', date: '2026-12-10', meal })).toBe('acknowledged');
        const desired = (await snapshot()).data;
        expect(committedPaths(cloud)).toEqual(replacementsFromFullProjection(current, desired));
        expect(committedPaths(cloud)).toEqual(['nutrition_months/2026-12']);
        expect(calculateLoggedMealTotals([meal, other])).toEqual({ kcal: 400, carbs: 85, pro: 9, fat: 1.5 });
        expect(desired.nutrition?.['2026-12-10']).toMatchObject({ kcal: 400, carbs: 85, pro: 9, fat: 1.5 });
        expect(desired.nutrition?.['2026-12-10'].meals?.map(item => item.id).sort()).toEqual(['meal-1', 'meal-2']);
        expect(desired.nutrition?.['2026-12-11'].weight).toBe(80);
        expect(desired.nutrition?.['2026-11-11'].steps).toBe(10);
    });

    it('completes a workout into history without rewriting another month', async () => {
        const cloud = server({
            activeWorkout: workout('w-dec'),
            history: [workout('w-nov', '2026-11-10'), workout('w-kept', '2026-12-09')],
        });
        await open(cloud);
        const current = (await snapshot()).data;
        expect(await submit(cloud, complete(workout('w-dec')))).toBe('acknowledged');
        const desired = (await snapshot()).data;
        expect(committedPaths(cloud)).toEqual(replacementsFromFullProjection(current, desired));
        expect(committedPaths(cloud)).toEqual(['', 'history_months/2026-12']);
        expect(desired.activeWorkout).toBeNull();
        expect(desired.history?.map(item => item.id).sort()).toEqual(['w-dec', 'w-kept', 'w-nov']);
    });

    it('moves a workout from the month another tab already wrote, not only the stale month', async () => {
        const cloud = server({ history: [workout('w1', '2026-11-10'), workout('w2', '2026-12-10')] });
        await open(cloud);
        const shown = (await snapshot()).data;
        expect(await submit(cloud, { type: 'history.upsert', workout: workout('w1', '2026-12-02') })).toBe('acknowledged');
        expect(await submitOnlineDomainOperations(scope, (await snapshot()).revision,
            { type: 'history.upsert', workout: workout('w1', '2026-10-03') },
            legalConsent, catalog, key, cloud.transport, undefined, { shown })).toBe('acknowledged');
        const saved = (await snapshot()).data;
        expect(saved.history?.map(item => item.id).sort()).toEqual(['w1', 'w2']);
        expect(saved.history?.find(item => item.id === 'w1')?.date).toBe('2026-10-03');
        const archive = await readOnlineLocalArchive(scope);
        expect(archive.documents.find(doc => doc.path === 'history_months/2026-12')?.business).toEqual({
            w2: expect.objectContaining({ id: 'w2' }),
        });
        expect(archive.documents.find(doc => doc.path === 'history_months/2026-10')?.business).toEqual({
            w1: expect.objectContaining({ id: 'w1', date: '2026-10-03' }),
        });
        expect(archive.documents.find(doc => doc.path === 'history_months/2026-11')?.business ?? {}).toEqual({});
    });

    it('writes only the root when the profile changes', async () => {
        const cloud = server({
            profile: { height: '170' },
            history: [workout('w-nov', '2026-11-10')],
            nutrition: { '2026-12-10': day('2026-12-10', { steps: 10 }) },
        });
        await open(cloud);
        const current = (await snapshot()).data;
        const beforeArchive = await readOnlineLocalArchive(scope);
        expect(await submit(cloud, { type: 'profile.patch', patch: { height: '171' } })).toBe('acknowledged');
        const desired = (await snapshot()).data;
        expect(committedPaths(cloud)).toEqual(replacementsFromFullProjection(current, desired));
        expect(committedPaths(cloud)).toEqual(['']);
        const afterArchive = await readOnlineLocalArchive(scope);
        for (const path of ['history_months/2026-11', 'nutrition_months/2026-12']) {
            expect(afterArchive.documents.find(doc => doc.path === path)?.business)
                .toEqual(beforeArchive.documents.find(doc => doc.path === path)?.business);
        }
        expect(desired.profile?.height).toBe('171');
    });

    it('refuses a save against another revision without writing', async () => {
        const cloud = server({ history: [workout('w1')] });
        await open(cloud);
        const bytes = await get(storageKey);
        await expect(submitOnlineDomainOperations(scope, 6, { type: 'profile.patch', patch: { height: '171' } },
            legalConsent, catalog, key, cloud.transport)).rejects.toThrow('copia locale preservata');
        expect(await get(storageKey)).toBe(bytes);
        expect(cloud.transport.commit).not.toHaveBeenCalled();
    });
});

describe('server answers that contradict the save or the archive', () => {
    const steps: DomainOperation = { type: 'activity-steps.set', date: '2026-12-14', steps: 1234 };
    type Receipt = Record<string, unknown> & { currentRevision: number };

    /** A save already stored by the server, whose confirmation was lost. */
    async function unconfirmed() {
        const cloud = server({});
        await open(cloud);
        cloud.transport.commit.mockRejectedValueOnce(new OnlineDeliveryUnavailableError(503));
        await submit(cloud, steps);
        const { batch, requestHash } = (await readOnlineLocalArchive(scope)).pending!;
        return { cloud, batch, bytes: await get(storageKey), read: { ...batch, requestHash } };
    }

    it.each<[string, Receipt | Record<string, unknown>]>([
        ['another save', { batchId: '00000000-0000-4000-8000-000000000000' }],
        ['another content', { requestHash: 'b'.repeat(64) }],
        ['another session', { sameSession: false }],
        ['another generation', { recoveryGeneration: 3 }],
        ['a revision the save never asked for', { committedRevision: 9, currentRevision: 9 }],
        ['a revision older than the save', { currentRevision: 6 }],
        ['a commit newer than the archive', { currentRevision: 7 }],
        ['a free slot in an archive that moved on', { outcome: 'retryable', committedRevision: undefined }],
    ])('keeps the unfinished save when the receipt is for %s', async (_name, change) => {
        const { cloud, batch, bytes, read } = await unconfirmed();
        cloud.apply(batch.batchId, batch.documents);
        const honest = await cloud.transport.inspect(read) as Receipt;
        cloud.transport.inspect.mockResolvedValue(JSON.parse(JSON.stringify({ ...honest, ...change })));
        await expect(open(cloud)).rejects.toThrow();
        expect(await get(storageKey)).toBe(bytes);
    });

    it('checks the stored receipt when the reply to a save is not valid', async () => {
        const cloud = server({});
        await open(cloud);
        const commit = cloud.transport.commit.getMockImplementation()!;
        cloud.transport.commit.mockImplementationOnce(async batch => ({ ...await commit(batch) as object, requestHash: 'b'.repeat(64) }));
        cloud.transport.inspect.mockClear();
        expect(await submit(cloud, steps)).toBe('acknowledged');
        expect(cloud.transport.inspect).toHaveBeenCalledTimes(1);
        expect(cloud.revision()).toBe(8);
    });

    it('does not accept a download that lost or altered the confirmed save', async () => {
        const { cloud, batch, bytes } = await unconfirmed();
        cloud.apply(batch.batchId, batch.documents);
        const saved = batch.documents.find(entry => entry.path !== '')!.path;
        const honest = await cloud.transport.page({ after: null }) as { documents: Array<{ path: string; document: unknown }> };
        const other = sealOnlineCloudDocument(key, uid, saved, { '2026-12-14': { date: '2026-12-14', steps: 1 } }, 8, 1);
        for (const documents of [
            honest.documents.filter(entry => entry.path !== saved),
            honest.documents.map(entry => entry.path === saved ? { ...entry, document: other } : entry),
        ]) {
            cloud.transport.page.mockResolvedValueOnce({ ...honest, documents });
            await expect(open(cloud)).rejects.toThrow('copia locale preservata');
            expect(await get(storageKey)).toBe(bytes);
        }
        expect(await open(cloud)).toMatchObject({ kind: 'ready', snapshot: { revision: 8 } });
    });

    it('does not replace the device copy with an older archive', async () => {
        const cloud = server({});
        await open(cloud);
        await submit(cloud, steps);
        const bytes = await get(storageKey);
        await expect(open(server({}))).rejects.toThrow('copia locale preservata');
        expect(await get(storageKey)).toBe(bytes);
    });

    it('does not overwrite a save made by another tab during the download', async () => {
        const cloud = server({});
        await open(cloud);
        const page = cloud.transport.page.getMockImplementation()!;
        let bytes: unknown;
        cloud.transport.page.mockImplementationOnce(async query => {
            const answer = await page(query);
            await submit(cloud, steps);
            bytes = await get(storageKey);
            return answer;
        });
        await expect(open(cloud)).rejects.toThrow('copia locale preservata');
        expect(await get(storageKey)).toBe(bytes);
        expect((await snapshot()).data.nutrition?.['2026-12-14'].steps).toBe(1234);
    });

    describe('while downloading several pages', () => {
        const months = Array.from({ length: 10 }, (_, index) => '2026-' + String(index + 1).padStart(2, '0') + '-10');
        type Page = { revision: number; nextAfter: string | null; complete: boolean; documents: unknown[] };
        it.each<[string, 0 | 1, (page: Page) => object]>([
            ['another account', 0, () => ({ uid: 'k_' + 'T'.repeat(43) })],
            ['another consent', 0, () => ({ consentRevision: 3 })],
            ['another epoch', 0, () => ({ fenceEpoch: 6 })],
            ['another generation', 0, () => ({ recoveryGeneration: 3 })],
            ['fewer documents than a full page', 0, page => ({ documents: page.documents.slice(0, 7) })],
            ['a position different from its last document', 0, () => ({ nextAfter: 'history_months/2026-01' })],
            ['an end that still points further', 0, () => ({ complete: true })],
            ['a revision changed half way', 1, page => ({ revision: page.revision + 1 })],
            ['nothing where more was announced', 1, () => ({ documents: [] })],
        ])('refuses a page with %s', async (_name, position, change) => {
            const cloud = server({ history: months.map((date, index) => workout('w' + index, date)) });
            const page = cloud.transport.page.getMockImplementation()!;
            const honest = await readCompleteOnlineSnapshot(scope, key, cloud.transport);
            expect(honest.documents).toHaveLength(11);
            let index = 0;
            cloud.transport.page.mockImplementation(async query => {
                const answer = await page(query) as Page;
                return index++ === position ? { ...answer, ...change(answer) } : answer;
            });
            await expect(readCompleteOnlineSnapshot(scope, key, cloud.transport)).rejects.toThrow();
        });
    });

    it.each<[string, Record<string, Record<string, unknown>>]>([
        ['the same workout in two months', {
            'history_months/2026-11': { w1: workout('w1', '2026-11-10') }, 'history_months/2026-12': { w1: workout('w1') },
        }],
        ['a different consent', { '': { legalConsent: { ...legalConsent, acceptedAt: '2026-12-15T10:00:00.000Z' } } }],
        ['a day the app would silently drop', { 'nutrition_months/2026-12': { '2026-12-14': { date: '2026-12-14', steps: 'molti' } } }],
    ])('does not open an account containing %s', async (_name, documents) => {
        const cloud = server({});
        const root = projectDocuments(userData({}), catalog).get('')!;
        const entries = Object.entries(documents).map(([path, business]) => ({
            path, document: sealOnlineCloudDocument(key, uid, path, path === '' ? { ...root, ...business } : business, 8, 1),
        }));
        cloud.apply('fixture', entries as Batch['documents']);
        await expect(open(cloud)).rejects.toThrow();
        expect(await get(storageKey)).toBeUndefined();
    });
});
