import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const authState = vi.hoisted(() => ({
    isGuest: true,
    loginAsGuest: async () => {},
    logout: vi.fn(async () => {}),
}));

vi.mock('../../../src/hooks/useAuth', () => ({
    useAuth: () => authState,
}));



vi.mock('../../../src/components/UI/ErrorBoundary', () => ({
    default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('../../../src/components/UI/BottomNav', () => ({
    default: () => <nav data-testid="bottom-nav" />,
}));

vi.mock('../../../src/components/UI/GlobalDialog', () => ({
    GlobalDialog: () => <div data-testid="global-dialog" />,
}));

vi.mock('../../../src/components/UI/ReloadPrompt', () => ({
    default: () => null,
}));


vi.mock('../../../src/components/UI/ConsentOverlay', () => ({
    ConsentOverlay: () => null,
}));

vi.mock('../../../src/components/UI/KindeAccountEntry', () => ({
    KindeAccountEntry: ({ identityOnly, candidateMode, candidateLifecycleEnabled }: {
        identityOnly?: boolean; candidateMode?: string; candidateLifecycleEnabled?: boolean;
    }) => <div data-testid="kinde-identity-entry" data-identity-only={String(Boolean(identityOnly))}
        data-candidate-mode={candidateMode ?? ''} data-lifecycle={String(Boolean(candidateLifecycleEnabled))} />,
}));

vi.mock('../../../src/components/Home/HomeView', () => ({
    default: () => <div>Home view</div>,
}));
vi.mock('../../../src/components/Training/TrainingView', () => ({
    default: () => <div>Training view</div>,
}));
vi.mock('../../../src/components/Nutrition/NutritionView', () => ({
    default: () => <div>Nutrition view</div>,
}));
vi.mock('../../../src/components/Data/DataView', () => ({
    default: () => <div>Data view</div>,
}));
vi.mock('../../../src/components/SettingsView', () => ({
    default: () => <div>Settings view</div>,
}));

import App from '../../../src/App';
import { useAppStore } from '../../../src/store/useAppStore';

const OVERLAY_SESSION_KEY = 'logbook_guest_login_overlay';

describe('guest login overlay presentation only (useAuth mocked; not a Account lifecycle test)', () => {
    beforeEach(() => {
        window.history.replaceState({}, '', '/');
        vi.restoreAllMocks();
        localStorage.clear();
        sessionStorage.clear();
        authState.isGuest = true;
        authState.logout.mockClear();
        useAppStore.getState().resetStore();
        useAppStore.setState({ syncing: false });
    });

    it('mounts only the identity Kinde account entry for unauthenticated visitors', async () => {
        authState.isGuest = false;
        render(<App />);
        expect(screen.getByTestId('global-dialog')).toBeTruthy();
        const entry = await screen.findByTestId('kinde-identity-entry');
        expect(entry.getAttribute('data-identity-only')).toBe('true');
        expect(entry.getAttribute('data-candidate-mode')).toBe('');
        expect(entry.getAttribute('data-lifecycle')).toBe('false');
        expect(screen.queryByRole('dialog', { name: 'Passaggio a Kinde non disponibile' })).toBeNull();
    });

    it('does not reopen retired fitness trial through its former query parameter', async () => {
        authState.isGuest = false;
        window.history.replaceState({}, '', '/?collaudo-kinde=1');
        render(<App />);
        const entry = await screen.findByTestId('kinde-identity-entry');
        expect(entry.getAttribute('data-candidate-mode')).toBe('');
        expect(entry.getAttribute('data-identity-only')).toBe('true');
        expect(entry.getAttribute('data-lifecycle')).toBe('false');
        expect(screen.queryByText('Torna all’accesso normale')).toBeNull();
    });

    it('ignores test query strings and always selects the same account entry', async () => {
        authState.isGuest = false;
        window.history.replaceState({}, '', '/?collaudo-kinde=1&altro=1');
        render(<App />);
        expect((await screen.findByTestId('kinde-identity-entry')).getAttribute('data-candidate-mode')).toBe('');
    });

    it('blocks bottom navigation and closes once the guest session ends', async () => {
        const view = render(<App />);
        expect(screen.getByTestId('bottom-nav')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Accedi' }));
        expect(screen.getByRole('dialog', { name: 'Passaggio a Kinde non disponibile' })).toBeTruthy();
        expect(screen.queryByTestId('bottom-nav')).toBeNull();
        expect(sessionStorage.getItem(OVERLAY_SESSION_KEY)).toBe('true');

        authState.isGuest = false;
        view.rerender(<App />);

        expect(screen.queryByRole('dialog', { name: 'Passaggio a Kinde non disponibile' })).toBeNull();
        expect(await screen.findByTestId('kinde-identity-entry')).toBeTruthy();
    });

    it('traps focus and restores the guest entry after Escape without invoking sign-in', () => {
        render(<App />);
        const open = screen.getByRole('button', { name: 'Accedi' });
        fireEvent.click(open);
        const dialog = screen.getByRole('dialog', { name: 'Passaggio a Kinde non disponibile' });
        const close = screen.getByRole('button', { name: 'Torna alla modalità locale' });
        expect(document.activeElement).toBe(close);
        fireEvent.keyDown(dialog, { key: 'Tab' });
        expect(document.activeElement).toBe(close);
        fireEvent.keyDown(dialog, { key: 'Escape' });
        expect(sessionStorage.getItem(OVERLAY_SESSION_KEY)).toBeNull();
        expect(document.activeElement).toBe(open);
        expect(screen.getByTestId('bottom-nav')).toBeTruthy();
        expect(authState.logout).not.toHaveBeenCalled();
    });

    it('shows an exit action next to login and delegates to the guarded guest logout flow', async () => {
        render(<App />);

        expect(screen.getByRole('button', { name: 'Accedi' })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Esci' }));

        await waitFor(() => {
            expect(authState.logout).toHaveBeenCalledWith({ mode: 'normal' });
        });
    });

    it('restores the guest login overlay from sessionStorage after a remount', () => {
        sessionStorage.setItem(OVERLAY_SESSION_KEY, 'true');

        const firstRender = render(<App />);
        expect(screen.getByRole('dialog', { name: 'Passaggio a Kinde non disponibile' })).toBeTruthy();
        expect(screen.queryByTestId('bottom-nav')).toBeNull();

        firstRender.unmount();
        render(<App />);

        expect(screen.getByRole('dialog', { name: 'Passaggio a Kinde non disponibile' })).toBeTruthy();
        expect(screen.queryByTestId('bottom-nav')).toBeNull();
        expect(sessionStorage.getItem(OVERLAY_SESSION_KEY)).toBe('true');
    });

});
