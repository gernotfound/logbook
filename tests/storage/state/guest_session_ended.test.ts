import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { protectedDeviceKey } from '../../../src/lib/sync/deviceStorageKeys';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import { clearSyncTimers } from '../../../src/store/slices/createSyncSlice';
import { GUEST_SESSION_KEY } from '../../../src/lib/sync/sessionKeys';
import { useAppStore } from '../../../src/store/useAppStore';
import type { UserData, WorkoutSession } from '../../../src/types';
import { emptyUserData, idbStore } from '../../setup';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';

const store = () => useAppStore.getState();
const height = (value: string): UserData => ({ ...emptyUserData, profile: { height: value } });
let sealed: unknown;

beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    store().resetStore();
    await prepareUnlockedTestArchive('guest');
    await initializeLocal('guest', height('175'));
    sealed = idbStore['logbook:v2:guest'];
    useAppStore.setState({ userData: height('175'), dataOwner: 'guest', localWorkout: null, localPersistenceBlocked: false, compatibilityStatus: 'ok' });
});
afterEach(() => { clearSyncTimers(); store().resetStore(); lockAllVaults(); vi.restoreAllMocks(); });

describe('guest closed from another tab', () => {
    beforeEach(() => { localStorage.setItem(GUEST_SESSION_KEY, 'another-guest-session'); });

    it('refuses every change left open here, and leaves the stored diary alone', async () => {
        await expect(store().dispatchDomainOperation({ type: 'profile.patch', patch: { height: '190' } })).rejects.toThrow(/altra scheda|sessione/i);
        await expect(store().saveUserData(data => ({ ...data!, profile: { height: '190' } }))).rejects.toThrow(/altra scheda|sessione/i);
        expect(store().userData?.profile?.height).toBe('175');
        expect(idbStore['logbook:v2:guest']).toBe(sealed);
    });
});

describe('workout that the device cannot store', () => {
    it('does not advance the diary in memory beyond what is saved', async () => {
        const activeWorkout = { id: 'live', date: '2026-08-20', exercises: [] } as WorkoutSession;
        const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
        store().setUserData({ ...height('190'), activeWorkout });
        setItem.mockRestore();
        expect(store()).toMatchObject({ localPersistenceBlocked: true, syncHealth: 'failed', localWorkout: null });
        expect(store().saveError).toContain('Il salvataggio su questo dispositivo non è riuscito');
        expect(store().userData?.profile?.height).toBe('175');
        expect((await readLocal('guest'))?.data.profile?.height).toBe('175');
        expect(localStorage.getItem(protectedDeviceKey('workout', 'guest'))).toBeNull();
    });
});
