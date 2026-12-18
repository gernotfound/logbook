import 'fake-indexeddb/auto';
import { clear } from 'idb-keyval';
import { afterEach, beforeEach, vi } from 'vitest';
import api from '../../cloudflare/retired-document-api-fixture.mjs';
import kinde from '../../../cloudflare/auth/kinde-http-worker.mjs';
import { routeCandidateFirstPartyApi } from '../../../cloudflare/first-party-api-candidate.mjs';
import { createCloudKeyHttpFixture, ORIGIN } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import { protectedDeviceKey } from '../../../src/lib/sync/deviceStorageKeys';

export const uid = 'k_' + 'P'.repeat(43);
export const otherUid = 'k_' + 'Q'.repeat(43);
export const owner = 'user:' + uid;
export const expected = { uid, fenceEpoch: 1, healthConsentRevision: 1 };
export const witnessNamePrefix = 'draft:dated-intent:';
export const witnessKeyPrefix = protectedDeviceKey(witnessNamePrefix, owner);
export const datedWitnessKeys = () => Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
    .filter((key): key is string => key?.startsWith(witnessKeyPrefix) === true);
export const catalog = {
    manifest: { version: 'cf03-realm', updatedAt: '2026-11-21T00:00:00.000Z',
        schemaVersion: 1, docRefs: { exercises: 'fixture/e', foods: 'fixture/f' },
        itemCounts: { exercises: 0, foods: 0 } },
    exercises: [], foods: [], cachedAt: 0,
};

type Fixture = Awaited<ReturnType<typeof createCloudKeyHttpFixture>>;

export function browser(fixture: Fixture, account = uid) {
    const session = fixture.sessions.get(account);
    if (!session) throw Error('Synthetic Kinde session missing');
    let csrf = '__Host-logbook_csrf=' + session.csrf;
    let current = true;
    const paths: string[] = [];
    let interruptDelivery = false;
    const send: typeof fetch = async (input, init) => {
        const path = String(input);
        paths.push(path);
        // Hydration uses scan; this read belongs to journal delivery, after
        // the semantic operation is durable and before a batch is staged.
        if (interruptDelivery && path === '/v1/sync/read') {
            interruptDelivery = false;
            throw new TypeError('synthetic interrupted delivery before staging');
        }
        const headers = new Headers(init?.headers);
        headers.set('origin', ORIGIN);
        headers.set('sec-fetch-site', 'same-origin');
        headers.set('cookie', session.cookies);
        const env = { ...fixture.env, APP_ORIGIN: ORIGIN };
        return routeCandidateFirstPartyApi(new Request(ORIGIN + path, { ...init, headers }), {
            APP_ORIGIN: ORIGIN,
            KINDE_HTTP: { fetch: (request: Request) => kinde.fetch(request, env) },
            D1_API: { fetch: (request: Request) => api.fetch(request, env) },
        });
    };
    return {
        send, paths,
        interruptNextDelivery: () => { interruptDelivery = true; },
        browserCookies: () => csrf,
        stillCurrent: () => current,
        rotate: () => { csrf = '__Host-logbook_csrf=' + 'Z'.repeat(43); },
        stop: () => { current = false; },
    };
}

export function registerKindeCandidateFitnessRealmTestSetup(
    catalogSource: { read: ReturnType<typeof vi.fn> }, getOnline: () => boolean, resetOnline: () => void,
) {
    beforeEach(async () => {
        resetOnline();
        lockAllVaults();
        await clear();
        localStorage.clear();
        catalogSource.read.mockReset().mockResolvedValue(catalog);
        const held = new Set<string>();
        vi.stubGlobal('navigator', { get onLine() { return getOnline(); }, locks: {
            request: async (name: string, options: LockOptions, work: (lock: { name: string } | null) => Promise<unknown>) => {
                // Web Locks dispatch the request after already scheduled releases.
                await new Promise<void>(resolve => setImmediate(resolve));
                if (options.ifAvailable && held.has(name)) return work(null);
                held.add(name);
                try { return await work({ name }); } finally { held.delete(name); }
            },
        } });
    });
    afterEach(() => {
        lockAllVaults();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });
}
