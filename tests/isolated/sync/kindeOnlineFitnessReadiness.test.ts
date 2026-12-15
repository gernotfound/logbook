import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'idb-keyval';
import { uid, owner, principal, firstPartySession, bootstrapMocks } from './kindeOwnerBootstrapFixture';
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { hashSessionSecret } from '../../../cloudflare/auth/session-gate.mjs';
import { withKindeOnlineFitnessReadiness, submitKindeOnlineDomainIntent } from '../../../src/lib/auth/kindeOnlineFitnessReadiness';
import { isVaultUnlocked } from '../../../src/lib/sync/secureArchiveSession';
import { authenticatedIdentitySource } from '../../../src/lib/sync/authenticatedIdentitySource';
import { openKindeOnlineFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';

const schema = readFileSync(new URL('../../../cloudflare/api/online-session/schema.sql', import.meta.url), 'utf8');
type Fixture = Awaited<ReturnType<typeof createCloudKeyHttpFixture>>;
const editBase = async (f: Fixture, revision: number) => ({
    revision, recoveryGeneration: 2, sessionWitness: await hashSessionSecret(f.sessions.get(uid).csrf),
});

async function switched(f: Fixture) {
    await f.consent(uid);
    f.sqlite.exec(schema);
    expect((await f.call(uid, '/v1/cloud-key/sync')).response.status).toBe(200);
    const session = f.sessions.get(uid);
    const result = await f.call(uid, '/v1/sync/online/convert/finish', { body: {
        conversionId: '0123456789abcdef0123456789abcdef', expectedRevision: 0,
        expectedFenceEpoch: 1, consentRevision: 1, expectedRecoveryGeneration: 2,
        sessionWitness: await hashSessionSecret(session.csrf), documentCount: 0,
    } });
    expect(result.response.status).toBe(200);
    expect(result.body.outcome).toBe('committed');
}

describe('authenticated online readiness, before runtime integration', () => {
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

    it('does not switch a P3 owner or fabricate an empty V6 archive on denial', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await f.consent(uid);
            f.sqlite.exec(schema);
            const client = firstPartySession(f, (_path, _init, response) => response);
            const visit = vi.fn();
            await expect(withKindeOnlineFitnessReadiness({ ...client, expected: principal }, visit)).rejects.toThrow();
            expect(visit).not.toHaveBeenCalled();
            expect(await get('logbook:v2:' + owner)).toBeUndefined();
            expect(f.count('online_conversion_receipts', uid)).toBe(0);
            expect(isVaultUnlocked(owner)).toBe(false);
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
            expect(guard).toHaveBeenCalledWith(expect.objectContaining({ owner, consentRevision: 1 }));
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
