import 'fake-indexeddb/auto';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { clear, get, del } from 'idb-keyval';
import { createAndMigrateVault } from '../../../src/lib/sync/secureArchiveMigration';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import { updateArchiveRecord } from '../../../src/lib/sync/secureArchiveRepository';
import { readLocal, initializeLocal } from '../../../src/lib/sync/localArchiveBootstrap';
import { LEGAL_VERSIONS } from '../../../src/lib/legalVersions';
import { UserDataSchema } from '../../../src/lib/schema';
import { rootDocument, projectDocuments } from '../../../src/lib/sync/documentProjection';
import type { UserData, CachedGlobalCatalog, LegalConsent } from '../../../src/types';
import {
    captureOnlineLocalSession, ONLINE_SESSION_PAGE_SIZE, readOnlineLocalArchive, type OnlineSessionTransport,
} from '../../../src/lib/sync/onlineSessionLocal';
import { stageOnlineLocalSave, resumeOnlineLocalSave } from '../../../src/lib/sync/onlineSessionDelivery';
import {
    refreshOnlineLocalArchive as refreshArchive, readOnlineFitnessSnapshot,
} from '../../../src/lib/sync/onlineSessionRefresh';
import { submitOnlineDomainOperations } from '../../../src/lib/sync/onlineSessionSave';
import { newOnlineDraftLedger, newOnlineAttemptId, prepareOnlineDraftAttempt, classifyOnlineDraftAttempt, type OnlineDraftAttempt } from '../../../src/lib/sync/onlineDraftAttempt';
import { sealOnlineCloudDocument } from '../../../src/lib/sync/cloudDocumentCipher';
import { onlineBatchHash, parseOnlineBatch, ONLINE_SESSION_PAGE_SIZE as WORKER_ONLINE_SESSION_PAGE_SIZE } from '../../../cloudflare/api/online-session-contract.mjs';
import { owner as fixtureUid, withFixture, D1SqliteAdapter, makeEnv, syntheticSessionHash } from '../../cloudflare/cf02-documents-fixture.mjs';
import { commitOnlineSessionBatch, inspectOnlineSessionBatch, readOnlineSessionPage, writeOnlineBulk } from '../../../cloudflare/api/online-session-store.mjs';
import { finishOnlineConversion } from '../../../cloudflare/api/online-conversion-store.mjs';
import { releaseCloudAccountDataKey } from '../../../cloudflare/api/cloud-key-store.mjs';
import { reconciliationSql } from '../../../scripts/plan-d1-emergency-restore.mjs';
import { hashSessionSecret } from '../../../cloudflare/auth/session-gate.mjs';

const uid = fixtureUid;
const owner = 'user:' + uid;
const storageKey = 'logbook:v2:' + owner;
const key = new Uint8Array(32).fill(17);
const principal = { uid, fenceEpoch: 5, healthConsentRevision: 1, recoveryGeneration: 2 };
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
    // Synthetic V6 for ordinary save tests; first activation is tested separately.
    await updateArchiveRecord(owner, () => ({
        version: 6, dataSchemaVersion: 1, syncProtocolVersion: 4, owner,
        sessionWitness: scope.sessionWitness, fenceEpoch: 5, consentRevision: 1, recoveryGeneration: 2,
        revision: 0, serverRevision: 7, documents: [{ path: '', revision: 7, business: root('170') }],
    }));
});
afterEach(() => {
    lockAllVaults();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

// Transport/storage fixtures intentionally exercise raw snapshots without a
// legal-consent/catalog context. Full business validation is tested separately.
const refreshOnlineLocalArchive = (...args: Parameters<typeof refreshArchive> extends [...infer First, unknown] ? First : never) =>
    refreshArchive(...args, () => {});
const stage = () => stageOnlineLocalSave(scope, 7, [{ path: '', business: root('171') }], key);
type Intent = Awaited<ReturnType<typeof stage>>;
function transport(intent: Intent, sameSession = true) {
    let written = false;
    const proof = () => written
        ? { outcome: 'committed', batchId: intent.batch.batchId, requestHash: intent.requestHash,
            currentRevision: 8, committedRevision: 8, sameSession, recoveryGeneration: 2 }
        : { outcome: sameSession ? 'retryable' : 'recovery-only', batchId: intent.batch.batchId,
            requestHash: intent.requestHash, currentRevision: 7, sameSession, recoveryGeneration: 2 };
    return {
        inspect: vi.fn(async (query: unknown, csrf: string) => {
            expect(csrf).toBe(cookie.split('=')[1]);
            expect(query).toEqual({ batchId: intent.batch.batchId, requestHash: intent.requestHash,
                sessionWitness: intent.batch.sessionWitness, expectedRevision: 7, expectedFenceEpoch: 5, consentRevision: 1, expectedRecoveryGeneration: 2 });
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
            currentRevision: 8, committedRevision: 8, sameSession: true, recoveryGeneration: 2 });
        await expect(resumeOnlineLocalSave(scope, key, t)).rejects.toThrow();
        expect(t.commit).not.toHaveBeenCalled();
        t.inspect.mockImplementationOnce(async () => {
            current = false;
            return { outcome: 'committed', batchId: intent.batch.batchId, requestHash: intent.requestHash,
                currentRevision: 8, committedRevision: 8, sameSession: true, recoveryGeneration: 2 };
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
        // First read opens the envelope; the second belongs to the stage's update.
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
    return { uid, revision, fenceEpoch: 5, consentRevision: 1, recoveryGeneration: 2, complete: true, nextAfter: null,
        documents: [{ path: '', revision, document: sealOnlineCloudDocument(key, uid, '', root(height), revision, 1) }] };
}

describe('online account candidate hydration and session replacement', () => {
    it('opens the current server archive and sets the old-session save aside for merging, without sending it', async () => {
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
        expect(ready.unsent).toEqual({ writtenAt: intent.writtenAt, changes: [{ path: '', business: root('171') }],
            baseDocuments: [{ path: '', previous: { revision: 7, business: root('170') } }] });
        expect(old.commit).not.toHaveBeenCalled();
        expect(page).toHaveBeenCalledTimes(1);
        // No other save may start, and so hide it, before the merge.
        await expect(stageOnlineLocalSave(replacement, 9, [{ path: '', business: root('176') }], key)).rejects.toThrow();
        await stageOnlineLocalSave(replacement, 9, [{ path: '', business: root('176') }], key, { resolvesUnsent: true });
        const next = await readOnlineLocalArchive(replacement);
        expect(next.unsent).toBeUndefined();
        expect(next.pending?.batch.sessionWitness).toBe(replacement.sessionWitness);
    });

    it('rejects an unsent save whose starting documents do not match its changes', async () => {
        const intent = await stage();
        const old = transport(intent);
        old.inspect.mockResolvedValueOnce({ outcome: 'recovery-only', batchId: intent.batch.batchId,
            requestHash: intent.requestHash, currentRevision: 8, sameSession: true, recoveryGeneration: 2 });
        await refreshOnlineLocalArchive(scope, key, { inspect: old.inspect, page: async () => pageAt(8, '173') });
        const archive = await readOnlineLocalArchive(scope);
        for (const baseDocuments of [
            [{ path: 'history_months/2026-12', previous: null }],
            [],
        ]) {
            await updateArchiveRecord(owner, () => ({ ...archive, unsent: { ...archive.unsent!, baseDocuments } }));
            const bytes = await get(storageKey);
            await expect(readOnlineLocalArchive(scope)).rejects.toThrow();
            await expect(refreshOnlineLocalArchive(scope, key, { inspect: old.inspect,
                page: async () => pageAt(8, '173') })).rejects.toThrow();
            expect(await get(storageKey)).toBe(bytes);
        }
        expect(old.commit).not.toHaveBeenCalled();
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
            requestHash: intent.requestHash, currentRevision: 8, sameSession: true, recoveryGeneration: 2 });
        expect(await refreshOnlineLocalArchive(scope, key, { inspect: t.inspect,
            page: async () => pageAt(8, '173') })).toBe('ready');
        expect((await readOnlineLocalArchive(scope)).unsent).toEqual({ writtenAt: intent.writtenAt,
            changes: [{ path: '', business: root('171') }],
            baseDocuments: [{ path: '', previous: { revision: 7, business: root('170') } }],
        });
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
        expect(ready.unsent).toBeUndefined();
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

it('pins every page and preserves the prior archive if a later page changes or fails', async () => {
    const bytes = await get(storageKey);
    const first = pageAt(9, '175');
    for (let month = 1; month < ONLINE_SESSION_PAGE_SIZE; month++) {
        const year = 2025 + Math.floor((month - 1) / 12);
        const path = 'nutrition_months/' + year + '-' + String(((month - 1) % 12) + 1).padStart(2, '0');
        first.documents.push({ path, revision: 9, document: sealOnlineCloudDocument(key, uid, path, {}, 9, 1) });
    }
    const last = first.documents.at(-1)!.path;
    const head = { ...first, complete: false, nextAfter: last };
    const tailPath = 'nutrition_months/2026-12';
    const tail = { ...first, documents: [{ path: tailPath, revision: 9,
        document: sealOnlineCloudDocument(key, uid, tailPath, {}, 9, 1) }] };
    const page = vi.fn(async (_query: unknown) => head as unknown)
        .mockResolvedValueOnce(head).mockResolvedValueOnce({ ...tail, revision: 10 });
    await expect(refreshOnlineLocalArchive(scope, key, { inspect: vi.fn(), page })).rejects.toThrow();
    expect(await get(storageKey)).toBe(bytes);
    page.mockReset().mockResolvedValueOnce(head).mockResolvedValueOnce(tail);
    expect(await refreshOnlineLocalArchive(scope, key, { inspect: vi.fn(), page })).toBe('ready');
    expect(page.mock.calls.map(call => call[0])).toEqual([
        { after: null, expectedRevision: null, expectedRecoveryGeneration: 2 }, { after: last, expectedRevision: 9, expectedRecoveryGeneration: 2 },
    ]);
    expect((await readOnlineLocalArchive(scope)).documents).toHaveLength(ONLINE_SESSION_PAGE_SIZE + 1);
});

it('keeps the client and Worker P4 scan page size aligned and under the D1 result cap', () => {
    expect(ONLINE_SESSION_PAGE_SIZE).toBe(WORKER_ONLINE_SESSION_PAGE_SIZE);
    expect(ONLINE_SESSION_PAGE_SIZE).toBeGreaterThan(8);
    expect((ONLINE_SESSION_PAGE_SIZE + 1) * 950_000).toBeLessThan(50 * 1024 * 1024);
});

// Real SQLite, KEK and a nine-shard bulk exceed the isolated runner's 5s
// default when the two CI workers contend. The assertions are unchanged.
it('round trips the real owner vault through the actual SQLite commit, receipt and scan cores', async () => {
    await withFixture(async (db: InstanceType<typeof D1SqliteAdapter>) => {
        await finishOnlineConversion(makeEnv(db), { uid, authenticated: true, emailVerified: true, csrfVerified: true,
            rateGatePassed: true, sessionHash: syntheticSessionHash, fenceEpoch: 5, healthConsentRevision: 1 }, {
            conversionId: 'fixture-empty-conversion', expectedRevision: 0, expectedFenceEpoch: 5,
            consentRevision: 1, expectedRecoveryGeneration: 2, sessionWitness: 'c'.repeat(64), documentCount: 0,
        });
        const env = { ...makeEnv(db), CLOUD_ACCOUNT_KEK_V1: Buffer.alloc(32, 41).toString('base64') };
        const newSession = async (csrf: string, sessionByte: number) => {
            const sessionHash = await hashSessionSecret(token(sessionByte));
            // SQLite's clock can lag Date.now() by a millisecond and then
            // reject a session whose issued_at is still in its future.
            const now = Date.now() - 5000;
            db.sqlite.prepare(`INSERT INTO auth_sessions
              (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms)
              VALUES (?,?,?,?,?,?,?)`).run(sessionHash, uid, 5, await hashSessionSecret(csrf),
                now, now + 86400000, now + 2592000000);
            return { uid, authenticated: true, emailVerified: true, csrfVerified: true,
                rateGatePassed: true, sessionHash, fenceEpoch: 5, healthConsentRevision: 1 };
        };
        const firstClaims = await newSession(token(1), 9);
        const adk = await releaseCloudAccountDataKey(db, env, firstClaims);
        try {
            await del(storageKey);
            const firstTransport = {
                inspect: (query: Parameters<typeof inspectOnlineSessionBatch>[2]) => inspectOnlineSessionBatch(env, firstClaims, query),
                page: (query: Parameters<typeof readOnlineSessionPage>[2]) => readOnlineSessionPage(env, firstClaims, query),
                commit: vi.fn(async (batch: Parameters<typeof commitOnlineSessionBatch>[2]) => {
                    await commitOnlineSessionBatch(env, firstClaims, batch);
                    throw new Error('synthetic response lost after SQL commit');
                }),
            };
            expect(await refreshOnlineLocalArchive(scope, adk, firstTransport)).toBe('ready');
            const original = await stageOnlineLocalSave(scope, 1, [{ path: '', business: root('171') }], adk);
            expect(await resumeOnlineLocalSave(scope, adk, firstTransport)).toBe('acknowledged');
            expect(firstTransport.commit).toHaveBeenCalledTimes(1);
            expect((await readOnlineLocalArchive(scope)).serverRevision).toBe(2);
            await stageOnlineLocalSave(scope, 2, [{ path: '', business: root('172') }], adk);
            setToken(2);
            const nextClaims = await newSession(token(2), 10);
            const replacement = await capture();
            const nextTransport = {
                inspect: (query: Parameters<typeof inspectOnlineSessionBatch>[2]) => inspectOnlineSessionBatch(env, nextClaims, query),
                page: (query: Parameters<typeof readOnlineSessionPage>[2]) => readOnlineSessionPage(env, nextClaims, query),
                commit: vi.fn((batch: Parameters<typeof commitOnlineSessionBatch>[2]) => commitOnlineSessionBatch(env, nextClaims, batch)),
            };
            expect(await refreshOnlineLocalArchive(replacement, adk, nextTransport)).toBe('ready');
            const refreshed = await readOnlineLocalArchive(replacement);
            expect(refreshed.documents[0].business).toEqual(root('171'));
            expect(refreshed.pending).toBeUndefined();
            expect(refreshed.unsent?.changes).toEqual([{ path: '', business: root('172') }]);
            expect(nextTransport.commit).not.toHaveBeenCalled();
            await stageOnlineLocalSave(replacement, 2, [{ path: '', business: root('173') }], adk, { resolvesUnsent: true });
            expect(await resumeOnlineLocalSave(replacement, adk, nextTransport)).toBe('acknowledged');
            expect((await readOnlineLocalArchive(replacement)).serverRevision).toBe(3);
            expect(db.sqlite.prepare('SELECT count(*) AS n FROM online_sync_receipts').get()?.n).toBe(2);
            expect(db.sqlite.prepare('SELECT request_hash FROM online_sync_receipts WHERE batch_id=?').get(original.batch.batchId)?.request_hash)
                .toBe(original.requestHash);

            // An import with nine monthly shards stays one durable intent.
            // Lose both a stage response and the final ACK against real SQLite.
            const replacements = [{ path: '', business: root('175') },
                ...Array.from({ length: 9 }, (_, i) => ({
                    path: 'nutrition_months/2026-0' + (i + 1), business: {},
                }))];
            const bulkIntent = await stageOnlineLocalSave(replacement, 3, replacements, adk);
            const bytes = await get(storageKey);
            expect(bytes).toMatch(/^tlb-sealed:v1:/);
            const upload = vi.fn<NonNullable<OnlineSessionTransport['bulk']>>(async body => {
                expect((await readOnlineLocalArchive(replacement)).pending).toEqual(bulkIntent);
                const reply = await writeOnlineBulk(env, nextClaims, body);
                if (body.phase === 'finish') throw new Error('lost final acknowledgement');
                return reply;
            });
            upload.mockImplementationOnce(async body => {
                await writeOnlineBulk(env, nextClaims, body);
                throw new Error('lost first stage response');
            });
            const bulkTransport = { ...nextTransport, bulk: upload };
            expect(await resumeOnlineLocalSave(replacement, adk, bulkTransport)).toBe('pending');
            expect(await get(storageKey)).toBe(bytes);
            expect(db.sqlite.prepare('SELECT count(*) AS n FROM sync_documents').get()?.n).toBe(1);
            expect(db.sqlite.prepare('SELECT count(*) AS n FROM online_sync_receipts').get()?.n).toBe(2);
            expect(await resumeOnlineLocalSave(replacement, adk, bulkTransport)).toBe('acknowledged');
            const final = await readOnlineLocalArchive(replacement);
            expect(final.pending).toBeUndefined();
            expect(final.serverRevision).toBe(4);
            expect(final.documents).toHaveLength(10);
            expect(db.sqlite.prepare('SELECT count(*) AS n FROM sync_documents').get()?.n).toBe(10);
            expect(db.sqlite.prepare('SELECT count(*) AS n FROM online_sync_receipts').get()?.n).toBe(3);
            expect(db.sqlite.prepare('SELECT request_hash FROM online_sync_receipts WHERE batch_id=?').get(bulkIntent.batch.batchId)?.request_hash)
                .toBe(bulkIntent.requestHash);
            expect(upload.mock.calls.map(([body]) => body.phase)).toEqual(['stage', 'stage', 'stage', 'finish']);
            expect(upload.mock.calls[0][0]).toEqual(upload.mock.calls[1][0]);
            expect(db.sqlite.prepare('SELECT envelope_json FROM sync_documents WHERE uid=? AND path=\'\'').get(uid)?.envelope_json)
                .not.toContain('height');
        } finally { adk.fill(0); }
    });
}, 15_000);

it('a device ahead of an emergency restore reopens the recovered diary and saves again', async () => {
    await withFixture(async (db: InstanceType<typeof D1SqliteAdapter>) => {
        const env = { ...makeEnv(db), CLOUD_ACCOUNT_KEK_V1: Buffer.alloc(32, 41).toString('base64') };
        const claimsFor = (sessionHash: string) => ({ uid, authenticated: true, emailVerified: true, csrfVerified: true,
            rateGatePassed: true, sessionHash, fenceEpoch: 5, healthConsentRevision: 1 });
        await finishOnlineConversion(makeEnv(db), claimsFor(syntheticSessionHash), {
            conversionId: 'fixture-empty-conversion', expectedRevision: 0, expectedFenceEpoch: 5,
            consentRevision: 1, expectedRecoveryGeneration: 2, sessionWitness: 'c'.repeat(64), documentCount: 0,
        });
        const signIn = async (byte: number) => {
            setToken(byte);
            const claims = claimsFor(await hashSessionSecret(token(byte + 100)));
            const now = Date.now() - 5000;
            db.sqlite.prepare(`INSERT INTO auth_sessions
              (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms)
              VALUES (?,?,?,?,?,?,?)`).run(claims.sessionHash, uid, 5, await hashSessionSecret(token(byte)),
                now, now + 86400000, now + 2592000000);
            return { claims, scope: await capture(), transport: {
                inspect: (query: Parameters<typeof inspectOnlineSessionBatch>[2]) => inspectOnlineSessionBatch(env, claims, query),
                page: (query: Parameters<typeof readOnlineSessionPage>[2]) => readOnlineSessionPage(env, claims, query),
                commit: (batch: Parameters<typeof commitOnlineSessionBatch>[2]) => commitOnlineSessionBatch(env, claims, batch),
            } };
        };
        const before = await signIn(1);
        const adk = await releaseCloudAccountDataKey(db, env, before.claims);
        const save = async (session: typeof before, revision: number, height: string) => {
            await stageOnlineLocalSave(session.scope, revision, [{ path: '', business: root(height) }], adk);
            return resumeOnlineLocalSave(session.scope, adk, session.transport);
        };
        try {
            await del(storageKey);
            expect(await refreshOnlineLocalArchive(before.scope, adk, before.transport)).toBe('ready');
            expect(await save(before, 1, '171')).toBe('acknowledged');
            const restorePoint = db.sqlite.prepare('SELECT * FROM sync_documents').all();
            expect(await save(before, 2, '172')).toBe('acknowledged');
            expect(await save(before, 3, '173')).toBe('acknowledged');

            // Same effect as Time Travel on this owner, then the emergency SQL.
            const triggers = db.sqlite.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger'").all();
            for (const { name } of triggers) db.sqlite.exec(`DROP TRIGGER ${name}`);
            db.sqlite.exec('DELETE FROM online_sync_receipts WHERE committed_revision>2; UPDATE sync_state SET revision=2');
            db.sqlite.prepare('UPDATE sync_documents SET envelope_json=?, revision=2').run(restorePoint[0].envelope_json);
            for (const { sql } of triggers) db.sqlite.exec(String(sql));
            const raw = await signIn(2);
            await expect(refreshOnlineLocalArchive(raw.scope, adk, raw.transport)).rejects.toThrow();
            db.sqlite.exec(reconciliationSql({ purge: [] }));

            const after = await signIn(3);
            expect(await refreshOnlineLocalArchive(after.scope, adk, after.transport)).toBe('ready');
            const reopened = await readOnlineLocalArchive(after.scope);
            expect(reopened.documents[0].business).toEqual(root('171'));
            expect(await save(after, reopened.serverRevision, '174')).toBe('acknowledged');
            expect((await readOnlineLocalArchive(after.scope)).documents[0].business).toEqual(root('174'));
        } finally { adk.fill(0); }
    });
}, 15_000);

it('a renewed Recovery generation cannot replay the former intent or adopt an unpinned snapshot', async () => {
    const intent = await stage();
    const bytes = await get(storageKey);
    const renewed = await captureOnlineLocalSession({ ...principal, recoveryGeneration: 4 },
        () => current, () => cookie, () => online);
    const t = transport(intent);
    const observation = { outcome: 'recovery-only', batchId: intent.batch.batchId, requestHash: intent.requestHash,
        currentRevision: 7, sameSession: true, recoveryGeneration: 4 };
    t.inspect.mockResolvedValue(observation);
    expect(await resumeOnlineLocalSave(renewed, key, t)).toBe('recovery-only');
    expect(t.commit).not.toHaveBeenCalled();
    await expect(refreshOnlineLocalArchive(renewed, key, { inspect: t.inspect, page: async () => pageAt(7, '170') })).rejects.toThrow();
    expect(await get(storageKey)).toBe(bytes);
    expect(await refreshOnlineLocalArchive(renewed, key, { inspect: t.inspect,
        page: async () => ({ ...pageAt(7, '170'), recoveryGeneration: 4 }) })).toBe('ready');
    const fresh = await readOnlineLocalArchive(renewed);
    expect(fresh.recoveryGeneration).toBe(4);
    expect(fresh.unsent).toEqual({ writtenAt: intent.writtenAt, changes: [{ path: '', business: root('171') }],
        baseDocuments: [{ path: '', previous: { revision: 7, business: root('170') } }],
    });
    expect(fresh.pending).toBeUndefined();
});

it('does not use a previous Recovery generation as proof of draft abort or confirmation', async () => {
    const ledger = newOnlineDraftLedger();
    let confirmed!: OnlineDraftAttempt;
    const committed = prepareOnlineDraftAttempt(ledger, newOnlineAttemptId(), null);
    committed.register('draft_routine', marker => { confirmed = marker; });
    const previous = committed.result()!;
    let aborted!: OnlineDraftAttempt;
    const interrupted = prepareOnlineDraftAttempt(previous, newOnlineAttemptId(), 'a'.repeat(64));
    interrupted.register('draft_routine', marker => { aborted = marker; });
    await updateArchiveRecord<Record<string, unknown>>(owner, record => ({ ...record!, draftAttempts: previous }));
    expect(classifyOnlineDraftAttempt(previous, 'draft_routine', confirmed)).toBe('unchanged');
    expect(classifyOnlineDraftAttempt(previous, 'draft_routine', aborted)).toBe('aborted');
    const renewed = await captureOnlineLocalSession({ ...principal, recoveryGeneration: 4 },
        () => current, () => cookie, () => online);
    const refresh = { inspect: vi.fn(), page: async () => ({ ...pageAt(7, '170'), recoveryGeneration: 4 }) };
    await expect(refreshOnlineLocalArchive(renewed, key, refresh)).resolves.toBe('ready');
    const fresh = await readOnlineLocalArchive(renewed);
    expect(fresh.draftAttempts?.entries).toEqual(previous.entries);
    expect(fresh.draftAttempts?.archiveId).not.toBe(previous.archiveId);
    expect(classifyOnlineDraftAttempt(fresh.draftAttempts, 'draft_routine', confirmed)).toBe('unknown');
    expect(classifyOnlineDraftAttempt(fresh.draftAttempts, 'draft_routine', aborted)).toBe('unknown');
    const next = prepareOnlineDraftAttempt(fresh.draftAttempts, newOnlineAttemptId(), null);
    let nextMarker!: OnlineDraftAttempt;
    next.register('draft_routine', marker => { nextMarker = marker; });
    expect(classifyOnlineDraftAttempt(fresh.draftAttempts, 'draft_routine', nextMarker)).toBe('aborted');
    expect(classifyOnlineDraftAttempt(next.result(), 'draft_routine', nextMarker)).toBe('unchanged');
});

describe('online account domain operations', () => {
    const legalConsent: LegalConsent = {
        hasAcceptedTerms: true, hasAcceptedHealthData: true, acceptedAt: '2026-12-14T10:00:00.000Z',
        privacyVersion: LEGAL_VERSIONS.privacy, termsVersion: LEGAL_VERSIONS.terms,
    };
    const catalog: CachedGlobalCatalog = {
        manifest: { version: 'online-fixture', updatedAt: '2026-12-14T00:00:00.000Z', schemaVersion: 1,
            docRefs: { exercises: 'fixture/exercises', foods: 'fixture/foods' }, itemCounts: { exercises: 0, foods: 0 } },
        exercises: [], foods: [], cachedAt: 0,
    };
    async function seedDomain() {
        const data = UserDataSchema.parse({ profile: { height: '170' }, legalConsent }) as unknown as UserData;
        const documents = [...projectDocuments(data, catalog)].map(([path, business]) => ({
            path, revision: 7, document: sealOnlineCloudDocument(key, uid, path, business, 7, 1),
        }));
        await del(storageKey);
        expect(await refreshOnlineLocalArchive(scope, key, { inspect: vi.fn(),
            page: async () => ({ uid, revision: 7, fenceEpoch: 5, consentRevision: 1, recoveryGeneration: 2,
                complete: true, nextAfter: null, documents }) })).toBe('ready');
    }
    it('uses the same reducer for profile and nutrition and a single immutable server commit', async () => {
        await seedDomain();
        const snapshot = await readOnlineFitnessSnapshot(scope, legalConsent, catalog);
        expect(snapshot.data.profile?.height).toBe('170');
        const seen = new Map<string, Intent>();
        const transport = {
            inspect: vi.fn(async (query: Omit<Intent['batch'], 'documents'> & {requestHash: string}) => ({
                outcome: 'retryable', batchId: query.batchId, requestHash: query.requestHash,
                currentRevision: query.expectedRevision, sameSession: true, recoveryGeneration: 2,
            })),
            commit: vi.fn(async (batch: Intent['batch']) => {
                const pending = (await readOnlineLocalArchive(scope)).pending!;
                expect(batch).toEqual(pending.batch);
                seen.set(batch.batchId, pending);
                return { outcome: 'committed', batchId: batch.batchId, requestHash: pending.requestHash,
                    currentRevision: batch.expectedRevision + 1, committedRevision: batch.expectedRevision + 1,
                    sameSession: true, recoveryGeneration: 2 };
            }),
        };
        expect(await submitOnlineDomainOperations(scope, 7, [
            { type: 'profile.patch', patch: { height: '171' } },
            { type: 'activity-steps.set', date: '2026-12-14', steps: 1234 },
        ], legalConsent, catalog, key, transport)).toBe('acknowledged');
        expect(transport.commit).toHaveBeenCalledTimes(1);
        expect([...seen.values()][0].batch.documents.map(doc => doc.path).sort()).toEqual(['', 'nutrition_months/2026-12']);
        const after = await readOnlineFitnessSnapshot(scope, legalConsent, catalog);
        expect(after.data.profile?.height).toBe('171');
        expect(after.data.nutrition?.['2026-12-14'].steps).toBe(1234);
        await expect(submitOnlineDomainOperations(scope, 7, { type: 'profile.patch', patch: { height: '172' } },
            legalConsent, catalog, key, transport)).rejects.toThrow();
        expect(transport.commit).toHaveBeenCalledTimes(1);
    });
    it('holds the owner lock from the transaction guard through its own receipt, even with a competing resume', async () => {
        await seedDomain();
        let held = false;
        let queue: Promise<unknown> = Promise.resolve();
        const lock = vi.fn((_name: string, _options: unknown, run: () => Promise<unknown>) => {
            const next = queue.then(async () => {
                expect(held).toBe(false);
                held = true;
                try { return await run(); }
                finally { held = false; }
            });
            queue = next.catch(() => {});
            return next;
        });
        vi.stubGlobal('navigator', { locks: { request: lock } });
        let competing: ReturnType<typeof resumeOnlineLocalSave> | undefined;
        const t = {
            inspect: vi.fn(async (query: Omit<Intent['batch'], 'documents'> & {requestHash: string}) => ({
                outcome: 'retryable', batchId: query.batchId, requestHash: query.requestHash,
                currentRevision: query.expectedRevision, sameSession: true, recoveryGeneration: 2,
            })),
            commit: vi.fn(async (batch: Intent['batch']) => {
                expect(held).toBe(true);
                const pending = (await readOnlineLocalArchive(scope)).pending!;
                expect(batch).toEqual(pending.batch);
                return { outcome: 'committed', batchId: batch.batchId, requestHash: pending.requestHash,
                    currentRevision: batch.expectedRevision + 1, committedRevision: batch.expectedRevision + 1,
                    sameSession: true, recoveryGeneration: 2 };
            }),
        };
        expect(await submitOnlineDomainOperations(scope, 7, { type: 'profile.patch', patch: { height: '171' } },
            legalConsent, catalog, key, t, () => {
                expect(held).toBe(true);
                competing = resumeOnlineLocalSave(scope, key, t);
                return true;
            })).toBe('acknowledged');
        expect(await competing).toBe('idle');
        expect(t.commit).toHaveBeenCalledTimes(1);
        expect(t.inspect).not.toHaveBeenCalled();
        expect((await readOnlineFitnessSnapshot(scope, legalConsent, catalog)).data.profile?.height).toBe('171');
    });

    it('never applies a former session or lets an ordinary operation rewrite consent', async () => {
        await seedDomain();
        const bytes = await get(storageKey);
        const transport = { inspect: vi.fn(), commit: vi.fn() };
        await expect(submitOnlineDomainOperations(scope, 7, { type: 'legal-consent.set', consent: legalConsent },
            legalConsent, catalog, key, transport)).rejects.toThrow();
        setToken(2);
        const replacement = await capture();
        await expect(readOnlineFitnessSnapshot(replacement, legalConsent, catalog)).rejects.toThrow();
        expect(await get(storageKey)).toBe(bytes);
        expect(transport.commit).not.toHaveBeenCalled();
    });
});

