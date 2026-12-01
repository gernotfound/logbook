import 'fake-indexeddb/auto';
import { webcrypto } from 'node:crypto';
import { createRequire } from 'node:module';
import { act, cleanup, renderHook } from '@testing-library/react';
import { clear } from 'idb-keyval';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The canonical D1 fixture loads migrations using file: import.meta.url.
// Vite/jsdom rewrites static imports to an HTTP module URL, so native Node
// loading is required here; do not mock migrations or authorization triggers.
const requireNode = createRequire(process.cwd() + '/package.json');
const api = requireNode('./cloudflare/api/worker.mjs').default;
const kinde = requireNode('./cloudflare/auth/kinde-http-worker.mjs').default;
const { routeCandidateFirstPartyApi } = requireNode('./cloudflare/first-party-api-candidate.mjs');
const { createCloudKeyHttpFixture, ORIGIN, ACCEPT } = requireNode('./tests/cloudflare/cloud-key-http-fixture.mjs');
import { KindeCandidateBoundaryError } from '../../../src/lib/auth/kindeCandidateClient';
import { authenticatedIdentitySource } from '../../../src/lib/sync/authenticatedIdentitySource';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import type { useKindeAccountSession } from '../../../src/contexts/auth/useKindeAccountSession';
import { useKindeCandidateFitnessLifecycle } from '../../../src/contexts/auth/useKindeCandidateFitnessLifecycle';
import { releaseLegacyTestIdentityReader } from '../../setup';

// This integration must use the actual realm, IndexedDB and synthetic Workers.
// Its network/identity adapter is external; mocking the realm itself would
// duplicate the neighboring lifecycle unit tests and miss the shared fence.
vi.unmock('idb-keyval');
const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({
    getCachedCatalog: catalogSource.read,
}));

const uid = 'k_' + 'I'.repeat(43);
const owner = 'user:' + uid;
const principal = { uid, fenceEpoch: 1, healthConsentRevision: 1, emailVerified: true };
const confirmed = (generation: number) => ({
    view: { phase: 'consent-confirmed', generation, principal },
}) as unknown as ReturnType<typeof useKindeAccountSession>;

beforeEach(async () => {
    releaseLegacyTestIdentityReader();
    lockAllVaults();
    await clear();
    localStorage.clear();
    catalogSource.read.mockReset().mockResolvedValue({
        manifest: { version: 'candidate-react-realm', updatedAt: '2026-11-21T00:00:00.000Z',
            schemaVersion: 1, docRefs: { exercises: 'fixture/e', foods: 'fixture/f' },
            itemCounts: { exercises: 0, foods: 0 } },
        exercises: [], foods: [], cachedAt: 0,
    });
});
afterEach(() => {
    cleanup();
    lockAllVaults();
    vi.restoreAllMocks();
});

describe('real React Kinde lifecycle with isolated D1 and encrypted device journal', () => {
    it('revokes an already-open realm on same-UID session generation switch, without duplicating a write', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const originalCookie = Object.getOwnPropertyDescriptor(document, 'cookie');
        const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
        const originalFetch = globalThis.fetch;
        try {
            // The real consent Worker calls crypto.subtle before the React realm
            // opens. jsdom's Crypto implementation lacks Node Web Crypto.
            Object.defineProperty(globalThis, 'crypto', {
                configurable: true, value: webcrypto,
            });
            const consent = await fixture.call(uid, '/v1/consent/initial', { body: ACCEPT });
            expect(consent.response.status, JSON.stringify(consent.body)).toBe(200);
            expect(consent.body.status).toBe('active');
            const session = fixture.sessions.get(uid);
            if (!session) throw new Error('Missing synthetic verified Kinde session');
            Object.defineProperty(document, 'cookie', {
                configurable: true, get: () => '__Host-logbook_csrf=' + session.csrf,
            });
            globalThis.fetch = async (input, init) => {
                const path = String(input);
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
            const { result, rerender, unmount } = renderHook(
                ({ sessionView }) => useKindeCandidateFitnessLifecycle({ session: sessionView, enabled: true }),
                { initialProps: { sessionView: confirmed(1) } },
            );
            try {
                await act(async () => { await result.current.open(); });
                expect(result.current.state).toMatchObject({
                    phase: 'ready', snapshot: { owner, principal: {
                        uid, fenceEpoch: 1, healthConsentRevision: 1,
                    } },
                });
                await act(async () => {
                    const outcome = await result.current.submit({
                        type: 'profile.patch', patch: { height: '181' },
                    });
                    expect(outcome.kind).toBe('cloud-acknowledged');
                });
                expect(fixture.count('sync_receipts', uid)).toBe(1);
                expect(authenticatedIdentitySource.hasReader()).toBe(false);
                rerender({ sessionView: confirmed(2) });
                expect(result.current.state.phase).toBe('closed');
                await act(async () => {
                    await expect(result.current.submit({
                        type: 'profile.patch', patch: { height: '182' },
                    })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
                });
                expect(fixture.count('sync_receipts', uid)).toBe(1);
            } finally { unmount(); }
        } finally {
            globalThis.fetch = originalFetch;
            if (originalCookie) Object.defineProperty(document, 'cookie', originalCookie);
            else Reflect.deleteProperty(document, 'cookie');
            if (originalCrypto) Object.defineProperty(globalThis, 'crypto', originalCrypto);
            else Reflect.deleteProperty(globalThis, 'crypto');
            fixture.close();
        }
    });
});
