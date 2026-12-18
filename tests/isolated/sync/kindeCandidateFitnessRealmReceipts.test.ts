import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../fixtures/accountReplica/accountClient', () => {
    throw Error('Kinde realm must not load Account');
});
const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({
    getCachedCatalog: catalogSource.read,
}));
import { clear, get } from 'idb-keyval';
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { openKindeCandidateFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { KindeCandidateBoundaryError } from '../../../src/lib/auth/kindeCandidateClient';
import { authenticatedIdentitySource } from '../../../src/lib/sync/authenticatedIdentitySource';
import { isVaultUnlocked, lockAllVaults, vaultControlKey } from '../../../src/lib/sync/secureArchiveSession';
import { beginLocalPurge } from '../../../src/lib/sync/localPurgeFence';
import { registerKindeCandidateFitnessRealmTestSetup, uid, owner, expected, catalog, browser } from './kindeCandidateFitnessRealmFixture';

let online: boolean;
registerKindeCandidateFitnessRealmTestSetup(catalogSource, () => online, () => { online = true; });

describe('Kinde fitness realm: lost receipts and session-expiry fences', () => {
    it('preserves a durable local save when the network drops after D1 records its receipt', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            let cutOnCommit = false;
            const send: typeof fetch = async (input, init) => {
                if (!online) throw new TypeError('synthetic offline transport');
                const response = await client.send(input, init);
                if (cutOnCommit && String(input) === '/v1/sync/commit') {
                    expect(response.ok).toBe(true);
                    cutOnCommit = false;
                    online = false;
                    throw new TypeError('synthetic lost commit reply');
                }
                return response;
            };
            const request = { ...client, send, expected };
            const realm = await openKindeCandidateFitnessRealm(request);
            cutOnCommit = true;
            await expect(realm.submit({ type: 'profile.patch', patch: { height: '186' } }))
                .resolves.toEqual({ kind: 'local-pending', pendingCount: 1 });
            expect(online).toBe(false);
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            expect(realm.isOfflinePendingCurrent()).toBe(true);
            expect(realm.isCurrent()).toBe(false);
            expect(realm.snapshot()).toBeNull();
            expect(isVaultUnlocked(owner)).toBe(false);
            expect(await get('logbook:v2:' + owner)).toMatch(/^tlb-sealed:v1:/);

            // Observing a change to the control retires this proof even if
            // another tab later restores the original metadata.
            const controlKey = vaultControlKey(owner);
            const control = localStorage.getItem(controlKey);
            expect(control).not.toBeNull();
            localStorage.removeItem(controlKey);
            expect(realm.isOfflinePendingCurrent()).toBe(false);
            localStorage.setItem(controlKey, control!);
            expect(realm.isOfflinePendingCurrent()).toBe(false);

            online = true;
            const paths = client.paths.length;
            await expect(realm.submit({ type: 'profile.patch', patch: { neck: '40' } }))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(client.paths).toHaveLength(paths);
            realm.close();
            expect(realm.isOfflinePendingCurrent()).toBe(false);

            const reopened = await openKindeCandidateFitnessRealm(request);
            expect(reopened.snapshot()?.data.profile?.height).toBe('186');
            expect(reopened.snapshot()?.data.profile?.neck).not.toBe('40');
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            expect(client.paths.filter(path => path === '/v1/sync/commit')).toHaveLength(1);
            reopened.close();
        } finally { fixture.close(); }
    });

    it.each(['offline', 'session read unavailable'])(
        'retains a verified D1 ACK when archive readback fails (%s)',
        async failure => {
            const fixture = await createCloudKeyHttpFixture([uid]);
            try {
                await fixture.consent(uid);
                const client = browser(fixture);
                let blockReadiness = false;
                const send: typeof fetch = async (input, init) => {
                    if (blockReadiness && String(input) === '/v1/consent/status') {
                        throw new TypeError('synthetic readback failure');
                    }
                    const response = await client.send(input, init);
                    if (String(input) === '/v1/sync/receipt' && response.ok) {
                        blockReadiness = true;
                        if (failure === 'offline') online = false;
                    }
                    return response;
                };
                const realm = await openKindeCandidateFitnessRealm({ ...client, send, expected });
                await expect(realm.submit({ type: 'profile.patch', patch: { height: '188' } }))
                    .resolves.toEqual({ kind: 'cloud-acknowledged', operations: 1 });
                expect(blockReadiness).toBe(true);
                expect(realm.isConfirmedRefreshCurrent()).toBe(true);
                expect(realm.isOfflinePendingCurrent()).toBe(false);
                expect(realm.isCurrent()).toBe(false);
                expect(realm.snapshot()).toBeNull();
                expect(isVaultUnlocked(owner)).toBe(false);
                expect(await get('logbook:v2:' + owner)).toMatch(/^tlb-sealed:v1:/);

                const calls = client.paths.length;
                await expect(realm.submit({ type: 'profile.patch', patch: { neck: '40' } }))
                    .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
                expect(client.paths).toHaveLength(calls);

                online = true;
                blockReadiness = false;
                await expect(realm.refresh()).resolves.toMatchObject({ data: { profile: { height: '188' } } });
                expect(realm.snapshot()?.data.profile?.neck).not.toBe('40');
                expect(realm.isConfirmedRefreshCurrent()).toBe(false);
                expect(realm.isCurrent()).toBe(true);
                expect(client.paths.filter(path => path === '/v1/sync/commit')).toHaveLength(1);
                expect(fixture.count('sync_receipts', uid)).toBe(1);
                realm.close();
            } finally { fixture.close(); }
        },
    );

    it('does not present a confirmed save across session rotation during archive readback', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            let receiptRead = false;
            const send: typeof fetch = async (input, init) => {
                if (receiptRead && String(input) === '/v1/consent/status') client.rotate();
                const response = await client.send(input, init);
                if (String(input) === '/v1/sync/receipt' && response.ok) receiptRead = true;
                return response;
            };
            const realm = await openKindeCandidateFitnessRealm({ ...client, send, expected });
            await expect(realm.submit({ type: 'profile.patch', patch: { height: '188' } }))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(receiptRead).toBe(true);
            expect(realm.isConfirmedRefreshCurrent()).toBe(false);
            expect(realm.snapshot()).toBeNull();
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            expect(client.paths.filter(path => path === '/v1/sync/commit')).toHaveLength(1);
            expect(isVaultUnlocked(owner)).toBe(false);
            realm.close();
        } finally { fixture.close(); }
    });

    it('applies the deadline again inside IndexedDB after a local writer yields', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const deadline = Date.now() + 60_000;
            fixture.sqlite.prepare('UPDATE auth_sessions SET idle_expires_at_ms=? WHERE uid=?').run(deadline, uid);
            const client = browser(fixture);
            const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
            const before = await get('logbook:v2:' + owner);
            // The first two catalog reads belong to trusted hydration. The
            // third is commitDomainOperations, immediately before IndexedDB.
            let reachedCommit = false;
            catalogSource.read.mockResolvedValueOnce(catalog).mockResolvedValueOnce(catalog)
                .mockImplementationOnce(async () => {
                    reachedCommit = true;
                    vi.spyOn(Date, 'now').mockReturnValue(deadline + 1_000);
                    return catalog;
                });
            await expect(realm.submit({ type: 'profile.patch', patch: { height: '181' } })).rejects.toThrow();
            expect(realm.snapshot()).toBeNull();
            expect(await get('logbook:v2:' + owner)).toBe(before);
            expect(reachedCommit).toBe(true);
            expect(client.paths).not.toContain('/v1/sync/commit');
            expect(isVaultUnlocked(owner)).toBe(false);
            realm.close();
        } finally { fixture.close(); }
    });

    it('refuses a new local commit when connectivity disappears during the catalog await', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
            const before = await get('logbook:v2:' + owner);
            let reachedCommit = false;
            catalogSource.read.mockResolvedValueOnce(catalog).mockResolvedValueOnce(catalog)
                .mockImplementationOnce(async () => {
                    reachedCommit = true;
                    online = false;
                    return catalog;
                });
            await expect(realm.submit({ type: 'profile.patch', patch: { height: '181' } })).rejects.toThrow();
            expect(reachedCommit).toBe(true);
            expect(realm.snapshot()).toBeNull();
            expect(await get('logbook:v2:' + owner)).toBe(before);
            expect(client.paths).not.toContain('/v1/sync/commit');
            expect(fixture.count('sync_receipts', uid)).toBe(0);
            online = true;
            expect(realm.snapshot()).toBeNull();
            expect((await realm.refresh()).data.profile?.height).toBeUndefined();
            realm.close();
        } finally { fixture.close(); }
    });

    it.each([true, false])('withdraws the view and edit witness when local purge starts (online=%s)', async connected => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
            online = connected;
            expect(realm.isCurrent()).toBe(connected);
            if (connected) expect(realm.snapshot()).toMatchObject({ owner });
            else expect(realm.snapshot()).toBeNull();
            const sealed = await get('logbook:v2:' + owner);
            const requests = client.paths.length;

            beginLocalPurge(owner);

            expect(realm.snapshot()).toBeNull();
            expect(realm.isCurrent()).toBe(false);
            await expect(realm.submit({ type: 'profile.patch', patch: { height: '199' } }))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(await get('logbook:v2:' + owner)).toBe(sealed);
            expect(client.paths).toHaveLength(requests);
            expect(fixture.count('sync_receipts', uid)).toBe(0);
            realm.close();
        } finally { fixture.close(); }
    });

    it('does not resurrect a visible realm after its vault control disappears and is restored', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
            try {
                const key = vaultControlKey(owner);
                const control = localStorage.getItem(key)!;
                const bytes = await get('logbook:v2:' + owner);
                const requests = client.paths.length;
                expect(realm.snapshot()).toMatchObject({ owner });
                localStorage.removeItem(key);
                expect(realm.snapshot()).toBeNull();
                localStorage.setItem(key, control);
                expect(realm.isCurrent()).toBe(false);
                expect(realm.snapshot()).toBeNull();
                await expect(realm.submit({ type: 'profile.patch', patch: { height: '199' } }))
                    .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
                expect(client.paths).toHaveLength(requests);
                expect(await get('logbook:v2:' + owner)).toBe(bytes);
                expect(fixture.count('sync_receipts', uid)).toBe(0);
            } finally { realm.close(); }
        } finally { fixture.close(); }
    });

    it('bounds online access by the primary session clock even when the device clock has a fixed offset', async () => {
        for (const offset of [-120_000, 120_000]) {
            const fixture = await createCloudKeyHttpFixture([uid]);
            const realNow = Date.now;
            try {
                await fixture.consent(uid);
                const expiry = realNow() + 30_000;
                fixture.sqlite.prepare('UPDATE auth_sessions SET idle_expires_at_ms=? WHERE uid=?').run(expiry, uid);
                const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
                const client = browser(fixture);
                const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
                const sealed = await get('logbook:v2:' + owner);
                const requests = client.paths.length;
                expect(realm.snapshot()).toMatchObject({ owner });

                clock.mockReturnValue(expiry + offset + 1_000);
                expect(realm.snapshot()).toBeNull();
                await expect(realm.submit({ type: 'profile.patch', patch: { height: '199' } }))
                    .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
                expect(await get('logbook:v2:' + owner)).toBe(sealed);
                expect(client.paths).toHaveLength(requests);
                realm.close();
            } finally {
                vi.restoreAllMocks();
                online = true;
                lockAllVaults();
                await clear();
                localStorage.clear();
                fixture.close();
            }
        }
    });

    it('expires an observed account realm without a browser event, blocking plaintext and writes', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const expiry = Date.now() + 30_000;
            fixture.sqlite.prepare('UPDATE auth_sessions SET idle_expires_at_ms=? WHERE uid=?').run(expiry, uid);
            const client = browser(fixture);
            const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
            const sealed = await get('logbook:v2:' + owner);
            const requests = client.paths.length;
            expect(realm.snapshot()).not.toBeNull();
            vi.spyOn(Date, 'now').mockReturnValue(expiry + 1_000);
            expect(realm.isCurrent()).toBe(false);
            expect(realm.snapshot()).toBeNull();
            await expect(realm.submit({ type: 'profile.patch', patch: { height: '199' } }))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(client.paths).toHaveLength(requests);
            expect(await get('logbook:v2:' + owner)).toBe(sealed);
            expect(fixture.count('sync_receipts', uid)).toBe(0);
            realm.close();
        } finally { fixture.close(); }
    });

    it('expires a Kinde realm when the monotonic clock advances and the wall clock stops', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const expiry = Date.now() + 30_000;
            fixture.sqlite.prepare('UPDATE auth_sessions SET idle_expires_at_ms=? WHERE uid=?').run(expiry, uid);
            const client = browser(fixture);
            const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
            expect(realm.snapshot()).not.toBeNull();
            vi.spyOn(Date, 'now').mockReturnValue(Date.now());
            const oldPerformance = performance.now();
            vi.spyOn(performance, 'now').mockReturnValue(oldPerformance + 60_000);
            expect(realm.snapshot()).toBeNull();
            await expect(realm.submit({ type: 'profile.patch', patch: { height: '199' } }))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            realm.close();
        } finally { fixture.close(); }
    });

    it('rejects an account realm when its trusted session expiry is missing', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const send: typeof fetch = async (input, init) => {
                const response = await client.send(input, init);
                if (String(input) !== '/v1/consent/status') return response;
                const headers = new Headers(response.headers);
                headers.delete('X-Logbook-Session-Expires-At-Ms');
                return new Response(await response.text(), { status: response.status, headers });
            };
            await expect(openKindeCandidateFitnessRealm({ ...client, expected, send }))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(authenticatedIdentitySource.hasReader()).toBe(false);
            expect(isVaultUnlocked(owner)).toBe(false);
        } finally { fixture.close(); }
    });

});
