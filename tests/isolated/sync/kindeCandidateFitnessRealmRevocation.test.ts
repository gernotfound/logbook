import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../fixtures/accountReplica/accountClient', () => {
    throw Error('Kinde realm must not load Account');
});
const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({
    getCachedCatalog: catalogSource.read,
}));
import { get } from 'idb-keyval';
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { openKindeCandidateFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { KindeCandidateBoundaryError } from '../../../src/lib/auth/kindeCandidateClient';
import { authenticatedIdentitySource } from '../../../src/lib/sync/authenticatedIdentitySource';
import { isVaultUnlocked, unlockVaultForOwner } from '../../../src/lib/sync/secureArchiveSession';
import { readLocal } from '../../../src/lib/sync/localArchiveBootstrap';
import { isKindeCandidateReloadCurrent, verifyKindeCandidateReload } from '../../../src/lib/sync/kindeCandidateReloadFence';
import { registerKindeCandidateFitnessRealmTestSetup, uid, otherUid, owner, expected, browser } from './kindeCandidateFitnessRealmFixture';

let online: boolean;
registerKindeCandidateFitnessRealmTestSetup(catalogSource, () => online, () => { online = true; });

describe('Kinde fitness realm: cross-device revocation, retries and PWA reload', () => {
    it('preserves the encrypted edit when consent was revoked on another device before reconnect', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
            client.interruptNextDelivery();
            await expect(realm.submit({ type: 'profile.patch', patch: { height: '181' } }))
                .resolves.toMatchObject({ kind: 'local-pending' });
            const sealed = await get('logbook:v2:' + owner);
            online = false;
            expect(realm.snapshot()).toBeNull();
            await fixture.withdraw(uid);
            online = true;
            await expect(realm.refresh()).rejects.toThrow();
            expect(realm.snapshot()).toBeNull();
            expect(await get('logbook:v2:' + owner)).toBe(sealed);
            expect(client.paths).not.toContain('/v1/sync/commit');
            expect(fixture.count('sync_receipts', uid)).toBe(0);
            expect(isVaultUnlocked(owner)).toBe(false);
            realm.close();
        } finally { fixture.close(); }
    });

    it('opens a read-only snapshot, commits a domain intent with one verified D1 receipt, and closes without leaking a DEK', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
            expect(realm.isCurrent()).toBe(true);
            expect(realm.snapshot()).toMatchObject({ owner, principal: expected });
            expect(isVaultUnlocked(owner)).toBe(false);
            expect(authenticatedIdentitySource.hasReader()).toBe(false);

            // Returned data is a copy, not a mutable reference to the
            // realm's authorized snapshot.
            const loose = realm.snapshot()!;
            loose.data.profile = { ...(loose.data.profile ?? {}), height: '999' };
            expect(realm.snapshot()?.data.profile?.height).not.toBe('999');

            await expect(realm.submit({
                type: 'profile.patch', patch: { height: '181' },
            })).resolves.toMatchObject({ kind: 'cloud-acknowledged' });
            expect(realm.snapshot()?.data.profile?.height).toBe('181');
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            expect(await get<string>('logbook:v2:' + owner)).toMatch(/^tlb-sealed:v1:/);
            expect(isVaultUnlocked(owner)).toBe(false);
            expect(authenticatedIdentitySource.readUid()).toBeNull();
            realm.close();
            expect(realm.snapshot()).toBeNull();
            await expect(realm.submit({ type: 'profile.patch', patch: { height: '182' } }))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(fixture.count('sync_receipts', uid)).toBe(1);
        } finally {
            fixture.close();
        }
    });

    it('invalidates owner data and refuses any write on CSRF rotation, withdrawal marker or cancelled generation', async () => {
        const fixture = await createCloudKeyHttpFixture([uid, otherUid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
            expect(realm.snapshot()).not.toBeNull();
            client.rotate();
            expect(realm.isCurrent()).toBe(false);
            expect(realm.snapshot()).toBeNull();
            const before = client.paths.length;
            await expect(realm.submit({ type: 'profile.patch', patch: { height: '188' } }))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(client.paths).toHaveLength(before);
            realm.close();

            const second = browser(fixture);
            const revoked = await openKindeCandidateFitnessRealm({ ...second, expected });
            localStorage.setItem('logbook:v2:' + owner + ':health-consent-withdrawal', 'pending:1');
            expect(revoked.snapshot()).toBeNull();
            await expect(revoked.refresh()).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(fixture.count('sync_receipts', uid)).toBe(0);
            revoked.close();

            localStorage.removeItem('logbook:v2:' + owner + ':health-consent-withdrawal');
            const cancelled = browser(fixture);
            cancelled.stop();
            await expect(openKindeCandidateFitnessRealm({ ...cancelled, expected }))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(authenticatedIdentitySource.readUid()).toBeNull();
            expect(fixture.count('sync_documents', otherUid)).toBe(0);
        } finally {
            fixture.close();
        }
    });

    it('never associates another authenticated Kinde session with the requested owner', async () => {
        const fixture = await createCloudKeyHttpFixture([uid, otherUid]);
        try {
            await fixture.consent(uid);
            const foreign = browser(fixture, otherUid);
            await expect(openKindeCandidateFitnessRealm({
                ...foreign, expected,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(foreign.paths).toContain('/v1/consent/status');
            expect(await get('logbook:v2:' + owner)).toBeUndefined();
            expect(fixture.count('sync_documents', uid)).toBe(0);
            expect(fixture.count('sync_documents', otherUid)).toBe(0);
            expect(authenticatedIdentitySource.readUid()).toBeNull();
            expect(isVaultUnlocked(owner)).toBe(false);
        } finally {
            fixture.close();
        }
    });

    it('recovers a response lost AFTER D1 commit immediately and keeps subsequent refresh idempotent', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            let lost = false;
            const send: typeof fetch = async (input, init) => {
                if (String(input) === '/v1/sync/commit' && !lost) {
                    lost = true;
                    const committed = await client.send(input, init);
                    expect(committed.ok).toBe(true);
                    throw new TypeError('synthetic response lost after commit');
                }
                return client.send(input, init);
            };
            const realm = await openKindeCandidateFitnessRealm({ ...client, send, expected });
            const outcome = await realm.submit({
                type: 'profile.patch', patch: { height: '193' },
            });
            // The existing receipt bridge may immediately reconcile this
            // already-committed batch. That verified ACK is stronger than
            // artificially forcing a pending state for the UI.
            expect(outcome).toMatchObject({ kind: 'cloud-acknowledged', operations: 1 });
            expect(realm.snapshot()?.data.profile?.height).toBe('193');
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            expect(isVaultUnlocked(owner)).toBe(false);
            const reconciled = await realm.refresh();
            expect(reconciled.data.profile?.height).toBe('193');
            expect(realm.snapshot()?.data.profile?.height).toBe('193');
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            const grant = await unlockVaultForOwner(owner);
            try {
                const local = await readLocal(owner);
                expect(local?.pending).toHaveLength(0);
                expect(local?.data.profile?.height).toBe('193');
                expect(local?.cloudflareDelivery).toBeUndefined();
            } finally {
                grant.release();
            }
            expect(isVaultUnlocked(owner)).toBe(false);
            realm.close();
        } finally {
            fixture.close();
        }
    });

    it('blocks stale plaintext after a lost response and recovers exactly the pending ciphertext on fresh trusted scope', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            let lost = false;
            const send: typeof fetch = async (input, init) => {
                if (String(input) === '/v1/sync/commit' && !lost) {
                    lost = true;
                    throw new TypeError('synthetic transport loss');
                }
                return client.send(input, init);
            };
            const realm = await openKindeCandidateFitnessRealm({ ...client, send, expected });
            const outcome = await realm.submit({
                type: 'profile.patch', patch: { height: '192' },
            });
            expect(outcome).toMatchObject({ kind: 'local-pending', pendingCount: 1 });
            expect(realm.snapshot()).toBeNull();
            expect(isVaultUnlocked(owner)).toBe(false);
            expect(await get<string>('logbook:v2:' + owner)).toMatch(/^tlb-sealed:v1:/);

            const grant = await unlockVaultForOwner(owner);
            try {
                const local = await readLocal(owner);
                expect(local?.pending).toHaveLength(1);
                expect(local?.data.profile?.height).toBe('192');
                expect(local?.cloudflareDelivery).toBeDefined();
            } finally {
                grant.release();
            }
            expect(fixture.count('sync_receipts', uid)).toBe(0);
            const reconciled = await realm.refresh();
            expect(reconciled.data.profile?.height).toBe('192');
            expect(realm.snapshot()?.data.profile?.height).toBe('192');
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            expect(isVaultUnlocked(owner)).toBe(false);
            realm.close();

            const resumed = await openKindeCandidateFitnessRealm({ ...client, expected });
            expect(resumed.snapshot()?.data.profile?.height).toBe('192');
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            expect(isVaultUnlocked(owner)).toBe(false);
            resumed.close();
        } finally {
            fixture.close();
        }
    });
    it('fences PWA reload until the Kinde owner journal is durable and refuses rotated sessions', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            let entered!: () => void;
            let releaseCommit!: () => void;
            const enteredCommit = new Promise<void>(resolve => { entered = resolve; });
            const heldCommit = new Promise<void>(resolve => { releaseCommit = resolve; });
            const send: typeof fetch = async (input, init) => {
                if (String(input) === '/v1/sync/commit') {
                    entered();
                    await heldCommit;
                }
                return client.send(input, init);
            };
            const realm = await openKindeCandidateFitnessRealm({ ...client, send, expected });
            try {
                const before = await verifyKindeCandidateReload();
                expect(isKindeCandidateReloadCurrent(before)).toBe(true);
                // The independent Kinde realm must not need a legacy Account
                // reader or leave a DEK available to pass the reload check.
                expect(authenticatedIdentitySource.readUid()).toBeNull();
                expect(isVaultUnlocked(owner)).toBe(false);

                const saving = realm.submit({ type: 'profile.patch', patch: { height: '181' } });
                await enteredCommit;
                expect(isKindeCandidateReloadCurrent(before)).toBe(false);
                await expect(verifyKindeCandidateReload()).rejects.toThrow();
                releaseCommit();
                expect(await saving).toMatchObject({ kind: 'cloud-acknowledged', operations: 1 });
                expect(fixture.count('sync_receipts', uid)).toBe(1);
                expect(isVaultUnlocked(owner)).toBe(false);

                const after = await verifyKindeCandidateReload();
                expect(isKindeCandidateReloadCurrent(after)).toBe(true);
                expect(isVaultUnlocked(owner)).toBe(false);
                const ciphertext = await get<string>('logbook:v2:' + owner);
                expect(ciphertext).toMatch(/^tlb-sealed:v1:/);

                // An online intent whose delivery is interrupted must remain
                // durable before the PWA is allowed to switch builds.
                client.interruptNextDelivery();
                const interrupted = await realm.submit({ type: 'profile.patch', patch: { height: '183' } });
                expect(interrupted).toMatchObject({ kind: 'local-pending', pendingCount: 1 });
                online = false;
                expect(fixture.count('sync_receipts', uid)).toBe(1);
                const pendingCiphertext = await get<string>('logbook:v2:' + owner);
                expect(pendingCiphertext).toMatch(/^tlb-sealed:v1:/);
                expect(pendingCiphertext).not.toBe(ciphertext);
                await expect(verifyKindeCandidateReload()).resolves.toEqual(expect.any(Number));
                expect(isVaultUnlocked(owner)).toBe(false);

                online = true;
                expect(realm.snapshot()).toBeNull();
                expect((await realm.refresh()).data.profile?.height).toBe('183');
                expect(fixture.count('sync_receipts', uid)).toBe(2);

                client.rotate();
                expect(isKindeCandidateReloadCurrent(after)).toBe(false);
                await expect(verifyKindeCandidateReload()).rejects.toThrow();
                expect(await get<string>('logbook:v2:' + owner)).toMatch(/^tlb-sealed:v1:/);
                expect(fixture.count('sync_receipts', uid)).toBe(2);
            } finally { realm.close(); }
            expect(isKindeCandidateReloadCurrent(await verifyKindeCandidateReload())).toBe(true);
        } finally { fixture.close(); }
    });

});
