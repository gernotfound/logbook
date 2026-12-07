import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ui = vi.hoisted(() => ({
    logout: vi.fn(),
    showConfirm: vi.fn(),
    showAlert: vi.fn(),
    showPasswordPrompt: vi.fn(),
    currentUser: null as { uid: string } | null,
    isGuest: true,
}));

vi.mock('../../../src/hooks/useAuth', () => ({
    useAuth: () => ({ currentUser: ui.currentUser, isGuest: ui.isGuest, logout: ui.logout }),
}));
vi.mock('../../../src/store/useDialogStore', () => ({
    useDialogStore: (selector: (state: typeof ui) => unknown) => selector(ui),
}));
vi.mock('../../../src/lib/firebase', () => { throw new Error('Guest settings loaded Firebase'); });
vi.mock('../../../src/lib/auth/recentAuth', () => { throw new Error('Guest settings loaded recent Auth'); });
vi.mock('../../../src/lib/auth/revokeSessions', () => { throw new Error('Guest settings loaded session revocation'); });
vi.mock('../../../src/lib/healthDataErasure', () => { throw new Error('Guest settings loaded cloud erasure'); });
vi.mock('../../../src/lib/db/db_account', () => { throw new Error('Guest settings loaded account purge'); });

vi.mock('../../../src/lib/db/backupSnapshot', () => { throw new Error('Public guest settings loaded the cloud backup facade'); });
vi.mock('../../../src/lib/db/backupSnapshotLegacy', () => { throw new Error('Public guest settings loaded Firestore backup'); });

import { useGuestSettings } from '../../../src/hooks/useGuestSettings';
import { authenticatedIdentitySource } from '../../../src/lib/sync/authenticatedIdentitySource';
import { AccountCard } from '../../../src/components/UI/AccountCard';
import { AccountSettingsTab } from '../../../src/components/Settings/AccountSettingsTab';
import { activateGuestSession, captureSession, GUEST_SESSION_KEY, invalidateSession } from '../../../src/lib/sync/session';

beforeEach(() => {
    vi.clearAllMocks();
    ui.currentUser = null;
    ui.isGuest = true;
    localStorage.clear();
    localStorage.setItem('logbook_is_guest', 'true');
    localStorage.setItem(GUEST_SESSION_KEY, 'guest-settings-generation');
    activateGuestSession('guest-settings-generation');
    ui.showConfirm.mockResolvedValue(true);
    ui.showAlert.mockResolvedValue(undefined);
    ui.logout.mockResolvedValue(undefined);
});

describe('Settings guest boundary', () => {
    it('offers only owner-scoped local deletion to the guest', () => {
        const onDeleteAccount = vi.fn();
        const view = render(<AccountSettingsTab onDeleteAccount={onDeleteAccount} />);
        expect(screen.getByRole('button', { name: 'Elimina dati locali' })).toBeTruthy();
        expect(screen.getByText('Elimina permanentemente tutti i dati salvati su questo dispositivo. Questa azione è irreversibile.')).toBeTruthy();
        expect(screen.queryByRole('button', { name: /Elimina account e dati/ })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Elimina dati locali' }));
        expect(onDeleteAccount).toHaveBeenCalledOnce();
        view.unmount();
    });

    it('does not expose local deletion to an account-shaped or unbound identity', () => {
        const onDeleteAccount = vi.fn();
        ui.currentUser = { uid: 'legacy-account' };
        const view = render(<AccountSettingsTab onDeleteAccount={onDeleteAccount} />);
        expect(screen.queryByRole('button', { name: 'Elimina dati locali' })).toBeNull();
        ui.currentUser = null;
        ui.isGuest = false;
        view.rerender(<AccountSettingsTab onDeleteAccount={onDeleteAccount} />);
        expect(screen.queryByRole('button', { name: 'Elimina dati locali' })).toBeNull();
        expect(onDeleteAccount).not.toHaveBeenCalled();
        view.unmount();
    });

    it('renders and exits the guest account card without loading legacy account modules', () => {
        const view = render(<AccountCard />);
        expect(screen.getByRole('heading', { name: 'Modalità locale' })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Esci dalla modalità locale' }));
        expect(ui.logout).toHaveBeenCalledOnce();
        view.unmount();
    });

    it('keeps the App startup import independent of Firebase-only gates', async () => {
        const { default: App } = await import('../../../src/App');
        expect(typeof App).toBe('function');
    });

    it('exposes local actions without mounting the legacy settings or cloud backup facade', () => {
        const { result } = renderHook(() => useGuestSettings());
        expect(typeof result.current.handleDeleteAccount).toBe('function');
        expect(typeof result.current.handleExportBackup).toBe('function');
        expect(result.current).not.toHaveProperty('handleDeleteHealthData');
        expect(result.current).not.toHaveProperty('handleLogoutEverywhere');
    });

    it('delegates confirmed guest-data deletion only to the guest logout lifecycle', async () => {
        const { result } = renderHook(() => useGuestSettings());
        await act(async () => result.current.handleDeleteAccount());
        expect(ui.showConfirm).toHaveBeenCalledOnce();
        expect(ui.logout).toHaveBeenCalledWith({ mode: 'force' });
    });

    it('does not delete a replacement guest generation after asynchronous confirmation', async () => {
        ui.showConfirm.mockImplementationOnce(async () => {
            invalidateSession();
            return true;
        });
        const { result } = renderHook(() => useGuestSettings());
        await act(async () => result.current.handleDeleteAccount());
        expect(ui.logout).not.toHaveBeenCalled();
    });

    it('rejects stale guest controls after the local owner changes to an account', async () => {
        const { result } = renderHook(() => useGuestSettings());
        localStorage.removeItem('logbook_is_guest');
        // The general jsdom runner already leases a test identity reader.
        // The isolated runner does not; neither may replace another reader.
        const release = authenticatedIdentitySource.hasReader()
            ? () => {}
            : authenticatedIdentitySource.install(() => ({ uid: 'other-owner' }));
        try {
            expect(captureSession().owner).toMatch(/^user:/);
            await act(async () => {
                await result.current.handleDeleteAccount();
                await result.current.handleLogout();
                await result.current.handleExportBackup();
            });
            expect(ui.showConfirm).not.toHaveBeenCalled();
            expect(ui.logout).not.toHaveBeenCalled();
            expect(ui.showAlert).not.toHaveBeenCalled();
        } finally { release(); }
    });
});
