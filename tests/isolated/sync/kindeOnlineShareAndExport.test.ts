import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'idb-keyval';
import { createBackup, createShareBackup, decodeShareImport, verifyBackupBusiness } from '../../../src/lib/backup';
import { UserDataSchema } from '../../../src/lib/schema';
import { editBase, firstPartySession, owner, principal, serializeAccountLocks, switchedAccount, uid } from './kindeOnlineAccountFixture';
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { hashSessionSecret } from '../../../cloudflare/auth/session-gate.mjs';
import { issueVerifiedSession } from '../../../cloudflare/auth/session-issuer.mjs';
import { withKindeOnlineFitnessReadiness, submitKindeOnlineDomainIntent, importKindeOnlineShare } from '../../../src/lib/auth/kindeOnlineFitnessReadiness';
import { isVaultUnlocked, unlockVaultForOwner, requireUnlockedLocalKey } from '../../../src/lib/sync/secureArchiveSession';
import { openKindeOnlineFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { prepareKindeOnlinePortableBackupJson, prepareKindeOnlineRecoveryEvidenceJson, prepareKindeOnlineDeviceEvidenceJson } from '../../../src/lib/auth/kindeOnlineExport';
import { getArchiveRecord, updateArchiveRecord } from '../../../src/lib/sync/secureArchiveRepository';
import { decodeCloudAccountKey } from '../../../src/lib/sync/cloudAccountKeyMaterial';
import { sealOnlineCloudDocument } from '../../../src/lib/sync/cloudDocumentCipher';
import { protectedDeviceKey } from '../../../src/lib/sync/deviceStorageKeys';
import { sealLocalText } from '../../../src/lib/sync/secureArchiveCipher';

const shareFile = (data: unknown, protocol: 3 | 4 = 4) =>
    JSON.parse(JSON.stringify(createShareBackup(UserDataSchema.parse(data), protocol)));
const sharedExercise = (id = 'shared', name = 'Squat') => ({ id, name, isDefault: false });

describe('online account: shared files and exports', () => {
    beforeEach(serializeAccountLocks);

    it('exports real measurement, sleep and cycle drafts without making their account witnesses portable', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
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
});

describe('shared files', () => {
    it('adds guest and account shares with one receipt each, without replacing existing values', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'profile.patch', patch: { height: '180' } } })).toEqual({ kind: 'acknowledged' });
            const first = shareFile({ library: [sharedExercise('existing', 'Originale')] }, 3);
            expect(first.syncProtocolVersion).toBe(3);
            const confirm = vi.fn(async (_summary: string) => {
                expect(isVaultUnlocked(owner)).toBe(false);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                return true;
            });
            expect(await importKindeOnlineShare({ ...options, file: first, confirm })).toEqual({ kind: 'cloud-acknowledged' });
            expect(confirm).toHaveBeenCalledOnce();
            const second = shareFile({ library: [sharedExercise('existing', 'Non sostituire'), sharedExercise('new', 'Nuovo')] });
            const original = JSON.stringify(second);
            const preview = vi.fn(async (_summary: string) => true);
            expect(await importKindeOnlineShare({ ...options, file: second, confirm: preview })).toEqual({ kind: 'cloud-acknowledged' });
            expect(preview).toHaveBeenCalledWith(expect.stringContaining('1 elementi già presenti con contenuto diverso'));
            expect(JSON.stringify(second)).toBe(original);
            expect(await importKindeOnlineShare({ ...options, file: second, confirm: async () => true })).toEqual({ kind: 'already-current' });
            expect(f.count('online_sync_receipts', uid)).toBe(3);
            const result = await withKindeOnlineFitnessReadiness(options, async ready => ready.snapshot);
            expect(result).toMatchObject({ kind: 'ready', value: { revision: 4, data: {
                profile: { height: '180' }, library: [{ id: 'existing', name: 'Originale' }, { id: 'new', name: 'Nuovo' }],
            } } });
            expect(f.count('sync_replicas', uid)).toBe(0);
        } finally { f.close(); }
    });

    it('rejects one oversized encrypted document before uploading or replacing the current archive', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const writes: string[] = [];
            const options = { ...firstPartySession(f, (path, _init, response) => {
                if (path === '/v1/sync/online/commit' || path === '/v1/sync/online/bulk') writes.push(path);
                return response;
            }), expected: principal };
            expect(await importKindeOnlineShare({ ...options, file: shareFile({ library: [sharedExercise()] }), confirm: async () => true }))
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
            const beforeWrites = [...writes];
            // The plaintext is below 950 kB: base64url and the envelope make
            // the wire document too large.
            const oversized = shareFile({ library: [sharedExercise('large', 'x'.repeat(730_000))] });
            await expect(importKindeOnlineShare({ ...options, file: oversized, confirm: async () => true }))
                .rejects.toThrow('Il documento supera il limite di dimensione di sicurezza');
            expect(writes).toEqual(beforeWrites);
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            expect(await localContent()).toEqual(retained);
            expect(await withKindeOnlineFitnessReadiness(options, async ready => ready.snapshot)).toEqual(confirmed);
        } finally { f.close(); }
    });

    it('rejects every diary backup and lossy shares before provisioning, and cancellation submits nothing', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const paths: string[] = [];
            const options = { ...firstPartySession(f, (path, _init, response) => { paths.push(path); return response; }), expected: principal };
            const confirm = vi.fn(async (_summary: string) => false);
            const backup = (source: string, scope: 'device' | 'cloud-and-device') => JSON.parse(JSON.stringify(createBackup(
                UserDataSchema.parse({ library: [sharedExercise()] }), source, { scope, months: [] }, undefined, 4)));
            for (const file of [
                backup(owner, 'cloud-and-device'), backup(owner, 'device'), backup('user:k_' + 'B'.repeat(43), 'cloud-and-device'),
                { ...shareFile({}), userData: { library: [{ id: 'lossy', name: { value: 'not portable' } }] } },
            ]) {
                await expect(importKindeOnlineShare({ ...options, file, confirm })).rejects.toThrow();
            }
            expect(paths).toEqual([]);
            expect(confirm).not.toHaveBeenCalled();
            expect(await get('logbook:v2:' + owner)).toBeUndefined();
            expect(await importKindeOnlineShare({ ...options, file: shareFile({ library: [sharedExercise()] }), confirm }))
                .toEqual({ kind: 'cancelled' });
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            expect(f.count('sync_documents', uid)).toBe(0);
        } finally { f.close(); }
    });

    it('requires a new preview after an intervening edit, same-revision Recovery change or offline bounce', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const file = shareFile({ library: [sharedExercise()] });
            await expect(importKindeOnlineShare({ ...options, file, confirm: async () => {
                expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                    operation: { type: 'profile.patch', patch: { height: '181' } } })).toEqual({ kind: 'acknowledged' });
                return true;
            } })).rejects.toThrow();
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            await expect(importKindeOnlineShare({ ...options, file, confirm: async () => {
                f.registry.exec("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1");
                f.registry.exec("UPDATE recovery_control SET mode='open',generation=4 WHERE singleton=1");
                return true;
            } })).rejects.toThrow();
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            const events = new EventTarget();
            vi.stubGlobal('window', events);
            await expect(importKindeOnlineShare({ ...options, file, confirm: async () => {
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
            await switchedAccount(f);
            const first = firstPartySession(f, (_path, _init, response) => response);
            const options = { ...first, expected: principal,
                browserCookies: () => '__Host-logbook_csrf=' + f.sessions.get(uid).csrf };
            const file = shareFile({ library: [sharedExercise()] });
            await expect(importKindeOnlineShare({ ...options, file, confirm: async () => {
                const issued = await issueVerifiedSession(f.db, uid);
                const cookies = issued.setCookies.map((value: string) => value.split(';')[0]).join('; ');
                const csrf = issued.setCookies[1].split(';')[0].split('=')[1];
                f.sessions.set(uid, { cookies, csrf });
                return true;
            } })).rejects.toThrow();
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            expect(f.count('sync_documents', uid)).toBe(0);
            const next = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            expect(await importKindeOnlineShare({ ...next, file, confirm: async () => true }))
                .toEqual({ kind: 'cloud-acknowledged' });
            expect(f.count('online_sync_receipts', uid)).toBe(1);
        } finally { f.close(); }
    });

    it('reports the exact interrupted import as pending, then reconciles its committed receipt without retransmitting', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            let dropped = false;
            const lossy = firstPartySession(f, (path, _init, response) => {
                if (path === '/v1/sync/online/commit' && response.status === 200) {
                    dropped = true; throw Error('lost final acknowledgement');
                }
                if (dropped && path === '/v1/sync/online/receipt') throw Error('connection interrupted');
                return response;
            });
            const file = shareFile({ library: [sharedExercise()] });
            expect(await importKindeOnlineShare({ ...lossy, expected: principal, file, confirm: async () => true }))
                .toEqual({ kind: 'local-pending', pendingCount: 1 });
            expect(dropped).toBe(true);
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            const paths: string[] = [];
            const client = firstPartySession(f, (path, _init, response) => { paths.push(path); return response; });
            expect(await withKindeOnlineFitnessReadiness({ ...client, expected: principal }, async ready => ready.snapshot))
                .toMatchObject({ kind: 'ready', value: { revision: 2, data: { library: [{ id: 'shared' }] } } });
            expect(paths).toContain('/v1/sync/online/receipt');
            expect(paths).not.toContain('/v1/sync/online/commit');
            expect(f.count('online_sync_receipts', uid)).toBe(1);
        } finally { f.close(); }
    });
});

describe('read-only exports', () => {
    it('exports the authoritative complete business and device evidence as Schema 3/P4 without writes', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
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
                expect(verifyBackupBusiness(file)).toEqual(UserDataSchema.parse(file.userData));
                expect(() => decodeShareImport(file)).toThrow('non può essere importato');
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
            await switchedAccount(f);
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
                expect(() => decodeShareImport(exported)).toThrow();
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
            await switchedAccount(f);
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
            await switchedAccount(f);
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
            await switchedAccount(f);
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
