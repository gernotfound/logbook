import 'fake-indexeddb/auto';
import { clear } from 'idb-keyval';
import { afterEach, beforeEach, vi } from 'vitest';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { initializeLocal } from '../sync/localArchiveBootstrap';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { activateGuestSession, GUEST_SESSION_KEY } from '../sync/session';
import { lockAllVaults } from '../sync/secureArchiveSession';
import { useAppStore } from '../../store/useAppStore';

export const generation = 'c'.repeat(32);
export const guestKey = 'logbook:v2:guest';
export const seed = (): UserData => UserDataSchema.parse({
    profile: { height: '183' },
    history: [{ id: 'guest-workout', date: '2026-12-01', routineName: 'Ospite', exercises: [] }],
    nutrition: { '2026-12-01': { meals: [] } },
}) as unknown as UserData;

export function registerGuestTransferSourceFixture() {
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
}
