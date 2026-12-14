import 'fake-indexeddb/auto';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { clear, get, del } from 'idb-keyval';
import { createAndMigrateVault } from '../../../src/lib/sync/secureArchiveMigration';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import { updateArchiveRecord } from '../../../src/lib/sync/secureArchiveRepository';
import { readLocal, initializeLocal } from '../../../src/lib/sync/localArchiveBootstrap';
import { UserDataSchema } from '../../../src/lib/schema';
import { rootDocument } from '../../../src/lib/sync/documentProjection';
import type { UserData } from '../../../src/types';
import { captureOnlineLocalSession, readOnlineLocalArchive, stageOnlineLocalSave, resumeOnlineLocalSave, refreshOnlineLocalArchive } from '../../../src/lib/sync/onlineSessionLocal';
import { sealOnlineCloudDocument } from '../../../src/lib/sync/cloudDocumentCipher';
import { onlineBatchHash, parseOnlineBatch } from '../../../cloudflare/api/online-session-contract.mjs';

const uid = 'online-synthetic-owner';
const owner = 'user:' + uid;
const storageKey = 'logbook:v2:' + owner;
const key = new Uint8Array(32).fill(17);
const principal = { uid, fenceEpoch: 5, healthConsentRevision: 1 };
const token = (byte: number) => btoa(String.fromCharCode(...new Uint8Array(32).fill(byte)))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const root = (height: string) => rootDocument(UserDataSchema.parse({ profile: { height } }) as unknown as UserData);
let cookie: string;
let online: boolean;
let current: boolean;
let scope: Awaited<ReturnType<typeof captureOnlineLocalSession>>;
const capture = () => captureOnlineLocalSession(principal, () => current, () => cookie, () => online);
const setToken = (n: number) => { cookie = '__Host-logbook_csrf=' + token(n); };

beforeEach(async () => {
    lockAllVaults();
    await clear();
    localStorage.clear();
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, run: () => Promise<unknown>) => run() } });
    setToken(1); online = true; current = true;
    await createAndMigrateVault(owner);
    scope = await capture();
    // Synthetic V6 only. Existing V5 conversion is deliberately not implemented.
    await updateArchiveRecord(owner, () => ({
        version: 6, dataSchemaVersion: 1, syncProtocolVersion: 4, owner,
        sessionWitness: scope.sessionWitness, fenceEpoch: 5, consentRevision: 1,
        revision: 0, serverRevision: 7, documents: [{ path: '', revision: 7, business: root('170') }],
    }));
});
afterEach(() => {
    lockAllVaults();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const stage = () => stageOnlineLocalSave(scope, 7, [{ path: '', business: root('171') }], key);
type Intent = Awaited<ReturnType<typeof stage>>;
function transport(intent: Intent, sameSession = true) {
    let written = false;
    const proof = () => written
        ? { outcome: 'committed', batchId: intent.batch.batchId, requestHash: intent.requestHash,
            currentRevision: 8, committedRevision: 8, sameSession }
        : { outcome: sameSession ? 'retryable' : 'recovery-only', batchId: intent.batch.batchId,
            requestHash: intent.requestHash, currentRevision: 7, sameSession };
    return {
        inspect: vi.fn(async (query: unknown, csrf: string) => {
            expect(csrf).toBe(cookie.split('=')[1]);
            expect(query).toEqual({ batchId: intent.batch.batchId, requestHash: intent.requestHash,
                sessionWitness: intent.batch.sessionWitness, expectedRevision: 7, expectedFenceEpoch: 5, consentRevision: 1 });
            return proof();
        }),
        commit: vi.fn(async (batch: Intent['batch'], csrf: string) => {
            expect(csrf).toBe(token(1));
            expect(batch).toEqual(intent.batch);
            expect((await readOnlineLocalArchive(scope)).pending).toEqual(intent);
            written = true;
            return proof();
        }),
        markWritten: () => { written = true; },
    };
}

describe('online account candidate durable local save', () => {
    it('persists exact encrypted bytes before delivery and acknowledges one current receipt', async () => {
        const intent = await stage();
        expect(await onlineBatchHash(parseOnlineBatch(intent.batch))).toBe(intent.requestHash);
        expect((await readOnlineLocalArchive(scope)).pending).toEqual(intent);
        const bytes = await get<string>(storageKey);
        expect(bytes).toMatch(/^tlb-sealed:v1:/);
        expect(bytes).not.toContain(token(1));
        expect(bytes).not.toContain('height');
        const t = transport(intent);
        expect(await resumeOnlineLocalSave(scope, key, t)).toBe('acknowledged');
        const after = await readOnlineLocalArchive(scope);
        expect(after.pending).toBeUndefined();
        expect(after.serverRevision).toBe(8);
        expect(after.documents).toEqual([{ path: '', revision: 8, business: root('171') }]);
        expect(t.commit).toHaveBeenCalledTimes(1);
        expect(await resumeOnlineLocalSave(scope, key, t)).toBe('idle');
        expect(t.commit).toHaveBeenCalledTimes(1);
    });

    it('keeps the original nonce and ID across loss of response and restart of the calling scope', async () => {
        const intent = await stage();
        const t = transport(intent);
        t.commit.mockImplementationOnce(async () => { t.markWritten(); throw Error('lost response'); });
        scope = await capture();
        expect(await resumeOnlineLocalSave(scope, key, t)).toBe('acknowledged');
        expect(t.inspect).toHaveBeenCalledTimes(2);
        expect(t.commit).toHaveBeenCalledTimes(1);
        expect((await readOnlineLocalArchive(scope)).serverRevision).toBe(8);
    });

    it('preserves pending bytes on offline or new session; never resends', async () => {
        const intent = await stage();
        const bytes = await get(storageKey);
        online = false;
        const t = transport(intent);
        await expect(resumeOnlineLocalSave(scope, key, t)).rejects.toThrow();
        expect(t.inspect).not.toHaveBeenCalled();
        await expect(stage()).rejects.toThrow();
        online = true;
        setToken(2);
        const replacement = await capture();
        const historical = transport(intent, false);
        expect(await resumeOnlineLocalSave(replacement, key, historical)).toBe('recovery-only');
        expect(historical.commit).not.toHaveBeenCalled();
        historical.markWritten();
        expect(await resumeOnlineLocalSave(replacement, key, historical)).toBe('refresh-required');
        expect(historical.commit).not.toHaveBeenCalled();
        expect(await get(storageKey)).toBe(bytes);
        await expect(stageOnlineLocalSave(replacement, 7, [{ path: '', business: root('172') }], key)).rejects.toThrow();
        expect(await get(storageKey)).toBe(bytes);
    });

    it('does not acknowledge an unrelated receipt or a response after session invalidation', async () => {
        const intent = await stage();
        const bytes = await get(storageKey);
        const t = transport(intent);
        t.inspect.mockResolvedValueOnce({ outcome: 'committed', batchId: 'other', requestHash: intent.requestHash,
            currentRevision: 8, committedRevision: 8, sameSession: true });
        await expect(resumeOnlineLocalSave(scope, key, t)).rejects.toThrow();
        expect(t.commit).not.toHaveBeenCalled();
        t.inspect.mockImplementationOnce(async () => {
            current = false;
            return { outcome: 'committed', batchId: intent.batch.batchId, requestHash: intent.requestHash,
                currentRevision: 8, committedRevision: 8, sameSession: true };
        });
        await expect(resumeOnlineLocalSave(scope, key, t)).rejects.toThrow();
        expect(await get(storageKey)).toBe(bytes);
    });

    it('serializes competing stages and rejects old-format reads and initialization', async () => {
        const results = await Promise.allSettled([stage(), stage()]);
        expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
        const bytes = await get(storageKey);
        await expect(readLocal(owner)).rejects.toThrow();
        await expect(initializeLocal(owner, UserDataSchema.parse({}) as unknown as UserData)).rejects.toThrow();
        expect(await get(storageKey)).toBe(bytes);
    });

    it('never sends if a local transaction fails or the session changes inside the transaction', async () => {
        const bytes = await get(storageKey);
        const original = IDBObjectStore.prototype.get;
        // First read loads the base; the second belongs to the stage's update.
        let reads = 0;
        vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, query) {
            const request = original.call(this, query);
            if (query === storageKey && ++reads === 2) current = false;
            return request;
        });
        await expect(stage()).rejects.toThrow();
        vi.restoreAllMocks();
        expect(await get(storageKey)).toBe(bytes);
    });
});

function pageAt(revision: number, height: string) {
    return { uid, revision, fenceEpoch: 5, consentRevision: 1, complete: true, nextAfter: null,
        documents: [{ path: '', revision, document: sealOnlineCloudDocument(key, uid, '', root(height), revision, 1) }] };
}

describe('online account candidate hydration and session replacement', () => {
    it('opens the current server archive and quarantines uncommitted old-session changes, without sending them', async () => {
        const intent = await stage();
        setToken(2);
        const replacement = await capture();
        const old = transport(intent, false);
        const page = vi.fn(async () => pageAt(9, '175'));
        expect(await refreshOnlineLocalArchive(replacement, key, { inspect: old.inspect, page })).toBe('ready');
        const ready = await readOnlineLocalArchive(replacement);
        expect(ready.serverRevision).toBe(9);
        expect(ready.documents[0].business).toEqual(root('175'));
        expect(ready.pending).toBeUndefined();
        expect(ready.recovery).toEqual([intent]);
        expect(old.commit).not.toHaveBeenCalled();
        expect(page).toHaveBeenCalledTimes(1);
        await stageOnlineLocalSave(replacement, 9, [{ path: '', business: root('176') }], key);
        const next = await readOnlineLocalArchive(replacement);
        expect(next.recovery).toEqual([intent]);
        expect(next.pending?.batch.sessionWitness).toBe(replacement.sessionWitness);
    });

    it('retains a same-session retryable save rather than overwriting it with hydration', async () => {
        const intent = await stage();
        const original = await get(storageKey);
        const t = transport(intent);
        const page = vi.fn(async () => pageAt(7, '170'));
        expect(await refreshOnlineLocalArchive(scope, key, { inspect: t.inspect, page })).toBe('pending');
        expect(page).not.toHaveBeenCalled();
        expect(await get(storageKey)).toBe(original);
        t.inspect.mockResolvedValueOnce({ outcome: 'recovery-only', batchId: intent.batch.batchId,
            requestHash: intent.requestHash, currentRevision: 8, sameSession: true });
        expect(await refreshOnlineLocalArchive(scope, key, { inspect: t.inspect,
            page: async () => pageAt(8, '173') })).toBe('ready');
        expect((await readOnlineLocalArchive(scope)).recovery).toEqual([intent]);
        expect(t.commit).not.toHaveBeenCalled();
    });

    it('never applies a historical committed snapshot over a newer server revision', async () => {
        const intent = await stage();
        setToken(2);
        const replacement = await capture();
        const t = transport(intent, false);
        t.markWritten();
        const bytes = await get(storageKey);
        await expect(refreshOnlineLocalArchive(replacement, key, { inspect: t.inspect,
            page: async () => pageAt(8, '173') })).rejects.toThrow();
        expect(await get(storageKey)).toBe(bytes);
        expect(await refreshOnlineLocalArchive(replacement, key, { inspect: t.inspect,
            page: async () => pageAt(9, '174') })).toBe('ready');
        const ready = await readOnlineLocalArchive(replacement);
        expect(ready.documents[0].business).toEqual(root('174'));
        expect(ready.pending).toBeUndefined();
        expect(ready.recovery).toBeUndefined();
        expect(t.commit).not.toHaveBeenCalled();
    });

    it('installs only a complete authenticated scan and never treats corrupt or old-format bytes as empty', async () => {
        const bytes = await get(storageKey);
        const inspect = vi.fn();
        const tampered = pageAt(9, '180');
        tampered.documents[0].document._sealed.ciphertext = 'B'.repeat(48);
        await expect(refreshOnlineLocalArchive(scope, key, { inspect, page: async () => tampered })).rejects.toThrow();
        await expect(refreshOnlineLocalArchive(scope, key, { inspect, page: async () => pageAt(6, '180') })).rejects.toThrow();
        await expect(refreshOnlineLocalArchive(scope, key, { inspect, page: async () => ({ ...pageAt(9, '180'), uid: 'other' }) })).rejects.toThrow();
        expect(await get(storageKey)).toBe(bytes);
        await del(storageKey);
        await initializeLocal(owner, UserDataSchema.parse({}) as unknown as UserData);
        const legacy = await get(storageKey);
        const page = vi.fn(async () => pageAt(9, '180'));
        await expect(refreshOnlineLocalArchive(scope, key, { inspect, page })).rejects.toThrow();
        expect(page).not.toHaveBeenCalled();
        expect(await get(storageKey)).toBe(legacy);
    });

    it('opens a new local archive only after a fully verified server scan', async () => {
        await del(storageKey);
        const inspect = vi.fn();
        expect(await refreshOnlineLocalArchive(scope, key, { inspect, page: async () => pageAt(9, '179') })).toBe('ready');
        expect((await readOnlineLocalArchive(scope)).serverRevision).toBe(9);
        expect(inspect).not.toHaveBeenCalled();
    });
});
