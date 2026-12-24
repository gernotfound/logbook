import 'fake-indexeddb/auto';
import { clear } from 'idb-keyval';
import { afterEach, beforeEach, expect, vi } from 'vitest';

const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({ getCachedCatalog: catalogSource.read }));

import api from '../../../cloudflare/api/worker.mjs';
import kinde from '../../../cloudflare/auth/kinde-http-worker.mjs';
import { routeCandidateFirstPartyApi } from '../../../cloudflare/first-party-api-candidate.mjs';
import { hashSessionSecret } from '../../../cloudflare/auth/session-gate.mjs';
import { createCloudKeyHttpFixture, ORIGIN } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';

export const uid = 'k_' + 'A'.repeat(43);
export const owner = 'user:' + uid;
export const principal = { uid, fenceEpoch: 1, healthConsentRevision: 1 };
const catalog = {
    manifest: { version: 'bootstrap-synthetic', updatedAt: '2026-11-18T00:00:00.000Z',
        schemaVersion: 1, docRefs: { exercises: 'fixture/e', foods: 'fixture/f' },
        itemCounts: { exercises: 0, foods: 0 } },
    exercises: [], foods: [], cachedAt: 0,
};

export type Fixture = Awaited<ReturnType<typeof createCloudKeyHttpFixture>>;
export function firstPartySession(fixture: Fixture, observe: (path: string, init: RequestInit | undefined,
    response: Response) => Response | Promise<Response>, accountUid = uid) {
    const session = fixture.sessions.get(accountUid);
    const browserCookies = () => '__Host-logbook_csrf=' + session.csrf;
    const send: typeof fetch = async (input, init) => {
        const path = String(input);
        const env = { ...fixture.env, APP_ORIGIN: ORIGIN };
        const headers = new Headers(init?.headers);
        headers.set('origin', ORIGIN);
        headers.set('sec-fetch-site', 'same-origin');
        headers.set('cookie', session.cookies);
        const response = await routeCandidateFirstPartyApi(new Request(ORIGIN + path, {
            ...init, headers,
        }), {
            APP_ORIGIN: ORIGIN,
            KINDE_HTTP: { fetch: (request: Request) => kinde.fetch(request, env) },
            D1_API: { fetch: (request: Request) => api.fetch(request, env) },
        });
        return observe(path, init, response);
    };
    return { send, browserCookies, stillCurrent: () => true };
}

export const editBase = async (f: Fixture, revision: number) => ({
    revision, recoveryGeneration: 2, sessionWitness: await hashSessionSecret(f.sessions.get(uid).csrf),
});

/** Consent, key and conversion of an empty account to the online protocol. */
export async function switchedAccount(f: Fixture, accountUid = uid) {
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

/** One lock holder at a time, as in the browser: editors of the same account must wait or give up. */
export function serializeAccountLocks(): void {
    const held = new Set<string>();
    vi.stubGlobal('navigator', { onLine: true, locks: {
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
}

/** Aborts the real transaction of the first archive write that follows a change of the device marker. */
export function abortMarkedArchiveWrite(slot: string, before: string | null) {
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

beforeEach(async () => {
    await clear();
    lockAllVaults();
    localStorage.clear();
    vi.resetAllMocks();
    vi.stubGlobal('navigator', { locks: {
        request: async (_name: string, _options: unknown, callback: () => Promise<unknown>) => callback(),
    } });
    catalogSource.read.mockResolvedValue(catalog);
});
afterEach(() => {
    lockAllVaults();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

