import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { del, get, set } from 'idb-keyval';
import { createHash } from 'node:crypto';
import { uid, owner, principal, firstPartySession } from './kindeOnlineAccountFixture';
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { issueVerifiedSession } from '../../../cloudflare/auth/session-issuer.mjs';
import { hashSessionSecret } from '../../../cloudflare/auth/session-gate.mjs';
import { GUEST_REGISTRATION_HASH_CONTEXT } from '../../../cloudflare/auth/kinde-oauth-flow.mjs';
import { runKindeOnlineGuestImport, submitKindeOnlineDomainIntent, withKindeOnlineFitnessReadiness } from '../../../src/lib/auth/kindeOnlineFitnessReadiness';
import { reopenKindeOnlineGuestViewForReconciliation } from '../../../src/lib/auth/kindeCandidateGuestModeRecovery';
import { inspectKindeGuestTransferSource } from '../../../src/lib/auth/kindeCandidateGuestTransferSource';
import { reserveKindeGuestTransferIntent } from '../../../src/lib/auth/kindeCandidateGuestTransferIntent';
import { stageKindeGuestTransferHandoff } from '../../../src/lib/auth/kindeCandidateGuestTransferHandoff';
import { stageKindeGuestAccountEscrow } from '../../../src/lib/auth/kindeCandidateGuestTransferAccountEscrow';
import { createAndMigrateVault } from '../../../src/lib/sync/secureArchiveMigration';
import { initializeLocal, readLocal } from '../../../src/lib/sync/localArchiveBootstrap';
import { commitDomainOperations } from '../../../src/lib/sync/localDomainCommit';
import { activateGuestSession, GUEST_SESSION_KEY, invalidateSession } from '../../../src/lib/sync/session';
import { lockAllVaults, requireUnlockedLocalKey, unlockVaultForOwner } from '../../../src/lib/sync/secureArchiveSession';
import { getArchiveRecord } from '../../../src/lib/sync/secureArchiveRepository';
import { inspectOnlineGuestLocalAdmission } from '../../../src/lib/sync/onlineGuestImport';
import { retireTransferredGuestCopyAfterVerifiedImport } from '../../../src/lib/auth/kindeCandidateGuestTransferredCopyRetirement';
import { guestKindeAccountEscrowStorageKey } from '../../../src/lib/sync/guestKindeAccountEscrowRecord';
import { readGuestKindeAccountEscrow, releaseCompletedGuestKindeEscrowData } from '../../../src/lib/sync/guestKindeAccountEscrowRepository';
import { openLocalJson, sealLocalJson } from '../../../src/lib/sync/secureArchiveCipher';
import { UserDataSchema } from '../../../src/lib/schema';
import { useAppStore } from '../../../src/store/useAppStore';

const guestKey = 'logbook:v2:guest';
const accountKey = 'logbook:v2:' + owner;
const escrowKey = guestKindeAccountEscrowStorageKey(owner);
const generation = 'c'.repeat(32);
type Fixture = Awaited<ReturnType<typeof createCloudKeyHttpFixture>>;

beforeEach(() => {
    // The isolated Node runner has localStorage but no tab-scoped storage.
    // Keep it independent; the real intent/reservation code must agree on
    // both stores. Model native exclusive locking across awaited operations.
    const tab = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
        getItem: (key: string) => tab.get(key) ?? null,
        setItem: (key: string, value: string) => { tab.set(key, String(value)); },
        removeItem: (key: string) => { tab.delete(key); },
        clear: () => { tab.clear(); },
        get length() { return tab.size; },
        key: (index: number) => [...tab.keys()][index] ?? null,
    });
    const locks = new Map<string, Promise<void>>();
    vi.stubGlobal('navigator', { onLine: true, locks: {
        request: async <T>(name: string, options: { ifAvailable?: boolean }, task: (lock: { name: string } | null) => Promise<T>) => {
            await new Promise<void>(resolve => setImmediate(resolve));
            if (options.ifAvailable && locks.has(name)) return task(null);
            const prior = locks.get(name) ?? Promise.resolve();
            let release!: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            const tail = prior.then(() => held);
            locks.set(name, tail);
            await prior;
            try { return await task({ name }); }
            finally {
                release();
                if (locks.get(name) === tail) locks.delete(name);
            }
        },
    } });
});
afterEach(() => {
    useAppStore.getState().resetStore();
});

async function session(f: Fixture, admission?: string) {
    const issued = await issueVerifiedSession(f.db, uid, admission ?? null);
    const cookies = issued.setCookies.map((value: string) => value.split(';')[0]).join('; ');
    const csrf = issued.setCookies[1].split(';')[0].split('=')[1];
    f.sessions.set(uid, { cookies, csrf });
}

/** Use the actual guest marker/escrow producers. Only the trusted OIDC
 * callback's input is synthetic: the deferred-FK registration transaction
 * creates the binding BEFORE the principal, then the real session issuer
 * and first-party Worker enforce the exact admission. */
async function prepared(f: Fixture, empty = false) {
    sessionStorage.clear();
    localStorage.setItem('logbook_is_guest', 'true');
    localStorage.setItem(GUEST_SESSION_KEY, generation);
    activateGuestSession(generation);
    const guest = UserDataSchema.parse(empty ? {} : {
        profile: { height: '183' },
        history: [{ id: 'guest-workout', date: '2026-12-01', routineName: 'Ospite', exercises: [] }],
        nutrition: Object.fromEntries(Array.from({ length: 10 }, (_, index) => {
            const date = '2026-' + String(index + 1).padStart(2, '0') + '-15';
            return [date, { date, steps: index + 100 }];
        })),
    });
    await createAndMigrateVault('guest');
    await initializeLocal('guest', guest);
    useAppStore.setState({
        userData: guest, dataOwner: 'guest', localWorkout: null,
        localPersistenceBlocked: false, syncing: false, flushPendingSyncs: async () => {},
    });
    const source = await inspectKindeGuestTransferSource();
    const intent = await reserveKindeGuestTransferIntent(source, 'register');
    const admission = createHash('sha256').update(GUEST_REGISTRATION_HASH_CONTEXT + intent.id).digest('hex');
    await f.db.batch([
        f.db.prepare('INSERT INTO kinde_guest_registration_bindings(uid,guest_transfer_hash) VALUES (?,?)').bind(uid, admission),
        f.db.prepare("INSERT INTO auth_principals(uid,status,verified_at_ms,auth_epoch) VALUES (?,'active',?,1)").bind(uid, Date.now() - 30000),
    ]);
    await session(f, admission);
    await f.consent(uid);
    const client = firstPartySession(f, (_path, _init, response) => response);
    await stageKindeGuestTransferHandoff({ ...client, intent, source });
    const escrow = await stageKindeGuestAccountEscrow(client);
    const original = (await readLocal('guest'))!;
    const changed = sealLocalJson(requireUnlockedLocalKey('guest'), 'guest', guestKey,
        { ...original, revision: original.revision + 1,
            data: { ...original.data, profile: { height: '184' } } });
    const guestBytes = await get(guestKey);
    const escrowBytes = await get(escrowKey);
    // Exact persisted mode pivot used by the existing guest switch, without
    // a browser navigation in the Node fixture. The original guest is kept.
    lockAllVaults();
    localStorage.setItem('logbook_is_guest', 'false');
    invalidateSession();

    // The new orchestrator must activate the empty destination. No
    // legacy scan, replica claim or business mutation is pre-created.
    expect(f.sqlite.prepare('SELECT write_protocol,revision FROM sync_state WHERE uid=?').get(uid))
        .toMatchObject({ write_protocol: 3, revision: 0 });
    return { admission, escrow, guestBytes, escrowBytes, changed, guest };
}

function options(f: Fixture, observe: Parameters<typeof firstPartySession>[1] = (_p, _i, response) => response) {
    return { ...firstPartySession(f, observe), expected: principal };
}
async function archive() {
    const grant = await unlockVaultForOwner(owner);
    try { return await getArchiveRecord<unknown>(owner); }
    finally { grant.release(); }
}

describe('Protocol 4 guest transfer from real frozen escrow, before public activation', () => {
    it('inspects retained escrow and completed admission without changing either archive', async () => {
        const f = await createCloudKeyHttpFixture([]);
        try {
            await prepared(f);
            const expected = { owner, consentRevision: 1, fenceEpoch: 1, current: () => true };
            const probe = async () => {
                const grant = await unlockVaultForOwner(owner);
                try { return await inspectOnlineGuestLocalAdmission(expected); }
                finally { grant.release(); }
            };
            expect(await probe()).toBe('escrow-present');
            const original = await get(guestKey);
            const escrow = await get(escrowKey);
            const result = await runKindeOnlineGuestImport(options(f));
            expect(result.kind).toBe('account-import-finalized-guest-preserved');
            const confirmed = await get(accountKey);
            expect(await probe()).toBe('account-import-complete');
            expect(await get(accountKey)).toBe(confirmed);
            expect(await get(guestKey)).toBe(original);
            expect(await get(escrowKey)).toBe(escrow);
        } finally { f.close(); }
    });
    it('never trusts a local transfer that belongs to another session, consent or missing escrow', async () => {
        const f = await createCloudKeyHttpFixture([]);
        try {
            const saved = await prepared(f);
            const expected = { owner, consentRevision: 1, fenceEpoch: 1, current: () => true };
            const probe = async (change: Partial<typeof expected> = {}) => {
                const grant = await unlockVaultForOwner(owner);
                try { return await inspectOnlineGuestLocalAdmission({ ...expected, ...change }); }
                finally { grant.release(); }
            };
            const refused = [{ consentRevision: 2 }, { fenceEpoch: 0 }, { current: () => false }];
            for (const change of refused) await expect(probe(change)).rejects.toThrow();
            let checks = 0;
            await expect(probe({ current: () => ++checks < 3 })).rejects.toThrow();
            expect((await runKindeOnlineGuestImport(options(f))).kind).toBe('account-import-finalized-guest-preserved');
            for (const change of refused) await expect(probe(change)).rejects.toThrow();
            await set(guestKey, saved.changed);
            expect(await probe()).toBe('guest-source-changed');
            await del(escrowKey);
            await expect(probe()).rejects.toThrow();
            await del(accountKey);
            expect(await probe()).toBe('absent');
        } finally { f.close(); }
    });

    it('imports all months with one receipt and full readback; preserves guest and escrow bytes', async () => {
        const f = await createCloudKeyHttpFixture([]);
        try {
            const saved = await prepared(f);
            const calls: string[] = [];
            const request = options(f, (path, _init, response) => { calls.push(path); return response; });
            await expect(withKindeOnlineFitnessReadiness(request, async ready => ready.snapshot)).rejects.toThrow();
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            expect(await get(accountKey)).toBeUndefined();
            expect(await runKindeOnlineGuestImport(request)).toEqual({
                kind: 'account-import-finalized-guest-preserved', documentCount: 12,
            });
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            expect(f.count('sync_documents', uid)).toBe(12);
            expect(f.count('sync_replicas', uid)).toBe(0);
            expect(f.count('online_bulk_documents', uid)).toBe(0);
            expect(calls.filter(path => path === '/v1/sync/online/bulk')).toHaveLength(3);
            expect(calls.filter(path => path === '/v1/sync/online/convert/finish')).toHaveLength(1);
            expect(calls).not.toContain('/v1/sync/scan');
            expect(f.count('online_conversion_receipts', uid)).toBe(1);
            expect(await get(guestKey)).toBe(saved.guestBytes);
            expect(await get(escrowKey)).toBe(saved.escrowBytes);
            expect(await archive()).toMatchObject({ serverRevision: 2, guestImport: { state: 'complete',
                intentId: saved.escrow.handoff.intentId, documentCount: 12 } });
            const read = await withKindeOnlineFitnessReadiness(request, async ready => ready.snapshot.data);
            expect(read).toMatchObject({ kind: 'ready', value: { profile: saved.guest.profile,
                history: saved.guest.history, nutrition: saved.guest.nutrition } });
            expect(await runKindeOnlineGuestImport(request)).toEqual({
                kind: 'account-import-finalized-guest-preserved', documentCount: 12,
            });
            expect(f.count('online_sync_receipts', uid)).toBe(1);
        } finally { f.close(); }
    });
    it.each([false, true])('keeps only the proof of a finished transfer after the first ordinary opening (empty guest: %s)', async empty => {
        const f = await createCloudKeyHttpFixture([]);
        try {
            const saved = await prepared(f, empty);
            const request = options(f);
            const escrow = async () => {
                const grant = await unlockVaultForOwner(owner);
                try { return await readGuestKindeAccountEscrow(owner); }
                finally { grant.release(); }
            };
            const { data: _data, ...proof } = saved.escrow;
            // Before the proof exists nothing may drop the protected copy.
            await expect(withKindeOnlineFitnessReadiness(request, async ready => ready.snapshot)).rejects.toThrow();
            expect(await get(escrowKey)).toBe(saved.escrowBytes);
            await runKindeOnlineGuestImport(request);
            expect(await get(escrowKey)).toBe(saved.escrowBytes);
            // A different guest copy still needs the original evidence.
            await set(guestKey, saved.changed);
            await expect(withKindeOnlineFitnessReadiness(request, async ready => ready.snapshot)).rejects.toThrow();
            expect(await get(escrowKey)).toBe(saved.escrowBytes);
            await set(guestKey, saved.guestBytes);

            const open = async () => (await withKindeOnlineFitnessReadiness(request, async ready => ready.snapshot.data));
            const first = await open();
            expect(first.kind).toBe('ready');
            expect(await escrow()).toEqual({ ...proof, format: 3 });
            const reduced = await get(escrowKey);
            expect(await open()).toEqual(first);
            expect(await get(escrowKey)).toBe(reduced);

            // Everything that follows a transfer still works on the proof alone.
            expect((await runKindeOnlineGuestImport(request)).kind)
                .toBe(empty ? 'account-no-import-required' : 'account-import-finalized-guest-preserved');
            const grant = await unlockVaultForOwner(owner);
            try {
                expect(await inspectOnlineGuestLocalAdmission({ owner, consentRevision: 1, fenceEpoch: 1, current: () => true }))
                    .toBe(empty ? 'account-no-import-required' : 'account-import-complete');
                await expect(retireTransferredGuestCopyAfterVerifiedImport({
                    uid, expectedDigest: saved.escrow.guestCiphertextDigest, stillCurrent: () => true,
                })).resolves.toBe('guest-copy-retired');
                // A replaced record is never reduced over its content.
                await set(escrowKey, saved.escrowBytes);
                await expect(releaseCompletedGuestKindeEscrowData(owner, {
                    ...saved.escrow, writtenAt: new Date(0).toISOString() }, () => true))
                    .rejects.toThrow();
                expect(await get(escrowKey)).toBe(saved.escrowBytes);
            } finally { grant.release(); }
            expect(await open()).toEqual(first);
        } finally { f.close(); }
    });
    it('retires only the transferred guest copy after receipt and readback, then reopens without a live guest generation', async () => {
        const f = await createCloudKeyHttpFixture([]);
        try {
            const saved = await prepared(f);
            const request = options(f);
            expect(await runKindeOnlineGuestImport(request)).toEqual({
                kind: 'account-import-finalized-guest-preserved', documentCount: 12,
            });
            expect(await get(guestKey)).toBe(saved.guestBytes);
            const retirementGrant = await unlockVaultForOwner(owner);
            try {
                await expect(retireTransferredGuestCopyAfterVerifiedImport({
                    uid, expectedDigest: saved.escrow.guestCiphertextDigest, stillCurrent: () => true,
                })).resolves.toBe('guest-copy-retired');
            } finally { retirementGrant.release(); }
            expect(await get(guestKey)).toBeUndefined();
            expect(await get(escrowKey)).toBe(saved.escrowBytes);
            expect(localStorage.getItem('logbook_is_guest')).toBe('false');
            const grant = await unlockVaultForOwner(owner);
            try {
                expect(await inspectOnlineGuestLocalAdmission({
                    owner, consentRevision: 1, fenceEpoch: 1, current: () => true,
                })).toBe('account-import-complete');
            } finally { grant.release(); }
            const read = await withKindeOnlineFitnessReadiness(request, async ready => ready.snapshot.data);
            expect(read).toMatchObject({ kind: 'ready', value: { profile: saved.guest.profile } });
        } finally { f.close(); }
    });
    it('does not retire a newer guest copy after a completed transfer', async () => {
        const f = await createCloudKeyHttpFixture([]);
        try {
            const saved = await prepared(f);
            expect((await runKindeOnlineGuestImport(options(f))).kind)
                .toBe('account-import-finalized-guest-preserved');
            await set(guestKey, saved.changed);
            const retirementGrant = await unlockVaultForOwner(owner);
            try {
                await expect(retireTransferredGuestCopyAfterVerifiedImport({
                    uid, expectedDigest: saved.escrow.guestCiphertextDigest, stillCurrent: () => true,
                })).rejects.toThrow(/copia più recente/);
            } finally { retirementGrant.release(); }
            expect(await get(guestKey)).toBe(saved.changed);
            expect(await get(escrowKey)).toBe(saved.escrowBytes);
        } finally { f.close(); }
    });
    it('resumes an interrupted retirement without ordinary guest logout purge', async () => {
        const f = await createCloudKeyHttpFixture([]);
        try {
            const saved = await prepared(f);
            expect((await runKindeOnlineGuestImport(options(f))).kind)
                .toBe('account-import-finalized-guest-preserved');
            localStorage.setItem('logbook:local-purge-fence:v1:guest', 'purge-in-progress:v1');
            await del(guestKey);
            const { resumeInterruptedLocalPurge } = await import('../../../src/lib/db/localPurgeRecovery');
            await resumeInterruptedLocalPurge('guest');
            expect(await get(guestKey)).toBeUndefined();
            expect(await get(escrowKey)).toBe(saved.escrowBytes);
            expect(localStorage.getItem('logbook_is_guest')).toBe('false');
            expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
            expect(localStorage.getItem('logbook:local-purge-fence:v1:guest')).toBe('purge-complete:v1');
        } finally { f.close(); }
    });
    it('does not finish an interrupted retirement over a surviving guest archive', async () => {
        const f = await createCloudKeyHttpFixture([]);
        try {
            const saved = await prepared(f);
            expect((await runKindeOnlineGuestImport(options(f))).kind)
                .toBe('account-import-finalized-guest-preserved');
            localStorage.setItem('logbook:local-purge-fence:v1:guest', 'purge-in-progress:v1');
            const { resumeInterruptedLocalPurge } = await import('../../../src/lib/db/localPurgeRecovery');
            await expect(resumeInterruptedLocalPurge('guest')).rejects.toThrow(/recupero necessario/);
            expect(await get(guestKey)).toBe(saved.guestBytes);
            expect(await get(escrowKey)).toBe(saved.escrowBytes);
        } finally { f.close(); }
    });

    it('recovers a lost final response by receipt and full readback under a renewed matching guest admission, without replay', async () => {
        const f = await createCloudKeyHttpFixture([]);
        try {
            const saved = await prepared(f);
            let dropped = false;
            const interrupted = options(f, (path, init, response) => {
                if (path === '/v1/sync/online/bulk' && JSON.parse(String(init?.body)).phase === 'finish' && response.status === 200) {
                    dropped = true; throw Error('lost final acknowledgement');
                }
                if (dropped && path === '/v1/sync/online/receipt') throw Error('connection interrupted');
                return response;
            });
            expect(await runKindeOnlineGuestImport(interrupted)).toEqual({ kind: 'receipt-recovery-required' });
            expect(dropped).toBe(true);
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            const pending = await get(accountKey);
            expect(await archive()).toMatchObject({ guestImport: { state: 'staged' }, pending: {} });
            await expect(withKindeOnlineFitnessReadiness(options(f), async ready => ready.snapshot)).rejects.toThrow();
            // Reopening the app still finds the transfer to finish, and only over the exact guest it froze.
            const probe = async () => {
                const grant = await unlockVaultForOwner(owner);
                try { return await inspectOnlineGuestLocalAdmission({ owner, consentRevision: 1, fenceEpoch: 1, current: () => true }); }
                finally { grant.release(); }
            };
            expect(await probe()).toBe('escrow-present');
            await set(guestKey, saved.changed);
            await expect(probe()).rejects.toThrow();
            await set(guestKey, saved.guestBytes);
            expect(await get(accountKey)).toBe(pending);
            // A plain login is not permission to finish a guest handoff.
            await session(f);
            await expect(runKindeOnlineGuestImport(options(f))).rejects.toThrow();
            expect(await get(accountKey)).toBe(pending);
            await session(f, saved.admission);
            const paths: string[] = [];
            expect(await runKindeOnlineGuestImport(options(f, (path, _init, response) => {
                paths.push(path); return response;
            }))).toEqual({ kind: 'account-import-finalized-guest-preserved', documentCount: 12 });
            expect(paths).toContain('/v1/sync/online/receipt');
            expect(paths).toContain('/v1/sync/online/page');
            expect(paths).not.toContain('/v1/sync/online/bulk');
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            expect(await get(guestKey)).toBe(saved.guestBytes);
            expect(await get(escrowKey)).toBe(saved.escrowBytes);
        } finally { f.close(); }
    });

    it.each(['committed', 'empty'] as const)('opens a changed guest read-only after checking an exact %s account state', async outcome => {
        const f = await createCloudKeyHttpFixture([]);
        try {
            const saved = await prepared(f);
            let dropped = false;
            const interrupted = options(f, (path, init, response) => {
                if (path === '/v1/sync/online/bulk'
                    && JSON.parse(String(init?.body)).phase === (outcome === 'committed' ? 'finish' : 'stage')) {
                    dropped = true; throw Error('missing transfer response');
                }
                if (dropped && path === '/v1/sync/online/receipt') throw Error('connection interrupted');
                return response;
            });
            expect(await runKindeOnlineGuestImport(interrupted)).toEqual({ kind: 'receipt-recovery-required' });
            const pending = await get(accountKey);
            const receipts = outcome === 'committed' ? 1 : 0;
            expect(f.count('online_sync_receipts', uid)).toBe(receipts);
            await set(guestKey, saved.changed);
            useAppStore.getState().resetStore();
            await session(f);
            const deniedCalls: string[] = [];
            await expect(reopenKindeOnlineGuestViewForReconciliation(options(f, (path, _init, response) => {
                deniedCalls.push(path);
                return response;
            }))).rejects.toThrow();
            expect(deniedCalls).not.toContain('/v1/cloud-key/recovery-inspect');
            expect(localStorage.getItem('logbook_is_guest')).toBe('false');
            await session(f, saved.admission);
            const withdrawalKey = 'logbook:v2:guest:health-consent-withdrawal';
            let observedReceipt = false;
            await expect(reopenKindeOnlineGuestViewForReconciliation(options(f, (path, _init, response) => {
                if (path === '/v1/sync/online/receipt') {
                    observedReceipt = true;
                    localStorage.setItem(withdrawalKey, 'revoked');
                }
                return response;
            }))).rejects.toThrow();
            expect(observedReceipt).toBe(true);
            expect(localStorage.getItem('logbook_is_guest')).toBe('false');
            expect(await get(accountKey)).toBe(pending);
            expect(await get(guestKey)).toBe(saved.changed);
            expect(f.count('online_sync_receipts', uid)).toBe(receipts);
            // Reset the synthetic guest permission before the positive case.
            localStorage.removeItem(withdrawalKey);
            const calls: string[] = [];
            expect(await reopenKindeOnlineGuestViewForReconciliation(options(f, (path, _init, response) => {
                calls.push(path);
                return response;
            }))).toMatchObject({ kind: 'original-guest-mode-restored-reload-required', generation });
            const sync = calls.filter(path => path.startsWith('/v1/sync/online/'));
            expect(sync[0]).toBe('/v1/sync/online/receipt');
            expect(sync.at(-1)).toBe('/v1/sync/online/receipt');
            expect(sync.slice(1, -1)).toContain('/v1/sync/online/page');
            expect(new Set(sync.slice(1, -1))).toEqual(new Set(['/v1/sync/online/page']));
            expect(calls).toContain('/v1/cloud-key/recovery-inspect');
            expect(calls).not.toContain('/v1/cloud-key/sync');
            expect(await get(accountKey)).toBe(pending);
            expect(await get(escrowKey)).toBe(saved.escrowBytes);
            expect(await get(guestKey)).toBe(saved.changed);
            const grant = await unlockVaultForOwner('guest');
            try {
                const restored = await readLocal('guest');
                expect(restored?.guestKindeHandoff?.intentId).toBe(saved.escrow.handoff.intentId);
                expect(restored?.data.profile?.height).toBe('184');
                await expect(commitDomainOperations('guest', { type: 'profile.patch', patch: { height: '185' } }, saved.guest))
                    .rejects.toThrow('Trasferimento ospite in corso');
                expect(await get(guestKey)).toBe(saved.changed);
            } finally { grant.release(); }
            expect(localStorage.getItem('logbook_is_guest')).toBe('true');
            expect(f.count('online_sync_receipts', uid)).toBe(receipts);
        } finally { f.close(); }
    });

    it.each(['confirmed', 'advanced', 'empty'] as const)('opens a changed guest read-only after a finalized %s transfer', async outcome => {
        const f = await createCloudKeyHttpFixture([]);
        try {
            const saved = await prepared(f, outcome === 'empty');
            const originalSession = await hashSessionSecret(f.sessions.get(uid).csrf);
            const result = await runKindeOnlineGuestImport(options(f));
            expect(result.kind).toBe(outcome === 'empty' ? 'account-no-import-required' : 'account-import-finalized-guest-preserved');
            if (outcome === 'advanced') {
                expect(await submitKindeOnlineDomainIntent({ ...options(f),
                    expectedBase: { revision: 2, recoveryGeneration: 2, sessionWitness: originalSession },
                    operation: { type: 'profile.patch', patch: { height: '187' } },
                })).toEqual({ kind: 'acknowledged' });
            }
            const provenEscrow = await get(escrowKey);
            const completed = await get(accountKey);
            const receipts = outcome === 'empty' ? 0 : outcome === 'advanced' ? 2 : 1;
            expect(f.count('online_sync_receipts', uid)).toBe(receipts);
            await set(guestKey, saved.changed);
            useAppStore.getState().resetStore();
            await session(f, saved.admission);
            const replacementSession = await hashSessionSecret(f.sessions.get(uid).csrf);
            expect(replacementSession).not.toBe(originalSession);
            const inspection = await unlockVaultForOwner(owner);
            try {
                await expect(inspectOnlineGuestLocalAdmission({ owner, consentRevision: 1, fenceEpoch: 1, current: () => true }))
                    .resolves.toBe('guest-source-changed');
            } finally { inspection.release(); }
            const calls: string[] = [];
            const queries: string[] = [];
            expect(await reopenKindeOnlineGuestViewForReconciliation(options(f, (path, init, response) => {
                calls.push(path);
                if (path === '/v1/sync/online/receipt') queries.push(JSON.parse(String(init?.body)).sessionWitness);
                return response;
            }))).toMatchObject({ kind: 'original-guest-mode-restored-reload-required', generation });

            expect(queries).toEqual(outcome === 'empty' ? [] : [originalSession, originalSession]);
            expect(calls.filter(path => path === '/v1/sync/online/page')).toHaveLength(2);
            expect(calls).not.toContain('/v1/sync/online/commit');
            expect(calls).not.toContain('/v1/sync/online/bulk');
            expect(calls).not.toContain('/v1/cloud-key/sync');
            expect(await get(accountKey)).toBe(completed);
            expect(await get(escrowKey)).toBe(provenEscrow);
            expect(await get(guestKey)).toBe(saved.changed);
            const grant = await unlockVaultForOwner('guest');
            try {
                const restored = await readLocal('guest');
                expect(restored?.data.profile?.height).toBe('184');
                await expect(commitDomainOperations('guest', { type: 'profile.patch', patch: { height: '185' } }, saved.guest))
                    .rejects.toThrow('Trasferimento ospite in corso');
            } finally { grant.release(); }
            expect(f.count('online_sync_receipts', uid)).toBe(receipts);
        } finally { f.close(); }
    });

    it('requires explicit fresh-session confirmation for an uncommitted import and preserves the abandoned sealed batch', async () => {
        const f = await createCloudKeyHttpFixture([]);
        try {
            const saved = await prepared(f);
            let dropped = false;
            expect(await runKindeOnlineGuestImport(options(f, (path, init, response) => {
                if (path === '/v1/sync/online/bulk' && JSON.parse(String(init?.body)).phase === 'stage') {
                    dropped = true; throw Error('lost stage response');
                }
                if (dropped && path === '/v1/sync/online/receipt') throw Error('connection interrupted');
                return response;
            }))).toEqual({ kind: 'receipt-recovery-required' });
            const pending = await get(accountKey);
            const old = await archive() as { pending: { batch: unknown; requestHash: string } };
            expect(f.count('sync_documents', uid)).toBe(0);
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            await session(f, saved.admission);
            const paths: string[] = [];
            const offer = await runKindeOnlineGuestImport(options(f, (path, _init, response) => {
                paths.push(path); return response;
            }));
            expect(offer.kind).toBe('replacement-confirmation-required');
            if (offer.kind !== 'replacement-confirmation-required') throw Error('Missing verified restart offer');
            expect(paths).toContain('/v1/sync/online/receipt');
            expect(paths).not.toContain('/v1/sync/online/bulk');
            expect(await get(accountKey)).toBe(pending);
            expect(await get(guestKey)).toBe(saved.guestBytes);
            expect(await get(escrowKey)).toBe(saved.escrowBytes);
            expect(f.count('sync_documents', uid)).toBe(0);
            await expect(runKindeOnlineGuestImport({ ...options(f), restart: { ...offer.witness, requestHash: 'f'.repeat(64) } })).rejects.toThrow();
            expect(await get(accountKey)).toBe(pending);
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            // A second replacement cannot inherit the first confirmation.
            await session(f, saved.admission);
            await expect(runKindeOnlineGuestImport({ ...options(f), restart: offer.witness })).rejects.toThrow();
            expect(await get(accountKey)).toBe(pending);
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            const fresh = await runKindeOnlineGuestImport(options(f));
            if (fresh.kind !== 'replacement-confirmation-required') throw Error('Missing current restart offer');
            expect(fresh.witness.sessionWitness).not.toBe(offer.witness.sessionWitness);
            // Change the real guest ciphertext after the preview; a stale
            // confirmation must not authorize even the first upload.
            await set(guestKey, saved.changed);
            await expect(runKindeOnlineGuestImport({ ...options(f), restart: fresh.witness })).rejects.toThrow();
            expect(await get(accountKey)).toBe(pending);
            expect(await get(guestKey)).toBe(saved.changed);
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            // Restore the original SYNTHETIC fixture to test the positive
            // path independently. Production never rewrites guest bytes.
            await set(guestKey, saved.guestBytes);
            // Until the new receipt exists, the abandoned batch stays sealed.
            let stagedBytes: string | undefined;
            const restarting = options(f, async (path, _init, response) => {
                if (path === '/v1/sync/online/bulk') stagedBytes ??= await get<string>(accountKey);
                return response;
            });
            expect(await runKindeOnlineGuestImport({ ...restarting, restart: fresh.witness })).toEqual({
                kind: 'account-import-finalized-guest-preserved', documentCount: 12,
            });
            const final = await archive() as { guestImport: object };
            const grant = await unlockVaultForOwner(owner);
            try {
                expect(openLocalJson(requireUnlockedLocalKey(owner), owner, accountKey, stagedBytes!)).toMatchObject({
                    guestImport: { state: 'staged', priorAttempts: [{ batch: old.pending.batch, requestHash: old.pending.requestHash }] } });
            } finally { grant.release(); }
            expect(final).toMatchObject({ serverRevision: 2, guestImport: { state: 'complete' } });
            expect(final.guestImport).not.toHaveProperty('priorAttempts');
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            expect(f.count('sync_documents', uid)).toBe(12);
            expect(f.count('online_bulk_documents', uid)).toBe(0);
            expect(await get(guestKey)).toBe(saved.guestBytes);
            expect(await get(escrowKey)).toBe(saved.escrowBytes);
        } finally { f.close(); }
    });

    it.each(['changed-source', 'withdrawn-source', 'generation-replaced'] as const)(
        'stops further uploads after %s without clearing either copy', async change => {
            const f = await createCloudKeyHttpFixture([]);
            try {
                const saved = await prepared(f);
                let changed = false;
                const request = options(f, async (path, init, response) => {
                    if (!changed && path === '/v1/sync/online/bulk' && JSON.parse(String(init?.body)).phase === 'stage') {
                        changed = true;
                        if (change === 'changed-source') await set(guestKey, saved.changed);
                        if (change === 'withdrawn-source') localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'revoked');
                        if (change === 'generation-replaced') localStorage.setItem(GUEST_SESSION_KEY, 'd'.repeat(32));
                    }
                    return response;
                });
                await expect(runKindeOnlineGuestImport(request)).rejects.toThrow();
                expect(changed).toBe(true);
                expect(f.count('sync_documents', uid)).toBe(0);
                expect(f.count('online_sync_receipts', uid)).toBe(0);
                expect(await archive()).toMatchObject({ guestImport: { state: 'staged' }, pending: {} });
                expect(await get(guestKey)).toBe(change === 'changed-source' ? saved.changed : saved.guestBytes);
                expect(await get(escrowKey)).toBe(saved.escrowBytes);
            } finally { f.close(); }
        },
    );

    it('refuses to convert or overwrite a destination with prior Protocol 3 history', async () => {
        const f = await createCloudKeyHttpFixture([]);
        try {
            const saved = await prepared(f);
            expect((await f.call(uid, '/v1/cloud-key/sync')).response.status).toBe(200);
            const enrolled = await f.call(uid, '/v1/sync/replica/claim', { body: {
                mutationId: 'prior-guest-writer01', expectedRevision: 0, expectedFenceEpoch: 1,
                consentRevision: 1, candidateReplicaId: 'prior-guest-device', currentReplica: null, checkpointClock: {},
            } });
            expect(enrolled.response.status).toBe(200);
            await expect(runKindeOnlineGuestImport(options(f))).rejects.toThrow();
            expect(f.sqlite.prepare('SELECT write_protocol,revision FROM sync_state WHERE uid=?').get(uid))
                .toMatchObject({ write_protocol: 3, revision: 1 });
            expect(f.count('online_conversion_receipts', uid)).toBe(0);
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            expect(await get(accountKey)).toBeUndefined();
            expect(await get(guestKey)).toBe(saved.guestBytes);
            expect(await get(escrowKey)).toBe(saved.escrowBytes);
        } finally { f.close(); }
    });

    it('records an empty registration without manufacturing a business write or receipt', async () => {
        const f = await createCloudKeyHttpFixture([]);
        try {
            const saved = await prepared(f, true);
            const request = options(f);
            expect(await runKindeOnlineGuestImport(request)).toEqual({ kind: 'account-no-import-required' });
            expect(f.count('sync_documents', uid)).toBe(0);
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            expect(await archive()).toMatchObject({ guestImport: { state: 'empty' }, serverRevision: 1 });
            expect(await get(guestKey)).toBe(saved.guestBytes);
            expect(await get(escrowKey)).toBe(saved.escrowBytes);
            expect(await withKindeOnlineFitnessReadiness(request, async ready => ready.snapshot.revision))
                .toEqual({ kind: 'ready', value: 1 });
        } finally { f.close(); }
    });
});
