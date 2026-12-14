import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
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

    it('separates ordinary account controls from synchronization and deletion without exposing unsupported credentials', () => {
        const onCloseArchive = vi.fn();
        const onLogout = vi.fn().mockResolvedValue(undefined);
        const accountDeletion = <button type="button">Verifica ricevuta</button>;
        const management = { account: <p>Registro verificabile</p>, accountDeletion, privacy: null, data: null };
        render(<KindeCandidateSettings management={management} onBack={vi.fn()} onCloseArchive={onCloseArchive}
            onLogout={onLogout} busy={false} />);
        fireEvent.click(screen.getByRole('button', { name: /Account e accesso/ }));
        expect(screen.getByRole('heading', { name: 'Il tuo account' })).toBeDefined();
        expect(screen.getByText('Registro verificabile').closest('.settings-detail-card')).toBeTruthy();
        expect(screen.getByRole('region', { name: 'Zona pericolosa' }).contains(screen.getByRole('button', { name: 'Verifica ricevuta' }))).toBe(true);
        expect(screen.queryByRole('button', { name: /Cambia password|Modifica email|Collega Google/ })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Chiudi archivio account' }));
        expect(onCloseArchive).toHaveBeenCalledOnce();
        expect(onLogout).not.toHaveBeenCalled();
    });

    it('mounts only the selected management section and releases its temporary state on exit', () => {
        const dispose = vi.fn();
        function RecoveryPreview() {
            useEffect(() => dispose, []);
            return <label>Anteprima recupero<input /></label>;
        }
        const management = { account: <RecoveryPreview />, privacy: null, data: <p>Backup personale</p> };
        const props = { management, onBack: vi.fn(), onCloseArchive: vi.fn(), onLogout: vi.fn(), busy: false };
        const { rerender } = render(<KindeCandidateSettings {...props} />);
        expect(screen.queryByLabelText('Anteprima recupero')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Account e accesso/ }));
        const preview = screen.getByLabelText('Anteprima recupero');
        rerender(<KindeCandidateSettings {...props} busy={true} />);
        expect(screen.getByLabelText('Anteprima recupero')).toBe(preview);
        expect((screen.getByRole('button', { name: 'Torna alle impostazioni' }) as HTMLButtonElement).disabled).toBe(true);
        expect(dispose).not.toHaveBeenCalled();
        rerender(<KindeCandidateSettings {...props} />);
        fireEvent.click(screen.getByRole('button', { name: 'Torna alle impostazioni' }));
        expect(screen.queryByLabelText('Anteprima recupero')).toBeNull();
        expect(dispose).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByRole('button', { name: /Dati e backup/ }));
        expect(screen.getByText('Backup personale')).toBeDefined();
    });

    it('moves focus into each selected section and returns it to the originating menu row', () => {
        render(<KindeCandidateSettings management={{ account: null, privacy: null, data: null }} onBack={vi.fn()}
            onCloseArchive={vi.fn()} onLogout={vi.fn()} busy={false} />);
        for (const title of ['Account e accesso', 'Privacy', 'Dati e backup', 'Aspetto e applicazione']) {
            const row = screen.getByRole('button', { name: new RegExp(title) });
            row.focus();
            fireEvent.click(row);
            expect(document.activeElement).toBe(screen.getByRole('heading', { name: title, level: 1 }));
            fireEvent.click(screen.getByRole('button', { name: 'Torna alle impostazioni' }));
            expect(document.activeElement).toBe(screen.getByRole('button', { name: new RegExp(title) }));
        }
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
