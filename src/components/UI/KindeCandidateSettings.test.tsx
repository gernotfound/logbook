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
        render(<KindeCandidateSettings management={<div>Gestione dati e consenso Kinde</div>}
            onBack={onBack} onCloseArchive={vi.fn()} onLogout={onLogout} busy={false} />);
        expect(screen.getByText('Gestione dati e consenso Kinde')).toBeDefined();
        fireEvent.click(screen.getByRole('radio', { name: 'Scuro' }));
        expect(useAppearanceStore.getState().preference).toBe('dark');
        fireEvent.click(screen.getByRole('button', { name: 'Torna alla Home' }));
        expect(onBack).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByRole('button', { name: 'Termina sessione TheLogBook' }));
        expect(onLogout).toHaveBeenCalledOnce();
    });

    it('shows legal documents only after the owner opens them', async () => {
        render(<KindeCandidateSettings management={null} onBack={vi.fn()}
            onCloseArchive={vi.fn()} onLogout={vi.fn()} busy={false} />);
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Informativa sulla privacy' }));
        await waitFor(() => expect(screen.getByRole('dialog')).toBeDefined());
        fireEvent.click(screen.getByRole('button', { name: 'Chiudi informativa' }));
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});
