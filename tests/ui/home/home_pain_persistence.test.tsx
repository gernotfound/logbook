import React from 'react';
import { act, renderHook, waitFor, cleanup } from '@testing-library/react';
import { update } from 'idb-keyval';
import { captureSession, invalidateSession } from '../../../src/lib/sync/session';
import { initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { UserDataSchema } from '../../../src/lib/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useHomeView } from '../../../src/hooks/useHomeView';
import { useAppStore } from '../../../src/store/useAppStore';
import { useDialogStore } from '../../../src/store/useDialogStore';
import type { UserData } from '../../../src/types';
import { emptyUserData, renderWithProviders, renderWithReadyGuest } from '../../setup';
import HomeView from '../../../src/components/Home/HomeView';
import { UNEXPECTED_FAILURE } from '../../../src/lib/userMessage';

const originalDispatch = useAppStore.getState().dispatchDomainOperation;
afterEach(() => {
    cleanup();
    useAppStore.setState({ dispatchDomainOperation: originalDispatch });
});

it('shows that data are loading until they are ready', () => {
    const { getByRole } = renderWithReadyGuest(<HomeView onNavigate={vi.fn()} />, { userData: null });
    expect(getByRole('status').textContent).toBe('Recupero dei dati in corso...');
});

describe('home pain persistence', () => {
    it('observes a rejected domain write so it cannot become an unhandled rejection', async () => {
        const rejection = new Error('IndexedDB pain write failed');
        const dispatchDomainOperation = vi.fn().mockRejectedValueOnce(rejection);
        useAppStore.setState({ dispatchDomainOperation });

        let hookResult: ReturnType<typeof useHomeView> | null = null;
        function TestHomeComponent() {
            const latest = useHomeView();
            React.useEffect(() => { hookResult = latest; });
            return <div>{latest.loading ? 'loading' : 'ready'}</div>;
        }

        renderWithProviders(<TestHomeComponent />, {
            userData: { ...emptyUserData, activePains: [] } as any,
        });

        act(() => {
            if (!hookResult || hookResult.loading) throw new Error('Home hook not ready');
            hookResult.toggleActivePain('chest_upper');
        });
        await act(async () => {
            await Promise.resolve();
        });

        expect(dispatchDomainOperation).toHaveBeenCalledWith({
            type: 'active-pains.set',
            pains: ['chest_upper'],
        });
    });

    it('removes a pain only after confirmation, from the latest list and for the same person', async () => {
        const dispatchDomainOperation = vi.fn().mockResolvedValue({ ok: true, status: 'synced' });
        const confirm = vi.mocked(useDialogStore.getState().showConfirm);
        const pains = (activePains: string[]) => useAppStore.setState({ userData: { ...emptyUserData, activePains } as UserData });
        useAppStore.setState({ dispatchDomainOperation });
        pains(['chest']);
        const { result } = renderHook(() => useHomeView());
        await waitFor(() => expect(result.current.loading).toBe(false));
        const remove = () => act(async () => { if (!result.current.loading) result.current.toggleActivePain('chest'); });

        confirm.mockResolvedValueOnce(false);
        await remove();
        expect(confirm).toHaveBeenLastCalledWith('Rimuovere “Petto” dai muscoli doloranti?');
        confirm.mockImplementationOnce(async () => { invalidateSession(); return true; });
        await remove();
        expect(dispatchDomainOperation).not.toHaveBeenCalled();
        confirm.mockImplementationOnce(async () => { pains(['chest', 'back_lats']); return true; });
        await remove();
        expect(dispatchDomainOperation).toHaveBeenCalledExactlyOnceWith({ type: 'active-pains.set', pains: ['back_lats'] });
    });

    it('rolls back optimistic pains when the encrypted IndexedDB commit fails', async () => {
        const owner = captureSession().owner;
        await prepareUnlockedTestArchive(owner);
        const data = UserDataSchema.parse({ activePains: [] });
        await initializeLocal(owner, data);
        useAppStore.setState({
            dataOwner: owner, userData: data, dispatchDomainOperation: originalDispatch,
            localPersistenceBlocked: false, saveError: null,
        });

        const { result } = renderHook(() => useHomeView());
        await waitFor(() => expect(result.current.loading).toBe(false));
        vi.mocked(update).mockRejectedValueOnce(new Error('Injected IndexedDB pain write failure'));
        act(() => {
            const home = result.current;
            if (home.loading) throw new Error('Home hook not ready');
            home.toggleActivePain('chest_upper');
        });
        await act(async () => { await useAppStore.getState().flushPendingSyncs(); });

        await waitFor(() => expect(useAppStore.getState().syncHealth).toBe('failed'));
        expect(useAppStore.getState().userData?.activePains).toEqual([]);
        const durable = await readLocal(owner);
        expect(durable?.data.activePains).toEqual([]);
        expect(durable?.pending).toEqual([]);
        expect(useAppStore.getState().saveError).toBe(UNEXPECTED_FAILURE);
    });
});
