import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { waitForPendingWrites } from '../../fixtures/localDocumentStore';
import { AuthProvider } from '../../fixtures/LocalAccountProvider';
import { useAuth } from '../../../src/hooks/useAuth';
import { auth, onAuthStateChanged } from '../../fixtures/accountReplica/accountClient';
import { DB } from '../../fixtures/accountReplica/db';
import { UserDataSchema } from '../../../src/lib/schema';
import { useAppStore } from '../../../src/store/useAppStore';
import { useDialogStore } from '../../../src/store/useDialogStore';
import { createAndMigrateVault } from '../../../src/lib/sync/secureArchiveMigration';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';

const user = {
    uid: 'pending-write-user', email: 'sync@example.com', emailVerified: true,
    providerData: [{ providerId: 'password' }],
    getIdToken: vi.fn(async () => 'synthetic-token'),
} as any;
const wrapper = ({ children }: { children: React.ReactNode }) => React.createElement(AuthProvider, null, children);

beforeEach(async () => {
    lockAllVaults();
    localStorage.clear();
    vi.clearAllMocks();
    (auth as any).currentUser = user;
    vi.mocked(onAuthStateChanged).mockImplementation((_auth, callback: any) => {
        callback(user);
        return () => {};
    });
    vi.mocked(DB.loadCloudPayload).mockResolvedValue(null);
    vi.mocked(DB.secureLogOut).mockResolvedValue(undefined);
    await createAndMigrateVault('user:pending-write-user');
    useAppStore.setState({
        dataOwner: 'user:pending-write-user',
        userData: UserDataSchema.parse({ profile: { height: '180' } }) as any,
        localWorkout: null,
        syncing: false,
        saveError: null,
        syncHealth: 'local-pending',
        compatibilityStatus: 'ok',
        compatibilityError: null,
    });
    vi.mocked(useDialogStore.getState().showUnsyncedDataLogout).mockResolvedValue('cancel');
});

describe('logout pending-write error semantics', () => {
    it('surfaces permission-denied as rejected instead of calling it offline', async () => {
        vi.mocked(waitForPendingWrites).mockRejectedValueOnce({ code: 'permission-denied' });
        const { result } = renderHook(() => useAuth(), { wrapper });
        await waitFor(() => expect(result.current.currentUser?.uid).toBe(user.uid));

        await act(async () => {
            await result.current.logout({ mode: 'normal' });
        });

        expect(useDialogStore.getState().showUnsyncedDataLogout).toHaveBeenCalledWith('rejected');
        expect(DB.secureLogOut).not.toHaveBeenCalled();
    });

    it('surfaces unknown pending-write failures as failed', async () => {
        vi.mocked(waitForPendingWrites).mockRejectedValueOnce(new Error('unexpected SDK failure'));
        const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { result } = renderHook(() => useAuth(), { wrapper });
        await waitFor(() => expect(result.current.currentUser?.uid).toBe(user.uid));

        await act(async () => {
            await result.current.logout({ mode: 'normal' });
        });

        expect(useDialogStore.getState().showUnsyncedDataLogout).toHaveBeenCalledWith('failed');
        expect(DB.secureLogOut).not.toHaveBeenCalled();
        consoleWarn.mockRestore();
    });
});
