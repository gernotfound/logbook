import 'fake-indexeddb/auto';
import { clear, get, set } from 'idb-keyval';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { initializeLocal, readLocal } from '../sync/localArchiveBootstrap';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { activateGuestSession, GUEST_SESSION_KEY, invalidateSession } from '../sync/session';
import { lockAllVaults } from '../sync/secureArchiveSession';
import { useAppStore } from '../../store/useAppStore';
import { assertKindeGuestTransferSourceStillIntact, inspectKindeGuestTransferSource } from './kindeCandidateGuestTransferSource';
import {
    abandonKindeGuestTransferIntentExplicitly,
    cancelKindeGuestTransferIntent,
    readKindeGuestTransferIntentForOwnTab,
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
