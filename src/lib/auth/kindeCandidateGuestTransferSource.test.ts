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
});
