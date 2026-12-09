import 'fake-indexeddb/auto';
import { clear, get, set } from 'idb-keyval';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { initializeLocal, readLocal } from '../sync/localArchiveBootstrap';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { updateArchiveRecord, GuestKindeTransferFrozenError } from '../sync/secureArchiveRepository';
import { writeDeviceValue, readDeviceValueStrict, protectedDeviceKey } from '../sync/deviceStorage';
import { readGuestKindeSourceCiphertextDigest } from '../sync/guestKindeSourceCiphertext';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { activateGuestSession, GUEST_SESSION_KEY, invalidateSession } from '../sync/session';
import { lockAllVaults, requireUnlockedLocalKey } from '../sync/secureArchiveSession';
import { sealLocalJson } from '../sync/secureArchiveCipher';
import { useAppStore } from '../../store/useAppStore';
import { LEGAL_VERSIONS } from '../legalVersions';
import { KindeCandidateBoundaryError } from './kindeCandidateClient';
import { inspectKindeGuestTransferAccountPreflight, inspectKindeGuestTransferOAuthReturn } from './kindeCandidateGuestTransferPreflight';
import { beginKindeGuestTransferOAuth } from './kindeCandidateGuestTransferStart';
import { retryOriginalKindeGuestRegistrationOAuth } from './kindeCandidateGuestTransferRecovery';
import {
    inspectStagedKindeGuestHandoff,
    retireStagedKindeGuestHandoffExplicitly,
    stageKindeGuestTransferHandoff,
} from './kindeCandidateGuestTransferHandoff';
import { assertKindeGuestTransferSourceStillIntact, inspectKindeGuestTransferSource } from './kindeCandidateGuestTransferSource';
import {
    abandonKindeGuestTransferIntentExplicitly,
    cancelKindeGuestTransferIntent,
    readKindeGuestTransferIntentForOwnTab,
    inspectKindeGuestTransferReservation,
    reserveKindeGuestTransferIntent,
    revalidateKindeGuestTransferIntent,
} from './kindeCandidateGuestTransferIntent';

const generation = 'c'.repeat(32);
const guestKey = 'logbook:v2:guest';
const seed = (): UserData => UserDataSchema.parse({
    profile: { height: '183' },
    history: [{ id: 'guest-workout', date: '2026-12-01', routineName: 'Ospite', exercises: [] }],
    nutrition: { '2026-12-01': { meals: [] } },
}) as unknown as UserData;

beforeEach(async () => {
    lockAllVaults();
    localStorage.clear();
    sessionStorage.clear();
    await clear();
    vi.stubGlobal('navigator', {
        onLine: true,
        locks: { request: async (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
    });
    localStorage.setItem('logbook_is_guest', 'true');
    localStorage.setItem(GUEST_SESSION_KEY, generation);
    activateGuestSession(generation);
    await createAndMigrateVault('guest');
    await initializeLocal('guest', seed());
    useAppStore.setState({
        userData: seed(), dataOwner: 'guest', localWorkout: null,
        localPersistenceBlocked: false, syncing: false,
        flushPendingSyncs: async () => {},
    });
});
afterEach(() => {
    lockAllVaults();
    useAppStore.getState().resetStore({ force: true });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('Kinde guest transfer source inspection (candidate only)', () => {
    it('observes a durable copy without changing or deleting the guest ciphertext', async () => {
        const before = await get(guestKey);
        const source = await inspectKindeGuestTransferSource();
        expect(source).toMatchObject({
            kind: 'source-observed',
            witness: { guestGeneration: generation, sourceRevision: 0, vaultEpoch: expect.any(String) },
            data: { profile: { height: '183' }, history: [{ id: 'guest-workout' }] },
        });
        expect(source.data.legalConsent).toBeUndefined();
        source.data.profile!.height = '199';
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
        expect(await get(guestKey)).toBe(before);
        expect(await get('logbook:v2:user:guest')).toBeUndefined();
    });

    it('refuses to stage withdrawn guest health data even when the vault remains readable', async () => {
        const original = await get(guestKey);
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        await expect(inspectKindeGuestTransferSource()).rejects.toThrow(/Consenso salute ospite revocato/);
        expect(await get(guestKey)).toBe(original);
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
    });

    it('revalidates the same source after an OAuth-like navigation without rewriting it', async () => {
        const source = await inspectKindeGuestTransferSource();
        const before = await get(guestKey);
        await expect(assertKindeGuestTransferSourceStillIntact(source)).resolves.toBeUndefined();
        expect(await get(guestKey)).toBe(before);
        source.data.profile!.height = '199';
        await expect(assertKindeGuestTransferSourceStillIntact(source)).rejects.toThrow();
        expect(await get(guestKey)).toBe(before);
    });

    it('rejects a concurrent guest edit and preserves the newest encrypted revision', async () => {
        const source = await inspectKindeGuestTransferSource();
        await updateArchiveRecord<LocalEnvelope>('guest', current => {
            if (!current) throw new Error('Missing guest');
            return { ...current, revision: current.revision + 1,
                data: { ...current.data, profile: { ...current.data.profile, height: '185' } } };
        });
        const latest = await get(guestKey);
        await expect(assertKindeGuestTransferSourceStillIntact(source)).rejects.toThrow();
        expect(await get(guestKey)).toBe(latest);
        expect((await readLocal('guest'))?.data.profile?.height).toBe('185');
    });

    it('rejects a replaced guest generation even if the old archive still exists', async () => {
        const original = await get(guestKey);
        let checks = 0;
        await expect(inspectKindeGuestTransferSource(() => {
            if (++checks === 2) invalidateSession();
            return true;
        })).rejects.toThrow();
        expect(await get(guestKey)).toBe(original);
    });

    it('rejects archived consent journals that a data-only transfer would lose', async () => {
        const previous = await inspectKindeGuestTransferSource();
        await updateArchiveRecord<LocalEnvelope>('guest', record => {
            if (!record) throw new Error('Missing guest');
            return {
                ...record,
                // Preserve the revision deliberately: this also exercises
                // the independent metadata guard, not only the revision fence.
                archivedConsentJournals: [{
                    sourceConsentRevision: 0,
                    capturedAt: '2026-12-03T09:00:00.000Z',
                    data: structuredClone(record.data),
                    baseline: structuredClone(record.baseline),
                    pending: [],
                }],
            };
        });
        const archived = await readLocal('guest');
        expect(archived?.archivedConsentJournals).toHaveLength(1);
        const ciphertext = await get(guestKey);
        await expect(inspectKindeGuestTransferSource()).rejects.toThrow(/recuperi ancora da gestire/);
        await expect(assertKindeGuestTransferSourceStillIntact(previous)).rejects.toThrow(
            /recuperi ancora da gestire/,
        );
        await expect(reserveKindeGuestTransferIntent(previous, 'register')).rejects.toThrow(
            /recuperi ancora da gestire/,
        );
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
        expect(await get(guestKey)).toBe(ciphertext);
        expect((await readLocal('guest'))?.archivedConsentJournals).toHaveLength(1);
    });

    it.each(['pending-nutrition-choice', 'closed-workout', 'device-workout-intent'] as const)(
        'refuses a data-only guest import with %s recovery evidence even at the same revision',
        async kind => {
            const source = await inspectKindeGuestTransferSource();
            const previousCiphertext = await get(guestKey);
            await updateArchiveRecord<LocalEnvelope>('guest', record => {
                if (!record) throw new Error('Missing guest');
                if (kind === 'pending-nutrition-choice') {
                    if (!record.data.nutritionPlanning) throw new Error('Missing fixture plan');
                    return { ...record, data: {
                        ...record.data, pendingConflicts: {
                            nutritionPlanning: structuredClone(record.data.nutritionPlanning),
                        },
                    } };
                }
                if (kind === 'closed-workout') {
                    return { ...record, closedWorkoutIds: ['completed-workout-42'] };
                }
                return { ...record, lastWorkoutDeviceIntent: {
                    generation: 'c'.repeat(32), sequence: 1, intentId: 'd'.repeat(32),
                } };
            });
            const retained = await get(guestKey);
            expect(retained).not.toBe(previousCiphertext);
            expect((await readLocal('guest'))?.revision).toBe(source.witness.sourceRevision);
            await expect(inspectKindeGuestTransferSource()).rejects.toThrow(/recuperi ancora da gestire/);
            await expect(assertKindeGuestTransferSourceStillIntact(source)).rejects.toThrow(
                /recuperi ancora da gestire/,
            );
            await expect(reserveKindeGuestTransferIntent(source, 'login')).rejects.toThrow(
                /recuperi ancora da gestire/,
            );
            expect(await get(guestKey)).toBe(retained);
            expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
        },
    );

    it('never treats corrupted ciphertext as an empty guest source', async () => {
        await set(guestKey, 'invalid-sealed-envelope');
        await expect(inspectKindeGuestTransferSource()).rejects.toThrow();
        expect(await get(guestKey)).toBe('invalid-sealed-envelope');
    });

    it('refuses another owner without accessing the guest vault', async () => {
        const before = await get(guestKey);
        localStorage.setItem('logbook_is_guest', 'false');
        await expect(inspectKindeGuestTransferSource()).rejects.toThrow();
        expect(await get(guestKey)).toBe(before);
    });

    it('persists only an owner-neutral reservation for its original tab across a redirect', async () => {
        const source = await inspectKindeGuestTransferSource();
        const before = await get(guestKey);
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        expect(intent).toMatchObject({
            version: 1, mode: 'register', id: expect.stringMatching(/^[0-9a-f]{32}$/),
            source: { guestGeneration: generation, sourceRevision: 0 },
        });
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
        await expect(revalidateKindeGuestTransferIntent(intent, source)).resolves.toBeUndefined();
        const persisted = localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')!;
        expect(JSON.parse(persisted)).toEqual(intent);
        for (const forbidden of ['profile', 'history', 'legalConsent', 'boundUid', 'email', 'token']) {
            expect(persisted).not.toContain('"' + forbidden + '"');
        }
        expect(await get(guestKey)).toBe(before);
        expect(await get('logbook:v2:user:guest')).toBeUndefined();
    });

    it('inspects empty, own-tab and expired reservations without reinterpreting or deleting them', async () => {
        expect(inspectKindeGuestTransferReservation()).toEqual({ kind: 'absent' });
        const source = await inspectKindeGuestTransferSource();
        const original = await get(guestKey);
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        expect(inspectKindeGuestTransferReservation()).toEqual({
            kind: 'own-tab', intent, expired: false,
        });
        const reservationKey = 'logbook:v2:guest:kinde-transfer-intent';
        const expired = { ...intent, startedAt: Date.now() - 25 * 60 * 60 * 1000 };
        localStorage.setItem(reservationKey, JSON.stringify(expired));
        expect(inspectKindeGuestTransferReservation()).toEqual({
            kind: 'own-tab', intent: expired, expired: true,
        });
        expect(() => readKindeGuestTransferIntentForOwnTab()).toThrow();
        expect(await get(guestKey)).toBe(original);
        await cancelKindeGuestTransferIntent(intent.id);
        expect(inspectKindeGuestTransferReservation()).toEqual({ kind: 'absent' });
        expect(await get(guestKey)).toBe(original);
    });

    it('reports a foreign-tab reservation but cannot adopt its OAuth proof', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const original = await get(guestKey);
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        expect(inspectKindeGuestTransferReservation()).toEqual({
            kind: 'other-tab', intent, expired: false,
        });
        expect(() => readKindeGuestTransferIntentForOwnTab()).toThrow();
        expect(await get(guestKey)).toBe(original);
        await abandonKindeGuestTransferIntentExplicitly(intent.id);
        expect(inspectKindeGuestTransferReservation()).toEqual({ kind: 'absent' });
        expect(await get(guestKey)).toBe(original);
    });

    it('never classifies a corrupt or cross-generation reservation as absent', async () => {
        const key = 'logbook:v2:guest:kinde-transfer-intent';
        const raw = JSON.stringify({ version: 99, id: 'guest' });
        localStorage.setItem(key, raw);
        expect(() => inspectKindeGuestTransferReservation()).toThrow();
        expect(localStorage.getItem(key)).toBe(raw);
        localStorage.removeItem(key);
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'login');
        const persisted = localStorage.getItem(key);
        localStorage.setItem(GUEST_SESSION_KEY, 'd'.repeat(32));
        expect(() => inspectKindeGuestTransferReservation()).toThrow();
        expect(localStorage.getItem(key)).toBe(persisted);
    });

    it('blocks duplicate reservations and preserves the first choice until cancellation', async () => {
        const source = await inspectKindeGuestTransferSource();
        const first = await reserveKindeGuestTransferIntent(source, 'login');
        await expect(reserveKindeGuestTransferIntent(source, 'register')).rejects.toThrow();
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(first);
        await expect(cancelKindeGuestTransferIntent('f'.repeat(32))).rejects.toThrow();
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(first);
        await cancelKindeGuestTransferIntent(first.id);
        expect(readKindeGuestTransferIntentForOwnTab()).toBeNull();
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
    });

    it('does not let another tab claim or cancel the shared record', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        const record = localStorage.getItem('logbook:v2:guest:kinde-transfer-intent');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        expect(() => readKindeGuestTransferIntentForOwnTab()).toThrow();
        await expect(revalidateKindeGuestTransferIntent(intent, source)).rejects.toThrow();
        await expect(cancelKindeGuestTransferIntent(intent.id)).rejects.toThrow();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBe(record);
    });

    it('rejects source edits between inspection and reservation without an intent write', async () => {
        const source = await inspectKindeGuestTransferSource();
        await updateArchiveRecord<LocalEnvelope>('guest', current => {
            if (!current) throw new Error('Missing guest');
            return { ...current, revision: current.revision + 1,
                data: { ...current.data, profile: { ...current.data.profile, height: '188' } } };
        });
        const latest = await get(guestKey);
        await expect(reserveKindeGuestTransferIntent(source, 'login')).rejects.toThrow();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
        expect(await get(guestKey)).toBe(latest);
    });

    it('rejects a changed guest generation before recording an OAuth intent', async () => {
        const source = await inspectKindeGuestTransferSource();
        const before = await get(guestKey);
        localStorage.setItem(GUEST_SESSION_KEY, 'd'.repeat(32));
        await expect(reserveKindeGuestTransferIntent(source, 'login')).rejects.toThrow();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
        expect(await get(guestKey)).toBe(before);
    });

    it('never overwrites a malformed or unknown-version reservation', async () => {
        const source = await inspectKindeGuestTransferSource();
        const key = 'logbook:v2:guest:kinde-transfer-intent';
        const malformed = JSON.stringify({ version: 99, id: 'guest' });
        localStorage.setItem(key, malformed);
        await expect(reserveKindeGuestTransferIntent(source, 'register')).rejects.toThrow();
        expect(localStorage.getItem(key)).toBe(malformed);
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
    });

    it('expires the authorization to resume, but permits explicit cancellation of the record', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const key = 'logbook:v2:guest:kinde-transfer-intent';
        localStorage.setItem(key, JSON.stringify({
            ...intent, startedAt: Date.now() - 25 * 60 * 60 * 1000,
        }));
        expect(() => readKindeGuestTransferIntentForOwnTab()).toThrow();
        await expect(revalidateKindeGuestTransferIntent(intent, source)).rejects.toThrow();
        await cancelKindeGuestTransferIntent(intent.id);
        expect(localStorage.getItem(key)).toBeNull();
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
    });

    it('preserves the guest ciphertext and restores the tab receipt if reserving fails', async () => {
        const source = await inspectKindeGuestTransferSource();
        const before = await get(guestKey);
        const key = 'logbook:v2:guest:kinde-transfer-intent';
        const original = localStorage;
        let failedWrites = 0;
        // The browser storage gateway uses the installed global Storage. Wrap
        // that boundary rather than spying on a prototype that jsdom bypasses.
        vi.stubGlobal('localStorage', {
            getItem: (name: string) => original.getItem(name),
            setItem: (name: string, value: string) => {
                if (name === key) {
                    failedWrites += 1;
                    throw new DOMException('Quota exhausted', 'QuotaExceededError');
                }
                original.setItem(name, value);
            },
            removeItem: (name: string) => original.removeItem(name),
            clear: () => original.clear(),
            key: (index: number) => original.key(index),
            get length() { return original.length; },
        } satisfies Storage);
        await expect(reserveKindeGuestTransferIntent(source, 'login')).rejects.toThrow();
        expect(failedWrites).toBe(1);
        expect(sessionStorage.getItem('logbook:kinde-guest-transfer-tab-intent')).toBeNull();
        expect(localStorage.getItem(key)).toBeNull();
        expect(await get(guestKey)).toBe(before);
    });

    it('rejects changes after reservation and keeps the original marker available', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        await updateArchiveRecord<LocalEnvelope>('guest', current => {
            if (!current) throw new Error('Missing guest');
            return { ...current, revision: current.revision + 1,
                data: { ...current.data, profile: { ...current.data.profile, height: '186' } } };
        });
        const newest = await get(guestKey);
        await expect(revalidateKindeGuestTransferIntent(intent, source)).rejects.toThrow();
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
        expect(await get(guestKey)).toBe(newest);
    });


    it('can explicitly retire a stranded reservation after losing sessionStorage, without touching business', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        const original = await get(guestKey);
        sessionStorage.clear();
        expect(() => readKindeGuestTransferIntentForOwnTab()).toThrow();
        await abandonKindeGuestTransferIntentExplicitly(intent.id);
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
        expect(await get(guestKey)).toBe(original);
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
        await expect(reserveKindeGuestTransferIntent(source, 'register')).resolves.toMatchObject({
            mode: 'register',
        });
    });

    it('does not let explicit recovery retire a new attempt or another guest generation', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        const stored = localStorage.getItem('logbook:v2:guest:kinde-transfer-intent');
        await expect(abandonKindeGuestTransferIntentExplicitly('e'.repeat(32))).rejects.toThrow();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBe(stored);
        localStorage.setItem(GUEST_SESSION_KEY, 'a'.repeat(32));
        await expect(abandonKindeGuestTransferIntentExplicitly(intent.id)).rejects.toThrow();
        await expect(cancelKindeGuestTransferIntent(intent.id)).rejects.toThrow();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBe(stored);
    });

    it('fails closed on forged receipt fields or revoked guest consent', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const key = 'logbook:v2:guest:kinde-transfer-intent';
        const raw = localStorage.getItem(key)!;
        localStorage.setItem(key, JSON.stringify({ ...intent, boundUid: 'foreign-account' }));
        expect(() => readKindeGuestTransferIntentForOwnTab()).toThrow();
        await expect(abandonKindeGuestTransferIntentExplicitly(intent.id)).rejects.toThrow();
        localStorage.setItem(key, raw);
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        expect(() => readKindeGuestTransferIntentForOwnTab()).toThrow();
        await expect(revalidateKindeGuestTransferIntent(intent, source)).rejects.toThrow();
        expect(localStorage.getItem(key)).toBe(raw);
    });

});

describe('Kinde account preflight for an explicit guest transfer (read-only)', () => {
    const UID = 'k_' + 'A'.repeat(43);
    const CSRF = 'A'.repeat(43);
    const SECOND_CSRF = 'B'.repeat(43);
    const cookie = () => '__Host-logbook_csrf=' + CSRF;
    const session = (uid = UID, revision = 1) => ({
        authenticated: true, uid, emailVerified: true, fenceEpoch: 1,
        healthConsentRevision: revision,
    });
    const consent = (uid = UID) => ({
        uid, status: 'active', revision: 1, fenceEpoch: 1,
        privacyVersion: LEGAL_VERSIONS.privacy,
        termsVersion: LEGAL_VERSIONS.terms,
        acceptedAt: '2026-11-15T10:00:00.000Z',
        observedAtMs: Date.parse('2026-11-15T10:00:00.000Z'),
    });
    const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
        status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
    const mockedAccess = (...items: Response[]) => vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
        if (route !== '/api/auth/session' && route !== '/v1/consent/status'
            && route !== '/api/auth/kinde/transfer/status') {
            throw new Error('Unexpected non-read-only route');
        }
        if (init?.method !== 'POST' || init.credentials !== 'same-origin'
            || init.cache !== 'no-store' || init.redirect !== 'error'
            || init.body !== undefined) throw new Error('Unexpected read contract');
        const result = items.shift();
        if (!result) throw new Error('Unexpected additional read');
        return result;
    });

    it('observes only a distinct trusted account and preserves guest ciphertext', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const before = await get(guestKey);
        const send = mockedAccess(reply(session()), reply(consent()), reply(session()),
            reply({ status: 'matched', uid: UID, fenceEpoch: 1 }));
        await expect(inspectKindeGuestTransferAccountPreflight({
            source, intent, send, stillCurrent: () => true, browserCookies: cookie,
        })).resolves.toEqual({
            kind: 'destination-observed', reservationId: intent.id,
            principal: { uid: UID, fenceEpoch: 1, healthConsentRevision: 1 },
        });
        expect(send.mock.calls.map(([url]) => url)).toEqual([
            '/api/auth/session', '/v1/consent/status', '/api/auth/session',
            '/api/auth/kinde/transfer/status',
        ]);
        expect(await get(guestKey)).toBe(before);
        expect(await get('logbook:v2:user:' + UID)).toBeUndefined();
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
    });

    it('rejects a missing, mismatched or forged OAuth return without touching guest', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        const original = await get(guestKey);
        for (const final of [
            reply({ error: 'transfer-attempt-not-matched' }, 409),
            reply({ status: 'matched', uid: 'k_' + 'B'.repeat(43), fenceEpoch: 1 }),
            reply({ status: 'matched', uid: UID, fenceEpoch: 2 }),
            reply({ status: 'matched', uid: UID, fenceEpoch: 1, authorized: true }),
        ]) {
            const send = mockedAccess(reply(session()), reply(consent()), reply(session()), final);
            await expect(inspectKindeGuestTransferAccountPreflight({
                intent, source, send, browserCookies: cookie, stillCurrent: () => true,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        }
        expect(await get(guestKey)).toBe(original);
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
    });

    it('refuses signed-out, consent-required and unverified account states', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        const before = await get(guestKey);
        const samples = [
            mockedAccess(reply({ error: 'unauthorized' }, 401)),
            mockedAccess(reply(session(UID, 0)),
                reply({ uid: UID, status: 'unregistered', revision: 0, fenceEpoch: 1 }),
                reply(session(UID, 0))),
            mockedAccess(reply({ ...session(), emailVerified: false }),
                reply(consent()), reply({ ...session(), emailVerified: false })),
        ];
        for (const send of samples) {
            await expect(inspectKindeGuestTransferAccountPreflight({
                intent, source, stillCurrent: () => true, send, browserCookies: cookie,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        }
        expect(await get(guestKey)).toBe(before);
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
    });

    it('refuses an account session replacement even with identical UID and epoch', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        const before = await get(guestKey);
        let cookies = cookie();
        const responses = [reply(session()), reply(consent()), reply(session())];
        const send = vi.fn<typeof fetch>().mockImplementation(async () => {
            cookies = '__Host-logbook_csrf=' + SECOND_CSRF;
            return responses.shift()!;
        });
        await expect(inspectKindeGuestTransferAccountPreflight({
            intent, source, send, browserCookies: () => cookies,
            stillCurrent: () => true,
        })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(send).toHaveBeenCalledTimes(1);
        expect(await get(guestKey)).toBe(before);
    });

    it('refuses guest mutation or lost reservation during the trusted account reads', async () => {
        for (const mutation of ['edit', 'cancel'] as const) {
            const source = await inspectKindeGuestTransferSource();
            const intent = await reserveKindeGuestTransferIntent(source, 'register');
            const responses = [reply(session()), reply(consent()), reply(session())];
            let attempts = 0;
            const send = vi.fn<typeof fetch>().mockImplementation(async () => {
                if (++attempts === 1) {
                    if (mutation === 'edit') {
                        await updateArchiveRecord<LocalEnvelope>('guest', current => {
                            if (!current) throw new Error('Missing guest');
                            return { ...current, revision: current.revision + 1,
                                data: { ...current.data, profile: { ...current.data.profile, height: '188' } } };
                        });
                    } else {
                        await cancelKindeGuestTransferIntent(intent.id);
                    }
                }
                return responses.shift()!;
            });
            const retained = await get(guestKey);
            await expect(inspectKindeGuestTransferAccountPreflight({
                intent, source, send, browserCookies: cookie, stillCurrent: () => true,
            })).rejects.toThrow();
            if (mutation === 'edit') {
                expect(await get(guestKey)).not.toBe(retained);
                expect((await readLocal('guest'))?.data.profile?.height).toBe('188');
                await cancelKindeGuestTransferIntent(intent.id);
            } else {
                expect(await get(guestKey)).toBe(retained);
            }
        }
    });

    it('does not request account data for expired, forged or different-tab reservations', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const before = await get(guestKey);
        const send = mockedAccess(reply(session()), reply(consent()), reply(session()));
        const params = { source, intent, send, browserCookies: cookie, stillCurrent: () => true };
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        await expect(inspectKindeGuestTransferAccountPreflight(params)).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
        sessionStorage.setItem('logbook:kinde-guest-transfer-tab-intent', intent.id);
        localStorage.setItem('logbook:v2:guest:kinde-transfer-intent',
            JSON.stringify({ ...intent, startedAt: Date.now() - 25 * 60 * 60 * 1000 }));
        await expect(inspectKindeGuestTransferAccountPreflight(params)).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(before);
    });

    it('recovers the original OAuth callback witness before the account has accepted health consent', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const ciphertext = await get(guestKey);
        const account = session(UID, 0);
        const send = mockedAccess(
            reply(account), reply(account),
            reply({ status: 'matched', uid: UID, fenceEpoch: 1 }),
            reply(account), reply(account),
        );
        await expect(inspectKindeGuestTransferOAuthReturn({
            send, stillCurrent: () => true, browserCookies: cookie,
        })).resolves.toEqual({
            kind: 'oauth-return-observed', reservationId: intent.id,
            principal: { uid: UID, fenceEpoch: 1, healthConsentRevision: 0 },
        });
        expect(send.mock.calls.map(([url]) => url)).toEqual([
            '/api/auth/session', '/api/auth/session',
            '/api/auth/kinde/transfer/status',
            '/api/auth/session', '/api/auth/session',
        ]);
        const witness = send.mock.calls[2][1];
        expect(new Headers(witness?.headers).get('x-csrf-token')).toBe(CSRF);
        expect(new Headers(witness?.headers).get('x-logbook-guest-transfer-intent')).toBe(intent.id);
        expect(await get(guestKey)).toBe(ciphertext);
        expect(await get('logbook:v2:user:' + UID)).toBeUndefined();
        expect(useAppStore.getState().dataOwner).toBe('guest');
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
        // Identity-only attestation does not upgrade the independently required account consent.
        await expect(inspectKindeGuestTransferAccountPreflight({
            intent, source, send: mockedAccess(
                reply(account), reply({ uid: UID, status: 'unregistered', revision: 0, fenceEpoch: 1 }),
                reply(account)),
            browserCookies: cookie, stillCurrent: () => true,
        })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(await get(guestKey)).toBe(ciphertext);
    });

    it('refuses missing, foreign-tab, expired and altered reservations without touching the account', async () => {
        const send = vi.fn<typeof fetch>();
        const params = { send, stillCurrent: () => true, browserCookies: cookie };
        const before = await get(guestKey);
        await expect(inspectKindeGuestTransferOAuthReturn(params))
            .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        await expect(inspectKindeGuestTransferOAuthReturn(params)).rejects.toThrow();
        sessionStorage.setItem('logbook:kinde-guest-transfer-tab-intent', intent.id);
        const reservationKey = 'logbook:v2:guest:kinde-transfer-intent';
        const raw = localStorage.getItem(reservationKey)!;
        localStorage.setItem(reservationKey, JSON.stringify({
            ...intent, startedAt: Date.now() - 25 * 60 * 60 * 1000,
        }));
        await expect(inspectKindeGuestTransferOAuthReturn(params)).rejects.toThrow();
        localStorage.setItem(reservationKey, JSON.stringify({ ...intent, unknown: 'forged' }));
        await expect(inspectKindeGuestTransferOAuthReturn(params)).rejects.toThrow();
        localStorage.setItem(reservationKey, raw);
        localStorage.setItem(GUEST_SESSION_KEY, 'd'.repeat(32));
        await expect(inspectKindeGuestTransferOAuthReturn(params)).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(before);
        expect(localStorage.getItem(reservationKey)).toBe(raw);
    });

    it('rejects a replaced identity or an unverified email before the transfer-status request', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'login');
        const original = await get(guestKey);
        for (const responses of [
            [reply(session(UID, 0)), reply(session('k_' + 'B'.repeat(43), 0))],
            [reply({ ...session(UID, 0), emailVerified: false }),
                reply({ ...session(UID, 0), emailVerified: false })],
            [reply({ error: 'unauthorized' }, 401)],
        ]) {
            const send = mockedAccess(...responses);
            await expect(inspectKindeGuestTransferOAuthReturn({
                send, stillCurrent: () => true, browserCookies: cookie,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(send.mock.calls.every(([url]) => url === '/api/auth/session')).toBe(true);
        }
        expect(await get(guestKey)).toBe(original);
    });

    it('rejects mismatched, missing or forged server witness without account writes', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'login');
        const original = await get(guestKey);
        const initial = session(UID, 0);
        const results = [
            reply({ error: 'transfer-attempt-not-matched' }, 409),
            reply({ status: 'matched', uid: 'k_' + 'B'.repeat(43), fenceEpoch: 1 }),
            reply({ status: 'matched', uid: UID, fenceEpoch: 2 }),
            reply({ status: 'matched', uid: UID, fenceEpoch: 1, transferable: true }),
        ];
        for (const result of results) {
            const send = mockedAccess(reply(initial), reply(initial), result);
            await expect(inspectKindeGuestTransferOAuthReturn({
                send, stillCurrent: () => true, browserCookies: cookie,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(send).toHaveBeenCalledTimes(3);
        }
        expect(await get(guestKey)).toBe(original);
        expect(await get('logbook:v2:user:' + UID)).toBeUndefined();
    });

    it('blocks a different session, revised consent or changed CSRF after the witness', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'register');
        const original = await get(guestKey);
        const current = session(UID, 0);
        const witness = () => reply({ status: 'matched', uid: UID, fenceEpoch: 1 });
        for (const last of [session('k_' + 'B'.repeat(43), 0), session(UID, 1)]) {
            const send = mockedAccess(
                reply(current), reply(current), witness(), reply(last), reply(last),
            );
            await expect(inspectKindeGuestTransferOAuthReturn({
                send, stillCurrent: () => true, browserCookies: cookie,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        }
        let cookies = cookie();
        const responses = [reply(current), reply(current), witness()];
        const send = vi.fn<typeof fetch>().mockImplementation(async route => {
            const result = responses.shift();
            if (route === '/api/auth/kinde/transfer/status') {
                cookies = '__Host-logbook_csrf=' + SECOND_CSRF;
            }
            if (!result) throw new Error('Unexpected request');
            return result;
        });
        await expect(inspectKindeGuestTransferOAuthReturn({
            send, stillCurrent: () => true, browserCookies: () => cookies,
        })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(send).toHaveBeenCalledTimes(3);
        expect(await get(guestKey)).toBe(original);
    });

    it('does not adopt a guest source edited while the witness is being read', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        const principal = session(UID, 0);
        const responses = [
            reply(principal), reply(principal),
            reply({ status: 'matched', uid: UID, fenceEpoch: 1 }),
            reply(principal), reply(principal),
        ];
        const send = vi.fn<typeof fetch>().mockImplementation(async route => {
            const response = responses.shift();
            if (route === '/api/auth/kinde/transfer/status') {
                await updateArchiveRecord<LocalEnvelope>('guest', current => {
                    if (!current) throw new Error('Missing guest');
                    return {
                        ...current, revision: current.revision + 1,
                        data: { ...current.data, profile: { ...current.data.profile, height: '188' } },
                    };
                });
            }
            if (!response) throw new Error('Unexpected additional read');
            return response;
        });
        await expect(inspectKindeGuestTransferOAuthReturn({
            send, stillCurrent: () => true, browserCookies: cookie,
        })).rejects.toThrow();
        expect(send).toHaveBeenCalledTimes(5);
        expect((await readLocal('guest'))?.data.profile?.height).toBe('188');
        expect(readKindeGuestTransferIntentForOwnTab()?.id).toBe(intent.id);
        expect(await get('logbook:v2:user:' + UID)).toBeUndefined();
    });

});


describe('candidate guest-bound OAuth start (no data transfer)', () => {
    const issuerOrigin = 'https://issuer.example';
    const appOrigin = 'https://thelogbook.me';
    const token = (letter: string) => letter.repeat(43);
    const hosted = (mode: 'login' | 'register', issuer = issuerOrigin) => {
        const url = new URL(issuer + '/oauth2/auth');
        for (const [key, value] of Object.entries({
            response_type: 'code',
            client_id: 'client-id-for-regression',
            redirect_uri: appOrigin + '/api/auth/kinde/callback',
            scope: 'openid email profile',
            audience: 'https://api.example',
            state: token('A'),
            nonce: token('B'),
            code_challenge: token('C'),
            code_challenge_method: 'S256',
        })) url.searchParams.set(key, value);
        if (mode === 'register') url.searchParams.set('prompt', 'create');
        return url.href;
    };
    const accepted = (authorizationUrl: string) => new Response(
        JSON.stringify({ authorizationUrl }), {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        },
    );
    const options = (source: Awaited<ReturnType<typeof inspectKindeGuestTransferSource>>,
        mode: 'login' | 'register', send: typeof fetch, navigate: (url: string) => void) => ({
        source, mode, issuerOrigin, appOrigin, send, navigate, stillCurrent: () => true,
    });

    it.each(['login', 'register'] as const)('starts %s via JSON with original-tab intent, never a form redirect', async mode => {
        const source = await inspectKindeGuestTransferSource();
        const original = await get(guestKey);
        const navigate = vi.fn<(url: string) => void>();
        const send = vi.fn<typeof fetch>().mockResolvedValue(accepted(hosted(mode)));
        await expect(beginKindeGuestTransferOAuth(options(source, mode, send, navigate)))
            .resolves.toBeUndefined();
        expect(send).toHaveBeenCalledTimes(1);
        const [route, init] = send.mock.calls[0];
        expect(route).toBe(mode === 'register' ? '/api/auth/kinde/register' : '/api/auth/kinde/start');
        expect(init).toMatchObject({
            method: 'POST', credentials: 'same-origin', mode: 'same-origin',
            redirect: 'error', cache: 'no-store',
        });
        expect(init?.body).toBeUndefined();
        const intent = readKindeGuestTransferIntentForOwnTab();
        expect(intent).toMatchObject({ version: 1, mode, source: source.witness });
        expect(new Headers(init?.headers).get('accept')).toBe('application/json');
        expect(new Headers(init?.headers).get('x-logbook-guest-transfer-intent')).toBe(intent?.id);
        expect(navigate).toHaveBeenCalledTimes(1);
        expect(navigate).toHaveBeenCalledWith(hosted(mode));
        expect(await get(guestKey)).toBe(original);
        expect(await get('logbook:v2:user:guest')).toBeUndefined();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).not.toContain('profile');
    });

    it('restarts original guest registration after a lost tab without changing its intent, IDB or data', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const originalGuest = await get(guestKey);
        const originalReservation = localStorage.getItem('logbook:v2:guest:kinde-transfer-intent');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        const send = vi.fn<typeof fetch>().mockResolvedValue(accepted(hosted('register')));
        const navigate = vi.fn<(url: string) => void>();
        await expect(retryOriginalKindeGuestRegistrationOAuth({
            issuerOrigin, appOrigin, send, navigate, stillCurrent: () => true,
        })).resolves.toBeUndefined();
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0]).toBe('/api/auth/kinde/register');
        expect(new Headers(send.mock.calls[0][1]?.headers)
            .get('x-logbook-guest-transfer-intent')).toBe(intent.id);
        expect(navigate).toHaveBeenCalledWith(hosted('register'));
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBe(originalReservation);
        expect(inspectKindeGuestTransferReservation()).toMatchObject({
            kind: 'other-tab', intent, expired: false,
        });
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get('logbook:v2:user:guest')).toBeUndefined();
    });

    it('refuses to navigate if an old guest tab changed the original ciphertext during reauthentication', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'register');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        const navigate = vi.fn<(url: string) => void>();
        const send = vi.fn<typeof fetch>().mockImplementation(async () => {
            const local = (await readLocal('guest'))!;
            const modified = { ...local, revision: local.revision + 1,
                data: { ...local.data, profile: { ...local.data.profile, height: '188' } } };
            await set(guestKey, sealLocalJson(requireUnlockedLocalKey('guest'),
                'guest', guestKey, modified));
            return accepted(hosted('register'));
        });
        await expect(retryOriginalKindeGuestRegistrationOAuth({
            issuerOrigin, appOrigin, send, navigate, stillCurrent: () => true,
        })).rejects.toThrow();
        expect(navigate).not.toHaveBeenCalled();
        expect((await readLocal('guest'))?.data.profile?.height).toBe('188');
        expect(inspectKindeGuestTransferReservation().kind).toBe('other-tab');
    });

    it('keeps the original registration frozen if hosted Kinde URL verification fails', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        const originalGuest = await get(guestKey);
        const bad = new URL(hosted('register'));
        bad.searchParams.set('redirect_uri', 'https://evil.example/callback');
        const navigate = vi.fn<(url: string) => void>();
        await expect(retryOriginalKindeGuestRegistrationOAuth({
            issuerOrigin, appOrigin,
            send: vi.fn<typeof fetch>().mockResolvedValue(accepted(bad.href)),
            navigate, stillCurrent: () => true,
        })).rejects.toThrow();
        expect(navigate).not.toHaveBeenCalled();
        expect((inspectKindeGuestTransferReservation() as { intent: { id: string } }).intent.id).toBe(intent.id);
        expect(await get(guestKey)).toBe(originalGuest);
    });

    it('does not reserve when the trusted issuer or app origin is invalid', async () => {
        const source = await inspectKindeGuestTransferSource();
        const send = vi.fn<typeof fetch>();
        const navigate = vi.fn<(url: string) => void>();
        for (const overrides of [
            { issuerOrigin: 'https://issuer.example.evil.test/untrusted' },
            { issuerOrigin: 'http://issuer.example' },
            { appOrigin: 'http://thelogbook.me' },
            { appOrigin: 'https://thelogbook.me/other' },
        ]) {
            await expect(beginKindeGuestTransferOAuth({
                ...options(source, 'login', send, navigate), ...overrides,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        }
        expect(send).not.toHaveBeenCalled();
        expect(navigate).not.toHaveBeenCalled();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
    });

    it('rejects invalid HTTP/redirect/JSON/OAuth destinations without losing the guest', async () => {
        const source = await inspectKindeGuestTransferSource();
        const original = await get(guestKey);
        const navigate = vi.fn<(url: string) => void>();
        const wrongCallback = new URL(hosted('login'));
        wrongCallback.searchParams.set('redirect_uri', 'https://other.invalid/callback');
        const wrongState = new URL(hosted('login'));
        wrongState.searchParams.set('state', 'short');
        const repeatedParam = new URL(hosted('login'));
        repeatedParam.searchParams.append('state', token('D'));
        const responses = [
            new Response(null, { status: 303, headers: { Location: hosted('login'), 'Cache-Control': 'no-store' } }),
            new Response(JSON.stringify({ error: 'unavailable' }), { status: 503,
                headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }),
            new Response(JSON.stringify({ authorizationUrl: hosted('login') }), { status: 200,
                headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' } }),
            accepted(hosted('login', 'https://evil.example')),
            accepted(wrongCallback.href),
            accepted(wrongState.href),
            accepted(repeatedParam.href),
            new Response(JSON.stringify({ authorizationUrl: hosted('login'), uid: 'k_foreign' }), {
                status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
            }),
        ];
        for (const response of responses) {
            const send = vi.fn<typeof fetch>().mockResolvedValue(response);
            await expect(beginKindeGuestTransferOAuth(options(source, 'login', send, navigate)))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            const reserved = readKindeGuestTransferIntentForOwnTab();
            expect(reserved?.id).toMatch(/^[a-f0-9]{32}$/);
            expect(await get(guestKey)).toBe(original);
            await cancelKindeGuestTransferIntent(reserved!.id);
        }
        expect(navigate).not.toHaveBeenCalled();
        expect(await get('logbook:v2:user:guest')).toBeUndefined();
    });

    it('preserves the reservation and guest ciphertext when the network is ambiguous', async () => {
        const source = await inspectKindeGuestTransferSource();
        const original = await get(guestKey);
        const navigate = vi.fn<(url: string) => void>();
        const send = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
        await expect(beginKindeGuestTransferOAuth(options(source, 'register', send, navigate)))
            .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(readKindeGuestTransferIntentForOwnTab()?.mode).toBe('register');
        expect(navigate).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(original);
    });

    it('does not navigate on a concurrent guest edit or transfer to another tab', async () => {
        for (const changed of ['tab', 'edit'] as const) {
            const source = await inspectKindeGuestTransferSource();
            const navigate = vi.fn<(url: string) => void>();
            const send = vi.fn<typeof fetch>().mockImplementation(async () => {
                if (changed === 'tab') {
                    sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
                } else {
                    await updateArchiveRecord<LocalEnvelope>('guest', current => {
                        if (!current) throw new Error('Missing guest');
                        return { ...current, revision: current.revision + 1,
                            data: { ...current.data, profile: { ...current.data.profile, height: '188' } } };
                    });
                }
                return accepted(hosted('login'));
            });
            await expect(beginKindeGuestTransferOAuth(options(source, 'login', send, navigate)))
                .rejects.toThrow();
            expect(navigate).not.toHaveBeenCalled();
            expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).not.toBeNull();
            expect((await readLocal('guest'))?.data.profile?.height)
                .toBe(changed === 'edit' ? '188' : '183');
            if (changed === 'edit') {
                const intent = readKindeGuestTransferIntentForOwnTab()!;
                await cancelKindeGuestTransferIntent(intent.id);
            } else {
                const intent = JSON.parse(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')!);
                await abandonKindeGuestTransferIntentExplicitly(intent.id);
            }
        }
    });
});

describe('durable guest-only Kinde handoff observation (no account cutover)', () => {
    const UID = 'k_' + 'A'.repeat(43);
    const CSRF = 'A'.repeat(43);
    const cookie = () => '__Host-logbook_csrf=' + CSRF;
    const session = () => ({
        authenticated: true, uid: UID, emailVerified: true, fenceEpoch: 1,
        healthConsentRevision: 1,
    });
    const consent = () => ({
        uid: UID, status: 'active', revision: 1, fenceEpoch: 1,
        privacyVersion: LEGAL_VERSIONS.privacy,
        termsVersion: LEGAL_VERSIONS.terms,
        acceptedAt: '2026-11-15T10:00:00.000Z',
        observedAtMs: Date.parse('2026-11-15T10:00:00.000Z'),
    });
    const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
        status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
    const trustedReads = () => {
        const routes = [
            '/api/auth/session', '/v1/consent/status', '/api/auth/session',
            '/api/auth/kinde/transfer/status',
        ];
        const responses = [
            reply(session()), reply(consent()), reply(session()),
            reply({ status: 'matched', uid: UID, fenceEpoch: 1 }),
        ];
        return vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
            const route = routes.shift();
            if (url !== route || !route || init?.method !== 'POST'
                || init.credentials !== 'same-origin' || init.cache !== 'no-store'
                || init.redirect !== 'error' || init.body !== undefined) {
                throw new Error('Unexpected non-read-only Kinde request');
            }
            return responses.shift()!;
        });
    };
    const prepare = async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        return { source, intent };
    };
    const stage = async () => {
        const { source, intent } = await prepare();
        const send = trustedReads();
        const record = await stageKindeGuestTransferHandoff({
            source, intent, send, browserCookies: cookie, stillCurrent: () => true,
        });
        expect(send).toHaveBeenCalledTimes(4);
        return { source, intent, record };
    };


    it('rejects device-only drafts before escrow preparation, preserving their AEAD bytes', async () => {
        const name = 'draft:buffered:guest-field';
        writeDeviceValue(name, 'pending-value', 'guest');
        const sealedKey = protectedDeviceKey(name, 'guest');
        const original = localStorage.getItem(sealedKey);
        expect(original).toMatch(/^tlb-sealed:v1:/);
        await expect(inspectKindeGuestTransferSource()).rejects.toThrow(/bozze o recuperi/);
        expect(localStorage.getItem(sealedKey)).toBe(original);
        expect(readDeviceValueStrict(name, 'guest')).toBe('pending-value');
        writeDeviceValue(name, null, 'guest');
        await expect(inspectKindeGuestTransferSource()).resolves.toMatchObject({
            kind: 'source-observed',
        });
    });

    it('rejects synchronous draft writes from other tabs after registration is reserved', async () => {
        const name = 'draft:buffered:guest-field';
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const sealedKey = protectedDeviceKey(name, 'guest');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        // A new JS realm can reopen the same guest vault without adopting
        // the tab receipt: the shared denial must still be in force.
        lockAllVaults();
        await createAndMigrateVault('guest');
        expect(() => writeDeviceValue(name, 'foreign-tab-edit', 'guest'))
            .toThrow(GuestKindeTransferFrozenError);
        expect(() => writeDeviceValue(name, null, 'guest'))
            .toThrow(GuestKindeTransferFrozenError);
        expect(localStorage.getItem(sealedKey)).toBeNull();
        await abandonKindeGuestTransferIntentExplicitly(intent.id);
        writeDeviceValue(name, 'editable-after-cancel', 'guest');
        expect(readDeviceValueStrict(name, 'guest')).toBe('editable-after-cancel');
    });

    it('blocks optimistic domain edits from another current-version tab after reservation', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'register');
        const sealed = await get(guestKey);
        const snapshot = useAppStore.getState().userData;
        await expect(useAppStore.getState().dispatchDomainOperation({
            type: 'profile.patch', patch: { height: '194' },
        })).rejects.toBeInstanceOf(GuestKindeTransferFrozenError);
        expect(useAppStore.getState().userData).toEqual(snapshot);
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
        expect(await get(guestKey)).toBe(sealed);
    });

    it('does not optimistically replace a guest snapshot while a transfer reservation exists', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'register');
        const sealed = await get(guestKey);
        const snapshot = useAppStore.getState().userData;
        useAppStore.getState().setUserData({
            ...snapshot!, profile: { ...snapshot!.profile, height: '199' },
        });
        expect(useAppStore.getState().userData).toEqual(snapshot);
        expect(useAppStore.getState().localPersistenceBlocked).toBe(true);
        expect(useAppStore.getState().saveError).toMatch(/Trasferimento ospite in corso/);
        expect(await get(guestKey)).toBe(sealed);
    });

    it('never unfreezes device drafts by cancelling a reservation with an existing encrypted handoff', async () => {
        const { intent, record } = await stage();
        const name = 'draft:measurement:2026-12-03';
        await expect(cancelKindeGuestTransferIntent(intent.id)).rejects.toThrow(/ritira prima il marker/);
        await expect(abandonKindeGuestTransferIntentExplicitly(intent.id))
            .rejects.toThrow(/Impossibile verificare l’archivio/);
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
        expect(() => writeDeviceValue(name, 'unsynced', 'guest'))
            .toThrow(GuestKindeTransferFrozenError);
        await retireStagedKindeGuestHandoffExplicitly(record.intentId);
        await cancelKindeGuestTransferIntent(intent.id);
        writeDeviceValue(name, 'editable-after-safe-retirement', 'guest');
        expect(readDeviceValueStrict(name, 'guest')).toBe('editable-after-safe-retirement');
    });

    it('rejects login-mode guest handoff before Auth I/O or encrypted writes', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        const original = await get(guestKey);
        const send = trustedReads();
        await expect(stageKindeGuestTransferHandoff({
            source, intent, send, browserCookies: cookie, stillCurrent: () => true,
        })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(send).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(original);
        expect((await readLocal('guest'))?.guestKindeHandoff).toBeUndefined();
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
    });

    it('persists a consent-fenced marker in authenticated guest ciphertext, never in the account', async () => {
        const initial = await get(guestKey);
        const { source, intent, record } = await stage();
        expect(record).toMatchObject({
            format: 1, intentId: intent.id, guestGeneration: generation,
            sourceRevision: source.witness.sourceRevision,
            stagedRevision: source.witness.sourceRevision + 1,
            sourceDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
            targetUid: UID, fenceEpoch: 1, consentRevision: 1,
        });
        const saved = await readLocal('guest');
        expect(saved?.guestKindeHandoff).toEqual(record);
        expect(saved?.data).toEqual(seed());
        expect(saved?.pending).toEqual([]);
        expect(saved?.actorSeq).toBe(0);
        expect(saved?.revision).toBe(1);
        const ciphertext = await get(guestKey);
        expect(ciphertext).not.toBe(initial);
        expect(typeof ciphertext).toBe('string');
        expect(ciphertext).toMatch(/^tlb-sealed:v1:/);
        expect(ciphertext).not.toContain(UID);
        expect(ciphertext).not.toContain(intent.id);
        expect(await get('logbook:v2:user:' + UID)).toBeUndefined();
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
        await expect(inspectStagedKindeGuestHandoff()).resolves.toEqual({
            kind: 'staged', source: 'intact', record,
        });
        await expect(inspectKindeGuestTransferSource()).rejects.toThrow(/recuperi ancora da gestire/);
        expect(await get(guestKey)).toBe(ciphertext);
    });

    it('rejects a guest ciphertext replaced while its real SHA-256 is in flight', async () => {
        const original = await get<string>(guestKey);
        const guest = (await readLocal('guest'))!;
        const replacement = sealLocalJson(requireUnlockedLocalKey('guest'), 'guest', guestKey, {
            ...guest, revision: guest.revision + 1,
            data: { ...guest.data, profile: { ...guest.data.profile, height: '190' } },
        });
        expect(replacement).not.toBe(original);
        const digest = crypto.subtle.digest.bind(crypto.subtle);
        const proof = vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (algorithm, bytes) => {
            const result = await digest(algorithm, bytes);
            await set(guestKey, replacement);
            return result;
        });
        await expect(readGuestKindeSourceCiphertextDigest()).rejects.toThrow(/Sorgente guest cambiata/);
        expect(proof).toHaveBeenCalledOnce();
        expect(await get(guestKey)).toBe(replacement);
        expect((await readLocal('guest'))?.data.profile?.height).toBe('190');
    });

    it('refuses late legacy-tab device bytes even when the sealed IDB handoff is unchanged', async () => {
        const { record } = await stage();
        const original = await get(guestKey);
        const lateKey = 'logbook:v2:guest:sealed:draft:buffered:late-legacy-tab';
        localStorage.setItem(lateKey, 'tlb-sealed:v1:unverified-independent-copy');
        // A same-origin old tab can bypass the new synchronous deny-only
        // guard. The separate device inventory must still block import.
        await expect(readGuestKindeSourceCiphertextDigest())
            .rejects.toThrow(/bozze o recuperi/);
        expect(await get(guestKey)).toBe(original);
        expect(localStorage.getItem(lateKey)).toBe('tlb-sealed:v1:unverified-independent-copy');
        await expect(inspectStagedKindeGuestHandoff()).resolves.toEqual({
            kind: 'staged', source: 'intact', record,
        });
        // The intact IDB witness alone is deliberately not an import grant.
    });

    it('recovers the exact sealed marker after destroying the in-memory key grant', async () => {
        const { record } = await stage();
        const stored = await get(guestKey);
        sessionStorage.clear(); // A browser restart can lose the OAuth tab receipt.
        lockAllVaults();
        await createAndMigrateVault('guest');
        await expect(inspectStagedKindeGuestHandoff()).resolves.toEqual({
            kind: 'staged', source: 'intact', record,
        });
        expect(await get(guestKey)).toBe(stored);
    });

    it('fences business edits across independent IndexedDB writers once the handoff is durable', async () => {
        const { record } = await stage();
        const ciphertext = await get(guestKey);
        const attempted = await Promise.allSettled([
            updateArchiveRecord<LocalEnvelope>('guest', current => {
                if (!current) throw new Error('Missing guest');
                return { ...current, revision: current.revision + 1,
                    data: { ...current.data, profile: { ...current.data.profile, height: '188' } } };
            }),
            updateArchiveRecord<LocalEnvelope>('guest', current => {
                if (!current) throw new Error('Missing guest');
                return { ...current, data: { ...current.data, profile: { ...current.data.profile, height: '189' } } };
            }),
        ]);
        for (const result of attempted) {
            expect(result.status).toBe('rejected');
            if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(GuestKindeTransferFrozenError);
        }
        expect(await get(guestKey)).toBe(ciphertext);
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
        await expect(inspectStagedKindeGuestHandoff()).resolves.toEqual({
            kind: 'staged', source: 'intact', record,
        });
    });

    it('rejects marker retirement from an ordinary writer without an explicit cancellation witness', async () => {
        const { record } = await stage();
        const ciphertext = await get(guestKey);
        await expect(updateArchiveRecord<LocalEnvelope>('guest', current => {
            if (!current) throw new Error('Missing guest');
            return { ...current, revision: current.revision + 1, guestKindeHandoff: undefined };
        })).rejects.toBeInstanceOf(GuestKindeTransferFrozenError);
        expect(await get(guestKey)).toBe(ciphertext);
        expect((await readLocal('guest'))?.guestKindeHandoff).toEqual(record);
    });

    it.each(['business', 'metadata'] as const)(
        'rejects %s mutation of the input before a forged handoff retirement',
        async kind => {
            const { record } = await stage();
            const ciphertext = await get(guestKey);
            await expect(updateArchiveRecord<LocalEnvelope>('guest', current => {
                if (!current) throw new Error('Missing guest');
                // A callback may mutate the decrypted input before returning
                // a distinct record: the fence must compare against pre-callback bytes.
                if (kind === 'business') {
                    if (!current.data.profile) throw new Error('Missing profile');
                    current.data.profile.height = '999';
                } else {
                    current.closedWorkoutIds = ['late-writer'];
                }
                return { ...current, revision: current.revision + 1, guestKindeHandoff: undefined };
            }, { guestHandoffRetirementIntentId: record.intentId }))
                .rejects.toBeInstanceOf(GuestKindeTransferFrozenError);
            expect(await get(guestKey)).toBe(ciphertext);
            expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
            await expect(inspectStagedKindeGuestHandoff()).resolves.toEqual({
                kind: 'staged', source: 'intact', record,
            });
        },
    );

    it('keeps unchanged guest ciphertext for an identity no-op while handoff is staged', async () => {
        const { record } = await stage();
        const ciphertext = await get(guestKey);
        await expect(updateArchiveRecord<LocalEnvelope>('guest', current => current))
            .resolves.toBeUndefined();
        expect(await get(guestKey)).toBe(ciphertext);
        expect((await readLocal('guest'))?.guestKindeHandoff).toEqual(record);
    });

    it('blocks metadata-only writes during a handoff without tampering with its ciphertext', async () => {
        const { record } = await stage();
        const ciphertext = await get(guestKey);
        await expect(updateArchiveRecord<LocalEnvelope>('guest', current => {
            if (!current) throw new Error('Missing guest');
            return { ...current, closedWorkoutIds: ['closed-after-preparation'] };
        })).rejects.toBeInstanceOf(GuestKindeTransferFrozenError);
        expect((await readLocal('guest'))?.revision).toBe(record.stagedRevision);
        expect(await get(guestKey)).toBe(ciphertext);
    });

    it('cancels the encrypted handoff explicitly without deleting guest data or journal', async () => {
        const { record } = await stage();
        const data = (await readLocal('guest'))?.data;
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        await expect(retireStagedKindeGuestHandoffExplicitly('f'.repeat(32))).rejects.toThrow();
        expect((await readLocal('guest'))?.guestKindeHandoff).toEqual(record);
        await retireStagedKindeGuestHandoffExplicitly(record.intentId);
        const local = await readLocal('guest');
        expect(local?.guestKindeHandoff).toBeUndefined();
        expect(local?.revision).toBe(2);
        expect(local?.data).toEqual(data);
        expect(local?.pending).toEqual([]);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(await get('logbook:v2:user:' + UID)).toBeUndefined();
        await updateArchiveRecord<LocalEnvelope>('guest', current => {
            if (!current) throw new Error('Missing record after cancel');
            return { ...current, revision: current.revision + 1,
                data: { ...current.data, profile: { ...current.data.profile, height: '190' } } };
        });
        expect((await readLocal('guest'))?.data.profile?.height).toBe('190');
    });

    it('rejects malformed or forged persisted handoff metadata without rewriting ciphertext', async () => {
        await stage();
        // Inject authenticated but malformed ciphertext below the repository
        // barrier: a production writer is forbidden to mutate a staged handoff.
        const current = (await readLocal('guest'))!;
        await set(guestKey, sealLocalJson(requireUnlockedLocalKey('guest'),
            'guest', guestKey, { ...current, guestKindeHandoff: {
                ...current.guestKindeHandoff!, targetUid: 'guest', fenceEpoch: 0,
            } }));
        const stored = await get(guestKey);
        await expect(readLocal('guest')).rejects.toThrow(/guest non valida/);
        await expect(inspectStagedKindeGuestHandoff()).rejects.toThrow();
        expect(await get(guestKey)).toBe(stored);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
    });

    it('rejects a rounded MAX_SAFE_INTEGER staged revision without rewriting ciphertext', async () => {
        await stage();
        const current = (await readLocal('guest'))!;
        await set(guestKey, sealLocalJson(requireUnlockedLocalKey('guest'),
            'guest', guestKey, { ...current, revision: Number.MAX_SAFE_INTEGER,
                guestKindeHandoff: {
                    ...current.guestKindeHandoff!,
                    sourceRevision: Number.MAX_SAFE_INTEGER,
                    stagedRevision: Number.MAX_SAFE_INTEGER,
                } }));
        const retained = await get(guestKey);
        await expect(readLocal('guest')).rejects.toThrow(/guest non valida/);
        expect(await get(guestKey)).toBe(retained);
    });

    it('never stages without independent account consent and a matching Worker witness', async () => {
        const { source, intent } = await prepare();
        const before = await get(guestKey);
        for (const failedResponse of [
            [reply(session()), reply({ uid: UID, status: 'unregistered', revision: 0, fenceEpoch: 1 }), reply(session())],
            [reply(session()), reply(consent()), reply(session()), reply({ error: 'not-matched' }, 409)],
        ]) {
            const replies = [...failedResponse];
            const send = vi.fn<typeof fetch>().mockImplementation(async () => replies.shift()!);
            await expect(stageKindeGuestTransferHandoff({
                source, intent, stillCurrent: () => true, browserCookies: cookie, send,
            })).rejects.toThrow();
        }
        expect(await get(guestKey)).toBe(before);
        expect((await readLocal('guest'))?.guestKindeHandoff).toBeUndefined();
    });

    it('fences account cookie changes and concurrent guest updates before the IDB write', async () => {
        for (const kind of ['cookie', 'guest'] as const) {
            const { source, intent } = await prepare();
            let observedCookie = cookie();
            const routes = [
                '/api/auth/session', '/v1/consent/status', '/api/auth/session',
                '/api/auth/kinde/transfer/status',
            ];
            const responses = [
                reply(session()), reply(consent()), reply(session()),
                reply({ status: 'matched', uid: UID, fenceEpoch: 1 }),
            ];
            const send = vi.fn<typeof fetch>().mockImplementation(async (url) => {
                if (url !== routes.shift()) throw new Error('Unexpected route');
                const response = responses.shift()!;
                if (kind === 'cookie') observedCookie = '__Host-logbook_csrf=' + 'B'.repeat(43);
                if (kind === 'guest') {
                    await updateArchiveRecord<LocalEnvelope>('guest', current => {
                        if (!current) throw new Error('Missing guest');
                        return { ...current, revision: current.revision + 1,
                            data: { ...current.data, profile: { ...current.data.profile, height: '189' } } };
                    });
                }
                return response;
            });
            const before = await get(guestKey);
            await expect(stageKindeGuestTransferHandoff({
                source, intent, stillCurrent: () => true,
                browserCookies: () => observedCookie, send,
            })).rejects.toThrow();
            expect((await readLocal('guest'))?.guestKindeHandoff).toBeUndefined();
            if (kind === 'cookie') expect(await get(guestKey)).toBe(before);
            await cancelKindeGuestTransferIntent(intent.id);
        }
    });

    it('keeps the staged ciphertext but locks guest reads after an unauthorized owner switch', async () => {
        await stage();
        const saved = await get(guestKey);
        localStorage.setItem('logbook_is_guest', 'false');
        await expect(inspectStagedKindeGuestHandoff()).rejects.toThrow();
        expect(await get(guestKey)).toBe(saved);
        expect(await get('logbook:v2:user:' + UID)).toBeUndefined();
    });
});
