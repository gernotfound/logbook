import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAppearanceStore } from '../../store/useAppearanceStore';
import { KindeCandidateSettings } from './KindeCandidateSettings';

vi.mock('../../store/useAppStore', () => ({
    useAppStore: () => { throw new Error('Account Settings must not read the guest archive'); },
}));
vi.mock('../../hooks/usePWAInstall', () => ({
    usePWAInstall: () => ({ isInstallable: false, isIOSInstallable: false, promptInstall: vi.fn() }),
}));

describe('Kinde owner Settings', () => {
    afterEach(() => { act(() => { useAppearanceStore.setState({ preference: 'system', resolvedTheme: 'light' }); }); });

    it('uses device-only appearance without guest business state and keeps account management available', () => {
        const onBack = vi.fn();
        const onLogout = vi.fn().mockResolvedValue(undefined);
        render(<KindeCandidateSettings management={{ account: <div>Gestione dati e consenso Kinde</div>, privacy: null, data: null }}
            onBack={onBack} onCloseArchive={vi.fn()} onLogout={onLogout} busy={false} />);
        expect(screen.queryByRole('button', { name: 'Termina sessione TheLogBook' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Account e accesso/ }));
        expect(screen.getByText('Gestione dati e consenso Kinde').closest('.settings-detail-stack')).toHaveProperty('style.display', '');
        fireEvent.click(screen.getByRole('button', { name: 'Termina sessione TheLogBook' }));
        expect(onLogout).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByRole('button', { name: 'Torna alle impostazioni' }));
        fireEvent.click(screen.getByRole('button', { name: /Aspetto e applicazione/ }));
        fireEvent.click(screen.getByRole('radio', { name: 'Scuro' }));
        expect(useAppearanceStore.getState().preference).toBe('dark');
        fireEvent.click(screen.getByRole('button', { name: 'Torna alle impostazioni' }));
        fireEvent.click(screen.getByRole('button', { name: 'Torna alla Home' }));
        expect(onBack).toHaveBeenCalledOnce();
    });

    it('shows legal documents only after the owner opens them', async () => {
        render(<KindeCandidateSettings management={{ account: null, privacy: null, data: null }} onBack={vi.fn()}
            onCloseArchive={vi.fn()} onLogout={vi.fn()} busy={false} />);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Informativa sulla privacy' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Privacy/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Informativa sulla privacy' }));
        await waitFor(() => expect(screen.getByRole('dialog')).toBeDefined());
        fireEvent.click(screen.getByRole('button', { name: 'Chiudi informativa' }));
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});
