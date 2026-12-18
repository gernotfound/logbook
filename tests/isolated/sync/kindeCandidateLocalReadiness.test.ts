import 'fake-indexeddb/auto';
import { clear, get } from 'idb-keyval';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../fixtures/accountReplica/accountClient', () => {
    throw Error('Kinde readiness must not initialize the Account account runtime');
});
const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({
    getCachedCatalog: catalogSource.read,
}));

import api from '../../cloudflare/retired-document-api-fixture.mjs';
import kinde from '../../../cloudflare/auth/kinde-http-worker.mjs';
import { routeCandidateFirstPartyApi } from '../../../cloudflare/first-party-api-candidate.mjs';
import { createCloudKeyHttpFixture, ORIGIN } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { withKindeCandidateLocalReadiness } from '../../../src/lib/auth/kindeCandidateLocalReadiness';
import { prepareKindeCandidateOwner } from '../../../src/lib/sync/kindeCandidateOwnerBootstrap';
import * as ownerBootstrap from '../../../src/lib/sync/kindeCandidateOwnerBootstrap';
import { commitDomainOperations } from '../../../src/lib/sync/localDomainCommit';
import { hydrateKindeCandidateArchive } from '../../../src/lib/sync/kindeCandidateArchiveHydration';
import { hydrateLocal } from '../../../src/lib/sync/localCloudHydration';
import { KindeCandidateBoundaryError } from '../../../src/lib/auth/kindeCandidateClient';
import { authenticatedIdentitySource } from '../../../src/lib/sync/authenticatedIdentitySource';
import { isVaultUnlocked, lockAllVaults, readVaultControl, unlockVaultForOwner } from '../../../src/lib/sync/secureArchiveSession';
import { updateArchiveRecord } from '../../../src/lib/sync/secureArchiveRepository';
import type { LocalEnvelope } from '../../../src/lib/sync/localEnvelopeValidation';
import { readLocal } from '../../../src/lib/sync/localArchiveBootstrap';
import { createKindeArchiveContinuity } from '../../../src/lib/sync/kindeArchiveContinuity';

const uid = 'k_' + 'R'.repeat(43);
const otherUid = 'k_' + 'S'.repeat(43);
const owner = 'user:' + uid;
const expected = { uid, fenceEpoch: 1, healthConsentRevision: 1 };
const catalog = {
    manifest: { version: 'cf05-local-readiness', updatedAt: '2026-11-20T00:00:00.000Z',
        schemaVersion: 1, docRefs: { exercises: 'fixture/e', foods: 'fixture/f' },
        itemCounts: { exercises: 0, foods: 0 } },
    exercises: [], foods: [], cachedAt: 0,
};
type Fixture = Awaited<ReturnType<typeof createCloudKeyHttpFixture>>;

function browser(fixture: Fixture, account: string = uid) {
    const session = fixture.sessions.get(account);
    if (!session) throw Error('No test session');
    let csrfCookie = '__Host-logbook_csrf=' + session.csrf;
    const paths: string[] = [];
    const send: typeof fetch = async (input, init) => {
        const path = String(input);
        paths.push(path);
        const headers = new Headers(init?.headers);
        headers.set('origin', ORIGIN);
        headers.set('sec-fetch-site', 'same-origin');
        headers.set('cookie', session.cookies);
        const env = { ...fixture.env, APP_ORIGIN: ORIGIN };
        return routeCandidateFirstPartyApi(new Request(ORIGIN + path, {
            ...init, headers,
        }), {
            APP_ORIGIN: ORIGIN,
            KINDE_HTTP: { fetch: (request: Request) => kinde.fetch(request, env) },
            D1_API: { fetch: (request: Request) => api.fetch(request, env) },
        });
    };
    return {
        send, paths,
        browserCookies: () => csrfCookie,
        stillCurrent: () => true,
        replaceCookie: () => { csrfCookie = '__Host-logbook_csrf=' + 'Z'.repeat(43); },
    };
}

beforeEach(async () => {
    lockAllVaults();
    await clear();
    localStorage.clear();
    catalogSource.read.mockReset().mockResolvedValue(catalog);
    vi.stubGlobal('navigator', { locks: {
        request: async (_name: string, _opts: unknown, work: () => Promise<unknown>) => work(),
    } });
});
afterEach(() => {
    lockAllVaults();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('CF-05 Kinde candidate local readiness is only a short-lived scope', () => {
    it('opens only after trusted consent, D1 hydration and replica ACK; never installs a global owner', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const observed = await withKindeCandidateLocalReadiness({
                ...client, expected,
            }, async ready => {
                expect(ready.owner).toBe(owner);
                expect(ready.access.principal).toEqual(expected);
                expect(ready.isCurrent()).toBe(true);
                expect(isVaultUnlocked(owner)).toBe(true);
                expect(authenticatedIdentitySource.hasReader()).toBe(false);
                const local = await readLocal(owner);
                expect(local?.pending).toEqual([]);
                expect(local?.replica?.slot).toBe(local?.actorId);
                return local?.replica?.replicaId;
            });
            expect(observed).toBeTypeOf('string');
            expect(isVaultUnlocked(owner)).toBe(false);
            expect(authenticatedIdentitySource.readUid()).toBeNull();
            expect(fixture.count('sync_replicas', uid)).toBe(1);
            expect(client.paths).toContain('/v1/consent/status');
            expect(client.paths).toContain('/v1/sync/replica/claim');
        } finally {
            fixture.close();
        }
    });

    it('reopens an unchanged authenticated archive without a scan, but reconciles a later durable edit', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const continuity = createKindeArchiveContinuity();
            const open = () => withKindeCandidateLocalReadiness({ ...client, expected, continuity },
                async ready => structuredClone(ready.local));
            const initial = await open(); // first claim must establish its own new frontier
            expect(fixture.count('sync_replicas', uid)).toBe(1);
            expect(continuity.peek()).not.toBeNull();
            expect(isVaultUnlocked(owner)).toBe(false);
            const before = await get('logbook:v2:' + owner);
            client.paths.length = 0;
            expect(await open()).toEqual(initial);
            expect(client.paths).toEqual([
                '/v1/consent/status', '/v1/sync/control', '/v1/cloud-key/sync', '/v1/consent/status',
            ]);
            expect(await get('logbook:v2:' + owner)).toBe(before);
            expect(isVaultUnlocked(owner)).toBe(false);

            // A real membership mutation advances the primary control without
            // changing this browser's archive or consent.
            const claim = await fixture.call(uid, '/v1/sync/replica/claim', { body: {
                mutationId: 'second-replica-test-0001', expectedRevision: continuity.peek()!.checkpointRevision,
                expectedFenceEpoch: expected.fenceEpoch, consentRevision: expected.healthConsentRevision,
                candidateReplicaId: 'second-synthetic-device', currentReplica: null, checkpointClock: {},
            } });
            expect(claim.response.status).toBe(200);
            client.paths.length = 0;
            await open();
            expect(client.paths).toContain('/v1/sync/scan');
            expect(fixture.count('sync_replicas', uid)).toBe(2);

            // Exercise a sealed/reopened *disposable* Recovery registry. The
            // application revision and the browser cookie remain unchanged.
            const revision = continuity.peek()!.checkpointRevision;
            fixture.registry.exec("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1");
            fixture.registry.exec("UPDATE recovery_control SET mode='open',generation=4 WHERE singleton=1");
            client.paths.length = 0;
            await open();
            expect(client.paths).toContain('/v1/sync/scan');
            expect(continuity.peek()).toMatchObject({ recoveryGeneration: 4, checkpointRevision: revision });

            const grant = await unlockVaultForOwner(owner);
            try {
                await commitDomainOperations(owner, { type: 'profile.patch', patch: { height: '191' } }, initial.data);
            } finally { grant.release(); }
            client.paths.length = 0;
            const updated = await open();
            expect(updated.data.profile?.height).toBe('191');
            expect(updated.pending).toEqual([]);
            expect(client.paths).toContain('/v1/sync/scan');
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            expect(continuity.peek()).not.toBeNull();
            client.paths.length = 0;
            expect(await open()).toEqual(updated);
            expect(client.paths).toEqual([
                '/v1/consent/status', '/v1/sync/control', '/v1/cloud-key/sync', '/v1/consent/status',
            ]);
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            expect(isVaultUnlocked(owner)).toBe(false);
        } finally { fixture.close(); }
    });

    it('does not fall back on a failed trusted continuity check', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const continuity = createKindeArchiveContinuity();
            const open = () => withKindeCandidateLocalReadiness({ ...client, expected, continuity },
                async ready => ready.local.revision);
            await open();
            await open();
            expect(continuity.peek()).not.toBeNull();
            const paths: string[] = [];
            const send: typeof fetch = async (input, init) => {
                paths.push(String(input));
                if (String(input) === '/v1/sync/control') return Response.json({ error: 'rate-limited' }, { status: 429 });
                return client.send(input, init);
            };
            const visit = vi.fn();
            await expect(withKindeCandidateLocalReadiness({ ...client, expected, continuity, send }, visit))
                .rejects.toMatchObject({ status: 429 });
            expect(paths).toEqual(['/v1/consent/status', '/v1/sync/control']);
            expect(visit).not.toHaveBeenCalled();
            expect(continuity.peek()).toBeNull();
            expect(isVaultUnlocked(owner)).toBe(false);

            await open();
            expect(continuity.peek()).not.toBeNull();
            const before = await get('logbook:v2:' + owner);
            const wrongKey: typeof fetch = async (input, init) => {
                const response = await client.send(input, init);
                if (String(input) !== '/v1/cloud-key/sync') return response;
                const body = await response.json();
                // Preserve the actual padded base64 contract and change one bit.
                // A malformed encoding would fail before the continuity digest check.
                const key = Uint8Array.from(atob(body.key), char => char.charCodeAt(0));
                key[0] ^= 1;
                const wrong = btoa(String.fromCharCode(...key));
                key.fill(0);
                return Response.json({ ...body, key: wrong }, { headers: { 'Cache-Control': 'no-store' } });
            };
            client.paths.length = 0;
            await expect(withKindeCandidateLocalReadiness({ ...client, expected, continuity, send: wrongKey }, visit))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(client.paths).not.toContain('/v1/sync/scan');
            expect(visit).not.toHaveBeenCalled();
            expect(await get('logbook:v2:' + owner)).toBe(before);
            expect(continuity.peek()).toBeNull();
            expect(isVaultUnlocked(owner)).toBe(false);
        } finally { fixture.close(); }
    });

    it('does not publish readiness if another writer appends a journal during the final trusted access', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const prepare = ownerBootstrap.prepareKindeCandidateOwner;
            let prepared = false;
            vi.spyOn(ownerBootstrap, 'prepareKindeCandidateOwner').mockImplementation(async options => {
                const result = await prepare(options);
                prepared = true;
                return result;
            });
            let interveningBytes: unknown;
            const send: typeof fetch = async (input, init) => {
                const result = await client.send(input, init);
                if (prepared && String(input) === '/v1/consent/status' && interveningBytes === undefined) {
                    const local = (await readLocal(owner))!;
                    const edit = await commitDomainOperations(owner,
                        { type: 'profile.patch', patch: { height: '191' } }, local.data);
                    expect(edit.operations.length).toBeGreaterThan(0);
                    interveningBytes = await get('logbook:v2:' + owner);
                }
                return result;
            };
            const visit = vi.fn();
            await expect(withKindeCandidateLocalReadiness({ ...client, send, expected }, visit))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(interveningBytes).toMatch(/^tlb-sealed:v1:/);
            expect(visit).not.toHaveBeenCalled();
            expect(await get('logbook:v2:' + owner)).toBe(interveningBytes);
            expect(fixture.count('sync_receipts', uid)).toBe(0);
            expect(isVaultUnlocked(owner)).toBe(false);
            const grant = await unlockVaultForOwner(owner);
            try {
                const local = (await readLocal(owner))!;
                expect(local.data.profile?.height).toBe('191');
                expect(local.pending.length).toBeGreaterThan(0);
            } finally { grant.release(); }
        } finally { fixture.close(); }
    });

    it('rejects revoked local fitness without network activity or vault provisioning', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            const client = browser(fixture);
            localStorage.setItem('logbook:v2:' + owner + ':health-consent-withdrawal', 'pending:1');
            const visited = vi.fn();
            await expect(withKindeCandidateLocalReadiness({
                ...client, expected,
            }, visited)).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(client.paths).toEqual([]);
            expect(visited).not.toHaveBeenCalled();
            expect(readVaultControl(owner)).toBeNull();
        } finally {
            fixture.close();
        }
    });

    it('revokes readiness on cookie replacement even if the UID is unchanged', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            await expect(withKindeCandidateLocalReadiness({
                ...client, expected,
            }, async ready => {
                client.replaceCookie();
                expect(ready.isCurrent()).toBe(false);
                return 'not-authorized';
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(isVaultUnlocked(owner)).toBe(false);
        } finally {
            fixture.close();
        }
    });

    it('does not retain an unlocked vault when the consumer fails or consent is withdrawn mid-scope', async () => {
        const fixture = await createCloudKeyHttpFixture([uid, otherUid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            await expect(withKindeCandidateLocalReadiness({
                ...client, expected,
            }, async () => {
                throw new Error('Synthetic caller failure');
            })).rejects.toThrow('Synthetic caller failure');
            expect(isVaultUnlocked(owner)).toBe(false);

            await expect(withKindeCandidateLocalReadiness({
                ...client, expected,
            }, async ready => {
                localStorage.setItem('logbook:v2:' + owner + ':health-consent-withdrawal', 'pending:1');
                expect(ready.isCurrent()).toBe(false);
                return 'not-authorized';
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(isVaultUnlocked(owner)).toBe(false);
        } finally {
            fixture.close();
        }
    });

    it('refuses a concurrent authenticated provider before touching any cloud or vault state', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const dispose = authenticatedIdentitySource.install(() => ({ uid: otherUid }));
        try {
            const client = browser(fixture);
            const visit = vi.fn();
            await expect(withKindeCandidateLocalReadiness({
                ...client, expected,
            }, visit)).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(client.paths).toEqual([]);
            expect(visit).not.toHaveBeenCalled();
            expect(readVaultControl(owner)).toBeNull();
        } finally {
            dispose();
            fixture.close();
        }
        expect(authenticatedIdentitySource.hasReader()).toBe(false);
    });

    it('rejects an authenticated different UID before publishing local readiness', async () => {
        const fixture = await createCloudKeyHttpFixture([uid, otherUid]);
        try {
            await fixture.consent(otherUid);
            const client = browser(fixture, otherUid);
            const visited = vi.fn();
            await expect(withKindeCandidateLocalReadiness({
                ...client, expected,
            }, visited)).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(visited).not.toHaveBeenCalled();
            expect(isVaultUnlocked(owner)).toBe(false);
            expect(readVaultControl(owner)).toBeNull();
        } finally {
            fixture.close();
        }
    });
    it('refuses unfinished guest imports before ordinary hydration and preserves the encrypted account archive', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            await withKindeCandidateLocalReadiness({
                ...client, expected,
            }, async () => undefined);
            const grant = await unlockVaultForOwner(owner, () => true);
            try {
                await updateArchiveRecord<LocalEnvelope>(owner, current => {
                    if (!current) throw new Error('Account vault missing');
                    return {
                        ...current,
                        guestKindeImport: {
                            format: 1, uid, intentId: 'a'.repeat(32),
                            sourceDigest: 'b'.repeat(64), guestGeneration: 'c'.repeat(32),
                            consentRevision: 1, importedAt: '2026-12-04T10:00:00.000Z',
                        },
                        revision: current.revision + 1,
                    };
                });
            } finally { grant.release(); }
            const encrypted = await get('logbook:v2:' + owner);
            const precedingSync = client.paths.filter(path => path.startsWith('/v1/sync/'));
            await expect(prepareKindeCandidateOwner({
                ...client, expected, drainPendingJournal: false, retainDeviceVault: false,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            // A direct hydration caller must respect the same boundary.
            const hydrationGrant = await unlockVaultForOwner(owner);
            try {
                await expect(hydrateKindeCandidateArchive({
                    ...client, expected,
                })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
                const local = (await readLocal(owner))!;
                await expect(hydrateLocal(owner, local.data, [], new Map(), 'all',
                    () => true, {
                        consentRevision: local.consentRevision!, localRevision: local.revision,
                    })).rejects.toThrow('Import guest non finalizzato');
                await expect(hydrateLocal(owner, local.data, [], new Map(), 'all',
                    () => true)).rejects.toThrow('Import guest non finalizzato');
            } finally { hydrationGrant.release(); }
            const visit = vi.fn();
            await expect(withKindeCandidateLocalReadiness({
                ...client, expected,
            }, visit)).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(visit).not.toHaveBeenCalled();
            expect(client.paths.filter(path => path.startsWith('/v1/sync/'))).toEqual(precedingSync);
            expect(await get('logbook:v2:' + owner)).toBe(encrypted);
            expect(isVaultUnlocked(owner)).toBe(false);
        } finally {
            fixture.close();
        }
    });

});
