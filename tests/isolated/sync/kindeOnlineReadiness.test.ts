import { describe, expect, it, vi } from 'vitest';
import { get, set } from 'idb-keyval';
import { UserDataSchema } from '../../../src/lib/schema';
import { createDefaultNutritionPlanning } from '../../../src/lib/nutritionDefaults';
import { editBase, firstPartySession, owner, principal, switchedAccount, uid } from './kindeOnlineAccountFixture';
import { ACCEPT, createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import erasureWorker from '../../../cloudflare/jobs/health-erasure-worker.mjs';
import { hashSessionSecret } from '../../../cloudflare/auth/session-gate.mjs';
import { issueVerifiedSession } from '../../../cloudflare/auth/session-issuer.mjs';
import { withKindeOnlineFitnessReadiness, submitKindeOnlineDomainIntent } from '../../../src/lib/auth/kindeOnlineFitnessReadiness';
import { KindeCandidateBoundaryError } from '../../../src/lib/auth/kindeCandidateClient';
import { isVaultUnlocked } from '../../../src/lib/sync/secureArchiveSession';
import { openKindeOnlineFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { prepareKindeOnlinePortableBackupJson } from '../../../src/lib/auth/kindeOnlineExport';
import { createAndMigrateVault } from '../../../src/lib/sync/secureArchiveMigration';
import { initializeLocal } from '../../../src/lib/sync/localArchiveBootstrap';
import type { UserData } from '../../../src/types';
import { decodeCloudAccountKey } from '../../../src/lib/sync/cloudAccountKeyMaterial';
import { sealOnlineCloudDocument, openOnlineCloudDocument } from '../../../src/lib/sync/cloudDocumentCipher';

describe('opening an online account', () => {
    it('rejects an unexpected V5 account record in readiness and all P4 exports without modifying it', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const calls: string[] = [];
            const options = { ...firstPartySession(f, (path, _init, response) => { calls.push(path); return response; }), expected: principal };
            const grant = await createAndMigrateVault(owner);
            try {
                localStorage.setItem('logbook:v2:' + owner + ':health-consent-generation', '1');
                await initializeLocal(owner, UserDataSchema.parse({ profile: { height: '181' } }) as unknown as UserData);
                const bytes = await get('logbook:v2:' + owner);
                const visit = vi.fn();
                await expect(withKindeOnlineFitnessReadiness(options, visit)).rejects.toThrow();
                expect(visit).not.toHaveBeenCalled();
                expect(await get('logbook:v2:' + owner)).toBe(bytes);
                await expect(prepareKindeOnlinePortableBackupJson(options)).rejects.toThrow();
                expect(await get('logbook:v2:' + owner)).toBe(bytes);
                expect(calls).not.toContain('/v1/sync/online/commit');
                expect(f.count('online_sync_receipts', uid)).toBe(0);
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('opens a real switched D1 owner through the first-party boundary, without replica enrollment', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const paths: string[] = [];
            const client = firstPartySession(f, (path, _init, response) => {
                paths.push(path); return response;
            });
            let grant: (() => boolean) | undefined;
            const result = await withKindeOnlineFitnessReadiness({ ...client, expected: principal }, async ready => {
                expect(ready.owner).toBe(owner);
                expect(ready.access.recoveryGeneration).toBe(2);
                expect(ready.snapshot.revision).toBe(1);
                expect(ready.snapshot.data.legalConsent).toEqual(ready.access.legalConsent);
                expect(isVaultUnlocked(owner)).toBe(true);
                grant = ready.isCurrent;
                return ready.snapshot.revision;
            });
            expect(result).toEqual({ kind: 'ready', value: 1 });
            expect(grant?.()).toBe(false);
            expect(isVaultUnlocked(owner)).toBe(false);
            expect(f.count('sync_replicas', uid)).toBe(0);
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            expect(paths).toContain('/v1/sync/online/page');
            expect(paths.some(path => path.includes('/replica/'))).toBe(false);
        } finally { f.close(); }
    });

    it('erases an actual P4 ciphertext generation and renews with a new key without reviving the old batch', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const oldKeyResponse = await f.call(uid, '/v1/cloud-key/recovery-inspect');
            expect(oldKeyResponse.response.status).toBe(200);
            const oldKey = decodeCloudAccountKey(oldKeyResponse.body.key);
            const page = { after: null, expectedRevision: null, expectedRecoveryGeneration: 2 };
            let oldDocument;
            try {
                oldDocument = sealOnlineCloudDocument(oldKey, uid, '', { profile: { height: '181' } }, 2, 1);
            } finally { oldKey.fill(0); }
            const batch = {
                batchId: 'generation-one-save-01', sessionWitness: await hashSessionSecret(f.sessions.get(uid).csrf),
                expectedRevision: 1, expectedRecoveryGeneration: 2, expectedFenceEpoch: 1, consentRevision: 1,
                documents: [{ path: '', document: oldDocument }],
            };
            expect((await f.call(uid, '/v1/sync/online/commit', { body: batch })).body.outcome).toBe('committed');
            const saved = await f.call(uid, '/v1/sync/online/page', { body: page });
            expect(saved.response.status).toBe(200);
            expect(saved.body.documents).toHaveLength(1);
            expect(saved.body.documents[0].document).toEqual(oldDocument);
            await f.withdraw(uid);
            expect((await f.call(uid, '/v1/sync/online/page', { body: page })).response.status).not.toBe(200);
            const renew = { ...ACCEPT, action: 'accept-new', expectedRevision: 2 };
            expect((await f.call(uid, '/v1/consent/reaccept', { body: renew })).response.status).not.toBe(200);
            const runner = { ...f.env, CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: '2' };
            let complete = false;
            for (let step = 0; step < 24; step++) {
                const result = await erasureWorker.scheduled({}, runner);
                if (result.outcome === 'complete') {
                    expect(result).toEqual({ outcome: 'complete', keyDisposition: 'destroyed' });
                    complete = true;
                    break;
                }
                expect(['progress', 'awaiting-keys']).toContain(result.outcome);
                // Advance only the disposable fixture's lease; production
                // waits for the real lease to expire before the next tick.
                f.sqlite.prepare('UPDATE health_erasure_jobs SET lease_until_ms=? WHERE uid=?').run(Date.now() - 60000, uid);
            }
            expect(complete).toBe(true);
            expect(f.sqlite.prepare('SELECT key_disposition FROM health_erasure_finalizations WHERE uid=? AND consent_revision=?').get(uid, 1))
                .toEqual({ key_disposition: 'destroyed' });
            for (const table of ['sync_documents', 'online_sync_receipts', 'online_conversion_receipts', 'online_bulk_documents', 'cloud_account_keys']) {
                expect(f.count(table, uid)).toBe(0);
            }
            const terminal = await f.call(uid, '/v1/consent/status');
            expect(terminal.response.status).toBe(200);
            expect(terminal.body).toMatchObject({ status: 'withdrawn', revision: 2 });
            expect((await f.call(uid, '/v1/consent/reaccept', { body: renew })).body).toEqual({ kind: 'reauthentication-required' });
            expect((await f.call(uid, '/v1/consent/status')).response.status).toBe(401);
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((x: string) => x.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const active = await f.call(uid, '/v1/consent/status');
            expect(active.response.status).toBe(200);
            expect(active.body).toMatchObject({ status: 'active', revision: 3 });
            const keyResponse = await f.call(uid, '/v1/cloud-key/sync');
            expect(keyResponse.response.status).toBe(200);
            expect(keyResponse.body.key).not.toBe(oldKeyResponse.body.key);
            expect((await f.call(uid, '/v1/sync/online/commit', { body: batch })).response.status).not.toBe(200);
            const empty = await f.call(uid, '/v1/sync/online/page', { body: page });
            expect(empty.response.status).toBe(200);
            expect(empty.body.documents).toEqual([]);
            expect(empty.body.revision).toBeGreaterThanOrEqual(2);
            const state = await f.call(uid, '/v1/sync/online/status', { body: { expectedRecoveryGeneration: 2 } });
            expect(state.body.writeProtocol).toBe(4);
            const newKey = decodeCloudAccountKey(keyResponse.body.key);
            try {
                expect(() => openOnlineCloudDocument(newKey, uid, '', oldDocument, 2, 1)).toThrow();
                const data = { profile: { height: '190' } };
                const revision = empty.body.revision;
                const document = sealOnlineCloudDocument(newKey, uid, '', data, revision + 1, 3);
                const fresh = await f.call(uid, '/v1/sync/online/commit', { body: {
                    ...batch, batchId: 'generation-three-save-01', expectedRevision: revision,
                    sessionWitness: await hashSessionSecret(f.sessions.get(uid).csrf),
                    expectedFenceEpoch: active.body.fenceEpoch, consentRevision: 3, documents: [{ path: '', document }],
                } });
                expect(fresh.response.status).toBe(200);
                expect(fresh.body.outcome).toBe('committed');
                const readback = await f.call(uid, '/v1/sync/online/page', { body: page });
                expect(readback.response.status).toBe(200);
                expect(readback.body.revision).toBe(revision + 1);
                expect(readback.body.documents).toHaveLength(1);
                expect(openOnlineCloudDocument(newKey, uid, '', readback.body.documents[0].document, revision + 1, 3)).toEqual(data);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                expect(f.count('online_conversion_receipts', uid)).toBe(0);
                expect(f.count('sync_replicas', uid)).toBe(0);
            } finally { newKey.fill(0); }
        } finally { f.close(); }
    });

    it('opens a new empty account directly in P4 and reopens without another activation', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await f.consent(uid);
            const calls: string[] = [];
            const options = { ...firstPartySession(f, (path, _init, response) => { calls.push(path); return response; }), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            try {
                expect(first.snapshot()?.data.legalConsent?.hasAcceptedHealthData).toBe(true);
                expect(f.count('online_conversion_receipts', uid)).toBe(1);
                expect(f.count('online_sync_receipts', uid)).toBe(0);
                expect(await first.submit({ type: 'profile.patch', patch: { height: '181' } })).toEqual({ kind: 'cloud-acknowledged' });
            } finally { first.close(); }
            const second = await openKindeOnlineFitnessRealm(options);
            try { expect(second.snapshot()?.data.profile?.height).toBe('181'); }
            finally { second.close(); }
            expect(f.count('online_conversion_receipts', uid)).toBe(1);
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            expect(f.count('sync_replicas', uid)).toBe(0);
            expect(calls.filter(path => path === '/v1/sync/online/convert/finish')).toHaveLength(1);
            expect(calls.some(path => path.includes('/replica/'))).toBe(false);
        } finally { f.close(); }
    });

    it.each(['guest-envelope', 'guest-reservation', 'old-server-head'] as const)('does not activate when %s is unexpected', async residue => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await f.consent(uid);
            if (residue === 'guest-envelope') await set('logbook:v2:guest', 'unreadable-original');
            if (residue === 'guest-reservation') localStorage.setItem('logbook:v2:guest:kinde-transfer-intent', 'unreadable-original');
            if (residue === 'old-server-head') {
                // A server revision is only admissible after the account key exists.
                expect((await f.call(uid, '/v1/cloud-key/sync')).response.status).toBe(200);
                await f.db.prepare('UPDATE sync_state SET revision=1 WHERE uid=?').bind(uid).run();
            }
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            await expect(openKindeOnlineFitnessRealm(options)).rejects.toThrow();
            expect(await get('logbook:v2:' + owner)).toBeUndefined();
            expect(f.count('online_conversion_receipts', uid)).toBe(0);
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            expect(f.count('sync_replicas', uid)).toBe(0);
            if (residue === 'guest-envelope') expect(await get('logbook:v2:guest')).toBe('unreadable-original');
            if (residue === 'guest-reservation') expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBe('unreadable-original');
        } finally { f.close(); }
    });

    it('does not activate an account or fabricate an empty V6 archive on denial', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await f.consent(uid);
            const client = firstPartySession(f, (_path, _init, response) => response);
            const visit = vi.fn();
            await expect(withKindeOnlineFitnessReadiness({ ...client, expected: principal }, visit)).rejects.toThrow();
            expect(visit).not.toHaveBeenCalled();
            expect(await get('logbook:v2:' + owner)).toBeUndefined();
            expect(f.count('online_conversion_receipts', uid)).toBe(0);
            expect(isVaultUnlocked(owner)).toBe(false);
        } finally { f.close(); }
    });

    it('preserves the previous local ciphertext if individually authenticated documents have the wrong business consent', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'profile.patch', patch: { height: '181' } } })).toEqual({ kind: 'acknowledged' });
            const bytes = await get('logbook:v2:' + owner);
            const keyResponse = await f.call(uid, '/v1/cloud-key/recovery-inspect');
            expect(keyResponse.response.status).toBe(200);
            const adk = decodeCloudAccountKey(keyResponse.body.key);
            try {
                const session = f.sessions.get(uid);
                const result = await f.call(uid, '/v1/sync/online/commit', { body: {
                    batchId: 'invalid-business-consent-01', sessionWitness: await hashSessionSecret(session.csrf),
                    expectedRevision: 2, expectedRecoveryGeneration: 2, expectedFenceEpoch: 1, consentRevision: 1,
                    documents: [{ path: '', document: sealOnlineCloudDocument(adk, uid, '', { profile: { height: '190' } }, 3, 1) }],
                } });
                expect(result.response.status).toBe(200);
                expect(result.body.outcome).toBe('committed');
                const visit = vi.fn();
                await expect(withKindeOnlineFitnessReadiness(options, visit)).rejects.toThrow();
                expect(visit).not.toHaveBeenCalled();
                expect(await get('logbook:v2:' + owner)).toBe(bytes);
            } finally { adk.fill(0); }
        } finally { f.close(); }
    });

    it('rejects duplicate workout identities across individually valid months before replacing the local archive', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const id = 'duplicate-history-id';
            const workout = { id, date: '2026-10-12', exercises: [], pains: [], routineName: 'Una seduta' };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'history.upsert', workout } })).toEqual({ kind: 'acknowledged' });
            const before = await withKindeOnlineFitnessReadiness(options, async ready => ready.snapshot);
            expect(before).toMatchObject({ kind: 'ready', value: { revision: 2, data: { history: [workout] } } });
            const bytes = await get('logbook:v2:' + owner);
            const keyResponse = await f.call(uid, '/v1/cloud-key/recovery-inspect');
            expect(keyResponse.response.status).toBe(200);
            const adk = decodeCloudAccountKey(keyResponse.body.key);
            try {
                const session = f.sessions.get(uid);
                const path = 'history_months/2026-11';
                const result = await f.call(uid, '/v1/sync/online/commit', { body: {
                    batchId: 'duplicate-shard-workout-01', sessionWitness: await hashSessionSecret(session.csrf),
                    expectedRevision: 2, expectedRecoveryGeneration: 2, expectedFenceEpoch: 1, consentRevision: 1,
                    documents: [{ path, document: sealOnlineCloudDocument(adk, uid, path,
                        { [id]: { ...workout, date: '2026-11-12' } }, 3, 1) }],
                } });
                expect(result.response.status).toBe(200);
                expect(result.body.outcome).toBe('committed');
                const visit = vi.fn();
                await expect(withKindeOnlineFitnessReadiness(options, visit)).rejects.toThrow();
                expect(visit).not.toHaveBeenCalled();
                expect(await get('logbook:v2:' + owner)).toBe(bytes);
            } finally { adk.fill(0); }
        } finally { f.close(); }
    });

    it('does not publish the snapshot if the session changes during the final proof', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            let current = true;
            let proofs = 0;
            const client = firstPartySession(f, (path, _init, response) => {
                if (path === '/v1/consent/status' && ++proofs === 2) current = false;
                return response;
            });
            const visit = vi.fn();
            await expect(withKindeOnlineFitnessReadiness({
                ...client, expected: principal, stillCurrent: () => current,
            }, visit)).rejects.toThrow();
            expect(visit).not.toHaveBeenCalled();
            expect(await get('logbook:v2:' + owner)).toMatch(/^tlb-sealed:v1:/);
            expect(isVaultUnlocked(owner)).toBe(false);
        } finally { f.close(); }
    });
});

describe('saving at the visible revision', () => {
    it('saves profile and nutrition, then applies a direct command from an older view to the current data', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const client = firstPartySession(f, (_path, _init, response) => response);
            const options = { ...client, expected: principal };
            const guard = vi.fn(() => true);
            expect(await submitKindeOnlineDomainIntent({
                ...options, expectedBase: await editBase(f, 1), beforeCommit: guard, operation: [
                    { type: 'profile.patch', patch: { height: '181' } },
                    { type: 'activity-steps.set', date: '2026-12-14', steps: 2468 },
                ],
            })).toEqual({ kind: 'acknowledged' });
            expect(guard).toHaveBeenCalledOnce();
            expect(guard).toHaveBeenCalledWith(expect.objectContaining({ owner, consentRevision: 1 }), expect.any(Function));
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            expect(f.count('sync_documents', uid)).toBe(2);
            const state = await withKindeOnlineFitnessReadiness(options, async ({ snapshot }) => snapshot);
            expect(state).toMatchObject({ kind: 'ready', value: { revision: 2,
                data: { profile: { height: '181' }, nutrition: { '2026-12-14': { steps: 2468 } } } } });
            expect(await submitKindeOnlineDomainIntent({
                ...options, expectedBase: await editBase(f, 1), operation: { type: 'profile.patch', patch: { gender: 'F' } },
            })).toEqual({ kind: 'acknowledged' });
            const after = await withKindeOnlineFitnessReadiness(options, async ({ snapshot }) => snapshot);
            expect(after).toMatchObject({ kind: 'ready', value: { revision: 3,
                data: { profile: { height: '181', gender: 'F' }, nutrition: { '2026-12-14': { steps: 2468 } } } } });
            expect(f.count('online_sync_receipts', uid)).toBe(2);
            expect(f.count('sync_replicas', uid)).toBe(0);
        } finally { f.close(); }
    });

    it('rejects a stale planning basis even after the realm obtains the current server revision', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const initial = { ...createDefaultNutritionPlanning(), weight: 75 };
            const desired = { ...initial, weight: 81 };
            const newer = { ...initial, weight: 90 };
            await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'nutrition-planning.replace', value: initial, origin: 'user-edited' } });
            const realm = await openKindeOnlineFitnessRealm(options);
            try {
                expect(realm.snapshot()?.data.nutritionPlanning?.weight).toBe(75);
                await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                    operation: { type: 'nutrition-planning.replace', value: newer, origin: 'user-edited' } });
                await realm.refresh();
                expect(realm.snapshot()?.data.nutritionPlanning?.weight).toBe(90);
                const guard = vi.fn((data: Readonly<UserData>) => data.nutritionPlanning?.weight === 75);
                await expect(realm.submit({ type: 'nutrition-planning.replace', value: desired, origin: 'user-edited' }, guard)).rejects.toThrow();
                expect(guard).toHaveBeenCalledWith(expect.objectContaining({ nutritionPlanning: expect.objectContaining({ weight: 90 }) }));
                expect(f.count('online_sync_receipts', uid)).toBe(2);
                const readback = await withKindeOnlineFitnessReadiness(options, async ready => ready.snapshot);
                expect(readback).toMatchObject({ kind: 'ready', value: { revision: 3, data: { nutritionPlanning: { weight: 90 } } } });
            } finally { realm.close(); }
        } finally { f.close(); }
    });

    it('reuses the verified archive on an ordinary save and still rechecks access', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const paths: string[] = [];
            const client = firstPartySession(f, (path, _init, response) => { paths.push(path); return response; });
            const realm = await openKindeOnlineFitnessRealm({ ...client, expected: principal });
            try {
                expect(paths).toContain('/v1/sync/online/page');
                paths.length = 0;
                expect(await realm.submit({ type: 'profile.patch', patch: { height: '181' } }))
                    .toEqual({ kind: 'cloud-acknowledged' });
                expect(realm.snapshot()?.data.profile?.height).toBe('181');
                // Access is checked before the save, before the commit and once more
                // after it: the saved diary needs no other request to be shown.
                expect(pairSorted(paths)).toEqual(['/v1/consent/status', '/v1/cloud-key/sync', '/v1/sync/online/status',
                    '/v1/consent/status', '/v1/sync/online/commit', '/v1/consent/status']);
            } finally { realm.close(); }
        } finally { f.close(); }
    });

    async function otherWriterAdvancesHead(f: Awaited<ReturnType<typeof createCloudKeyHttpFixture>>, legalConsent: unknown) {
        expect(legalConsent).toBeDefined();
        const keyResponse = await f.call(uid, '/v1/cloud-key/sync');
        expect(keyResponse.response.status).toBe(200);
        const adk = decodeCloudAccountKey(keyResponse.body.key);
        try {
            const session = f.sessions.get(uid);
            const committed = await f.call(uid, '/v1/sync/online/commit', { body: {
                batchId: 'other-writer-head-01', sessionWitness: await hashSessionSecret(session.csrf),
                expectedRevision: 1, expectedRecoveryGeneration: 2, expectedFenceEpoch: 1, consentRevision: 1,
                documents: [{ path: '', document: sealOnlineCloudDocument(adk, uid, '',
                    { legalConsent, profile: { height: '175' } }, 2, 1) }],
            } });
            expect(committed.response.status).toBe(200);
            expect(committed.body.outcome).toBe('committed');
        } finally { adk.fill(0); }
    }

    it('scans the archive again when another writer advanced the head before the save', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const paths: string[] = [];
            const client = firstPartySession(f, (path, _init, response) => { paths.push(path); return response; });
            const realm = await openKindeOnlineFitnessRealm({ ...client, expected: principal });
            try {
                await otherWriterAdvancesHead(f, realm.snapshot()?.data.legalConsent);
                paths.length = 0;
                expect(await realm.submit({ type: 'profile.patch', patch: { gender: 'F' } }))
                    .toEqual({ kind: 'cloud-acknowledged' });
                expect(paths).toContain('/v1/sync/online/page');
                expect(realm.snapshot()?.data).toMatchObject({ profile: { height: '175', gender: 'F' } });
            } finally { realm.close(); }
        } finally { f.close(); }
    });

    /** Key and head travel together: either answer may arrive first. */
    const pairSorted = (paths: string[]) => [paths[0], ...paths.slice(1, 3).sort(), ...paths.slice(3)];

    /** Withholds the key until the head has been answered. */
    function keyAfterHead(client: { send: typeof fetch }) {
        let answered = () => {};
        const head = new Promise<void>(resolve => { answered = resolve; });
        const send: typeof fetch = async (input, init) => {
            const path = String(input);
            const response = await client.send(input, init);
            if (path === '/v1/sync/online/status') answered();
            if (path === '/v1/cloud-key/sync') await head;
            return response;
        };
        return send;
    }

    it('asks for the key and the head together, without waiting for the key', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const client = firstPartySession(f, (_path, _init, response) => response);
            const options = { ...client, expected: principal };
            await withKindeOnlineFitnessReadiness(options, async () => {});
            expect(await submitKindeOnlineDomainIntent({ ...options, send: keyAfterHead(client), expectedBase: await editBase(f, 1),
                operation: { type: 'profile.patch', patch: { height: '181' } } })).toEqual({ kind: 'acknowledged' });
        } finally { f.close(); }
    });

    it('sends nothing and changes nothing when the key is refused after the head was read', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const paths: string[] = [];
            const client = firstPartySession(f, (path, _init, response) => {
                paths.push(path);
                return path === '/v1/cloud-key/sync' ? Response.json({ error: 'unauthorized' }, { status: 403 }) : response;
            });
            const other = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            await withKindeOnlineFitnessReadiness(other, async () => {});
            const before = await get('logbook:v2:' + owner);
            await expect(submitKindeOnlineDomainIntent({ ...client, send: keyAfterHead(client), expected: principal,
                expectedBase: await editBase(f, 1), operation: { type: 'profile.patch', patch: { height: '181' } } })).rejects.toThrow();
            expect([...paths].sort()).toEqual(['/v1/cloud-key/sync', '/v1/consent/status', '/v1/sync/online/status']);
            expect(await get('logbook:v2:' + owner)).toBe(before);
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            expect(isVaultUnlocked(owner)).toBe(false);
        } finally { f.close(); }
    });

    it('merges the save when another writer advances the head just before it is sent', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const paths: string[] = [];
            const client = firstPartySession(f, (path, _init, response) => { paths.push(path); return response; });
            let advance: (() => Promise<void>) | undefined;
            const send: typeof fetch = async (input, init) => {
                if (String(input) === '/v1/sync/online/commit') {
                    const run = advance;
                    advance = undefined;
                    await run?.();
                }
                return client.send(input, init);
            };
            const realm = await openKindeOnlineFitnessRealm({ ...client, send, expected: principal });
            try {
                const { legalConsent } = realm.snapshot()!.data;
                advance = () => otherWriterAdvancesHead(f, legalConsent);
                paths.length = 0;
                await expect(realm.submit({ type: 'profile.patch', patch: { gender: 'F' } }))
                    .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
                const refused = paths.indexOf('/v1/sync/online/commit');
                expect(paths.slice(0, refused)).not.toContain('/v1/sync/online/receipt');
                // The server compare-and-swap refuses the stale batch; only then is its receipt read.
                expect(paths[refused + 1]).toBe('/v1/sync/online/receipt');
                expect((await realm.refresh()).data).toMatchObject({ profile: { height: '175', gender: 'F' } });
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { realm.close(); }
        } finally { f.close(); }
    });

    it('keeps a delivered save and reads again when the access check after it gets no answer', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const paths: string[] = [];
            let lost = false;
            const client = firstPartySession(f, (path, _init, response) => {
                if (path === '/v1/consent/status' && paths.at(-1) === '/v1/sync/online/commit' && !lost) {
                    lost = true;
                    throw new TypeError('network');
                }
                paths.push(path);
                return response;
            });
            const realm = await openKindeOnlineFitnessRealm({ ...client, expected: principal });
            try {
                expect(await realm.submit({ type: 'profile.patch', patch: { height: '181' } }))
                    .toEqual({ kind: 'cloud-acknowledged' });
                expect(lost).toBe(true);
                expect(realm.snapshot()?.data.profile?.height).toBe('181');
                expect(paths.filter(path => path === '/v1/sync/online/commit')).toHaveLength(1);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { realm.close(); }
        } finally { f.close(); }
    });

    it('returns to the foreground without downloading an unchanged diary', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const paths: string[] = [];
            const client = firstPartySession(f, (path, _init, response) => { paths.push(path); return response; });
            const realm = await openKindeOnlineFitnessRealm({ ...client, expected: principal });
            try {
                paths.length = 0;
                expect(await realm.revalidateForeground()).toBe(true);
                expect(pairSorted(paths)).toEqual(['/v1/consent/status', '/v1/cloud-key/sync', '/v1/sync/online/status', '/v1/consent/status']);
                expect(realm.isCurrent()).toBe(true);

                await otherWriterAdvancesHead(f, realm.snapshot()?.data.legalConsent);
                paths.length = 0;
                expect(await realm.revalidateForeground()).toBe(false);
                expect(paths).toContain('/v1/sync/online/page');
                expect(realm.snapshot()).toBeNull();
            } finally { realm.close(); }
        } finally { f.close(); }
    });

    it('does not send an intent when the atomic editor witness refuses it', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const client = firstPartySession(f, (_path, _init, response) => response);
            const options = { ...client, expected: principal };
            await expect(submitKindeOnlineDomainIntent({
                ...options, expectedBase: await editBase(f, 1), beforeCommit: () => false,
                operation: { type: 'profile.patch', patch: { height: '181' } },
            })).rejects.toThrow();
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            expect(f.count('sync_documents', uid)).toBe(0);
            const state = await withKindeOnlineFitnessReadiness(options, async ({ snapshot }) => snapshot.revision);
            expect(state).toEqual({ kind: 'ready', value: 1 });
        } finally { f.close(); }
    });

    it('keeps an ambiguous successful save pending until a real receipt and fresh scan reconcile it', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            let dropped = false;
            const lossy = firstPartySession(f, (path, _init, response) => {
                if (path === '/v1/sync/online/commit' && response.status === 200) {
                    dropped = true; throw Error('lost commit response');
                }
                if (dropped && path === '/v1/sync/online/receipt') throw Error('connection interrupted');
                return response;
            });
            expect(await submitKindeOnlineDomainIntent({
                ...lossy, expected: principal, expectedBase: await editBase(f, 1),
                operation: { type: 'profile.patch', patch: { height: '181' } },
            })).toEqual({ kind: 'pending' });
            expect(dropped).toBe(true);
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            const paths: string[] = [];
            const client = firstPartySession(f, (path, _init, response) => { paths.push(path); return response; });
            expect(await withKindeOnlineFitnessReadiness({ ...client, expected: principal },
                async ({ snapshot }) => ({ revision: snapshot.revision, height: snapshot.data.profile?.height })))
                .toEqual({ kind: 'ready', value: { revision: 2, height: '181' } });
            expect(paths).toContain('/v1/sync/online/receipt');
            expect(paths).not.toContain('/v1/sync/online/commit');
            expect(f.count('online_sync_receipts', uid)).toBe(1);
        } finally { f.close(); }
    });
});
