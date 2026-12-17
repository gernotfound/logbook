import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get, set } from 'idb-keyval';
import { createBackup, createShareBackup, decodeImport, prepareImport } from '../../../src/lib/backup';
import { UserDataSchema } from '../../../src/lib/schema';
import { createDefaultNutritionPlanning } from '../../../src/lib/nutritionDefaults';
import { uid, owner, principal, firstPartySession, bootstrapMocks } from './kindeOwnerBootstrapFixture';
import { ACCEPT, createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import erasureWorker from '../../../cloudflare/jobs/health-erasure-worker.mjs';
import { hashSessionSecret } from '../../../cloudflare/auth/session-gate.mjs';
import { issueVerifiedSession } from '../../../cloudflare/auth/session-issuer.mjs';
import { withKindeOnlineFitnessReadiness, submitKindeOnlineDomainIntent, restoreKindeOnlineBackup, importKindeOnlineBackup, recoverKindeOnlineSelection } from '../../../src/lib/auth/kindeOnlineFitnessReadiness';
import { isVaultUnlocked, unlockVaultForOwner, requireUnlockedLocalKey } from '../../../src/lib/sync/secureArchiveSession';
import { authenticatedIdentitySource } from '../../../src/lib/sync/authenticatedIdentitySource';
import { openKindeOnlineFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { openKindeCandidateRoutineDraft } from '../../../src/lib/auth/kindeCandidateRoutineDraft';
import { prepareKindeOnlinePortableBackupJson, prepareKindeOnlineRecoveryEvidenceJson, prepareKindeOnlineDeviceEvidenceJson } from '../../../src/lib/auth/kindeOnlineExport';
import { getArchiveRecord, updateArchiveRecord } from '../../../src/lib/sync/secureArchiveRepository';
import { createAndMigrateVault } from '../../../src/lib/sync/secureArchiveMigration';
import { initializeLocal } from '../../../src/lib/sync/localArchiveBootstrap';
import type { UserData } from '../../../src/types';
import { decodeCloudAccountKey } from '../../../src/lib/sync/cloudAccountKeyMaterial';
import { sealOnlineCloudDocument, openOnlineCloudDocument } from '../../../src/lib/sync/cloudDocumentCipher';
import { selectBackupDeviceDrafts } from '../../../src/lib/backupDeviceDraftSelection';
import { protectedDeviceKey } from '../../../src/lib/sync/deviceStorageKeys';
import { draftRegistry } from '../../../src/lib/utils/draftRegistry';
import { requiredUpdateRecoveryRegistry } from '../../../src/lib/sync/requiredUpdateRecovery';
import { verifyKindeCandidateReload } from '../../../src/lib/sync/kindeCandidateReloadFence';
import { sealLocalText } from '../../../src/lib/sync/secureArchiveCipher';
import { classifyOnlineDraftAttempt, newOnlineDraftLedger, newOnlineAttemptId, prepareOnlineDraftAttempt, settleOnlineDraftAttempt } from '../../../src/lib/sync/onlineDraftAttempt';

type Fixture = Awaited<ReturnType<typeof createCloudKeyHttpFixture>>;
const editBase = async (f: Fixture, revision: number) => ({
    revision, recoveryGeneration: 2, sessionWitness: await hashSessionSecret(f.sessions.get(uid).csrf),
});

async function switched(f: Fixture, accountUid = uid) {
    await f.consent(accountUid);
    expect((await f.call(accountUid, '/v1/cloud-key/sync')).response.status).toBe(200);
    const session = f.sessions.get(accountUid);
    const result = await f.call(accountUid, '/v1/sync/online/convert/finish', { body: {
        conversionId: '0123456789abcdef0123456789abcdef', expectedRevision: 0,
        expectedFenceEpoch: 1, consentRevision: 1, expectedRecoveryGeneration: 2,
        sessionWitness: await hashSessionSecret(session.csrf), documentCount: 0,
    } });
    expect(result.response.status).toBe(200);
    expect(result.body.outcome).toBe('committed');
}

describe('authenticated online readiness, before runtime integration', () => {
    it('rejects an unexpected V5 account record in readiness and all P4 exports without modifying it', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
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
                for (const exportFile of [prepareKindeOnlinePortableBackupJson, prepareKindeOnlineRecoveryEvidenceJson, prepareKindeOnlineDeviceEvidenceJson]) {
                    await expect(exportFile(options)).rejects.toThrow();
                    expect(await get('logbook:v2:' + owner)).toBe(bytes);
                }
                expect(calls).not.toContain('/v1/sync/online/commit');
                expect(f.count('online_sync_receipts', uid)).toBe(0);
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('opens a real switched D1 owner through the first-party boundary, without replica enrollment', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const paths: string[] = [];
            const client = firstPartySession(f, (path, _init, response) => {
                paths.push(path); return response;
            });
            let grant: (() => boolean) | undefined;
            const result = await withKindeOnlineFitnessReadiness({ ...client, expected: principal }, async ready => {
                expect(ready.owner).toBe(owner);
                expect(ready.access.recoveryGeneration).toBe(2);
                expect(ready.snapshot.revision).toBe(1);
                expect(ready.snapshot.recoveryCount).toBe(0);
                expect(ready.snapshot.data.legalConsent).toEqual(ready.access.legalConsent);
                expect(isVaultUnlocked(owner)).toBe(true);
                expect(authenticatedIdentitySource.hasReader()).toBe(false);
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
            expect(bootstrapMocks.claimSource.claim).not.toHaveBeenCalled();
        } finally { f.close(); }
    });

    it('erases an actual P4 ciphertext generation and renews with a new key without reviving the old batch', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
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

    it('does not switch a P3 owner or fabricate an empty V6 archive on denial', async () => {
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
            await switched(f);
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
            await switched(f);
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
            await switched(f);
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

describe('authenticated online domain submission', () => {
    it('saves profile and nutrition at the visible revision; refuses a stale editor', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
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
            await expect(submitKindeOnlineDomainIntent({
                ...options, expectedBase: await editBase(f, 1), operation: { type: 'profile.patch', patch: { height: '182' } },
            })).rejects.toThrow();
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            expect(f.count('sync_replicas', uid)).toBe(0);
        } finally { f.close(); }
    });

    it('rejects a stale planning basis even after the realm obtains the current server revision', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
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

    it('does not send an intent when the atomic editor witness refuses it', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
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
            await switched(f);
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

describe('Protocol 4 shared fitness realm (not public activation)', () => {
    beforeEach(() => {
        const held = new Set<string>();
        vi.stubGlobal('navigator', { locks: {
            request: async (name: string, options: { ifAvailable?: boolean }, callback: (lock: { name: string } | null) => Promise<unknown>) => {
                // Native Web Locks dispatch a request in a later task, after
                // a previously closed editor has released its held promise.
                await new Promise<void>(resolve => setImmediate(resolve));
                if (held.has(name)) {
                    if (options.ifAvailable) return callback(null);
                    throw new Error('Unexpected competing blocking lock: ' + name);
                }
                held.add(name);
                try { return await callback({ name }); }
                finally { held.delete(name); }
            },
        } });
    });

    it('retains independent supplement form and dated quantities, reconciling only the selected real receipt', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const first = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            const a = { id: 'supp-a', name: 'Integratore A', unit: 'g', target: 5, portion: 2 };
            const b = { id: 'supp-b', name: 'Integratore B', unit: 'mg', portion: 10 };
            await first.submit([{ type: 'supplement.upsert', supplement: a }, { type: 'supplement.upsert', supplement: b }]);
            const day = '2026-11-20', otherDay = '2026-11-19';
            const draft = await first.openSupplementDraft();
            draft.startForm(a.id);
            draft.writeForm('name', 'Scheda privata');
            draft.writeIntake(day, a.id, '3');
            draft.writeIntake(day, b.id, '');
            const recorded = draft.writeIntake(otherDay, a.id, '4');
            const selected = recorded.intakes.find(item => item.date === day && item.basis.id === a.id)!;
            const slot = protectedDeviceKey('draft_supplements', owner);
            const raw = localStorage.getItem(slot);
            expect(raw).toMatch(/^tlb-sealed:v1:/);
            expect(raw).not.toContain('Scheda privata');
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            first.close();
            expect(() => draft.writeIntake(day, a.id, '9')).toThrow();
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((x: string) => x.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const next = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            try {
                const recovered = await next.openSupplementDraft();
                expect(recovered.initial).toEqual(recorded);
                expect(localStorage.getItem(slot)).toBe(raw);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                await expect(next.saveSupplementIntakeDraft(recovered, { kind: 'supplement-intake', date: day, supplementId: b.id })).rejects.toThrow('quantità valida');
                expect(localStorage.getItem(slot)).toBe(raw);
                expect(await next.saveSupplementIntakeDraft(recovered, { kind: 'supplement-intake', date: day, supplementId: a.id }))
                    .toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                expect(next.snapshot()?.data.nutrition?.[day]?.supplementsIntake).toEqual([expect.objectContaining({ id: selected.id, supplementId: a.id, amount: 3 })]);
                expect(next.snapshot()?.data.nutrition?.[otherDay]).toBeUndefined();
                const remaining = await next.openSupplementDraft();
                expect(remaining.initial.form?.values.name).toBe('Scheda privata');
                expect(remaining.initial.intakes).toEqual(recorded.intakes.filter(item => item.id !== selected.id));
                expect(await next.saveSupplementDraft(remaining)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                const left = await next.openSupplementDraft();
                expect(left.initial.form).toBeNull();
                expect(left.initial.intakes).toEqual(recorded.intakes.filter(item => item.id !== selected.id));
                await expect(next.saveSupplementIntakeDraft(left, { kind: 'supplement-intake', date: otherDay, supplementId: a.id })).rejects.toThrow('Integratore cambiato');
                expect(next.snapshot()?.data.nutrition?.[otherDay]).toBeUndefined();
                expect(f.count('online_sync_receipts', uid)).toBe(3);
                expect(left.discardIntake(recorded.intakes.find(item => item.date === otherDay)!).intakes).toHaveLength(1);
                expect(localStorage.getItem(slot)).not.toBeNull();
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('saves fresh supplement edits and preserves the earlier form and dated quantity after the unit changes', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const date = '2026-11-20';
            const supplement = { id: 'supp-a', name: 'Integratore A', unit: 'g', target: 5, portion: 2 };
            await first.submit({ type: 'supplement.upsert', supplement });
            const previous = await first.openSupplementDraft();
            previous.startForm(supplement.id);
            previous.writeForm('target', '6');
            const prior = previous.writeIntake(date, supplement.id, '4').intakes[0];
            const key = protectedDeviceKey('draft_supplements', owner);
            const sealed = localStorage.getItem(key);
            first.close();

            const newer = { ...supplement, target: 7, unit: 'mg' };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: { type: 'supplement.edit', supplement: newer } })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const restored = await next.openSupplementDraft();
                await expect(next.saveSupplementDraft(restored)).rejects.toThrow('Integratore cambiato');
                expect(localStorage.getItem(key)).toBe(sealed);
                expect(restored.startForm(supplement.id).form?.values).toMatchObject({ target: '7', unit: 'mg' });
                restored.writeForm('target', '8');
                expect(await next.saveSupplementDraft(restored)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                const dose = await next.openSupplementDraft();
                await expect(next.saveSupplementIntakeDraft(dose, { kind: 'supplement-intake', date, supplementId: supplement.id }))
                    .rejects.toThrow('Integratore cambiato');
                const latest = dose.writeIntake(date, supplement.id, '9').intakes[0];
                expect(latest.id).not.toBe(prior.id);
                expect(latest.basis.unit).toBe('mg');
                expect(await next.saveSupplementIntakeDraft(dose, { kind: 'supplement-intake', date, supplementId: supplement.id }))
                    .toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                expect(next.snapshot()?.data.supplements).toMatchObject([{ ...newer, target: 8 }]);
                expect(next.snapshot()?.data.nutrition?.[date]?.supplementsIntake).toMatchObject([{ id: latest.id, amount: 9 }]);
                expect(f.count('online_sync_receipts', uid)).toBe(4);
            } finally { next.close(); }
            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                expect(JSON.parse(evidence.device.recovery.draft_supplements).data).toMatchObject({
                    form: null, intakes: [], retainedForms: [{ values: { target: '6', unit: 'g' } }],
                    retainedIntakes: [{ id: prior.id, date, amount: '4', basis: { unit: 'g' } }],
                });
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it.each(['compatible', 'equivalent', 'dose-conflict', 'removed'] as const)(
        'recovers a supplement form without consuming the other dated inputs (%s)', async mode => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const supplement = { id: 'supp-recover', name: 'Integratore prova', unit: 'g', target: 5, portion: 2 };
            await first.submit({ type: 'supplement.upsert', supplement });
            const draft = await first.openSupplementDraft();
            draft.startForm(supplement.id);
            draft.writeForm('target', '7');
            const preserved = draft.writeIntake('2026-11-20', supplement.id, '').intakes[0];
            const slot = protectedDeviceKey('draft_supplements', owner);
            const raw = localStorage.getItem(slot);
            first.close();
            const operation = mode === 'removed' ? { type: 'supplement.delete' as const, id: supplement.id }
                : { type: 'supplement.edit' as const, supplement: { ...supplement,
                    name: 'Nome aggiornato', target: mode === 'equivalent' ? 7 : mode === 'dose-conflict' ? 8 : 5 } };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2), operation }))
                .toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const restored = await next.openSupplementDraft();
                const review = restored.reviewFormRecovery();
                expect(review.status).toBe(mode === 'compatible' ? 'available' : mode === 'equivalent' ? 'already-current' : 'conflict');
                expect(localStorage.getItem(slot)).toBe(raw);
                if (mode === 'compatible' || mode === 'equivalent') {
                    expect(review.result).toMatchObject({ name: 'Nome aggiornato', target: 7, portion: 2 });
                    await expect(next.saveSupplementDraft(restored, { ...review, proposed: { ...review.proposed, target: '99' } }))
                        .rejects.toThrow('anteprima non più valida');
                    expect(await next.saveSupplementDraft(restored, review)).toMatchObject({
                        outcome: { kind: mode === 'compatible' ? 'cloud-acknowledged' : 'local-only' }, draftCleared: true,
                    });
                    expect(next.snapshot()?.data.supplements?.[0]).toMatchObject({ name: 'Nome aggiornato', target: 7, portion: 2 });
                    const reopened = await next.openSupplementDraft();
                    expect(reopened.initial.form).toBeNull();
                    expect(reopened.initial.intakes).toEqual([preserved]);
                    expect(f.count('online_sync_receipts', uid)).toBe(mode === 'compatible' ? 3 : 2);
                } else {
                    await expect(next.saveSupplementDraft(restored, review)).rejects.toThrow('anteprima non più valida');
                    expect(localStorage.getItem(slot)).toBe(raw);
                    expect(f.count('online_sync_receipts', uid)).toBe(2);
                }
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it.each(['dose-update', 'unit-change', 'same-id-other-day'] as const)(
        'recovers only an attributable and unused supplement intake (%s)', async mode => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const supplement = { id: 'supp-recover-intake', name: 'Integratore prova', unit: 'g', target: 5, portion: 2 };
            await first.submit({ type: 'supplement.upsert', supplement });
            const draft = await first.openSupplementDraft();
            draft.startForm(supplement.id);
            const date = '2026-11-20';
            const selected = draft.writeIntake(date, supplement.id, '3').intakes[0];
            const slot = protectedDeviceKey('draft_supplements', owner);
            const raw = localStorage.getItem(slot);
            first.close();
            const operation = mode === 'same-id-other-day'
                ? { type: 'supplement-intake.add' as const, date: '2026-11-19', intake: { id: selected.id, supplementId: supplement.id, amount: 3, time: 123 } }
                : { type: 'supplement.edit' as const, supplement: { ...supplement, target: 8, portion: 4, unit: mode === 'unit-change' ? 'mg' : 'g' } };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2), operation }))
                .toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const restored = await next.openSupplementDraft();
                const review = restored.reviewIntakeRecovery(selected.id);
                expect(review.status).toBe(mode === 'dose-update' ? 'available' : 'conflict');
                expect(localStorage.getItem(slot)).toBe(raw);
                if (mode === 'dose-update') {
                    expect(review.result).toEqual({ date, supplement: supplement.name, unit: 'g', amount: 3 });
                    expect(await next.saveSupplementDraft(restored, review)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                    expect(next.snapshot()?.data.nutrition?.[date]?.supplementsIntake).toEqual([
                        expect.objectContaining({ id: selected.id, supplementId: supplement.id, amount: 3 })]);
                    const remaining = await next.openSupplementDraft();
                    expect(remaining.initial.intakes).toEqual([]);
                    expect(remaining.initial.form?.basis).toMatchObject(supplement);
                    expect(f.count('online_sync_receipts', uid)).toBe(3);
                } else {
                    await expect(next.saveSupplementDraft(restored, review)).rejects.toThrow('anteprima non più valida');
                    expect(localStorage.getItem(slot)).toBe(raw);
                    expect(next.snapshot()?.data.nutrition?.[date]).toBeUndefined();
                    expect(f.count('online_sync_receipts', uid)).toBe(2);
                }
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('reconciles a lost supplement intake ACK after session replacement without replay or removal of other inputs', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            let interrupt = false;
            let lost = false;
            const lossy = firstPartySession(f, (path, _init, response) => {
                if (interrupt && path === '/v1/sync/online/commit' && response.status === 200) {
                    lost = true;
                    throw new Error('lost commit response');
                }
                if (lost && path === '/v1/sync/online/receipt') throw new Error('connection interrupted');
                return response;
            });
            const realm = await openKindeOnlineFitnessRealm({ ...lossy, expected: principal });
            const supplement = { id: 'supp-ack', name: 'Integratore prova', unit: 'g', portion: 2 };
            await realm.submit({ type: 'supplement.upsert', supplement });
            const draft = await realm.openSupplementDraft();
            draft.startForm(supplement.id);
            draft.writeForm('target', '6');
            const date = '2026-11-20', otherDate = '2026-11-19';
            const original = draft.writeIntake(date, supplement.id, '3').intakes[0];
            const changed = draft.writeIntake(date, supplement.id, '4').intakes[0];
            const records = draft.writeIntake(otherDate, supplement.id, '');
            const slot = protectedDeviceKey('draft_supplements', owner);
            const bytes = localStorage.getItem(slot);
            expect(() => draft.discardIntake(original)).toThrow('Bozza cambiata');
            expect(localStorage.getItem(slot)).toBe(bytes);
            interrupt = true;
            expect(await realm.saveSupplementIntakeDraft(draft, { kind: 'supplement-intake', date, supplementId: supplement.id }))
                .toMatchObject({ outcome: { kind: 'local-pending' }, draftCleared: false });
            expect(lost).toBe(true);
            expect(f.count('online_sync_receipts', uid)).toBe(2);
            expect(localStorage.getItem(slot)).not.toBeNull();
            realm.close();

            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((x: string) => x.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const paths: string[] = [];
            const options = { ...firstPartySession(f, (path, _init, response) => { paths.push(path); return response; }), expected: principal };
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const remaining = await next.openSupplementDraft();
                expect(remaining.initial).toEqual({ ...records, intakes: records.intakes.filter(item => item.id !== changed.id) });
                expect(remaining.initial.form?.values.target).toBe('6');
                expect(next.snapshot()?.data.nutrition?.[date]?.supplementsIntake).toEqual([
                    expect.objectContaining({ id: changed.id, supplementId: supplement.id, amount: 4 }),
                ]);
                expect(next.snapshot()?.data.nutrition?.[otherDate]).toBeUndefined();
                expect(paths).toContain('/v1/sync/online/receipt');
                expect(paths).not.toContain('/v1/sync/online/commit');
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { next.close(); }
            const grant = await unlockVaultForOwner(owner);
            try {
                const raw = localStorage.getItem(slot);
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                expect(JSON.parse(evidence.device.recovery.draft_supplements)).toMatchObject({
                    owner, consentRevision: 1, data: { submitted: false, form: { values: { target: '6' } },
                        intakes: [expect.objectContaining({ date: otherDate, amount: '' })] },
                });
                expect(selectBackupDeviceDrafts({ device: evidence.device.recovery })).toEqual([]);
                expect(localStorage.getItem(slot)).toBe(raw);
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('preserves a portion draft across session replacement, scopes it to one date and saves only the selected meal', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const first = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            const date = '2026-11-20';
            const meal = { id: 'meal-one', name: 'Pasto sintetico', meal: 'Pranzo', quantity: 100, baseQty: 100, kcal: 200, pro: 10, carbs: 20, fat: 5 };
            const other = { ...meal, id: 'meal-two', name: 'Altro pasto' };
            await first.submit([{ type: 'nutrition-meal.upsert', date, meal }, { type: 'nutrition-meal.upsert', date, meal: other }]);
            const slot = protectedDeviceKey('draft_meal_portion', owner);
            const pristine = await first.openMealPortionDraft();
            pristine.start(date, other.id);
            expect(pristine.discardPristine()).toBe(true);
            expect(localStorage.getItem(slot)).toBeNull();
            const draft = await first.openMealPortionDraft();
            const opened = draft.start(date, meal.id);
            draft.write({ ...opened.values, quantity: '', meal: 'Cena' });
            expect(draft.discardPristine()).toBe(false);
            const raw = localStorage.getItem(slot);
            expect(raw).toMatch(/^tlb-sealed:v1:/);
            expect(raw).not.toContain('Pasto sintetico');
            expect(() => draft.start(date, other.id)).toThrow('Riprendi la bozza');
            expect(localStorage.getItem(slot)).toBe(raw);
            first.close();
            expect(() => draft.write({ quantity: 300, meal: 'Cena' })).toThrow();
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((x: string) => x.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const next = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            try {
                const restored = await next.openMealPortionDraft();
                expect(restored.initial.active).toMatchObject({ date, basis: { id: meal.id }, values: { quantity: '', meal: 'Cena' } });
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                await expect(next.saveMealPortionDraft(restored)).rejects.toThrow('Porzione non valida');
                expect(localStorage.getItem(slot)).toBe(raw);
                restored.write({ quantity: '150', meal: 'Cena' });
                expect(await next.saveMealPortionDraft(restored)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                expect(next.snapshot()?.data.nutrition?.[date]).toMatchObject({
                    kcal: 500, meals: [expect.objectContaining({ id: meal.id, quantity: 150, meal: 'Cena' }),
                        expect.objectContaining({ id: other.id, quantity: 100, meal: 'Pranzo' })],
                });
                expect(localStorage.getItem(slot)).toBeNull();
                const removal = await next.openMealPortionDraft();
                removal.start(date, meal.id);
                expect(await next.removeMealPortionDraft(removal)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                expect(next.snapshot()?.data.nutrition?.[date]).toMatchObject({ kcal: 200, meals: [expect.objectContaining({ id: other.id })] });
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(3);
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('refuses to edit or delete a changed meal while preserving the original encrypted portion draft', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const date = '2026-11-20';
            const meal = { id: 'meal-one', name: 'Pasto sintetico', meal: 'Pranzo', quantity: 100, baseQty: 100, kcal: 200, pro: 10, carbs: 20, fat: 5 };
            await first.submit({ type: 'nutrition-meal.upsert', date, meal });
            const draft = await first.openMealPortionDraft();
            draft.start(date, meal.id);
            draft.write({ quantity: '150', meal: 'Cena' });
            const slot = protectedDeviceKey('draft_meal_portion', owner);
            const raw = localStorage.getItem(slot);
            first.close();
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: { type: 'nutrition-meal.edit', date, mealId: meal.id, quantity: 120 } })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const restored = await next.openMealPortionDraft();
                expect(restored.matchesBasis(next.snapshot()!.data)).toBe(false);
                await expect(next.saveMealPortionDraft(restored)).rejects.toThrow('Pasto cambiato');
                await expect(next.removeMealPortionDraft(restored)).rejects.toThrow('Pasto cambiato');
                expect(next.snapshot()?.data.nutrition?.[date]?.meals).toEqual([expect.objectContaining({ id: meal.id, quantity: 120, meal: 'Pranzo' })]);
                expect(localStorage.getItem(slot)).toBe(raw);
                expect(f.count('online_sync_receipts', uid)).toBe(2);
                const fresh = restored.start(date, meal.id);
                expect(fresh.values).toMatchObject({ quantity: 120, meal: 'Pranzo' });
                restored.write({ ...fresh.values, quantity: '130' });
                expect(await next.saveMealPortionDraft(restored)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                expect(next.snapshot()?.data.nutrition?.[date]?.meals).toMatchObject([{ id: meal.id, quantity: 130, meal: 'Pranzo' }]);
                expect(localStorage.getItem(slot)).toMatch(/^tlb-sealed:v1:/);
                expect(f.count('online_sync_receipts', uid)).toBe(3);
            } finally { next.close(); }
            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                expect(JSON.parse(evidence.device.recovery.draft_meal_portion).data).toMatchObject({
                    active: null, retained: [{ date, values: { quantity: '150', meal: 'Cena' } }],
                });
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it.each(['independent', 'equivalent', 'conflicting', 'removed', 'changed-context'] as const)(
        'recovers a divergent meal portion only with an exact compatible preview (%s)', async mode => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const date = '2026-11-20';
            const meal = { id: 'meal-one', name: 'Pasto sintetico', meal: 'Pranzo', quantity: 100, baseQty: 100, kcal: 200, pro: 10, carbs: 20, fat: 5 };
            const other = { ...meal, id: 'meal-two' };
            await first.submit([{ type: 'nutrition-meal.upsert', date, meal }, { type: 'nutrition-meal.upsert', date, meal: other }]);
            const draft = await first.openMealPortionDraft();
            draft.start(date, meal.id);
            draft.write({ quantity: '150', meal: 'Pranzo' });
            const slot = protectedDeviceKey('draft_meal_portion', owner);
            const raw = localStorage.getItem(slot);
            first.close();
            const operation = mode === 'removed' ? { type: 'nutrition-meal.delete' as const, date, mealId: meal.id }
                : mode === 'changed-context' ? { type: 'nutrition-meal.upsert' as const, date, meal: { ...meal, baseQty: 50 } }
                    : { type: 'nutrition-meal.edit' as const, date, mealId: meal.id, meal: 'Cena',
                        ...(mode === 'equivalent' ? { quantity: 150 } : mode === 'conflicting' ? { quantity: 120 } : {}) };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2), operation }))
                .toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const restored = await next.openMealPortionDraft();
                const review = restored.reviewRecovery();
                expect(review.status).toBe(mode === 'independent' ? 'available' : mode === 'equivalent' ? 'already-current' : 'conflict');
                expect(localStorage.getItem(slot)).toBe(raw);
                expect(f.count('online_sync_receipts', uid)).toBe(2);
                if (mode === 'independent' || mode === 'equivalent') {
                    expect(review.result).toMatchObject({ id: meal.id, quantity: 150, meal: 'Cena' });
                    await expect(next.saveMealPortionDraft(restored, { ...review, proposed: { quantity: 999, meal: 'Pranzo' } }))
                        .rejects.toThrow('anteprima non più valida');
                    expect(localStorage.getItem(slot)).toBe(raw);
                    expect(await next.saveMealPortionDraft(restored, review)).toMatchObject({
                        outcome: { kind: mode === 'independent' ? 'cloud-acknowledged' : 'local-only' }, draftCleared: true,
                    });
                    expect(next.snapshot()?.data.nutrition?.[date]).toMatchObject({
                        kcal: 500, meals: [expect.objectContaining({ id: meal.id, quantity: 150, meal: 'Cena' }),
                            expect.objectContaining({ id: other.id, quantity: 100, meal: 'Pranzo' })],
                    });
                    expect(localStorage.getItem(slot)).toBeNull();
                    expect(f.count('online_sync_receipts', uid)).toBe(mode === 'independent' ? 3 : 2);
                } else {
                    await expect(next.saveMealPortionDraft(restored, review)).rejects.toThrow('anteprima non più valida');
                    expect(localStorage.getItem(slot)).toBe(raw);
                    expect(f.count('online_sync_receipts', uid)).toBe(2);
                }
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('blocks both reload paths when an open P4 device-only draft changes despite a readable authoritative archive', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const realm = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            try {
                const food = await realm.openCustomFoodDraft();
                const opened = food.start('archive');
                food.write({ ...opened.values, name: 'Bozza da conservare', carbs: '' });
                const slot = protectedDeviceKey('draft_custom_food', owner);
                const raw = localStorage.getItem(slot)!;
                const archive = await get('logbook:v2:' + owner);
                const normalReload = () => draftRegistry.flushAll({ strict: true });
                const recoveryReload = () => requiredUpdateRecoveryRegistry.captureAll();
                expect(raw).toMatch(/^tlb-sealed:v1:/);
                expect(normalReload).not.toThrow();
                expect(recoveryReload).not.toThrow();
                expect(localStorage.getItem(slot)).toBe(raw);
                for (const damaged of [null, raw + 'tampered']) {
                    if (damaged === null) localStorage.removeItem(slot);
                    else localStorage.setItem(slot, damaged);
                    // The realm's archive-only check remains valid; the
                    // independent mounted draft check must still fail closed.
                    await expect(verifyKindeCandidateReload()).resolves.toEqual(expect.any(Number));
                    expect(normalReload).toThrow('Impossibile salvare tutte le bozze');
                    expect(recoveryReload).toThrow('Impossibile mettere al sicuro');
                    expect(localStorage.getItem(slot)).toBe(damaged);
                    expect(await get('logbook:v2:' + owner)).toBe(archive);
                    expect(f.count('online_sync_receipts', uid)).toBe(0);
                }
                localStorage.setItem(slot, raw);
                expect(normalReload).not.toThrow();
                expect(recoveryReload).not.toThrow();
                food.close();
                expect(normalReload).not.toThrow();
                expect(recoveryReload).not.toThrow();
                const resumed = await realm.openCustomFoodDraft();
                expect(resumed.initial.active?.values.name).toBe('Bozza da conservare');
                expect(localStorage.getItem(slot)).toBe(raw);
                resumed.discard();
                expect(localStorage.getItem(slot)).toBeNull();
                expect(normalReload).not.toThrow();
                expect(recoveryReload).not.toThrow();
            } finally { realm.close(); }
        } finally { f.close(); }
    });

    it('keeps a custom food draft and its stable ID through close, session replacement and explicit save', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const first = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            const slot = protectedDeviceKey('draft_custom_food', owner);
            const pristine = await first.openCustomFoodDraft();
            pristine.start('meals');
            expect(pristine.discardPristine()).toBe(true);
            expect(localStorage.getItem(slot)).toBeNull();
            const original = await first.openCustomFoodDraft();
            const created = original.start('archive');
            original.write({ ...created.values, name: 'Alimento privato', kcal: '100', pro: '5', carbs: '', fat: '0' });
            expect(original.discardPristine()).toBe(false);
            const raw = localStorage.getItem(slot);
            expect(raw).toMatch(/^tlb-sealed:v1:/);
            expect(raw).not.toContain('Alimento privato');
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            original.close();
            const resumed = await first.openCustomFoodDraft();
            expect(resumed.start('meals')).toMatchObject({ id: created.id, location: 'archive', values: { carbs: '' } });
            expect(localStorage.getItem(slot)).toBe(raw);
            first.close();
            expect(() => resumed.write(created.values)).toThrow();
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((x: string) => x.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const next = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            try {
                const recovered = await next.openCustomFoodDraft();
                expect(recovered.initial.active).toMatchObject({ id: created.id, location: 'archive', values: { name: 'Alimento privato', carbs: '' } });
                expect(f.count('online_sync_receipts', uid)).toBe(0);
                await expect(next.saveCustomFoodDraft(recovered)).rejects.toThrow('Alimento non valido');
                expect(localStorage.getItem(slot)).toBe(raw);
                recovered.write({ ...recovered.initial.active!.values, carbs: '20' });
                expect(await next.saveCustomFoodDraft(recovered)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                expect(next.snapshot()?.data.customFoods).toEqual([expect.objectContaining({ id: created.id, name: 'Alimento privato', carbs: 20, isCustom: true })]);
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it.each([false, true])('uses the verified routine and keeps earlier edits when the routine changes (deleted: %s)', async deleted => {
        const f = await createCloudKeyHttpFixture([uid]);
        const name = 'draft_routine';
        const slot = protectedDeviceKey(name, owner);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const exercise = { id: 'existing-exercise', name: 'Rematore sintetico', setsCount: 3, sets: [] };
            const original = { id: 'existing-routine', name: 'Scheda originale', exercises: [{ exId: exercise.id, setsCount: 3 }] };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'exercise.upsert', exercise },
            })).toEqual({ kind: 'acknowledged' });
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: { type: 'routine.create', routine: original },
            })).toEqual({ kind: 'acknowledged' });
            const first = await openKindeOnlineFitnessRealm(options);
            let sealed: string | null;
            try {
                const earlier = await first.openRoutineDraft(original.id);
                earlier.write({ name: 'Scheda in bozza', exercises: [{ exId: exercise.id, setsCount: 2 }] });
                sealed = localStorage.getItem(slot);
                expect(sealed).toMatch(/^tlb-sealed:v1:/);
            } finally { first.close(); }

            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 3),
                operation: deleted ? { type: 'routine.delete', id: original.id }
                    : { type: 'routine.edit', id: original.id, name: 'Scheda attuale', exercises: [{ exId: exercise.id, setsCount: 4 }] },
            })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const draft = await next.openRoutineDraft(deleted ? undefined : original.id);
                expect(draft.initial).toMatchObject(deleted ? { editing: false, name: '', exercises: [] } : {
                    editing: true, routineId: original.id, name: 'Scheda attuale', exercises: [{ exId: exercise.id, setsCount: 4 }],
                });
                expect(draft.hasRetainedInput).toBe(true);
                expect(localStorage.getItem(slot)).toBe(sealed);
                await expect(next.saveRoutineDraft(draft)).rejects.toThrow('Scheda cambiata');
                expect(f.count('online_sync_receipts', uid)).toBe(3);

                draft.write({ name: 'Scheda confermata', exercises: draft.initial.exercises });
                expect(await next.saveRoutineDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                const routines = next.snapshot()?.data.routines;
                const saved = routines?.find(item => item.name === 'Scheda confermata');
                expect(saved).toBeDefined();
                if (deleted) {
                    expect(saved?.id).not.toBe(original.id);
                    expect(routines?.some(item => item.id === original.id)).toBe(false);
                } else expect(saved).toMatchObject({ id: original.id, exercises: [{ exId: exercise.id, setsCount: 4 }] });
                expect(f.count('online_sync_receipts', uid)).toBe(4);
            } finally { next.close(); }

            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                expect(JSON.parse(evidence.device.recovery[name]).data).toMatchObject({ evidenceOnly: true, submitted: false,
                    onlineRetained: [{ routineId: original.id, name: 'Scheda in bozza', exercises: [{ exId: exercise.id, setsCount: 2 }] }],
                });
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it.each([false, true])('preserves personal exercise edits across a later account change (deleted: %s)', async deleted => {
        const f = await createCloudKeyHttpFixture([uid]);
        const name = 'draft_exercise';
        const slot = protectedDeviceKey(name, owner);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const original = { id: 'existing-exercise', name: 'Rematore sintetico', setsCount: 3, sets: [] };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'exercise.upsert', exercise: original },
            })).toEqual({ kind: 'acknowledged' });
            const first = await openKindeOnlineFitnessRealm(options);
            let sealed: string | null;
            try {
                const earlier = await first.openExerciseDraft(original.id);
                earlier.write({ ...earlier.initial.values, name: 'Bozza precedente', notes: 'Nota locale' });
                sealed = localStorage.getItem(slot);
                expect(sealed).toMatch(/^tlb-sealed:v1:/);
            } finally { first.close(); }

            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: deleted ? { type: 'exercise.delete', id: original.id, expectedRoutineIds: [] }
                    : { type: 'exercise.edit', id: original.id, fields: { name: 'Rematore attuale', notes: 'Nota server' } },
            })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const draft = await next.openExerciseDraft(deleted ? undefined : original.id);
                expect(draft.initial).toMatchObject({ editingId: deleted ? null : original.id,
                    values: deleted ? { name: '', notes: '' } : { name: 'Rematore attuale', notes: 'Nota server' } });
                expect(draft.hasRetainedInput).toBe(true);
                expect(localStorage.getItem(slot)).toBe(sealed);
                await expect(next.saveExerciseDraft(draft)).rejects.toThrow('Esercizio cambiato');
                expect(f.count('online_sync_receipts', uid)).toBe(2);

                draft.write({ ...draft.initial.values, name: 'Rematore aggiornato' });
                expect(await next.saveExerciseDraft(draft)).toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                });
                const saved = next.snapshot()?.data.library?.find(item => item.name === 'Rematore aggiornato');
                expect(saved).toBeDefined();
                if (deleted) {
                    expect(saved?.id).not.toBe(original.id);
                    expect(next.snapshot()?.data.library?.some(item => item.id === original.id)).toBe(false);
                } else expect(saved).toMatchObject({ id: original.id, notes: 'Nota server' });
                expect(f.count('online_sync_receipts', uid)).toBe(3);
                const fresh = await next.openExerciseDraft();
                expect(fresh.initial).toMatchObject({ editingId: null, values: { name: '' } });
                expect(fresh.hasRetainedInput).toBe(true);
            } finally { next.close(); }

            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                expect(JSON.parse(evidence.device.recovery[name]).data).toMatchObject({
                    evidenceOnly: true, submitted: false,
                    onlineRetained: [{ id: original.id, values: { name: 'Bozza precedente', notes: 'Nota locale' } }],
                });
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('round-trips personal exercise creation and food duplication/edit through the real P4 writer without losing the origin flag', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const realm = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            try {
                const exercise = await realm.openExerciseDraft();
                exercise.write({ ...exercise.initial.values, name: 'Rematore sintetico' });
                expect(await realm.saveExerciseDraft(exercise)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                const saved = realm.snapshot()?.data.library?.find(item => item.name === 'Rematore sintetico');
                expect(saved).toMatchObject({ isDefault: false, name: 'Rematore sintetico' });
                expect(localStorage.getItem(protectedDeviceKey('draft_exercise', owner))).toBeNull();

                const food = { id: 'food-created', name: 'Alimento sintetico', kcal: 100, carbs: 20, pro: 5, fat: 0 };
                await expect(realm.submit({ type: 'food.upsert', food })).resolves.toMatchObject({ kind: 'cloud-acknowledged' });
                const duplicate = { ...food, id: 'food-duplicate', name: 'Copia sintetica', isCustom: false };
                await expect(realm.submit({ type: 'food.upsert', food: duplicate })).resolves.toMatchObject({ kind: 'cloud-acknowledged' });
                const draft = await realm.openCustomFoodDraft();
                const opened = draft.start('meals', food.id);
                draft.write({ ...opened.values, name: 'Alimento corretto' });
                expect(await realm.saveCustomFoodDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                expect(realm.snapshot()?.data.customFoods).toEqual([
                    expect.objectContaining({ id: food.id, name: 'Alimento corretto', isCustom: true, kcal: 100 }),
                    expect.objectContaining({ id: duplicate.id, name: 'Copia sintetica', isCustom: true, kcal: 100 }),
                ]);
                expect(f.count('online_sync_receipts', uid)).toBe(4);
                expect(localStorage.getItem(protectedDeviceKey('draft_custom_food', owner))).toBeNull();
                expect(f.count('sync_replicas', uid)).toBe(0);
            } finally { realm.close(); }
        } finally { f.close(); }
    });

    it.each(['ordinary', 'compatible', 'equivalent', 'nutrient-conflict', 'removed'] as const)(
        'preserves hidden custom food information and recovers only compatible edits (%s)', async mode => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const food = { id: 'food-preserve', name: 'Originale', brand: 'Marca', kcal: 100, carbs: 20, pro: 5, fat: 0,
                baseQty: 50, unit: 'g', servingUnit: 'porzione', category: 'Frutta', fiber: 4, potassium: 120, sodium: 0.1, customExtra: 'preserve' };
            await first.submit({ type: 'food.upsert', food });
            const draft = await first.openCustomFoodDraft();
            const started = draft.start('archive', food.id);
            draft.write({ ...started.values, name: 'Modifica locale',
                ...(mode === 'nutrient-conflict' ? { carbs: '25', kcal: '120' } : {}) });
            const slot = protectedDeviceKey('draft_custom_food', owner);
            const raw = localStorage.getItem(slot);
            if (mode === 'ordinary') {
                expect(await first.saveCustomFoodDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                expect(first.snapshot()?.data.customFoods?.[0]).toMatchObject({ ...food, name: 'Modifica locale' });
                expect(localStorage.getItem(slot)).toBeNull();
                first.close();
                return;
            }
            first.close();
            const operation = mode === 'removed' ? { type: 'food.delete' as const, id: food.id }
                : { type: 'food.edit' as const, food: { ...food, fiber: 5, potassium: 135,
                    name: mode === 'equivalent' ? 'Modifica locale' : food.name } };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2), operation }))
                .toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const restored = await next.openCustomFoodDraft();
                const review = restored.reviewRecovery();
                expect(review.status).toBe(mode === 'compatible' ? 'available' : mode === 'equivalent' ? 'already-current' : 'conflict');
                expect(localStorage.getItem(slot)).toBe(raw);
                if (mode === 'compatible' || mode === 'equivalent') {
                    expect(review.result).toMatchObject({ ...food, name: 'Modifica locale', fiber: 5, potassium: 135 });
                    await expect(next.saveCustomFoodDraft(restored, { ...review, proposed: { ...review.proposed, name: 'Altra modifica' } }))
                        .rejects.toThrow('anteprima non più valida');
                    expect(localStorage.getItem(slot)).toBe(raw);
                    expect(await next.saveCustomFoodDraft(restored, review)).toMatchObject({
                        outcome: { kind: mode === 'compatible' ? 'cloud-acknowledged' : 'local-only' }, draftCleared: true,
                    });
                    expect(next.snapshot()?.data.customFoods?.[0]).toMatchObject({ ...food, name: 'Modifica locale', fiber: 5, potassium: 135 });
                    expect(localStorage.getItem(slot)).toBeNull();
                    expect(f.count('online_sync_receipts', uid)).toBe(mode === 'compatible' ? 3 : 2);
                } else {
                    await expect(next.saveCustomFoodDraft(restored, review)).rejects.toThrow('anteprima non più valida');
                    expect(localStorage.getItem(slot)).toBe(raw);
                    expect(f.count('online_sync_receipts', uid)).toBe(2);
                }
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('does not replace a changed custom food or overwrite a different local food draft', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const food = { id: 'food-one', name: 'Originale', kcal: 100, carbs: 20, pro: 5, fat: 0 };
            const other = { ...food, id: 'food-two', name: 'Secondo' };
            expect(await first.submit([{ type: 'food.upsert', food }, { type: 'food.upsert', food: other }])).toMatchObject({ kind: 'cloud-acknowledged' });
            const draft = await first.openCustomFoodDraft();
            const started = draft.start('meals', food.id);
            draft.write({ ...started.values, name: 'Bozza locale' });
            const slot = protectedDeviceKey('draft_custom_food', owner);
            const raw = localStorage.getItem(slot);
            expect(() => draft.start('archive', other.id)).toThrow('Riprendi la bozza');
            expect(localStorage.getItem(slot)).toBe(raw);
            first.close();
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: { type: 'food.edit', food: { ...food, name: 'Nuovo server' } } })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const recovered = await next.openCustomFoodDraft();
                expect(recovered.initial.active?.values.name).toBe('Bozza locale');
                expect(recovered.matchesBasis(next.snapshot()?.data.customFoods)).toBe(false);
                await expect(next.saveCustomFoodDraft(recovered)).rejects.toThrow('Alimento cambiato');
                expect(localStorage.getItem(slot)).toBe(raw);
                expect(next.snapshot()?.data.customFoods?.find(item => item.id === food.id)?.name).toBe('Nuovo server');
                expect(f.count('online_sync_receipts', uid)).toBe(2);
                const fresh = recovered.start('archive', food.id);
                expect(fresh.values.name).toBe('Nuovo server');
                recovered.write({ ...fresh.values, name: 'Ultima modifica' });
                expect(await next.saveCustomFoodDraft(recovered)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                expect(next.snapshot()?.data.customFoods?.find(item => item.id === food.id)?.name).toBe('Ultima modifica');
                expect(localStorage.getItem(slot)).toMatch(/^tlb-sealed:v1:/);
                expect(f.count('online_sync_receipts', uid)).toBe(3);
            } finally { next.close(); }
            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                expect(JSON.parse(evidence.device.recovery.draft_custom_food).data).toMatchObject({
                    active: null, retained: [{ id: food.id, values: { name: 'Bozza locale' } }],
                });
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('keeps unsaved profile fields encrypted across closure and renewed session, patching only those fields', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const first = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            const slot = protectedDeviceKey('draft_profile', owner);
            const original = await first.openProfileDraft();
            original.write('height', '184');
            original.write('gender', '');
            const raw = localStorage.getItem(slot);
            expect(raw).toMatch(/^tlb-sealed:v1:/);
            expect(raw).not.toContain('"height"');
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            first.close();
            expect(() => original.write('height', '999')).toThrow();
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((x: string) => x.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'profile.patch', patch: { dob: '2000-01-01' } } })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const recovered = await next.openProfileDraft();
                expect(recovered.initial).toMatchObject({ submitted: false, edits: { height: { value: '184' }, gender: { value: '' } } });
                expect(recovered.matchesBasis(next.snapshot()?.data.profile)).toBe(true);
                expect(localStorage.getItem(slot)).toBe(raw);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                expect(await next.saveProfileDraft(recovered)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                expect(next.snapshot()?.data.profile).toMatchObject({ height: '184', gender: '', dob: '2000-01-01' });
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('preserves the original encrypted profile draft when a touched field diverges', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const slot = protectedDeviceKey('draft_profile', owner);
            const draft = await first.openProfileDraft();
            draft.write('height', '184');
            const raw = localStorage.getItem(slot);
            first.close();
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'profile.patch', patch: { height: '190' } } })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const recovered = await next.openProfileDraft();
                expect(recovered.matchesBasis(next.snapshot()?.data.profile)).toBe(false);
                expect(recovered.initial.edits.height).toBeUndefined();
                await expect(next.saveProfileDraft(recovered)).rejects.toThrow('Profilo cambiato');
                expect(localStorage.getItem(slot)).toBe(raw);
                expect(next.snapshot()?.data.profile?.height).toBe('190');
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                recovered.write('height', '191');
                expect(await next.saveProfileDraft(recovered)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                expect(next.snapshot()?.data.profile?.height).toBe('191');
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { next.close(); }
            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                expect(JSON.parse(evidence.device.recovery.draft_profile)).toMatchObject({
                    owner, consentRevision: 1, data: { submitted: false, edits: {}, retained: [
                        { field: 'height', basis: null, value: '184' },
                    ] },
                });
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('saves non-conflicting profile fields and retains divergent input without a choice', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const slot = protectedDeviceKey('draft_profile', owner);
            const draft = await first.openProfileDraft();
            draft.write('height', '184');
            draft.write('gender', 'F');
            draft.write('dob', '2000-01-01');
            first.close();
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'profile.patch', patch: { height: '190', dob: '2000-01-01' } } })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const recovered = await next.openProfileDraft();
                const review = recovered.reviewRecovery();
                expect(review).toEqual([
                    { field: 'dob', basis: null, proposed: '2000-01-01', current: '2000-01-01', status: 'already-current' },
                    { field: 'height', basis: null, proposed: '184', current: '190', status: 'conflict' },
                    { field: 'gender', basis: null, proposed: 'F', current: null, status: 'available' },
                ]);
                const raw = localStorage.getItem(slot);
                await expect(next.saveProfileDraft(recovered, { kind: 'profile-recovery', entries: review })).rejects.toThrow('Profilo cambiato');
                expect(localStorage.getItem(slot)).toBe(raw);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                const selected = review.filter(entry => entry.status !== 'conflict');
                recovered.write('gender', 'M');
                const changed = localStorage.getItem(slot);
                await expect(next.saveProfileDraft(recovered, { kind: 'profile-recovery', entries: selected })).rejects.toThrow('Profilo cambiato');
                expect(localStorage.getItem(slot)).toBe(changed);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                expect(await next.saveProfileDraft(recovered)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                expect(next.snapshot()?.data.profile).toMatchObject({ height: '190', gender: 'M', dob: '2000-01-01' });
                expect(localStorage.getItem(slot)).toMatch(/^tlb-sealed:v1:/);
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { next.close(); }
            const reopened = await openKindeOnlineFitnessRealm(options);
            try {
                const retained = await reopened.openProfileDraft();
                expect(retained.initial).toEqual({ submitted: false, edits: {} });
                expect(retained.hasRetainedInput).toBe(true);
                expect(retained.reviewRecovery()).toEqual([
                    { field: 'height', basis: null, proposed: '184', current: '190', status: 'conflict' },
                ]);
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { reopened.close(); }
        } finally { f.close(); }
    });

    it('preserves raw planning input across realm closure and a replacement session, then saves only on explicit action', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const first = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            const slot = protectedDeviceKey('draft_nutrition_planning', owner);
            const original = await first.openPlanningDraft();
            original.write({ ...original.initial.values, notes: 'Bozza privata', onDaysCount: '' });
            const raw = localStorage.getItem(slot);
            expect(raw).toMatch(/^tlb-sealed:v1:/);
            expect(raw).not.toContain('Bozza privata');
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            first.close();
            expect(() => original.write({ ...original.initial.values, notes: 'Stale' })).toThrow();
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((x: string) => x.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const next = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            try {
                const recovered = await next.openPlanningDraft();
                expect(recovered.initial).toMatchObject({ submitted: false, dirty: true,
                    values: { notes: 'Bozza privata', onDaysCount: '' } });
                expect(localStorage.getItem(slot)).toBe(raw);
                await expect(next.savePlanningDraft(recovered)).rejects.toThrow('Pianificazione non valida');
                expect(f.count('online_sync_receipts', uid)).toBe(0);
                recovered.write({ ...recovered.initial.values, onDaysCount: '3' });
                expect(await next.savePlanningDraft(recovered)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                expect(next.snapshot()?.data.nutritionPlanning).toMatchObject({ notes: 'Bozza privata', onDaysCount: 3 });
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('shows the changed server plan, retains the old draft, and only saves a fresh edit of the verified plan', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const slot = protectedDeviceKey('draft_nutrition_planning', owner);
            const original = await first.openPlanningDraft();
            original.write({ ...original.initial.values, notes: 'Bozza in conflitto' });
            const raw = localStorage.getItem(slot);
            first.close();
            const newer = { ...createDefaultNutritionPlanning(), notes: 'Piano server nuovo' };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'nutrition-planning.replace', value: newer, origin: 'user-edited' } })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const recovered = await next.openPlanningDraft();
                expect(recovered.initial.values.notes).toBe('Piano server nuovo');
                expect(recovered.initial.dirty).toBe(false);
                expect(recovered.hasRetainedInput).toBe(true);
                expect(recovered.reviewRecovery().proposed.notes).toBe('Bozza in conflitto');
                expect(recovered.matchesBasis(next.snapshot()!.data)).toBe(false);
                await expect(next.savePlanningDraft(recovered)).rejects.toThrow('pianificazione è cambiata');
                expect(localStorage.getItem(slot)).toBe(raw);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                recovered.write({ ...recovered.initial.values, notes: 'Ultima modifica' });
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                expect(await next.savePlanningDraft(recovered)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                expect(next.snapshot()?.data.nutritionPlanning?.notes).toBe('Ultima modifica');
                expect(localStorage.getItem(slot)).toMatch(/^tlb-sealed:v1:/);
                expect(localStorage.getItem(slot)).not.toContain('Bozza in conflitto');
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { next.close(); }
            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                expect(JSON.parse(evidence.device.recovery.draft_nutrition_planning)).toMatchObject({
                    owner, consentRevision: 1, data: { submitted: false, dirty: false, retained: [
                        { values: { notes: 'Bozza in conflitto' } },
                    ] },
                });
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('reconciles an equivalent divergent planning draft only on exact explicit review, without another receipt', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const original = await first.openPlanningDraft();
            original.write({ ...original.initial.values, notes: 'Piano equivalente', onDaysCount: '3' });
            const initialReview = original.reviewRecovery();
            expect(initialReview.status).toBe('available');
            if (!initialReview.normalized) throw new Error('Missing fixture plan');
            first.close();
            const slot = protectedDeviceKey('draft_nutrition_planning', owner);
            const raw = localStorage.getItem(slot);
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'nutrition-planning.replace', value: initialReview.normalized, origin: 'user-edited' } }))
                .toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const recovered = await next.openPlanningDraft();
                expect(recovered.matchesBasis(next.snapshot()!.data)).toBe(false);
                const review = recovered.reviewRecovery();
                expect(review.status).toBe('already-current');
                expect(localStorage.getItem(slot)).toBe(raw);
                await expect(next.savePlanningDraft(recovered, initialReview)).rejects.toThrow('anteprima non più valida');
                expect(await next.savePlanningDraft(recovered, review)).toMatchObject({
                    outcome: { kind: 'local-only' }, draftCleared: true,
                });
                expect(next.snapshot()?.data.nutritionPlanning).toEqual(initialReview.normalized);
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('keeps the previous encrypted steps draft and publishes only a new edit of the verified day', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const date = '2026-11-20';
            const name = 'draft:activity-steps:' + date;
            const key = protectedDeviceKey(name, owner);
            const first = await openKindeOnlineFitnessRealm(options);
            const previous = await first.openStepsDraft(date);
            previous.write('6000');
            const sealed = localStorage.getItem(key);
            first.close();

            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'activity-steps.set', date, steps: 7000 } })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const draft = await next.openStepsDraft(date);
                expect(draft.initial.steps).toBe('7000');
                expect(draft.hasRetainedInput).toBe(true);
                expect(localStorage.getItem(key)).toBe(sealed);
                await expect(next.saveStepsDraft(draft)).rejects.toThrow('I passi sono cambiati');
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                draft.write('8000');
                expect(await next.saveStepsDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                expect(next.snapshot()?.data.nutrition?.[date]?.steps).toBe(8000);
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { next.close(); }
            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                const record = JSON.parse(evidence.device.recovery[name]);
                expect(record.values).toMatchObject({ evidenceOnly: 'yes', submitted: 'no' });
                expect(JSON.parse(record.values.onlineRetained)).toMatchObject([{ steps: '6000' }]);
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it.each([false, true])('uses current cardio and preserves prior input when a session changes (deleted: %s)', async deleted => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const date = '2026-11-20';
            const name = 'draft:activity-cardio:' + date;
            const key = protectedDeviceKey(name, owner);
            const original = {
                id: 'existing-cardio', modality: 'bike', intensity: 'moderate', durationMinutes: 30,
                startedAt: new Date('2026-11-20T08:30:45').getTime(), notes: 'Originale',
            } as const;
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'cardio-session.upsert', date, session: original },
            })).toEqual({ kind: 'acknowledged' });
            const first = await openKindeOnlineFitnessRealm(options);
            let sealed: string | null;
            try {
                const earlier = await first.openCardioDraft(date, original.id);
                earlier.write({ ...earlier.initial.values, durationMinutes: '25', notes: 'Bozza precedente' });
                sealed = localStorage.getItem(key);
                expect(sealed).toMatch(/^tlb-sealed:v1:/);
            } finally { first.close(); }

            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: deleted ? { type: 'cardio-session.delete', date, sessionId: original.id, expected: original }
                    : { type: 'cardio-session.upsert', date, session: { ...original, durationMinutes: 40, notes: 'Dato attuale' } },
            })).toEqual({ kind: 'acknowledged' });

            const next = await openKindeOnlineFitnessRealm(options);
            try {
                if (deleted) await expect(next.openCardioDraft(date, original.id)).rejects.toThrow('Sessione cardio non disponibile');
                const draft = await next.openCardioDraft(date, deleted ? null : original.id);
                expect(draft.initial).toMatchObject({ stale: false, sessionId: deleted ? null : original.id,
                    values: deleted ? { durationMinutes: '', notes: '' } : { durationMinutes: '40', notes: 'Dato attuale' } });
                expect(draft.hasRetainedInput).toBe(true);
                expect(localStorage.getItem(key)).toBe(sealed);
                await expect(next.saveCardioDraft(draft)).rejects.toThrow('Sessione cardio cambiata');
                expect(f.count('online_sync_receipts', uid)).toBe(2);

                draft.write({ ...draft.initial.values, modality: 'bike', intensity: 'moderate', durationMinutes: '45' });
                expect(await next.saveCardioDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                const sessions = next.snapshot()?.data.nutrition?.[date]?.cardioSessions;
                expect(sessions).toHaveLength(1);
                expect(sessions?.[0]).toMatchObject({ durationMinutes: 45 });
                if (deleted) expect(sessions?.[0]?.id).not.toBe(original.id);
                else expect(sessions?.[0]).toMatchObject({ id: original.id, notes: 'Dato attuale', startedAt: original.startedAt });
                expect(f.count('online_sync_receipts', uid)).toBe(3);

                const add = await next.openCardioDraft(date, null);
                expect(add.initial).toMatchObject({ sessionId: null, values: { durationMinutes: '', notes: '' } });
                expect(add.hasRetainedInput).toBe(true);
            } finally { next.close(); }

            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                const record = JSON.parse(evidence.device.recovery[name]);
                expect(record.values).toMatchObject({ evidenceOnly: 'yes', submitted: 'no' });
                expect(JSON.parse(record.values.onlineRetained)).toMatchObject([
                    { target: original.id, durationMinutes: '25', notes: 'Bozza precedente' },
                ]);
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it.each(['sleep', 'measurement'] as const)('uses the verified %s for the draft’s original day and keeps its older input', async kind => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const date = '2026-11-20';
            const name = kind === 'sleep' ? 'draft_sleep' : 'draft_measurement';
            const key = protectedDeviceKey(name, owner);
            const first = await openKindeOnlineFitnessRealm(options);
            if (kind === 'sleep') {
                const draft = await first.openSleepDraft(date);
                draft.write({ ...draft.initial.values, sleepHours: '06:00' });
            } else {
                const draft = await first.openMeasurementDraft(date);
                draft.write({ ...draft.initial.values, weight: '80' });
            }
            const sealed = localStorage.getItem(key);
            first.close();

            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'nutrition-day.patch', date, patch: kind === 'sleep' ? { sleepHours: '07:00' } : { weight: 85 } },
            })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const selectedDate = '2026-11-21';
                if (kind === 'sleep') {
                    const draft = await next.openSleepDraft(selectedDate);
                    expect(draft.initial).toMatchObject({ date, values: { sleepHours: '07:00' } });
                    expect(draft.hasRetainedInput).toBe(true);
                    expect(localStorage.getItem(key)).toBe(sealed);
                    await expect(next.saveSleepDraft(draft)).rejects.toThrow('Il sonno è cambiato');
                    draft.write({ ...draft.initial.values, sleepHours: '08:00' });
                    expect(await next.saveSleepDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                    expect(next.snapshot()?.data.nutrition?.[date]?.sleepHours).toBe('08:00');
                } else {
                    const draft = await next.openMeasurementDraft(selectedDate);
                    expect(draft.initial).toMatchObject({ date, values: { weight: '85' } });
                    expect(draft.hasRetainedInput).toBe(true);
                    expect(localStorage.getItem(key)).toBe(sealed);
                    await expect(next.saveMeasurementDraft(draft)).rejects.toThrow('La misurazione è cambiata');
                    draft.write({ ...draft.initial.values, weight: '90' });
                    expect(await next.saveMeasurementDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                    expect(next.snapshot()?.data.nutrition?.[date]?.weight).toBe(90);
                }
                expect(next.snapshot()?.data.nutrition?.[selectedDate]).toBeUndefined();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { next.close(); }
            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                expect(JSON.parse(evidence.device.recovery[name]).data).toMatchObject({
                    evidenceOnly: true, submitted: false, retained: [
                        { date, values: kind === 'sleep' ? { sleepHours: '06:00' } : { weight: '80' } },
                    ],
                });
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('reuses the ordinary editor controllers and refreshes the same server archive', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const client = firstPartySession(f, (_path, _init, response) => response);
            const realm = await openKindeOnlineFitnessRealm({ ...client, expected: principal });
            try {
                expect(realm.snapshot()?.owner).toBe(owner);
                expect(await realm.submit({ type: 'profile.patch', patch: { height: '181' } }))
                    .toEqual({ kind: 'cloud-acknowledged' });
                const draft = await realm.openStepsDraft('2026-11-20');
                draft.write('5432');
                expect(await realm.saveStepsDraft(draft)).toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                });
                expect(realm.snapshot()?.data).toMatchObject({
                    profile: { height: '181' }, nutrition: { '2026-11-20': { steps: 5432 } },
                });
                expect(realm.retainForeground()).toBe(true);
                expect(await realm.revalidateForeground()).toBe(true);
                expect(f.count('online_sync_receipts', uid)).toBe(2);
                expect(f.count('sync_replicas', uid)).toBe(0);
            } finally { realm.close(); }
        } finally { f.close(); }
    });

    function abortMarkedArchiveWrite(slot: string, before: string | null) {
        let aborted = false;
        const put = IDBObjectStore.prototype.put;
        const fault = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
            const request = put.call(this, value, key);
            if (!aborted && key === 'logbook:v2:' + owner && localStorage.getItem(slot) !== before) {
                aborted = true;
                this.transaction.abort();
            }
            return request;
        });
        return { didAbort: () => aborted, restore: () => fault.mockRestore() };
    }

    it.each(['routine', 'steps', 'cardio'] as const)(
        'recovers a %s draft after its real IndexedDB transaction aborts following the device marker', async kind => {
            const f = await createCloudKeyHttpFixture([uid]);
            const date = '2026-11-20';
            const name = kind === 'routine' ? 'draft_routine' : 'draft:activity-' + kind + ':' + date;
            const slot = protectedDeviceKey(name, owner);
            const open = async (realm: Awaited<ReturnType<typeof openKindeOnlineFitnessRealm>>, write: boolean) => {
                if (kind === 'routine') {
                    const draft = await realm.openRoutineDraft();
                    if (write) draft.write({ name: 'Bozza dopo abort', exercises: [] });
                    return { initial: draft.initial, save: () => realm.saveRoutineDraft(draft),
                        expected: { name: 'Bozza dopo abort', submitted: false } };
                }
                if (kind === 'steps') {
                    const draft = await realm.openStepsDraft(date);
                    if (write) draft.write('7654');
                    return { initial: draft.initial, save: () => realm.saveStepsDraft(draft),
                        expected: { steps: '7654', submitted: false } };
                }
                const draft = await realm.openCardioDraft(date, null);
                if (write) draft.write({ ...draft.initial.values, modality: 'bike', durationMinutes: '35',
                    intensity: 'moderate', notes: 'Bozza dopo abort' });
                return { initial: draft.initial, save: () => realm.saveCardioDraft(draft),
                    expected: { values: { modality: 'bike', durationMinutes: '35', notes: 'Bozza dopo abort' }, submitted: false } };
            };
            try {
                await switched(f);
                const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
                const realm = await openKindeOnlineFitnessRealm(options);
                try {
                    const draft = await open(realm, true);
                    const before = localStorage.getItem(slot);
                    expect(before).toMatch(/^tlb-sealed:v1:/);
                    const fault = abortMarkedArchiveWrite(slot, before);
                    try { await expect(draft.save()).rejects.toThrow(); }
                    finally { fault.restore(); }
                    expect(fault.didAbort()).toBe(true);
                    expect(localStorage.getItem(slot)).not.toBe(before);
                    expect(f.count('online_sync_receipts', uid)).toBe(0);
                    const grant = await unlockVaultForOwner(owner);
                    try {
                        const file = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                        const marked = JSON.parse(file.device.recovery[name]);
                        const marker = kind === 'routine' ? marked.onlineAttempt : JSON.parse(marked.values.onlineAttempt);
                        expect(marker).toMatchObject({ attemptId: expect.stringMatching(/^[a-f0-9]{32}$/), previousId: null });
                        expect(classifyOnlineDraftAttempt(file.device.envelope.draftAttempts, name, marker)).toBe('aborted');
                        expect(file.device.envelope).not.toHaveProperty('pending');
                    } finally { grant.release(); }
                } finally { realm.close(); }

                // Reopen a new realm, not the original in-memory controller.
                const restarted = await openKindeOnlineFitnessRealm(options);
                try {
                    const recovered = await open(restarted, false);
                    expect(recovered.initial).toMatchObject(recovered.expected);
                    expect(await recovered.save()).toMatchObject({
                        outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                    });
                    expect(f.count('online_sync_receipts', uid)).toBe(1);
                    const data = restarted.snapshot()?.data;
                    if (kind === 'routine') expect(data?.routines).toMatchObject([{ name: 'Bozza dopo abort' }]);
                    else if (kind === 'steps') expect(data?.nutrition?.[date]?.steps).toBe(7654);
                    else expect(data?.nutrition?.[date]?.cardioSessions).toMatchObject([{ notes: 'Bozza dopo abort' }]);
                } finally { restarted.close(); }
            } finally { f.close(); }
        },
    );

    it.each([false, true])('automatically reconciles an equivalent lost ACK, including replaced session (%s)', async replaceSession => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            let dropped = false;
            const lossy = firstPartySession(f, (path, _init, response) => {
                if (path === '/v1/sync/online/commit' && response.status === 200) {
                    dropped = true; throw Error('lost commit response');
                }
                if (dropped && path === '/v1/sync/online/receipt') throw Error('connection interrupted');
                return response;
            });
            const slot = protectedDeviceKey('draft_routine', owner);
            const first = await openKindeOnlineFitnessRealm({ ...lossy, expected: principal });
            try {
                const draft = await first.openRoutineDraft();
                draft.write({ name: 'Una sola scheda', exercises: [] });
                expect(await first.saveRoutineDraft(draft)).toMatchObject({
                    outcome: { kind: 'local-pending' }, draftCleared: false,
                });
                expect(dropped).toBe(true);
                expect(localStorage.getItem(slot)).toMatch(/^tlb-sealed:v1:/);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { first.close(); }
            const retained = localStorage.getItem(slot);
            if (replaceSession) {
                const issued = await issueVerifiedSession(f.db, uid);
                const cookies = issued.setCookies.map((value: string) => value.split(';')[0]).join('; ');
                const csrf = issued.setCookies[1].split(';')[0].split('=')[1];
                f.sessions.set(uid, { cookies, csrf });
                await expect(withKindeOnlineFitnessReadiness({ ...lossy, expected: principal }, async ready => ready.snapshot)).rejects.toThrow();
                expect(localStorage.getItem(slot)).toBe(retained);
            }
            const paths: string[] = [];
            const options = { ...firstPartySession(f, (path, _init, response) => { paths.push(path); return response; }), expected: principal };
            const restarted = await openKindeOnlineFitnessRealm(options);
            try {
                const grant = await unlockVaultForOwner(owner);
                try {
                    const file = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                    const marker = JSON.parse(file.device.recovery.draft_routine).onlineAttempt;
                    expect(classifyOnlineDraftAttempt(file.device.envelope.draftAttempts, 'draft_routine', marker)).toBe('confirmed');
                } finally { grant.release(); }
                const routine = restarted.snapshot()?.data.routines?.[0];
                expect(routine).toMatchObject({ name: 'Una sola scheda' });
                const recovered = await restarted.openRoutineDraft(routine!.id);
                expect(recovered.initial).toMatchObject({ name: 'Una sola scheda', submitted: false, editing: true });
                expect(localStorage.getItem(slot)).toBeNull();
                expect(paths).toContain('/v1/sync/online/receipt');
                expect(paths).not.toContain('/v1/sync/online/commit');
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { restarted.close(); }
        } finally { f.close(); }
    });

    it.each([false, true])('classifies a historical receipt as acknowledged and keeps divergent targets (%s)', async divergent => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const keyResponse = await f.call(uid, '/v1/cloud-key/recovery-inspect');
            expect(keyResponse.response.status).toBe(200);
            const adk = decodeCloudAccountKey(keyResponse.body.key);
            const slot = protectedDeviceKey('draft_routine', owner);
            let captured: string | null = null;
            let advanced = false;
            const options = { ...firstPartySession(f, async (path, init, response) => {
                if (!advanced && path === '/v1/sync/online/commit' && response.status === 200) {
                    const batch = JSON.parse(String(init?.body));
                    captured = localStorage.getItem(slot);
                    const root = batch.documents.find((doc: { path: string }) => doc.path === '');
                    const business = openOnlineCloudDocument(adk, uid, '', root.document, 2, 1);
                    const routines = business.routines as Array<Record<string, unknown>>;
                    const newer = { ...business, profile: { ...business.profile as object, height: '185' },
                        ...(divergent ? { routines: routines.map(r => ({ ...r, name: 'Modifica successiva' })) } : {}) };
                    const result = await f.call(uid, '/v1/sync/online/commit', { body: {
                        batchId: 'independent-newer-head-01', sessionWitness: batch.sessionWitness,
                        expectedRevision: 2, expectedRecoveryGeneration: 2, expectedFenceEpoch: 1, consentRevision: 1,
                        documents: [{ path: '', document: sealOnlineCloudDocument(adk, uid, '', newer, 3, 1) }],
                    } });
                    expect(result.body.outcome).toBe('committed');
                    advanced = true;
                    // Independent device advanced the head after the original
                    // D1 receipt, but before its acknowledgement reached us.
                    throw Error('original response lost after newer commit');
                }
                return response;
            }), expected: principal };
            const realm = await openKindeOnlineFitnessRealm(options);
            try {
                const draft = await realm.openRoutineDraft();
                draft.write({ name: 'Originale confermato', exercises: [] });
                expect(await realm.saveRoutineDraft(draft)).toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: !divergent,
                });
                expect(advanced).toBe(true);
                expect(f.count('online_sync_receipts', uid)).toBe(2);
                expect(realm.snapshot()?.data).toMatchObject({ profile: { height: '185' },
                    routines: [{ name: divergent ? 'Modifica successiva' : 'Originale confermato' }] });
                if (divergent) {
                    expect(localStorage.getItem(slot)).toBe(captured);
                    const recovered = await realm.openRoutineDraft();
                    expect(recovered.initial).toMatchObject({ name: 'Originale confermato', submitted: true });
                    expect(localStorage.getItem(slot)).toBe(captured);
                    await expect(realm.saveRoutineDraft(recovered)).rejects.toThrow('già tentato');
                } else expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { realm.close(); adk.fill(0); }
        } finally { f.close(); }
    });

    it('does not silently clear or replay an uncommitted draft after another login of the same account', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const slot = protectedDeviceKey('draft_routine', owner);
            const first = firstPartySession(f, (_path, _init, response) => response);
            const blocked: typeof fetch = (input, init) => {
                if (String(input) === '/v1/sync/online/commit') return Promise.reject(Error('not delivered'));
                return first.send(input, init);
            };
            const realm = await openKindeOnlineFitnessRealm({ ...first, send: blocked, expected: principal });
            let id: string;
            try {
                const draft = await realm.openRoutineDraft();
                id = draft.initial.routineId;
                draft.write({ name: 'Bozza non inviata', exercises: [] });
                expect(await realm.saveRoutineDraft(draft)).toMatchObject({ outcome: { kind: 'local-pending' }, draftCleared: false });
                expect(f.count('online_sync_receipts', uid)).toBe(0);
            } finally { realm.close(); }
            const bytes = localStorage.getItem(slot);
            const issued = await issueVerifiedSession(f.db, uid);
            const cookies = issued.setCookies.map((value: string) => value.split(';')[0]).join('; ');
            const csrf = issued.setCookies[1].split(';')[0].split('=')[1];
            f.sessions.set(uid, { cookies, csrf });
            const calls: string[] = [];
            const options = { ...firstPartySession(f, (path, _init, response) => { calls.push(path); return response; }), expected: principal };
            // Independently create identical visible content. Equality alone
            // cannot prove that the original intent ever committed.
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'routine.create', routine: { id: id!, name: 'Bozza non inviata', exercises: [] } } })).toEqual({ kind: 'acknowledged' });
            calls.length = 0;
            const reopened = await openKindeOnlineFitnessRealm(options);
            try {
                const recovered = await reopened.openRoutineDraft();
                expect(recovered.initial).toMatchObject({ name: 'Bozza non inviata', submitted: true });
                expect(localStorage.getItem(slot)).toBe(bytes);
                expect(calls).not.toContain('/v1/sync/online/commit');
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                const grant = await unlockVaultForOwner(owner);
                try {
                    const file = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                    const marker = JSON.parse(file.device.recovery.draft_routine).onlineAttempt;
                    expect(classifyOnlineDraftAttempt(file.device.envelope.draftAttempts, 'draft_routine', marker)).toBe('recovery');
                    expect(file.device.envelope.recovery).toHaveLength(1);
                } finally { grant.release(); }
            } finally { reopened.close(); }
        } finally { f.close(); }
    });

    it.each(['recover', 'keep-current'] as const)('concludes the original editor after an explicit complete decision (%s)', async decision => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const first = firstPartySession(f, (_path, _init, response) => response);
            const options = { ...first, expected: principal };
            // Establish a real base root before the routine intent.
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'profile.patch', patch: { height: '170' } } })).toEqual({ kind: 'acknowledged' });
            const blocked: typeof fetch = (input, init) => String(input) === '/v1/sync/online/commit'
                ? Promise.reject(Error('not delivered')) : first.send(input, init);
            const realm = await openKindeOnlineFitnessRealm({ ...options, send: blocked });
            let id: string;
            try {
                const draft = await realm.openRoutineDraft();
                id = draft.initial.routineId;
                draft.write({ name: 'Scheda recuperata', exercises: [] });
                expect(await realm.saveRoutineDraft(draft)).toMatchObject({ outcome: { kind: 'local-pending' }, draftCleared: false });
            } finally { realm.close(); }
            const slot = protectedDeviceKey('draft_routine', owner);
            const bytes = localStorage.getItem(slot);
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((value: string) => value.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const next = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            expect(await recoverKindeOnlineSelection({ ...next, choose: async ({ sources }) => {
                expect(sources).toHaveLength(1);
                expect(sources[0].units).toHaveLength(1);
                expect(sources[0].units[0]).toMatchObject({ category: 'catalog', status: 'available' });
                return { sourceId: sources[0].sourceId, choices: [{ unitId: sources[0].units[0].id, decision }] };
            } })).toEqual({ kind: decision === 'recover' ? 'cloud-acknowledged' : 'resolved-without-cloud-write' });
            expect(localStorage.getItem(slot)).toBe(bytes);
            const receiptCount = decision === 'recover' ? 2 : 1;
            expect(f.count('online_sync_receipts', uid)).toBe(receiptCount);
            const restored = await openKindeOnlineFitnessRealm(next);
            try {
                const draft = await restored.openRoutineDraft(decision === 'recover' ? id! : undefined);
                expect(draft.initial).toMatchObject({ name: decision === 'recover' ? 'Scheda recuperata' : '', submitted: false, editing: decision === 'recover' });
                expect(!!restored.snapshot()?.data.routines?.some(item => item.id === id!)).toBe(decision === 'recover');
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(receiptCount);
                const grant = await unlockVaultForOwner(owner);
                try {
                    const file = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(next)).json);
                    // The initial attempt is still uncommitted; its recovery
                    // has a different receipt, and the original evidence stays.
                    expect(file.device.envelope.recovery).toHaveLength(1);
                    const source = file.device.envelope.recovery[0];
                    const resolution = file.device.envelope.recoveryResolutions[0];
                    expect(resolution.sourceId).toBe(source.batch.batchId);
                    expect(resolution.choices[0].decision).toBe(decision);
                    if (decision === 'recover') expect(resolution.result.batchId).not.toBe(source.batch.batchId);
                    else expect(resolution.result).toEqual({ kind: 'unchanged', revision: 2 });
                } finally { grant.release(); }
            } finally { restored.close(); }
        } finally { f.close(); }
    });

    it('retains a submitted profile draft until all exact source units have a durable decision', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const first = firstPartySession(f, (_path, _init, response) => response);
            const options = { ...first, expected: principal };
            await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'profile.patch', patch: { height: '170', gender: 'M' } } });
            const blocked: typeof fetch = (input, init) => String(input) === '/v1/sync/online/commit'
                ? Promise.reject(Error('not delivered')) : first.send(input, init);
            const realm = await openKindeOnlineFitnessRealm({ ...options, send: blocked });
            try {
                const draft = await realm.openProfileDraft();
                draft.write('height', '180');
                draft.write('gender', 'F');
                expect(await realm.saveProfileDraft(draft)).toMatchObject({ outcome: { kind: 'local-pending' }, draftCleared: false });
            } finally { realm.close(); }
            const slot = protectedDeviceKey('draft_profile', owner);
            const bytes = localStorage.getItem(slot);
            expect(bytes).not.toBeNull();
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((value: string) => value.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const next = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            expect(await recoverKindeOnlineSelection({ ...next, choose: async ({ sources }) => {
                expect(sources[0].units).toHaveLength(2);
                return { sourceId: sources[0].sourceId, choices: [{ unitId: sources[0].units[0].id, decision: 'keep-current' }] };
            } })).toEqual({ kind: 'resolved-without-cloud-write' });
            const partial = await openKindeOnlineFitnessRealm(next);
            try {
                expect((await partial.openProfileDraft()).initial.submitted).toBe(true);
                expect(localStorage.getItem(slot)).toBe(bytes);
            } finally { partial.close(); }
            expect(await recoverKindeOnlineSelection({ ...next, choose: async ({ sources }) => {
                expect(sources[0].units).toHaveLength(1);
                return { sourceId: sources[0].sourceId, choices: [{ unitId: sources[0].units[0].id, decision: 'keep-current' }] };
            } })).toEqual({ kind: 'resolved-without-cloud-write' });
            const complete = await openKindeOnlineFitnessRealm(next);
            try {
                expect((await complete.openProfileDraft()).initial).toEqual({ edits: {}, submitted: false });
                expect(complete.snapshot()?.data.profile).toMatchObject({ height: '170', gender: 'M' });
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { complete.close(); }
            const grant = await unlockVaultForOwner(owner);
            try {
                const envelope = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(next)).json).device.envelope;
                expect(envelope.recovery).toHaveLength(1);
                expect(envelope.recoveryResolutions).toHaveLength(2);
                expect(envelope.recoveryResolutions.every((item: { result: { kind: string } }) => item.result.kind === 'unchanged')).toBe(true);
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('releases only the selected supplement input after keeping the current archive', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const first = firstPartySession(f, (_path, _init, response) => response);
            const options = { ...first, expected: principal };
            const supplement = { id: 'keep-current-supp', name: 'Integratore prova', unit: 'g', portion: 2 };
            await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'supplement.upsert', supplement } });
            const blocked: typeof fetch = (input, init) => String(input) === '/v1/sync/online/commit'
                ? Promise.reject(Error('not delivered')) : first.send(input, init);
            const realm = await openKindeOnlineFitnessRealm({ ...options, send: blocked });
            const date = '2026-11-20', otherDate = '2026-11-19';
            let remaining: Awaited<ReturnType<typeof realm.openSupplementDraft>>['initial'];
            try {
                const draft = await realm.openSupplementDraft();
                draft.startForm(supplement.id);
                draft.writeForm('target', '6');
                draft.writeIntake(date, supplement.id, '4');
                remaining = draft.writeIntake(otherDate, supplement.id, '');
                expect(await realm.saveSupplementIntakeDraft(draft, { kind: 'supplement-intake', date, supplementId: supplement.id }))
                    .toMatchObject({ outcome: { kind: 'local-pending' }, draftCleared: false });
            } finally { realm.close(); }
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((value: string) => value.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const next = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            expect(await recoverKindeOnlineSelection({ ...next, choose: async ({ sources }) => {
                expect(sources[0].units).toHaveLength(1);
                return { sourceId: sources[0].sourceId, choices: [{ unitId: sources[0].units[0].id, decision: 'keep-current' }] };
            } })).toEqual({ kind: 'resolved-without-cloud-write' });
            const restored = await openKindeOnlineFitnessRealm(next);
            try {
                const draft = await restored.openSupplementDraft();
                expect(draft.initial).toEqual({ ...remaining!, intakes: remaining!.intakes.filter(entry => entry.date === otherDate) });
                expect(restored.snapshot()?.data.nutrition?.[date]).toBeUndefined();
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { restored.close(); }
        } finally { f.close(); }
    });

    it('isolates retained editor evidence across A → B → A and never revives the old realm', async () => {
        const other = 'k_' + 'B'.repeat(43);
        const otherOwner = 'user:' + other;
        const f = await createCloudKeyHttpFixture([uid, other]);
        try {
            await switched(f);
            await switched(f, other);
            let active = uid;
            const browserCookies = () => '__Host-logbook_csrf=' + f.sessions.get(active).csrf;
            let dropped = false;
            const lossy = firstPartySession(f, (path, _init, response) => {
                if (path === '/v1/sync/online/commit' && response.status === 200) {
                    dropped = true; throw Error('lost response A');
                }
                if (dropped && path === '/v1/sync/online/receipt') throw Error('connection interrupted A');
                return response;
            });
            const aSlot = protectedDeviceKey('draft_routine', owner);
            const bSlot = protectedDeviceKey('draft_routine', otherOwner);
            const a = await openKindeOnlineFitnessRealm({ ...lossy, expected: principal, browserCookies, stillCurrent: () => active === uid });
            try {
                const draft = await a.openRoutineDraft();
                draft.write({ name: 'Scheda A', exercises: [] });
                expect(await a.saveRoutineDraft(draft)).toMatchObject({ outcome: { kind: 'local-pending' }, draftCleared: false });
                const aBytes = localStorage.getItem(aSlot);
                active = other;
                expect(a.isCurrent()).toBe(false);
                await expect(a.openRoutineDraft()).rejects.toThrow();
                const bOptions = { ...firstPartySession(f, (_path, _init, response) => response, other),
                    expected: { ...principal, uid: other }, browserCookies, stillCurrent: () => active === other };
                const b = await openKindeOnlineFitnessRealm(bOptions);
                let bBytes: string | null;
                try {
                    const bDraft = await b.openRoutineDraft();
                    expect(bDraft.initial).toMatchObject({ name: '', submitted: false });
                    bDraft.write({ name: 'Scheda B', exercises: [] });
                    expect(await b.saveRoutineDraft(bDraft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                    expect(b.snapshot()?.data.routines).toMatchObject([{ name: 'Scheda B' }]);
                    const unsent = await b.openRoutineDraft();
                    unsent.write({ name: 'Bozza B non inviata', exercises: [] });
                    bBytes = localStorage.getItem(bSlot);
                    expect(bBytes).toMatch(/^tlb-sealed:v1:/);
                    expect(localStorage.getItem(aSlot)).toBe(aBytes);
                } finally { b.close(); }

                const issued = await issueVerifiedSession(f.db, uid);
                const cookies = issued.setCookies.map((value: string) => value.split(';')[0]).join('; ');
                const csrf = issued.setCookies[1].split(';')[0].split('=')[1];
                f.sessions.set(uid, { cookies, csrf });
                active = uid;
                expect(a.isCurrent()).toBe(false);
                await expect(a.openRoutineDraft()).rejects.toThrow();
                const next = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response),
                    expected: principal, browserCookies, stillCurrent: () => active === uid });
                try {
                    expect(next.snapshot()?.data.routines).toMatchObject([{ name: 'Scheda A' }]);
                    const recovered = await next.openRoutineDraft(next.snapshot()!.data.routines![0].id);
                    expect(recovered.initial).toMatchObject({ name: 'Scheda A', submitted: false });
                    expect(localStorage.getItem(aSlot)).toBeNull();
                    expect(localStorage.getItem(bSlot)).toBe(bBytes!);
                    expect(f.count('online_sync_receipts', uid)).toBe(1);
                    expect(f.count('online_sync_receipts', other)).toBe(1);
                } finally { next.close(); }
            } finally { a.close(); }
        } finally { f.close(); }
    });

    it('reconciles an exact no-op after cleanup failure and refreshes a stale same-session view automatically', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const realm = await openKindeOnlineFitnessRealm(options);
            const slot = protectedDeviceKey('draft_routine', owner);
            try {
                const first = await realm.openRoutineDraft();
                first.write({ name: 'Scheda confermata', exercises: [] });
                expect(await realm.saveRoutineDraft(first)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                const id = realm.snapshot()!.data.routines![0].id;
                const same = await realm.openRoutineDraft(id);
                const removeItem = localStorage.removeItem.bind(localStorage);
                const failure = vi.spyOn(localStorage, 'removeItem').mockImplementation(key => {
                    if (key === slot) throw new Error('device cleanup failed');
                    removeItem(key);
                });
                try {
                    expect(await realm.saveRoutineDraft(same)).toMatchObject({ outcome: { kind: 'local-only' }, draftCleared: false });
                } finally { failure.mockRestore(); }
                const retained = localStorage.getItem(slot);
                expect(retained).toMatch(/^tlb-sealed:v1:/);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                    operation: { type: 'profile.patch', patch: { height: '183' } } })).toEqual({ kind: 'acknowledged' });
                // The realm still displays its older view. Opening the exact
                // draft may refresh it, but must not submit or rewrite it.
                expect(realm.snapshot()?.data.profile?.height).not.toBe('183');
                const recovered = await realm.openRoutineDraft(id);
                expect(recovered.initial).toMatchObject({ name: 'Scheda confermata', submitted: false, editing: true });
                expect(realm.snapshot()?.data.profile?.height).toBe('183');
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { realm.close(); }
        } finally { f.close(); }
    });

    it('preserves a previous P3 submitted marker even when the current target has identical visible content', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const realm = await openKindeOnlineFitnessRealm(options);
            const data = realm.snapshot()!.data;
            realm.close();
            // The real P3 editor writer had no attempt registration parameter.
            // Simulate that old marker surviving an ambiguous transaction.
            const legacy = await openKindeCandidateRoutineDraft({ owner, revision: 1, permitted: () => true, routines: data.routines ?? [] });
            let id: string;
            try {
                id = legacy.handle.initial.routineId;
                legacy.handle.write({ name: 'Bozza precedente', exercises: [] });
                expect(legacy.prepare(data).beforeCommit({ owner, consentRevision: 1, data })).toBe(true);
            } finally { legacy.handle.close(); }
            const slot = protectedDeviceKey('draft_routine', owner);
            const bytes = localStorage.getItem(slot);
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'routine.create', routine: { id: id!, name: 'Bozza precedente', exercises: [] } } })).toEqual({ kind: 'acknowledged' });
            const reopened = await openKindeOnlineFitnessRealm(options);
            try {
                const recovered = await reopened.openRoutineDraft();
                expect(recovered.initial).toMatchObject({ name: 'Bozza precedente', submitted: true });
                expect(localStorage.getItem(slot)).toBe(bytes);
                await expect(reopened.saveRoutineDraft(recovered)).rejects.toThrow('già tentato');
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                expect(localStorage.getItem(slot)).toBe(bytes);
            } finally { reopened.close(); }
        } finally { f.close(); }
    });

    it('distinguishes aborted, durable, superseded and lost-vault markers without relying on matching business values', () => {
        const ledger = newOnlineDraftLedger();
        const name = 'draft_routine';
        const id = newOnlineAttemptId();
        const requestHash = 'a'.repeat(64);
        const first = prepareOnlineDraftAttempt(ledger, id, requestHash);
        let marker!: Parameters<typeof classifyOnlineDraftAttempt>[2];
        first.register(name, value => { marker = value; });
        const staged = first.result()!;
        expect(classifyOnlineDraftAttempt(ledger, name, marker)).toBe('aborted');
        expect(classifyOnlineDraftAttempt(staged, name, marker)).toBe('staged');
        const confirmed = settleOnlineDraftAttempt(staged, { batch: { batchId: id }, requestHash }, 'confirmed');
        expect(classifyOnlineDraftAttempt(confirmed, name, marker)).toBe('confirmed');
        expect(classifyOnlineDraftAttempt(settleOnlineDraftAttempt(staged, { batch: { batchId: id }, requestHash }, 'recovery'), name, marker)).toBe('recovery');
        expect(classifyOnlineDraftAttempt(newOnlineDraftLedger(), name, marker)).toBe('unknown');
        expect(classifyOnlineDraftAttempt(undefined, name, marker)).toBe('unknown');
        expect(classifyOnlineDraftAttempt(confirmed, name, { ...marker, requestHash: 'b'.repeat(64) })).toBe('unknown');
        const later = prepareOnlineDraftAttempt(confirmed, newOnlineAttemptId(), null);
        let newer!: typeof marker;
        later.register(name, value => { newer = value; });
        expect(classifyOnlineDraftAttempt(confirmed, name, newer)).toBe('aborted');
        expect(classifyOnlineDraftAttempt(later.result(), name, newer)).toBe('unchanged');
        expect(classifyOnlineDraftAttempt(later.result(), name, marker)).toBe('unknown');
    });

    it.each([false, true])('preserves older history input without overwriting or recreating a workout (deleted: %s)', async deleted => {
        const f = await createCloudKeyHttpFixture([uid]);
        const name = 'draft:history-workout';
        const slot = protectedDeviceKey(name, owner);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const original = { id: 'existing-history', date: '2026-11-20', routineName: 'Seduta originale',
                globalDurationStr: '00:30:00', exercises: [] };
            const other = { ...original, id: 'other-history', date: '2026-11-21', routineName: 'Altra seduta' };
            const active = { id: 'kept-active-workout', date: '2026-11-22', routineName: 'Seduta corrente', exercises: [] };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'history.upsert', workout: original },
            })).toEqual({ kind: 'acknowledged' });
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: { type: 'history.upsert', workout: other },
            })).toEqual({ kind: 'acknowledged' });
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 3),
                operation: { type: 'active-workout.set', workout: active },
            })).toEqual({ kind: 'acknowledged' });

            const first = await openKindeOnlineFitnessRealm(options);
            let sealed: string | null;
            try {
                const earlier = await first.openHistoryWorkoutDraft(original.id);
                earlier.write({ workout: earlier.initial.workout, ratings: { ...earlier.initial.ratings, water: '0.5' } });
                sealed = localStorage.getItem(slot);
                expect(sealed).toMatch(/^tlb-sealed:v1:/);
            } finally { first.close(); }
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 4),
                operation: deleted ? { type: 'history.delete', id: original.id }
                    : { type: 'history.upsert', workout: { ...original, waterLiters: 1.5 } },
            })).toEqual({ kind: 'acknowledged' });

            const next = await openKindeOnlineFitnessRealm(options);
            try {
                if (deleted) {
                    const old = await next.openHistoryWorkoutDraft();
                    expect(old.initial.stale).toBe(true);
                    await expect(next.saveHistoryWorkoutDraft(old)).rejects.toThrow('La seduta originale è cambiata');
                    old.close();
                }
                const target = deleted ? other.id : original.id;
                const draft = await next.openHistoryWorkoutDraft(target);
                expect(draft.initial).toMatchObject({ stale: false, workout: { id: target },
                    ratings: { water: deleted ? '' : '1.5' } });
                expect(draft.hasRetainedInput).toBe(true);
                expect(localStorage.getItem(slot)).toBe(sealed);
                await expect(next.saveHistoryWorkoutDraft(draft)).rejects.toThrow('La seduta originale è cambiata');
                expect(f.count('online_sync_receipts', uid)).toBe(4);

                draft.write({ workout: draft.initial.workout, ratings: { ...draft.initial.ratings, mood: '4' } });
                expect(await next.saveHistoryWorkoutDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                const data = next.snapshot()?.data;
                expect(data?.activeWorkout).toMatchObject(active);
                expect(data?.history?.find(workout => workout.id === target)).toMatchObject({ moodRating: 4 });
                if (deleted) expect(data?.history?.some(workout => workout.id === original.id)).toBe(false);
                else expect(data?.history?.find(workout => workout.id === original.id)).toMatchObject({ waterLiters: 1.5 });
                expect(f.count('online_sync_receipts', uid)).toBe(5);
            } finally { next.close(); }

            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                expect(JSON.parse(evidence.device.recovery[name]).data).toMatchObject({ evidenceOnly: true, submitted: false,
                    onlineRetained: [{ expected: { id: original.id }, edit: { ratings: { water: '0.5' } } }],
                });
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it.each([false, true])('uses current cycle values and preserves earlier input (deleted: %s)', async deleted => {
        const f = await createCloudKeyHttpFixture([uid]);
        const name = 'draft_training_cycle';
        const slot = protectedDeviceKey(name, owner);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const routine = { id: 'existing-routine', name: 'Scheda sintetica', exercises: [] };
            const original = {
                id: 'existing-cycle', name: 'Ciclo originale', durationWeeks: 4, sessionsPerWeek: 2,
                startDate: '2026-10-12', endDate: '2026-11-08', notes: 'Prima nota',
                routines: [{ routineId: routine.id, frequencyPerWeek: 2 }],
            };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'routine.create', routine },
            })).toEqual({ kind: 'acknowledged' });
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: { type: 'training-cycle.upsert', expected: null, cycle: original },
            })).toEqual({ kind: 'acknowledged' });
            const first = await openKindeOnlineFitnessRealm(options);
            const verified = first.snapshot()!.data;
            const expected = verified.trainingCycles!.find(item => item.id === original.id)!;
            let sealed: string | null;
            try {
                const earlier = await first.openCycleDraft(original.id);
                earlier.write({ ...earlier.initial.values, name: 'Ciclo in bozza', notes: 'Nota locale' });
                sealed = localStorage.getItem(slot);
                expect(sealed).toMatch(/^tlb-sealed:v1:/);
            } finally { first.close(); }

            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 3),
                operation: deleted ? { type: 'training-cycle.remove', expected, expectedActiveId: verified.activeCycleId ?? null }
                    : { type: 'training-cycle.upsert', expected, cycle: { ...expected, name: 'Ciclo attuale', notes: 'Nota server' } },
            })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const draft = await next.openCycleDraft(deleted ? undefined : original.id);
                expect(draft.initial).toMatchObject({ stale: false,
                    cycle: deleted ? null : { id: original.id },
                    values: deleted ? { name: '', notes: '', cycleRoutines: [] } : { name: 'Ciclo attuale', notes: 'Nota server' },
                });
                expect(draft.hasRetainedInput).toBe(true);
                expect(localStorage.getItem(slot)).toBe(sealed);
                await expect(next.saveCycleDraft(draft)).rejects.toThrow('Il ciclo originale è cambiato');
                expect(f.count('online_sync_receipts', uid)).toBe(3);

                draft.write({ ...draft.initial.values, name: 'Ciclo confermato',
                    cycleRoutines: original.routines });
                expect(await next.saveCycleDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                const data = next.snapshot()?.data;
                const saved = data?.trainingCycles?.find(item => item.name === 'Ciclo confermato');
                expect(saved).toMatchObject({ routines: original.routines });
                expect(data?.activeCycleId).toBe(saved?.id);
                if (deleted) {
                    expect(saved?.id).not.toBe(original.id);
                    expect(data?.trainingCycles?.some(item => item.id === original.id)).toBe(false);
                } else expect(saved).toMatchObject({ id: original.id, notes: 'Nota server' });
                expect(f.count('online_sync_receipts', uid)).toBe(4);
            } finally { next.close(); }

            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                expect(JSON.parse(evidence.device.recovery[name]).data).toMatchObject({ evidenceOnly: true, submitted: false,
                    onlineRetained: [{ expected: { id: original.id }, values: { name: 'Ciclo in bozza', notes: 'Nota locale' } }],
                });
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('exports real measurement, sleep and cycle drafts without making their account witnesses portable', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const realm = await openKindeOnlineFitnessRealm(options);
            try {
                const measurement = await realm.openMeasurementDraft('2026-11-20');
                measurement.write({ ...measurement.initial.values, weight: '81' });
                measurement.close();
                const sleep = await realm.openSleepDraft('2026-11-20');
                sleep.write({ ...sleep.initial.values, sleepHours: '7' });
                sleep.close();
                const cycle = await realm.openCycleDraft();
                cycle.write({ ...cycle.initial.values, name: 'Ciclo da recuperare' });
                cycle.close();
            } finally { realm.close(); }
            const names = ['draft_measurement', 'draft_sleep', 'draft_training_cycle'];
            const originals = names.map(name => localStorage.getItem(protectedDeviceKey(name, owner)));
            expect(originals.every(value => value?.startsWith('tlb-sealed:v1:'))).toBe(true);
            // An unreadable record for a different owner is outside this export.
            localStorage.setItem(protectedDeviceKey('draft_measurement', 'user:other'), 'unreadable');
            const grant = await unlockVaultForOwner(owner);
            try {
                const portable = JSON.parse((await prepareKindeOnlinePortableBackupJson(options)).json);
                const evidence = JSON.parse((await prepareKindeOnlineRecoveryEvidenceJson(options)).json);
                const deviceOnly = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                const device = portable.recovery.device;
                expect(Object.keys(device).sort()).toEqual([...names].sort());
                expect(JSON.parse(device.draft_measurement)).toMatchObject({ owner, consentRevision: 1, data: { values: { weight: '81' } } });
                expect(JSON.parse(device.draft_sleep)).toMatchObject({ owner, consentRevision: 1, data: { values: { sleepHours: '7' } } });
                expect(JSON.parse(device.draft_training_cycle)).toMatchObject({ owner, consentRevision: 1, data: { values: { name: 'Ciclo da recuperare' } } });
                expect(evidence.device.recovery).toEqual(device);
                expect(deviceOnly.device.recovery).toEqual(device);
                expect(selectBackupDeviceDrafts({ device })).toEqual([]);
                expect(decodeImport(portable, owner)).toMatchObject({ deviceDrafts: [], deviceWorkoutRaw: null, deviceTimerRaw: null });
                expect(names.map(name => localStorage.getItem(protectedDeviceKey(name, owner)))).toEqual(originals);
                const slot = protectedDeviceKey('draft_measurement', owner);
                const stale = sealLocalText(requireUnlockedLocalKey(owner), owner, slot,
                    JSON.stringify({ ...JSON.parse(device.draft_measurement), consentRevision: 3 }));
                localStorage.setItem(slot, stale);
                await expect(prepareKindeOnlinePortableBackupJson(options)).rejects.toThrow();
                await expect(prepareKindeOnlineRecoveryEvidenceJson(options)).rejects.toThrow();
                await expect(prepareKindeOnlineDeviceEvidenceJson(options)).rejects.toThrow();
                expect(localStorage.getItem(slot)).toBe(stale);
                expect(f.count('online_sync_receipts', uid)).toBe(0);
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('rejects a stale editor after Recovery reopens at the same server revision', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const paths: string[] = [];
            const client = firstPartySession(f, (path, _init, response) => { paths.push(path); return response; });
            const realm = await openKindeOnlineFitnessRealm({ ...client, expected: principal });
            try {
                const before = await get('logbook:v2:' + owner);
                // The independent registry advances, but app D1 and its
                // revision stay identical. A fresh reader must still work.
                f.registry.exec("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1");
                f.registry.exec("UPDATE recovery_control SET mode='open',generation=4 WHERE singleton=1");
                paths.length = 0;
                await expect(realm.submit({ type: 'profile.patch', patch: { height: '181' } })).rejects.toThrow();
                expect(paths).toContain('/v1/consent/status');
                expect(paths).not.toContain('/v1/sync/online/page');
                expect(paths).not.toContain('/v1/sync/online/commit');
                expect(await get('logbook:v2:' + owner)).toBe(before);
                expect(f.count('online_sync_receipts', uid)).toBe(0);
                await realm.refresh();
                expect(await realm.submit({ type: 'profile.patch', patch: { height: '182' } }))
                    .toMatchObject({ kind: 'cloud-acknowledged' });
                expect(realm.snapshot()?.data.profile?.height).toBe('182');
            } finally { realm.close(); }
        } finally { f.close(); }
    });

    it.each([false, true])('reopens the verified workout without reusing a closed session or its timer (closed: %s)', async closed => {
        const f = await createCloudKeyHttpFixture([uid]);
        const name = 'draft:active-workout';
        const slot = protectedDeviceKey(name, owner);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const original = {
                id: 'existing-active', date: '2026-11-20', routineName: 'Seduta originale',
                globalStartTime: Date.now() - 60_000, exercises: [],
            };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'active-workout.set', workout: original },
            })).toEqual({ kind: 'acknowledged' });
            const first = await openKindeOnlineFitnessRealm(options);
            let sealed: string;
            try {
                const earlier = await first.openWorkoutDraft();
                earlier.write({ ...earlier.initial,
                    workout: { ...earlier.initial.workout, routineName: 'Seduta in bozza' },
                    timer: { version: 1, state: 'running', startTime: original.globalStartTime, accumulated: 0 },
                });
                sealed = earlier.resumeWitness()!;
                expect(sealed).toMatch(/^tlb-sealed:v1:/);
            } finally { first.close(); }
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: closed ? { type: 'active-workout.set', workout: null, deletedWorkoutId: original.id }
                    : { type: 'active-workout.set', workout: { ...original, routineName: 'Seduta attuale' } },
            })).toEqual({ kind: 'acknowledged' });

            const next = await openKindeOnlineFitnessRealm(options);
            let publishedId: string | undefined;
            try {
                await expect(next.openWorkoutDraft(undefined, sealed)).rejects.toThrow('Ripresa automatica non verificabile');
                expect(localStorage.getItem(slot)).toBe(sealed);
                if (closed) {
                    const old = await next.openWorkoutDraft();
                    expect(old.initial.stale).toBe(true);
                    await expect(next.saveWorkoutDraft(old)).rejects.toThrow('La seduta condivisa è cambiata');
                    old.close();
                }
                const draft = await next.openWorkoutDraft(closed ? { kind: 'free' } : undefined);
                expect(draft.initial.stale).toBe(false);
                expect(draft.hasRetainedInput).toBe(true);
                if (closed) {
                    expect(draft.initial.workout.id).not.toBe(original.id);
                    expect(draft.initial.timer.state).toBe('stopped');
                } else expect(draft.initial).toMatchObject({
                    workout: { id: original.id, routineName: 'Seduta attuale' },
                    timer: { state: 'running', startTime: original.globalStartTime },
                });
                expect(f.count('online_sync_receipts', uid)).toBe(2);

                publishedId = draft.initial.workout.id;
                draft.write({ ...draft.initial, workout: {
                    ...draft.initial.workout, routineName: 'Seduta confermata',
                    globalStartTime: draft.initial.workout.globalStartTime ?? Date.now(),
                } });
                expect(await next.saveWorkoutDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                const resumed = await next.openWorkoutDraft();
                expect(resumed.initial.workout).toMatchObject({ id: publishedId, routineName: 'Seduta confermata' });
                expect(await next.closeWorkoutDraft(resumed, { kind: 'delete' })).toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                });
                expect(next.snapshot()?.data.activeWorkout).toBeNull();
                const retired = await next.openWorkoutDraft();
                expect(retired.initial.stale).toBe(true);
                expect(retired.resumeWitness()).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(4);
            } finally { next.close(); }

            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                expect(JSON.parse(evidence.device.recovery[name]).data).toMatchObject({ evidenceOnly: true, submitted: false,
                    workout: { id: publishedId },
                    onlineRetained: [{ workout: { id: original.id, routineName: 'Seduta in bozza' }, timer: { state: 'running' } }],
                });
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('reopens the exact workout and timer after aborting its closure transaction', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const slot = protectedDeviceKey('draft:active-workout', owner);
            const first = await openKindeOnlineFitnessRealm(options);
            let id: string | undefined;
            try {
                const draft = await first.openWorkoutDraft({ kind: 'free' });
                const start = Date.now() - 60_000;
                const workout = { ...draft.initial.workout, globalStartTime: start };
                id = workout.id;
                draft.write({ ...draft.initial, workout, timer: { version: 1, state: 'running', startTime: start, accumulated: 0 } });
                expect(await first.saveWorkoutDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                const resumed = await first.openWorkoutDraft();
                expect(resumed.initial.submitted).toBe(false);
                const fault = abortMarkedArchiveWrite(slot, localStorage.getItem(slot));
                try { await expect(first.closeWorkoutDraft(resumed, { kind: 'delete' })).rejects.toThrow(); }
                finally { fault.restore(); }
                expect(fault.didAbort()).toBe(true);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { first.close(); }
            const reopened = await openKindeOnlineFitnessRealm(options);
            try {
                const resumed = await reopened.openWorkoutDraft();
                expect(resumed.initial).toMatchObject({ submitted: false, stale: false, workout: { id }, timer: { state: 'running', accumulated: 0 } });
                expect(await reopened.closeWorkoutDraft(resumed, { kind: 'delete' })).toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                });
                expect(reopened.snapshot()?.data.activeWorkout).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { reopened.close(); }
        } finally { f.close(); }
    });

    it('closes a workout durably and refuses to reopen the same deleted ID after refresh', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const client = firstPartySession(f, (_path, _init, response) => response);
            const realm = await openKindeOnlineFitnessRealm({ ...client, expected: principal });
            try {
                const draft = await realm.openWorkoutDraft({ kind: 'free' });
                const workout = { ...draft.initial.workout, globalStartTime: Date.now() - 60_000 };
                draft.write({ ...draft.initial, workout });
                expect(await realm.saveWorkoutDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                expect(realm.snapshot()?.data.activeWorkout?.id).toBe(workout.id);
                const resumed = await realm.openWorkoutDraft();
                expect(await realm.closeWorkoutDraft(resumed, { kind: 'delete' })).toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                });
                expect(realm.snapshot()?.data.activeWorkout).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
                await realm.refresh();
                await expect(realm.submit({ type: 'active-workout.set', workout })).rejects.toThrow();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
                expect(f.count('sync_replicas', uid)).toBe(0);
            } finally { realm.close(); }
        } finally { f.close(); }
    });
});


const portableBackup = (data: unknown, source = owner, scope: 'device' | 'cloud-and-device' = 'cloud-and-device') =>
    JSON.parse(JSON.stringify(createBackup(UserDataSchema.parse(data), source, { scope, months: [] }, undefined, 4)));
const monthsOfSteps = (length = 10) => Object.fromEntries(Array.from({ length }, (_, index) => {
    const date = '2026-' + String(index + 1).padStart(2, '0') + '-15';
    return [date, { date, steps: index + 100 }];
}));

describe('Protocol 4 portable file workflows (not public activation)', () => {
    it.each([8, 9, 11])('round-trips a %s-document archive with one receipt per restore and no writes on export', async documentCount => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const uploads: string[] = [];
            const nutrition = monthsOfSteps(documentCount - 1);
            const client = firstPartySession(f, (path, init, response) => {
                if (path === '/v1/sync/online/commit') uploads.push('commit');
                if (path === '/v1/sync/online/bulk') uploads.push(JSON.parse(String(init?.body)).phase);
                return response;
            });
            const options = { ...client, expected: principal };
            const file = portableBackup({ profile: { height: '188' }, nutrition,
                legalConsent: { hasAcceptedTerms: true, hasAcceptedHealthData: true,
                    acceptedAt: '2020-01-01T00:00:00.000Z', privacyVersion: 'old', termsVersion: 'old' } });
            const confirm = vi.fn(async (_summary: string) => {
                expect(isVaultUnlocked(owner)).toBe(false);
                expect(f.count('online_sync_receipts', uid)).toBe(0);
                return true;
            });
            expect(await restoreKindeOnlineBackup({ ...options, backup: file, confirm })).toEqual({ kind: 'cloud-acknowledged' });
            expect(confirm).toHaveBeenCalledOnce();
            expect(uploads).toEqual(documentCount === 8 ? ['commit'] : ['stage', 'stage', 'finish']);
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            expect(f.count('sync_documents', uid)).toBe(documentCount);
            expect(f.count('online_bulk_documents', uid)).toBe(0);
            const restored = await withKindeOnlineFitnessReadiness(options, async ready => ready.snapshot);
            expect(restored).toMatchObject({ kind: 'ready', value: { revision: 2, data: {
                profile: { height: '188' }, nutrition,
            } } });
            if (restored.kind !== 'ready') throw new Error('missing snapshot');
            expect(restored.value.data.legalConsent?.acceptedAt).not.toBe('2020-01-01T00:00:00.000Z');
            const grant = await unlockVaultForOwner(owner);
            let exported: unknown;
            try {
                const { json } = await prepareKindeOnlinePortableBackupJson(options);
                exported = JSON.parse(json);
                const decoded = decodeImport(exported, owner);
                expect(decoded.data).toMatchObject({ profile: { height: '188' }, nutrition });
            } finally { grant.release(); }
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            expect(uploads).toHaveLength(documentCount === 8 ? 1 : 3);
            expect(await restoreKindeOnlineBackup({ ...options, backup: file, confirm: async () => true }))
                .toEqual({ kind: 'already-current' });
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            expect(await restoreKindeOnlineBackup({ ...options, backup: portableBackup({}), confirm: async () => true }))
                .toEqual({ kind: 'cloud-acknowledged' });
            expect(f.count('online_sync_receipts', uid)).toBe(2);
            const cleared = await withKindeOnlineFitnessReadiness(options, async ready => ready.snapshot);
            expect(cleared).toMatchObject({ kind: 'ready', value: { revision: 3, data: { nutrition: {} } } });
            expect(await restoreKindeOnlineBackup({ ...options, backup: exported, confirm: async () => true }))
                .toEqual({ kind: 'cloud-acknowledged' });
            const roundTrip = await withKindeOnlineFitnessReadiness(options, async ready => ready.snapshot);
            expect(roundTrip).toMatchObject({ kind: 'ready', value: { revision: 4, data: {
                profile: { height: '188' }, nutrition, legalConsent: restored.value.data.legalConsent,
            } } });
            expect(f.count('online_sync_receipts', uid)).toBe(3);
            expect(f.count('online_bulk_documents', uid)).toBe(0);
            expect(f.count('sync_documents', uid)).toBe(documentCount);
            expect(f.count('sync_replicas', uid)).toBe(0);
        } finally { f.close(); }
    });

    it('rejects one oversized encrypted document before uploading or replacing the current archive', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const writes: string[] = [];
            const options = { ...firstPartySession(f, (path, _init, response) => {
                if (path === '/v1/sync/online/commit' || path === '/v1/sync/online/bulk') writes.push(path);
                return response;
            }), expected: principal };
            const original = portableBackup({ profile: { height: '188' }, nutrition: monthsOfSteps(8) });
            expect(await restoreKindeOnlineBackup({ ...options, backup: original, confirm: async () => true }))
                .toEqual({ kind: 'cloud-acknowledged' });
            const confirmed = await withKindeOnlineFitnessReadiness(options, async ready => ready.snapshot);
            const localContent = async () => {
                const grant = await unlockVaultForOwner(owner);
                try {
                    const local = await getArchiveRecord<Record<string, unknown>>(owner);
                    expect(local).toBeDefined();
                    const { revision: _readbackRevision, ...content } = local!;
                    return content;
                } finally { grant.release(); }
            };
            const retained = await localContent();
            const receipts = f.count('online_sync_receipts', uid);
            const beforeWrites = [...writes];
            const date = '2026-10-15';
            // The plaintext is below 950 kB and uses valid cardio fields.
            // Base64url and the envelope make the wire document too large.
            const oversized = portableBackup({ nutrition: { [date]: { date, cardioSessions: [{
                id: 'large-cardio', modality: 'walk', durationMinutes: 25, notes: 'x'.repeat(730_000),
            }] } } });
            await expect(restoreKindeOnlineBackup({ ...options, backup: oversized, confirm: async () => true }))
                .rejects.toThrow('Il documento supera il limite di dimensione di sicurezza');
            expect(writes).toEqual(beforeWrites);
            expect(f.count('online_sync_receipts', uid)).toBe(receipts);
            expect(f.count('online_bulk_documents', uid)).toBe(0);
            expect(await localContent()).toEqual(retained);
            expect(await withKindeOnlineFitnessReadiness(options, async ready => ready.snapshot)).toEqual(confirmed);
        } finally { f.close(); }
    });

    it('merges own P4 backup and shared library without replacing existing values', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const initial = portableBackup({ profile: { height: '180' }, library: [{ id: 'existing', name: 'Originale', isDefault: false }] });
            expect(await restoreKindeOnlineBackup({ ...options, backup: initial, confirm: async () => true }))
                .toEqual({ kind: 'cloud-acknowledged' });
            const file = portableBackup({ profile: { height: '199' }, nutrition: monthsOfSteps() }, owner, 'device');
            const original = JSON.stringify(file);
            const confirm = vi.fn(async (_summary: string) => true);
            expect(await importKindeOnlineBackup({ ...options, backup: file, confirm })).toEqual({ kind: 'cloud-acknowledged' });
            expect(confirm).toHaveBeenCalledWith(expect.stringContaining('I valori esistenti vengono conservati'));
            expect(JSON.stringify(file)).toBe(original);
            const share = JSON.parse(JSON.stringify(createShareBackup(UserDataSchema.parse({
                library: [{ id: 'existing', name: 'Non sostituire', isDefault: false }, { id: 'new', name: 'Nuovo', isDefault: false }],
            }))));
            expect(await importKindeOnlineBackup({ ...options, backup: share, confirm: async () => true }))
                .toEqual({ kind: 'cloud-acknowledged' });
            const result = await withKindeOnlineFitnessReadiness(options, async ready => ready.snapshot);
            expect(result).toMatchObject({ kind: 'ready', value: { revision: 4, data: {
                profile: { height: '180' }, nutrition: monthsOfSteps(),
                library: [{ id: 'existing', name: 'Originale' }, { id: 'new', name: 'Nuovo' }],
            } } });
            if (result.kind !== 'ready') throw new Error('missing snapshot');
            expect(result.value.data.pendingConflicts).toBeUndefined();
        } finally { f.close(); }
    });

    it('rejects foreign, incomplete restore and lossy files before provisioning, and cancellation submits nothing', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const paths: string[] = [];
            const options = { ...firstPartySession(f, (path, _init, response) => { paths.push(path); return response; }), expected: principal };
            const confirm = vi.fn(async (_summary: string) => false);
            const invalid = [
                portableBackup({}, 'user:k_' + 'B'.repeat(43)),
                portableBackup({}, owner, 'device'),
                { ...portableBackup({}), syncProtocolVersion: 3 },
                portableBackup({ pendingConflicts: { nutritionPlanning: createDefaultNutritionPlanning() } }),
                { ...portableBackup({}), userData: { extraBusiness: { value: 'not portable' } } },
                { ...portableBackup({}), userData: { profile: { hips: '97' } } },
            ];
            for (const backup of invalid) {
                await expect(restoreKindeOnlineBackup({ ...options, backup, confirm })).rejects.toThrow();
            }
            expect(paths).toEqual([]);
            expect(confirm).not.toHaveBeenCalled();
            expect(await get('logbook:v2:' + owner)).toBeUndefined();
            expect(await restoreKindeOnlineBackup({ ...options, backup: portableBackup({ profile: { height: '188' } }), confirm }))
                .toEqual({ kind: 'cancelled' });
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            expect(f.count('sync_documents', uid)).toBe(0);
        } finally { f.close(); }
    });

    it('requires a new preview after an intervening edit, same-revision Recovery change or offline bounce', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const backup = portableBackup({ profile: { height: '188' } });
            await expect(restoreKindeOnlineBackup({ ...options, backup, confirm: async () => {
                expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                    operation: { type: 'profile.patch', patch: { height: '181' } } })).toEqual({ kind: 'acknowledged' });
                return true;
            } })).rejects.toThrow();
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            await expect(restoreKindeOnlineBackup({ ...options, backup, confirm: async () => {
                f.registry.exec("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1");
                f.registry.exec("UPDATE recovery_control SET mode='open',generation=4 WHERE singleton=1");
                return true;
            } })).rejects.toThrow();
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            const events = new EventTarget();
            vi.stubGlobal('window', events);
            await expect(restoreKindeOnlineBackup({ ...options, backup, confirm: async () => {
                events.dispatchEvent(new Event('offline'));
                events.dispatchEvent(new Event('online'));
                return true;
            } })).rejects.toThrow();
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            expect(await withKindeOnlineFitnessReadiness(options, async ready => ready.snapshot.data.profile?.height))
                .toEqual({ kind: 'ready', value: '181' });
        } finally { f.close(); }
    });

    it('invalidates an accepted preview after a real same-owner replacement login', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const first = firstPartySession(f, (_path, _init, response) => response);
            const options = { ...first, expected: principal,
                browserCookies: () => '__Host-logbook_csrf=' + f.sessions.get(uid).csrf };
            const file = portableBackup({ profile: { height: '188' } });
            await expect(restoreKindeOnlineBackup({ ...options, backup: file, confirm: async () => {
                const issued = await issueVerifiedSession(f.db, uid);
                const cookies = issued.setCookies.map((value: string) => value.split(';')[0]).join('; ');
                const csrf = issued.setCookies[1].split(';')[0].split('=')[1];
                f.sessions.set(uid, { cookies, csrf });
                return true;
            } })).rejects.toThrow();
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            expect(f.count('sync_documents', uid)).toBe(0);
            const next = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            expect(await restoreKindeOnlineBackup({ ...next, backup: file, confirm: async () => true }))
                .toEqual({ kind: 'cloud-acknowledged' });
            expect(f.count('online_sync_receipts', uid)).toBe(1);
        } finally { f.close(); }
    });

    it('keeps extensible profile data and does not reopen a workout closed by an explicit restore', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const file = portableBackup({
                profile: { height: '188', unknownField: 'preserved' },
                activeWorkout: { id: 'portable-workout', exercises: [], globalStartTime: Date.now() - 60000 },
            });
            expect(file.userData.activeWorkout?.id).toBe('portable-workout');
            expect(await restoreKindeOnlineBackup({ ...options, backup: file, confirm: async () => true }))
                .toEqual({ kind: 'cloud-acknowledged' });
            const snapshot = await withKindeOnlineFitnessReadiness(options, async ready => ready.snapshot);
            expect(snapshot).toMatchObject({ kind: 'ready', value: { data: {
                profile: { unknownField: 'preserved' }, activeWorkout: { id: 'portable-workout' },
            } } });
            expect(await restoreKindeOnlineBackup({ ...options, backup: portableBackup({}), confirm: async () => true }))
                .toEqual({ kind: 'cloud-acknowledged' });
            await expect(restoreKindeOnlineBackup({ ...options, backup: file, confirm: async () => true })).rejects.toThrow('già chiuso');
            expect(f.count('online_sync_receipts', uid)).toBe(2);
            expect(await withKindeOnlineFitnessReadiness(options, async ready => ready.snapshot.data.activeWorkout))
                .toEqual({ kind: 'ready', value: null });
        } finally { f.close(); }
    });

    it('reports the exact interrupted restore as pending, then reconciles its committed receipt without retransmitting', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            let dropped = false;
            const lossy = firstPartySession(f, (path, init, response) => {
                if (path === '/v1/sync/online/bulk' && JSON.parse(String(init?.body)).phase === 'finish' && response.status === 200) {
                    dropped = true; throw Error('lost final acknowledgement');
                }
                if (dropped && path === '/v1/sync/online/receipt') throw Error('connection interrupted');
                return response;
            });
            const backup = portableBackup({ nutrition: monthsOfSteps() });
            expect(await restoreKindeOnlineBackup({ ...lossy, expected: principal, backup, confirm: async () => true }))
                .toEqual({ kind: 'local-pending', pendingCount: 1 });
            expect(dropped).toBe(true);
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            const paths: string[] = [];
            const client = firstPartySession(f, (path, _init, response) => { paths.push(path); return response; });
            expect(await withKindeOnlineFitnessReadiness({ ...client, expected: principal }, async ready => ready.snapshot))
                .toMatchObject({ kind: 'ready', value: { revision: 2, data: { nutrition: monthsOfSteps() } } });
            expect(paths).toContain('/v1/sync/online/receipt');
            expect(paths).not.toContain('/v1/sync/online/bulk');
            expect(f.count('online_sync_receipts', uid)).toBe(1);
        } finally { f.close(); }
    });
});


describe('Protocol 4 explicit selective recovery', () => {
    const date = '2026-12-10';
    async function quarantine(f: Fixture) {
        await switched(f);
        const first = firstPartySession(f, (_path, _init, response) => response);
        const options = { ...first, expected: principal };
        expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
            operation: [
                { type: 'profile.patch', patch: { height: '170' } },
                { type: 'nutrition-day.patch', date, patch: { weight: 80 } },
                { type: 'activity-steps.set', date, steps: 1000, capturedAt: 100 },
            ],
        })).toEqual({ kind: 'acknowledged' });
        const blocked: typeof fetch = (input, init) => String(input) === '/v1/sync/online/commit'
            ? Promise.reject(Error('not delivered')) : first.send(input, init);
        expect(await submitKindeOnlineDomainIntent({ ...options, send: blocked, expectedBase: await editBase(f, 2),
            operation: [
                { type: 'profile.patch', patch: { height: '180' } },
                { type: 'nutrition-day.patch', date, patch: { weight: 81 } },
                { type: 'activity-steps.set', date, steps: 2000, capturedAt: 200 },
            ],
        })).toEqual({ kind: 'pending' });
        const issued = await issueVerifiedSession(f.db, uid);
        f.sessions.set(uid, { cookies: issued.setCookies.map((value: string) => value.split(';')[0]).join('; '),
            csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
        const next = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
        expect(await submitKindeOnlineDomainIntent({ ...next, expectedBase: await editBase(f, 2),
            operation: [
                { type: 'activity-steps.set', date, steps: 3000, capturedAt: 300 },
                { type: 'nutrition-day.patch', date, patch: { isDayOn: true } },
            ],
        })).toEqual({ kind: 'acknowledged' });
        return next;
    }

    it('applies only the selected non-conflicting fields, preserves the original and records exact resolution once', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            const options = await quarantine(f);
            const grant = await unlockVaultForOwner(owner);
            let original: unknown;
            try {
                original = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json).device.envelope.recovery[0];
            } finally { grant.release(); }
            const receiptsBefore = f.count('online_sync_receipts', uid);
            expect(receiptsBefore).toBe(2);
            const result = await recoverKindeOnlineSelection({ ...options, choose: async ({ sources }) => {
                expect(isVaultUnlocked(owner)).toBe(false);
                expect(sources).toHaveLength(1);
                const source = sources[0];
                expect(source.units.map(unit => [unit.category, unit.status])).toEqual(expect.arrayContaining([
                    ['profile', 'available'], ['measurements', 'available'], ['steps', 'conflict'],
                ]));
                const height = source.units.find(unit => unit.category === 'profile')!;
                expect(height.parts).toContainEqual({ path: '', fields: ['profile', 'height'],
                    original: { present: true, value: '170' }, proposed: { present: true, value: '180' },
                    current: { present: true, value: '170' } });
                return { sourceId: source.sourceId, choices: [{ unitId: height.id, decision: 'recover' }] };
            } });
            expect(result).toEqual({ kind: 'cloud-acknowledged' });
            expect(f.count('online_sync_receipts', uid)).toBe(3);
            const state = await withKindeOnlineFitnessReadiness(options, async ({ snapshot }) => snapshot);
            expect(state).toMatchObject({ kind: 'ready', value: { revision: 4, recoveryCount: 1, data: { profile: { height: '180' },
                nutrition: { [date]: { weight: 80, steps: 3000, isDayOn: true } } } } });
            expect(await recoverKindeOnlineSelection({ ...options, choose: async ({ sources }) => {
                const source = sources[0];
                expect(source.resolved).toEqual([JSON.stringify(['profile', 'height'])]);
                expect(source.units.map(unit => unit.category)).not.toContain('profile');
                const conflict = source.units.find(unit => unit.category === 'steps')!;
                return { sourceId: source.sourceId, choices: [{ unitId: conflict.id, decision: 'recover' }] };
            } }).catch(() => 'rejected')).toBe('rejected');
            expect(f.count('online_sync_receipts', uid)).toBe(3);
            expect(await recoverKindeOnlineSelection({ ...options, choose: async ({ sources }) => ({
                sourceId: sources[0].sourceId, choices: sources[0].units.map(unit => ({
                    unitId: unit.id, decision: unit.status === 'conflict' ? 'keep-current' : 'recover',
                })),
            }) })).toEqual({ kind: 'cloud-acknowledged' });
            const final = await withKindeOnlineFitnessReadiness(options, async ({ snapshot }) => snapshot);
            expect(final).toMatchObject({ kind: 'ready', value: { revision: 5, recoveryCount: 0, data: { nutrition: {
                [date]: { weight: 81, steps: 3000, isDayOn: true },
            } } } });
            const last = await unlockVaultForOwner(owner);
            try {
                const envelope = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json).device.envelope;
                expect(envelope.recovery).toEqual([original]);
                expect(envelope.recoveryResolutions).toHaveLength(2);
                const backup = JSON.parse((await prepareKindeOnlinePortableBackupJson(options)).json);
                expect(backup.userData.nutrition[date]).toMatchObject({ weight: 81, steps: 3000, isDayOn: true });
                expect(backup.recovery.envelope.recovery).toEqual([original]);
                expect(envelope.recoveryResolutions.every((item: { result: { kind: string } }) =>
                    item.result.kind === 'committed')).toBe(true);
            } finally { last.release(); }
            expect(await recoverKindeOnlineSelection({ ...options, choose: async ({ sources }) => {
                expect(sources[0].units).toEqual([]);
                return null;
            } })).toEqual({ kind: 'cancelled' });
        } finally { f.close(); }
    });

    it('invalidates a selection after a concurrent edit and preserves a separately confirmed keep-current decision', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            const options = await quarantine(f);
            await expect(recoverKindeOnlineSelection({ ...options, choose: async ({ sources }) => {
                const source = sources[0];
                const height = source.units.find(unit => unit.category === 'profile')!;
                expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 3),
                    operation: { type: 'profile.patch', patch: { height: '190' } } })).toEqual({ kind: 'acknowledged' });
                return { sourceId: source.sourceId, choices: [{ unitId: height.id, decision: 'recover' }] };
            } })).rejects.toThrow();
            expect(f.count('online_sync_receipts', uid)).toBe(3);
            expect(await recoverKindeOnlineSelection({ ...options, choose: async ({ sources }) => {
                const height = sources[0].units.find(unit => unit.category === 'profile')!;
                expect(height.status).toBe('conflict');
                return { sourceId: sources[0].sourceId, choices: [{ unitId: height.id, decision: 'keep-current' }] };
            } })).toEqual({ kind: 'resolved-without-cloud-write' });
            expect(f.count('online_sync_receipts', uid)).toBe(3);
            const after = await withKindeOnlineFitnessReadiness(options, async ({ snapshot }) => snapshot);
            expect(after).toMatchObject({ kind: 'ready', value: { revision: 4, data: { profile: { height: '190' } } } });
            const grant = await unlockVaultForOwner(owner);
            try {
                const envelope = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json).device.envelope;
                expect(envelope.recovery).toHaveLength(1);
                expect(envelope.recoveryResolutions[0].result).toEqual({ kind: 'unchanged', revision: 4 });
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it.each([false, true])('does not resolve a selection before an exact ACK, including replacement login (%s)', async committed => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            const options = await quarantine(f);
            let dropped = false;
            const lossy = firstPartySession(f, (path, _init, response) => {
                if (path === '/v1/sync/online/commit' && response.status === 200) {
                    dropped = true; throw Error('lost recovery ACK');
                }
                if (dropped && path === '/v1/sync/online/receipt') throw Error('connection interrupted');
                return response;
            });
            const blocked: typeof fetch = (input, init) => String(input) === '/v1/sync/online/commit'
                ? Promise.reject(Error('not delivered')) : options.send(input, init);
            expect(await recoverKindeOnlineSelection({ ...options, send: committed ? lossy.send : blocked,
                choose: async ({ sources }) => ({ sourceId: sources[0].sourceId, choices: [{
                    unitId: sources[0].units.find(unit => unit.category === 'profile')!.id, decision: 'recover',
                }] }),
            })).toEqual({ kind: 'local-pending', pendingCount: 1 });
            const grant = await unlockVaultForOwner(owner);
            try {
                const envelope = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json).device.envelope;
                expect(envelope.recovery).toHaveLength(1);
                expect(envelope.pending.recoverySelection).toBeDefined();
                expect(envelope.recoveryResolutions).toBeUndefined();
            } finally { grant.release(); }
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((value: string) => value.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const calls: string[] = [];
            const next = { ...firstPartySession(f, (path, _init, response) => { calls.push(path); return response; }), expected: principal };
            const after = await withKindeOnlineFitnessReadiness(next, async ({ snapshot }) => snapshot);
            expect(after).toMatchObject({ kind: 'ready', value: { data: { profile: { height: committed ? '180' : '170' } } } });
            expect(await recoverKindeOnlineSelection({ ...next, choose: async ({ sources }) => {
                expect(sources).toHaveLength(1);
                expect(sources[0].units.some(unit => unit.category === 'profile')).toBe(!committed);
                return null;
            } })).toEqual({ kind: 'cancelled' });
            expect(calls).not.toContain('/v1/sync/online/commit');
            expect(f.count('online_sync_receipts', uid)).toBe(committed ? 3 : 2);
            const last = await unlockVaultForOwner(owner);
            try {
                const envelope = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(next)).json).device.envelope;
                expect(envelope.recovery).toHaveLength(committed ? 1 : 2);
                expect(envelope.pending).toBeUndefined();
                expect(envelope.recoveryResolutions?.length ?? 0).toBe(committed ? 1 : 0);
            } finally { last.release(); }
        } finally { f.close(); }
    });
});

describe('Protocol 4 read-only exports', () => {
    it('exports the authoritative complete business and device evidence as Schema 3/P4 without writes', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const client = firstPartySession(f, (_path, _init, response) => response);
            const options = { ...client, expected: principal };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1), operation: [
                { type: 'profile.patch', patch: { height: '181' } },
                { type: 'activity-steps.set', date: '2026-12-14', steps: 2468 },
            ] })).toEqual({ kind: 'acknowledged' });
            const bytes = await get('logbook:v2:' + owner);
            const paths: string[] = [];
            const grant = await unlockVaultForOwner(owner);
            try {
                const exported = await prepareKindeOnlinePortableBackupJson({
                    ...firstPartySession(f, (path, _init, response) => { paths.push(path); return response; }),
                    expected: principal,
                });
                const file = JSON.parse(exported.json);
                expect(file).toMatchObject({ format: 'logbook-backup', version: 3, syncProtocolVersion: 4, owner,
                    coverage: { scope: 'cloud-and-device', months: ['2026-12'] },
                    userData: { profile: { height: '181' }, nutrition: { '2026-12-14': { steps: 2468 } } },
                    recovery: { envelope: { version: 6, serverRevision: 2 },
                        cloudCheckpoint: { revision: 2, recoveryGeneration: 2 } } });
                const decoded = decodeImport(file, owner);
                const restored = prepareImport(UserDataSchema.parse({ legalConsent: file.userData.legalConsent }),
                    decoded.data, 'restore', decoded.coverage);
                expect(restored.data).toMatchObject({ profile: { height: '181' }, nutrition: { '2026-12-14': { steps: 2468 } } });
                expect(() => decodeImport(file, 'user:other')).toThrow();
                expect(paths).toContain('/v1/cloud-key/recovery-inspect');
                expect(paths).toContain('/v1/sync/online/page');
                expect(paths).toContain('/v1/sync/online/status');
                expect(paths.every(path => ['/v1/consent/status', '/v1/cloud-key/recovery-inspect',
                    '/v1/sync/online/page', '/v1/sync/online/status'].includes(path))).toBe(true);
                expect(await get('logbook:v2:' + owner)).toBe(bytes);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                expect(grant.isCurrent()).toBe(true);
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('keeps lost-ACK evidence distinct and permits a device-only file without reading the cloud', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            let dropped = false;
            const lossy = firstPartySession(f, (path, _init, response) => {
                if (path === '/v1/sync/online/commit' && response.status === 200) {
                    dropped = true; throw Error('lost commit response');
                }
                if (dropped && path === '/v1/sync/online/receipt') throw Error('connection interrupted');
                return response;
            });
            expect(await submitKindeOnlineDomainIntent({ ...lossy, expected: principal,
                expectedBase: await editBase(f, 1), operation: { type: 'profile.patch', patch: { height: '181' } } }))
                .toEqual({ kind: 'pending' });
            const bytes = await get('logbook:v2:' + owner);
            const paths: string[] = [];
            const options = { ...firstPartySession(f, (path, _init, response) => { paths.push(path); return response; }),
                expected: principal };
            const grant = await unlockVaultForOwner(owner);
            try {
                await expect(prepareKindeOnlinePortableBackupJson(options)).rejects.toThrow();
                const exported = JSON.parse((await prepareKindeOnlineRecoveryEvidenceJson(options)).json);
                expect(exported).toMatchObject({ format: 'thelogbook-online-recovery-evidence',
                    coverage: { restorableBackup: false, atomicAcrossSources: false },
                    cloud: { revision: 2, documents: [{ path: '', business: { profile: { height: '181' } } }] },
                    device: { envelope: { serverRevision: 1, pending: { changes: [{ path: '', business: { profile: { height: '181' } } }] } } } });
                expect(() => decodeImport(exported, owner)).toThrow();
                paths.length = 0;
                const device = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                expect(device.coverage).toMatchObject({ scope: 'device-only', restorableBackup: false });
                expect(device.device).toEqual(exported.device);
                expect(device).not.toHaveProperty('cloud');
                expect(paths.every(path => path === '/v1/consent/status')).toBe(true);
                expect(await get('logbook:v2:' + owner)).toBe(bytes);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('rejects a changed local record at final readback, without rewriting it', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            await withKindeOnlineFitnessReadiness(options, async () => true);
            const grant = await unlockVaultForOwner(owner);
            try {
                let changed = false;
                const race = { ...firstPartySession(f, async (path, _init, response) => {
                    if (path === '/v1/sync/online/status') {
                        await updateArchiveRecord<{ revision: number }>(owner, record => {
                            if (!record) throw Error('missing fixture archive');
                            return { ...record, revision: record.revision + 1 };
                        });
                        changed = true;
                    }
                    return response;
                }), expected: principal };
                const bytes = await get('logbook:v2:' + owner);
                await expect(prepareKindeOnlinePortableBackupJson(race)).rejects.toThrow();
                expect(changed).toBe(true);
                expect(await get('logbook:v2:' + owner)).not.toBe(bytes);
                expect(f.count('online_sync_receipts', uid)).toBe(0);
                expect(grant.isCurrent()).toBe(true);
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('rejects a server revision advanced by a real same-session commit during export', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            await withKindeOnlineFitnessReadiness(options, async () => true);
            const keyResponse = await f.call(uid, '/v1/cloud-key/recovery-inspect');
            expect(keyResponse.response.status).toBe(200);
            const adk = decodeCloudAccountKey(keyResponse.body.key);
            const grant = await unlockVaultForOwner(owner);
            try {
                let changed = false;
                const bytes = await get('logbook:v2:' + owner);
                const race = { ...firstPartySession(f, async (path, _init, response) => {
                    if (path === '/v1/sync/online/page' && !changed) {
                        changed = true;
                        const result = await f.call(uid, '/v1/sync/online/commit', { body: {
                            batchId: 'concurrent-export-save-01', sessionWitness: await hashSessionSecret(f.sessions.get(uid).csrf),
                            expectedRevision: 1, expectedRecoveryGeneration: 2, expectedFenceEpoch: 1, consentRevision: 1,
                            documents: [{ path: '', document: sealOnlineCloudDocument(adk, uid, '', { profile: { height: '190' } }, 2, 1) }],
                        } });
                        expect(result.response.status).toBe(200);
                        expect(result.body.outcome).toBe('committed');
                    }
                    return response;
                }), expected: principal };
                await expect(prepareKindeOnlinePortableBackupJson(race)).rejects.toThrow();
                expect(changed).toBe(true);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                expect(await get('logbook:v2:' + owner)).toBe(bytes);
            } finally { adk.fill(0); grant.release(); }
        } finally { f.close(); }
    });

    it('rejects corrupted remote ciphertext instead of publishing a partial backup', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'profile.patch', patch: { height: '181' } } });
            const bytes = await get('logbook:v2:' + owner);
            const grant = await unlockVaultForOwner(owner);
            try {
                let corrupted = false;
                const broken = { ...firstPartySession(f, async (path, _init, response) => {
                    if (path !== '/v1/sync/online/page') return response;
                    const page = await response.json();
                    const sealed = page.documents[0].document._sealed;
                    sealed.ciphertext = (sealed.ciphertext.startsWith('A') ? 'B' : 'A') + sealed.ciphertext.slice(1);
                    corrupted = true;
                    return Response.json(page, { status: 200, headers: response.headers });
                }), expected: principal };
                await expect(prepareKindeOnlinePortableBackupJson(broken)).rejects.toThrow();
                expect(corrupted).toBe(true);
                const local = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                expect(local.coverage.scope).toBe('device-only');
                expect(await get('logbook:v2:' + owner)).toBe(bytes);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('does not provision a vault or a key to export a missing device source', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await f.consent(uid);
            const paths: string[] = [];
            const options = { ...firstPartySession(f, (path, _init, response) => { paths.push(path); return response; }),
                expected: principal };
            await expect(prepareKindeOnlinePortableBackupJson(options)).rejects.toThrow();
            await expect(prepareKindeOnlineDeviceEvidenceJson(options)).rejects.toThrow();
            expect(paths).toEqual([]);
            expect(await get('logbook:v2:' + owner)).toBeUndefined();
            expect(f.count('online_sync_receipts', uid)).toBe(0);
        } finally { f.close(); }
    });
});
