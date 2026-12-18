import 'fake-indexeddb/auto';
import { get, set, del } from 'idb-keyval';
import { acceptKindeCandidateRenewedConsent } from '../../../src/lib/auth/kindeCandidateConsent';
import { prepareKindeCandidateRenewedDevice } from '../../../src/lib/auth/kindeCandidateRenewedDevice';
import { issueVerifiedSession } from '../../../cloudflare/auth/session-issuer.mjs';
import { createAndMigrateVault } from '../../../src/lib/sync/secureArchiveMigration';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../fixtures/accountReplica/accountClient', () => {
    throw Error('Kinde rights and withdrawal must not import Account');
});

import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import healthErasureWorker from '../../../cloudflare/jobs/health-erasure-worker.mjs';
import { readKindeCandidateIdentity } from '../../../src/lib/auth/kindeCandidateIdentity';
import { KindeCandidateBoundaryError, readKindeCandidateAccess } from '../../../src/lib/auth/kindeCandidateClient';
import {
    finalizeKindeCandidateHealthLocalErasure, readKindeCandidateWithdrawalMarker,
    reconcileKindeCandidateWithdrawal, withdrawKindeCandidateHealthConsent,
} from '../../../src/lib/auth/kindeCandidateWithdrawal';
import { resumeInterruptedLocalPurge } from '../../../src/lib/db/localPurgeRecovery';
import { purgeCompletedAccountLocalData } from '../../../src/lib/db/completedAccountLocalPurge';
import { isLocalPurgeIncomplete, readLocalPurgeScope } from '../../../src/lib/sync/localPurgeFence';
import { deviceVaultKeyId } from '../../../src/lib/sync/secureArchiveKeys';
import { vaultControlMirrorId } from '../../../src/lib/sync/secureArchiveControlRecovery';
import { lockVault } from '../../../src/lib/sync/secureArchiveSession';
import { withKindeCandidateRightsKey } from '../../../src/lib/auth/kindeCandidateRightsKey';
import { isKindeAccountLocalFitnessClear } from '../../../src/lib/sync/kindeOwnerLocalFitnessFence';
import { uid, owner, expected, marker, browser, provisionKey, installWithdrawalWebLocks } from './kindeWithdrawalRightsFixture';

beforeEach(() => installWithdrawalWebLocks());

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
});

describe('Kinde withdrawal and rights-only client against first-party Workers and D1 SQL', () => {
    it('reads an owner-scoped withdrawal marker without treating corrupt storage as permission', () => {
        expect(readKindeCandidateWithdrawalMarker(uid)).toBe('none');
        localStorage.setItem(marker, 'staged:1');
        expect(readKindeCandidateWithdrawalMarker(uid)).toBe('staged');
        localStorage.setItem(marker, 'pending:1');
        expect(readKindeCandidateWithdrawalMarker(uid)).toBe('pending');
        localStorage.setItem(marker, 'withdrawn');
        expect(readKindeCandidateWithdrawalMarker(uid)).toBe('withdrawn');
        localStorage.setItem(marker, 'unexpected');
        expect(readKindeCandidateWithdrawalMarker(uid)).toBe('invalid');
        expect(readKindeCandidateWithdrawalMarker('k_' + 'B'.repeat(43))).toBe('none');
        expect(readKindeCandidateWithdrawalMarker('not-an-account')).toBe('invalid');
        const read = vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
            throw new Error('storage blocked');
        });
        expect(readKindeCandidateWithdrawalMarker(uid)).toBe('invalid');
        read.mockRestore();
    });


    it('serializes competing tabs through preflight and POST: one send and one server job', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const firstClient = browser(fixture);
            const secondClient = browser(fixture);
            let releaseFirst!: () => void;
            let firstEntered!: () => void;
            const paused = new Promise<void>(resolve => { releaseFirst = resolve; });
            const reached = new Promise<void>(resolve => { firstEntered = resolve; });
            let firstRequests = 0;
            let secondRequests = 0;
            const firstSend: typeof fetch = async (input, init) => {
                if (String(input) === '/api/auth/session' && firstRequests++ === 0) {
                    firstEntered();
                    await paused;
                }
                return firstClient.send(input, init);
            };
            const secondSend: typeof fetch = async (input, init) => {
                secondRequests += 1;
                return secondClient.send(input, init);
            };
            const first = withdrawKindeCandidateHealthConsent({
                ...firstClient, send: firstSend, expected, confirmsErasure: true,
            });
            await reached;
            expect(readKindeCandidateWithdrawalMarker(uid)).toBe('staged');
            const second = withdrawKindeCandidateHealthConsent({
                ...secondClient, send: secondSend, expected, confirmsErasure: true,
            });
            // The second confirmation is denied while the first preflight is
            // in flight, not queued for a potentially later destructive send.
            await expect(second).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(secondRequests).toBe(0);
            releaseFirst();
            await expect(first).resolves.toEqual({
                kind: 'withdrawal-recorded', deletionStatus: 'pending',
            });
            expect(firstRequests).toBeGreaterThan(0);
            expect(secondRequests).toBe(0);
            expect(fixture.count('health_erasure_jobs', uid)).toBe(1);
            expect(readKindeCandidateWithdrawalMarker(uid)).toBe('withdrawn');
        } finally { fixture.close(); }
    });

    it('cannot queue an earlier tab click into a fresh send after offline preflight failure', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const firstClient = browser(fixture);
            let releaseFirst!: () => void;
            let firstEntered!: () => void;
            const paused = new Promise<void>(resolve => { releaseFirst = resolve; });
            const reached = new Promise<void>(resolve => { firstEntered = resolve; });
            let requests = 0;
            const firstSend: typeof fetch = async (input, init) => {
                requests += 1;
                if (String(input) === '/api/auth/session') {
                    firstEntered();
                    await paused;
                    throw new TypeError('offline during trusted preflight');
                }
                return firstClient.send(input, init);
            };
            const first = withdrawKindeCandidateHealthConsent({
                ...firstClient, send: firstSend, expected, confirmsErasure: true,
            });
            await reached;
            expect(readKindeCandidateWithdrawalMarker(uid)).toBe('staged');
            const second = browser(fixture);
            let secondRequests = 0;
            const secondSend: typeof fetch = (...args) => {
                secondRequests += 1;
                return second.send(...args);
            };
            await expect(withdrawKindeCandidateHealthConsent({
                ...second, send: secondSend, expected, confirmsErasure: true,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            releaseFirst();
            await expect(first).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(requests).toBe(1);
            expect(secondRequests).toBe(0);
            expect(readKindeCandidateWithdrawalMarker(uid)).toBe('staged');
            expect(fixture.count('health_erasure_jobs', uid)).toBe(0);
            // Only a new user-initiated call after failure may start the first
            // destructive POST; no previously queued action is ever resumed.
            await expect(withdrawKindeCandidateHealthConsent({
                ...second, expected, confirmsErasure: true,
            })).resolves.toMatchObject({ kind: 'withdrawal-recorded' });
            expect(fixture.count('health_erasure_jobs', uid)).toBe(1);
        } finally { fixture.close(); }
    });

    it('persists staged intent but never attempts a POST without cross-tab Web Locks', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            vi.stubGlobal('navigator', {});
            const client = browser(fixture);
            let requests = 0;
            const send: typeof fetch = (...args) => {
                requests += 1;
                return client.send(...args);
            };
            await expect(withdrawKindeCandidateHealthConsent({
                ...client, send, expected, confirmsErasure: true,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(requests).toBe(0);
            expect(fixture.count('health_erasure_jobs', uid)).toBe(0);
            expect(readKindeCandidateWithdrawalMarker(uid)).toBe('staged');
            expect(isKindeAccountLocalFitnessClear(owner, 1)).toBe(false);
        } finally { fixture.close(); }
    });

    it('persists staged withdrawal if the browser rejects Web Lock acquisition', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const request = vi.fn(async () => { throw new Error('lock acquisition denied'); });
            vi.stubGlobal('navigator', { locks: { request } });
            const client = browser(fixture);
            let requests = 0;
            const send: typeof fetch = (...args) => {
                requests += 1;
                return client.send(...args);
            };
            await expect(withdrawKindeCandidateHealthConsent({
                ...client, send, expected, confirmsErasure: true,
            })).rejects.toThrow('lock acquisition denied');
            expect(request).toHaveBeenCalledOnce();
            expect(requests).toBe(0);
            expect(readKindeCandidateWithdrawalMarker(uid)).toBe('staged');
            expect(isKindeAccountLocalFitnessClear(owner, 1)).toBe(false);
            expect(fixture.count('health_erasure_jobs', uid)).toBe(0);
        } finally { fixture.close(); }
    });

    it('fences offline before a network preflight and sends only after renewed confirmation', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const browserSession = browser(fixture);
            const offline = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('network offline'));
            await expect(withdrawKindeCandidateHealthConsent({
                ...browserSession, send: offline, expected, confirmsErasure: true,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(offline).toHaveBeenCalledOnce();
            expect(readKindeCandidateWithdrawalMarker(uid)).toBe('staged');
            expect(isKindeAccountLocalFitnessClear(owner, 1)).toBe(false);
            expect(fixture.count('health_erasure_jobs', uid)).toBe(0);
            expect(await reconcileKindeCandidateWithdrawal({ ...browserSession, expected }))
                .toEqual({ kind: 'still-unconfirmed' });
            expect(readKindeCandidateWithdrawalMarker(uid)).toBe('staged');
            expect(fixture.count('health_erasure_jobs', uid)).toBe(0);

            let withdrawCalls = 0;
            const connected = browser(fixture, (path, response) => {
                if (path === '/v1/consent/withdraw') {
                    withdrawCalls += 1;
                    expect(localStorage.getItem(marker)).toBe('pending:1');
                }
                return response;
            });
            await expect(withdrawKindeCandidateHealthConsent({
                ...connected, expected, confirmsErasure: true,
            })).resolves.toEqual({ kind: 'withdrawal-recorded', deletionStatus: 'pending' });
            expect(withdrawCalls).toBe(1);
            expect(fixture.count('health_erasure_jobs', uid)).toBe(1);
            expect(readKindeCandidateWithdrawalMarker(uid)).toBe('withdrawn');
            expect(isKindeAccountLocalFitnessClear(owner, 1)).toBe(false);
        } finally { fixture.close(); }
    });

    it('never retries an uncertain POST after a staged decision was explicitly submitted', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            localStorage.setItem(marker, 'staged:1');
            let withdrawCalls = 0;
            const client = browser(fixture, (path, response) => {
                if (path === '/v1/consent/withdraw') {
                    withdrawCalls += 1;
                    expect(response.status).toBe(200);
                    throw new TypeError('reply lost after commit');
                }
                return response;
            });
            await expect(withdrawKindeCandidateHealthConsent({
                ...client, expected, confirmsErasure: true,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(readKindeCandidateWithdrawalMarker(uid)).toBe('pending');
            expect(fixture.count('health_erasure_jobs', uid)).toBe(1);
            await expect(withdrawKindeCandidateHealthConsent({
                ...client, expected, confirmsErasure: true,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(withdrawCalls).toBe(1);
            await expect(reconcileKindeCandidateWithdrawal({ ...client, expected }))
                .resolves.toEqual({ kind: 'withdrawal-proven' });
            expect(readKindeCandidateWithdrawalMarker(uid)).toBe('withdrawn');
        } finally { fixture.close(); }
    });

    it('fences the owner before withdrawal, proves a queued job, preserves rights key and never reopens fitness', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const key = await provisionKey(fixture);
            const observedPaths: string[] = [];
            const client = browser(fixture, (path, response) => {
                observedPaths.push(path);
                if (path === '/v1/consent/withdraw') {
                    expect(localStorage.getItem(marker)).toBe('pending:1');
                    expect(isKindeAccountLocalFitnessClear(owner, 1)).toBe(false);
                }
                return response;
            });
            await expect(withdrawKindeCandidateHealthConsent({
                ...client, expected, confirmsErasure: true,
            })).resolves.toEqual({ kind: 'withdrawal-recorded', deletionStatus: 'pending' });
            expect(observedPaths.filter(path => path === '/v1/consent/withdraw')).toHaveLength(1);
            expect(localStorage.getItem(marker)).toBe('withdrawn');
            expect(fixture.count('health_erasure_jobs', uid)).toBe(1);
            const suspended = await readKindeCandidateAccess(client);
            expect(suspended).toMatchObject({ kind: 'consent-suspended', status: 'withdrawn' });
            expect((await fixture.call(uid, '/v1/cloud-key/sync')).response.status).not.toBe(200);

            let borrowed: Uint8Array | undefined;
            const used = await withKindeCandidateRightsKey({
                ...client, expected,
                consumeKey: async (adk, current) => {
                    expect(current()).toBe(true);
                    borrowed = adk;
                    return adk.slice();
                },
            });
            expect(used).toEqual(key);
            expect(borrowed).toEqual(new Uint8Array(32));
            expect(localStorage.getItem(marker)).toBe('withdrawn');
            expect(fixture.count('health_erasure_jobs', uid)).toBe(1);
        } finally {
            fixture.close();
        }
    });

    it('keeps the durable fence and never automatically replays a POST after a lost response', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            await provisionKey(fixture);
            let withdrawCalls = 0;
            const client = browser(fixture, (path, response) => {
                if (path === '/v1/consent/withdraw') {
                    withdrawCalls += 1;
                    expect(response.status).toBe(200);
                    throw new TypeError('HTTP reply lost after D1 commit');
                }
                return response;
            });
            await expect(withdrawKindeCandidateHealthConsent({
                ...client, expected, confirmsErasure: true,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(localStorage.getItem(marker)).toBe('pending:1');
            expect(fixture.count('health_erasure_jobs', uid)).toBe(1);
            await expect(withdrawKindeCandidateHealthConsent({
                ...client, expected, confirmsErasure: true,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(withdrawCalls).toBe(1);
            await expect(withKindeCandidateRightsKey({
                ...client, expected, consumeKey: async key => key.slice(),
            })).resolves.toHaveLength(32);
            expect(localStorage.getItem(marker)).toBe('pending:1');
            expect(fixture.count('health_erasure_jobs', uid)).toBe(1);
        } finally {
            fixture.close();
        }
    });


    it('reconciles a lost withdrawal reply from the trusted primary without another destructive POST', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            await provisionKey(fixture);
            let withdrawCalls = 0;
            const sent: string[] = [];
            const client = browser(fixture, (path, response) => {
                sent.push(path);
                if (path === '/v1/consent/withdraw') {
                    withdrawCalls += 1;
                    throw new TypeError('Reply lost after server committed withdrawal');
                }
                return response;
            });
            await expect(withdrawKindeCandidateHealthConsent({
                ...client, expected, confirmsErasure: true,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(localStorage.getItem(marker)).toBe('pending:1');
            const afterInitial = sent.length;
            await expect(reconcileKindeCandidateWithdrawal({ ...client, expected }))
                .resolves.toEqual({ kind: 'withdrawal-proven' });
            expect(sent.slice(afterInitial)).not.toContain('/v1/consent/withdraw');
            expect(localStorage.getItem(marker)).toBe('withdrawn');
            expect(isKindeAccountLocalFitnessClear(owner, 1)).toBe(false);
            await expect(reconcileKindeCandidateWithdrawal({ ...client, expected }))
                .resolves.toEqual({ kind: 'withdrawal-proven' });
            expect(withdrawCalls).toBe(1);
            expect(fixture.count('health_erasure_jobs', uid)).toBe(1);
            expect((await fixture.call(uid, '/v1/cloud-key/sync')).response.status).not.toBe(200);
        } finally {
            fixture.close();
        }
    });


    it('reconciles genuine terminal erasure and verifies health-only archive removal across interruption', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            let destructivePosts = 0;
            const client = browser(fixture, (path, response) => {
                if (path === '/v1/consent/withdraw') {
                    destructivePosts += 1;
                    throw new TypeError('reply lost after D1 withdrawal');
                }
                return response;
            });
            await expect(withdrawKindeCandidateHealthConsent({
                ...client, expected, confirmsErasure: true,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(readKindeCandidateWithdrawalMarker(uid)).toBe('pending');

            const archive = 'logbook:v2:' + owner;
            const snapshot = archive + ':draft';
            const otherOwner = 'logbook:v2:user:k_' + 'B'.repeat(43);
            const guestArchive = 'logbook:v2:guest';
            const deviceKey = deviceVaultKeyId(owner);
            await Promise.all([archive, otherOwner, guestArchive, deviceKey]
                .map(key => set(key, 'synthetic ciphertext')));
            localStorage.setItem(snapshot, 'encrypted draft');
            await expect(finalizeKindeCandidateHealthLocalErasure({ ...client, expected })).rejects.toThrow();
            expect(await get(archive)).toBe('synthetic ciphertext');
            expect(readLocalPurgeScope(owner)).toBeNull();

            const scheduledEnv = {
                ...fixture.env, CF06_ERASURE_RUN_ENABLED: 'enabled',
                CF06_RECOVERY_GENERATION: '2',
            };
            expect((await healthErasureWorker.scheduled({}, scheduledEnv)).outcome).toBe('awaiting-keys');
            fixture.sqlite.prepare(
                "UPDATE health_erasure_jobs SET lease_until_ms=? WHERE uid=? AND status='processing'",
            ).run(Date.now() - 1000, uid);
            expect(await healthErasureWorker.scheduled({}, scheduledEnv)).toEqual({
                outcome: 'complete', keyDisposition: 'never-issued',
            });
            expect(fixture.sqlite.prepare('SELECT consent_revision AS revision, fence_epoch AS epoch FROM sync_subjects WHERE uid=?')
                .get(uid)).toMatchObject({ revision: 2, epoch: 2 });
            expect(fixture.sqlite.prepare('SELECT auth_epoch AS epoch FROM auth_principals WHERE uid=?')
                .get(uid)).toMatchObject({ epoch: 1 });
            expect(await readKindeCandidateIdentity(client)).toMatchObject({
                kind: 'email-verified', principal: { uid, fenceEpoch: 1, healthConsentRevision: 2 },
            });
            expect(await readKindeCandidateAccess(client)).toMatchObject({
                kind: 'consent-suspended', status: 'withdrawn',
                principal: { uid, fenceEpoch: 1, healthConsentRevision: 2 },
            });
            await expect(withdrawKindeCandidateHealthConsent({
                ...client, expected, confirmsErasure: true, resumePending: true,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(destructivePosts).toBe(1);
            await expect(reconcileKindeCandidateWithdrawal({ ...client, expected }))
                .resolves.toEqual({ kind: 'withdrawal-proven' });
            expect(readKindeCandidateWithdrawalMarker(uid)).toBe('withdrawn');
            expect(destructivePosts).toBe(1);
            expect(isKindeAccountLocalFitnessClear(owner, 2)).toBe(false);
            expect((await fixture.call(uid, '/v1/cloud-key/sync')).response.status).not.toBe(200);
            // Reconciliation alone is still read-only even after terminal proof.
            expect(await get(archive)).toBe('synthetic ciphertext');
            const remove = localStorage.removeItem.bind(localStorage);
            const failDraft = vi.spyOn(localStorage, 'removeItem').mockImplementation(key => {
                if (key === snapshot) throw new Error('device storage interrupted');
                remove(key);
            });
            await expect(finalizeKindeCandidateHealthLocalErasure({ ...client, expected })).rejects.toThrow();
            failDraft.mockRestore();
            expect(await get(archive)).toBeUndefined();
            expect(await get(deviceKey)).toBe('synthetic ciphertext');
            expect(readLocalPurgeScope(owner)).toBe('health');
            expect(isLocalPurgeIncomplete(owner)).toBe(true);
            expect(localStorage.getItem(snapshot)).toBe('encrypted draft');
            await expect(resumeInterruptedLocalPurge(owner)).rejects.toThrow();
            expect(localStorage.getItem(snapshot)).toBe('encrypted draft');
            const noRecoveryEvidence = browser(fixture, (path, response) => path === '/v1/consent/status'
                ? Response.json({ error: 'unavailable' }, { status: 503 }) : response);
            await expect(finalizeKindeCandidateHealthLocalErasure({ ...noRecoveryEvidence, expected }))
                .rejects.toThrow();
            expect(await get(deviceKey)).toBe('synthetic ciphertext');
            await expect(finalizeKindeCandidateHealthLocalErasure({ ...client, expected })).resolves.toBeUndefined();
            expect(await get(deviceKey)).toBeUndefined();
            expect(await get(otherOwner)).toBe('synthetic ciphertext');
            expect(await get(guestArchive)).toBe('synthetic ciphertext');
            expect(localStorage.getItem(snapshot)).toBeNull();
            expect(localStorage.getItem(marker)).toBe('withdrawn');
            expect(readLocalPurgeScope(owner)).toBe('health');
            expect(isLocalPurgeIncomplete(owner)).toBe(false);
            expect(isKindeAccountLocalFitnessClear(owner, 2)).toBe(false);
            expect(destructivePosts).toBe(1);
            // The independently authorized full account boundary can supersede.
            await purgeCompletedAccountLocalData(owner);
            expect(readLocalPurgeScope(owner)).toBe('owner');
            expect(localStorage.getItem(marker)).toBeNull();
            expect(await get(guestArchive)).toBe('synthetic ciphertext');
        } finally { fixture.close(); }
    });

    it('rejects a future identity revision while primary SQL is only pending', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            await fixture.withdraw(uid);
            localStorage.setItem(marker, 'pending:1');
            const client = browser(fixture, async (path, response) => {
                if (path !== '/api/auth/session') return response;
                const current = await response.json() as Record<string, unknown>;
                return Response.json({ ...current, healthConsentRevision: 2 }, {
                    headers: { 'Cache-Control': 'no-store' },
                });
            });
            await expect(reconcileKindeCandidateWithdrawal({ ...client, expected }))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(readKindeCandidateWithdrawalMarker(uid)).toBe('pending');
            expect(fixture.sqlite.prepare('SELECT consent_revision AS revision FROM sync_subjects WHERE uid=?')
                .get(uid)).toMatchObject({ revision: 1 });
            expect(isKindeAccountLocalFitnessClear(owner, 1)).toBe(false);
        } finally { fixture.close(); }
    });

    it('does not clear a pending user decision when the primary still reports active', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            let attempts = 0;
            const send: typeof fetch = async (input, init) => {
                if (String(input) === '/v1/consent/withdraw') {
                    attempts += 1;
                    throw new TypeError('Offline before request reached Worker');
                }
                return client.send(input, init);
            };
            await expect(withdrawKindeCandidateHealthConsent({
                ...client, send, expected, confirmsErasure: true,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(localStorage.getItem(marker)).toBe('pending:1');
            expect(fixture.count('health_erasure_jobs', uid)).toBe(0);
            await expect(reconcileKindeCandidateWithdrawal({ ...client, send, expected }))
                .resolves.toEqual({ kind: 'still-unconfirmed' });
            expect(localStorage.getItem(marker)).toBe('pending:1');
            expect(isKindeAccountLocalFitnessClear(owner, 1)).toBe(false);
            expect(attempts).toBe(1);
            expect(fixture.count('health_erasure_jobs', uid)).toBe(0);
        } finally {
            fixture.close();
        }
    });

    it.each(['before-send', 'blocked-recovery', 'after-commit'] as const)(
        'resumes only a newly confirmed pending withdrawal (%s), preserving one job and the deny',
        async failure => {
            const other = 'k_' + 'B'.repeat(43);
            const fixture = await createCloudKeyHttpFixture([uid, other]);
            try {
                await fixture.consent(uid);
                await fixture.consent(other);
                const client = browser(fixture);
                let sends = 0;
                if (failure === 'blocked-recovery') {
                    fixture.sqlite.exec(`CREATE TRIGGER synthetic_reject_withdrawal
                        BEFORE INSERT ON health_erasure_jobs
                        BEGIN SELECT RAISE(ABORT, 'synthetic commit failure'); END`);
                }
                const interrupted: typeof fetch = async (input, init) => {
                    if (String(input) !== '/v1/consent/withdraw') return client.send(input, init);
                    sends += 1;
                    if (failure === 'before-send') throw new TypeError('not delivered');
                    const response = await client.send(input, init);
                    if (failure === 'after-commit') {
                        expect(response.status).toBe(200);
                        throw new TypeError('reply lost');
                    }
                    expect(response.status).toBe(503);
                    return response;
                };
                await expect(withdrawKindeCandidateHealthConsent({
                    ...client, send: interrupted, expected, confirmsErasure: true,
                })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
                expect(readKindeCandidateWithdrawalMarker(uid)).toBe('pending');
                const priorJob = fixture.sqlite.prepare('SELECT * FROM health_erasure_jobs WHERE uid=?').get(uid);
                expect(Boolean(priorJob)).toBe(failure === 'after-commit');
                if (failure === 'blocked-recovery') {
                    expect(fixture.registry.prepare('SELECT status FROM recovery_owner_fences WHERE uid=?').get(uid))
                        .toMatchObject({ status: 'blocked' });
                    expect((await fixture.call(uid, '/v1/consent/status')).response.status).toBe(503);
                    fixture.sqlite.exec('DROP TRIGGER synthetic_reject_withdrawal');
                }
                await expect(withdrawKindeCandidateHealthConsent({
                    ...client, send: interrupted, expected, confirmsErasure: true,
                })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
                expect(sends).toBe(1);
                expect(isKindeAccountLocalFitnessClear(owner, 1)).toBe(false);

                const resumed = browser(fixture, (path, response) => {
                    if (path === '/v1/consent/withdraw') sends += 1;
                    return response;
                });
                await expect(withdrawKindeCandidateHealthConsent({
                    ...resumed, expected, confirmsErasure: true, resumePending: true,
                })).resolves.toEqual({ kind: 'withdrawal-recorded', deletionStatus: 'pending' });
                expect(sends).toBe(2);
                expect(fixture.count('health_erasure_jobs', uid)).toBe(1);
                if (priorJob) expect(fixture.sqlite.prepare('SELECT * FROM health_erasure_jobs WHERE uid=?').get(uid))
                    .toEqual(priorJob);
                expect(readKindeCandidateWithdrawalMarker(uid)).toBe('withdrawn');
                expect(isKindeAccountLocalFitnessClear(owner, 1)).toBe(false);
                expect((await fixture.call(uid, '/v1/cloud-key/sync')).response.status).not.toBe(200);
                expect(fixture.count('health_erasure_jobs', other)).toBe(0);
                expect((await fixture.call(other, '/v1/cloud-key/sync')).response.status).toBe(200);
                await expect(withdrawKindeCandidateHealthConsent({
                    ...resumed, expected, confirmsErasure: true, resumePending: true,
                })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
                expect(sends).toBe(2);
            } finally { fixture.close(); }
        },
    );

    it('does not resume a pending withdrawal after the identity or marker changes', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            localStorage.setItem(marker, 'pending:1');
            const client = browser(fixture);
            const paths: string[] = [];
            const send: typeof fetch = async (input, init) => {
                paths.push(String(input));
                const response = await client.send(input, init);
                localStorage.setItem(marker, 'withdrawn');
                return response;
            };
            await expect(withdrawKindeCandidateHealthConsent({
                ...client, send, expected, confirmsErasure: true, resumePending: true,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(paths).not.toContain('/v1/consent/withdraw');
            expect(fixture.count('health_erasure_jobs', uid)).toBe(0);
            localStorage.setItem(marker, 'pending:1');
            await expect(withdrawKindeCandidateHealthConsent({
                ...client, expected: { ...expected, fenceEpoch: 2 },
                confirmsErasure: true, resumePending: true,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(fixture.count('health_erasure_jobs', uid)).toBe(0);
            expect(readKindeCandidateWithdrawalMarker(uid)).toBe('pending');
        } finally { fixture.close(); }
    });

    it('refuses missing, malformed and cross-owner pending markers before network access', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const observed: string[] = [];
            const client = browser(fixture, (path, response) => {
                observed.push(path); return response;
            });
            for (const value of [null, 'pending:2', 'unexpected']) {
                if (value === null) localStorage.removeItem(marker);
                else localStorage.setItem(marker, value);
                await expect(reconcileKindeCandidateWithdrawal({ ...client, expected }))
                    .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            }
            expect(observed).toEqual([]);
            localStorage.setItem(marker, 'pending:1');
            localStorage.setItem('logbook_is_guest', 'true');
            await expect(reconcileKindeCandidateWithdrawal({ ...client, expected }))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            localStorage.removeItem('logbook_is_guest');
            await expect(reconcileKindeCandidateWithdrawal({
                ...client, expected: { ...expected, uid: 'k_' + 'B'.repeat(43) },
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(observed).toEqual([]);
            expect(localStorage.getItem(marker)).toBe('pending:1');
        } finally {
            fixture.close();
        }
    });
});

describe('Kinde renewed health device lifecycle', () => {
    it('authenticates renewal, retires only the old archive and fences old tabs across lost local marker removal', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        const archive = 'logbook:v2:' + owner;
        const gen = archive + ':health-consent-generation';
        const draft = archive + ':synthetic-draft';
        const other = 'logbook:v2:user:k_' + 'C'.repeat(43);
        try {
            await f.consent(uid);
            const first = browser(f);
            localStorage.setItem(gen, '1');
            await withdrawKindeCandidateHealthConsent({ ...first, expected, confirmsErasure: true });
            const env = { ...f.env, CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: '2' };
            expect((await healthErasureWorker.scheduled({}, env)).outcome).toBe('awaiting-keys');
            f.sqlite.prepare("UPDATE health_erasure_jobs SET lease_until_ms=? WHERE uid=? AND status='processing'")
                .run(Date.now() - 1000, uid);
            expect(await healthErasureWorker.scheduled({}, env)).toEqual({ outcome: 'complete', keyDisposition: 'never-issued' });
            await set(archive, 'old-ciphertext');
            await set(other, 'other-owner-ciphertext');
            localStorage.setItem(draft, 'old-draft');
            const terminal = { ...expected, healthConsentRevision: 2 };
            const decision = { confirmsOver18: true, acceptedTerms: true, acceptedHealthData: true };
            await expect(acceptKindeCandidateRenewedConsent({ ...first, expectedOwner: terminal,
                decision: { ...decision, acceptedHealthData: false } })).rejects.toThrow();
            expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM health_consent_acceptances').get()).toMatchObject({ n: 1 });
            await acceptKindeCandidateRenewedConsent({ ...first, expectedOwner: terminal, decision });
            expect(await readKindeCandidateIdentity(first)).toEqual({ kind: 'signed-out' });
            expect(await get(archive)).toBe('old-ciphertext');
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((x: string) => x.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const current = browser(f);
            const access = await readKindeCandidateAccess(current);
            expect(access.kind).toBe('consent-confirmed');
            if (access.kind !== 'consent-confirmed') throw new Error('missing renewed proof');
            const principal = access.principal;
            expect(principal.healthConsentRevision).toBe(3);
            expect(isKindeAccountLocalFitnessClear(owner, 3)).toBe(false);
            expect(await get(archive)).toBe('old-ciphertext');
            await expect(prepareKindeCandidateRenewedDevice({ ...current, expected: principal,
                confirmsRemoval: false })).rejects.toThrow();
            expect(await get(archive)).toBe('old-ciphertext');
            const remove = localStorage.removeItem.bind(localStorage);
            const loseMarkerRemoval = vi.spyOn(localStorage, 'removeItem').mockImplementation(key => {
                if (key === marker) throw new Error('interrupted successor publication');
                remove(key);
            });
            await expect(prepareKindeCandidateRenewedDevice({ ...current, expected: principal,
                confirmsRemoval: true })).rejects.toThrow();
            loseMarkerRemoval.mockRestore();
            expect(await get(archive)).toBeUndefined();
            expect(await get(other)).toBe('other-owner-ciphertext');
            expect(localStorage.getItem(gen)).toBe('3');
            expect(localStorage.getItem(marker)).toBe('withdrawn');
            expect(isKindeAccountLocalFitnessClear(owner, 1)).toBe(false);
            expect(isKindeAccountLocalFitnessClear(owner, 3)).toBe(false);
            expect(readLocalPurgeScope(owner)).toBe('health');
            await prepareKindeCandidateRenewedDevice({ ...current, expected: principal, confirmsRemoval: true });
            expect(localStorage.getItem(marker)).toBeNull();
            expect(isKindeAccountLocalFitnessClear(owner, 1)).toBe(false);
            expect(isKindeAccountLocalFitnessClear(owner, 3)).toBe(true);
            expect(localStorage.getItem(draft)).toBeNull();
            const vault = await createAndMigrateVault(owner);
            vault.release();
            await set(archive, 'new-ciphertext-witness');
            await expect(finalizeKindeCandidateHealthLocalErasure({ ...first, expected })).rejects.toThrow();
            await expect(withdrawKindeCandidateHealthConsent({ ...first, expected,
                confirmsErasure: true })).rejects.toThrow();
            expect(await get(archive)).toBe('new-ciphertext-witness');
            await prepareKindeCandidateRenewedDevice({ ...current, expected: principal, confirmsRemoval: true });
            expect(await get(archive)).toBe('new-ciphertext-witness');
            const withdrawn = await withdrawKindeCandidateHealthConsent({ ...current,
                expected: principal, confirmsErasure: true });
            expect(withdrawn.kind).toBe('withdrawal-recorded');
            expect(localStorage.getItem(marker)).toBe('withdrawn:3');
            expect(isKindeAccountLocalFitnessClear(owner, 3)).toBe(false);
        } finally {
            f.close();
            lockVault(owner);
            await Promise.all([archive, other, deviceVaultKeyId(owner), vaultControlMirrorId(owner)].map(key => del(key)));
        }
    });
});
