import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clear, get } from 'idb-keyval';
import { createAndMigrateVault } from '../../../src/lib/sync/secureArchiveMigration';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import { updateArchiveRecord } from '../../../src/lib/sync/secureArchiveRepository';
import { LEGAL_VERSIONS } from '../../../src/lib/legalVersions';
import { UserDataSchema } from '../../../src/lib/schema';
import { projectDocuments } from '../../../src/lib/sync/documentProjection';
import type { DomainOperation } from '../../../src/lib/sync/domainOperations';
import type { OnlineDraftAttempt } from '../../../src/lib/sync/onlineDraftAttempt';
import { sealOnlineCloudDocument } from '../../../src/lib/sync/cloudDocumentCipher';
import {
    assertOnlineLocalArchiveDurable, captureOnlineLocalSession, OnlineDeliveryUnavailableError, readOnlineLocalArchive, type OnlineSessionTransport,
} from '../../../src/lib/sync/onlineSessionLocal';
import { inspectOnlineDraftAttempt } from '../../../src/lib/sync/onlineSessionRecovery';
import {
    prepareOnlineFitnessArchive, readCompleteOnlineSnapshot, readOnlineFitnessSnapshot,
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
    };
    return { transport, apply, receipts, revision: () => revision };
}
type Server = ReturnType<typeof server>;

const open = (cloud: Server) => prepareOnlineFitnessArchive(scope, legalConsent, catalog, key, cloud.transport);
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
        expect(opened).toMatchObject({ kind: 'ready', snapshot: { revision: 8, recoveryCount: 0 } });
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
        expect(await inspect()).toBe('confirmed');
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
