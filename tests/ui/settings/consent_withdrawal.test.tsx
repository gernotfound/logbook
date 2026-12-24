import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SettingsView from '../../../src/components/SettingsView';
import { AuthContext, defaultAuthContext } from '../../../src/contexts/AuthContextDef';
import { withdrawGuestHealthConsent } from '../../../src/lib/healthConsent';
import { captureSession } from '../../../src/lib/sync/session';
import { checkForAvailablePWAUpdate } from '../../../src/lib/pwaUpdate';
import { useDialogStore } from '../../../src/store/useDialogStore';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';

vi.hoisted(() => vi.resetModules());
vi.mock('../../../src/lib/healthConsent', async original => ({
    ...await original<typeof import('../../../src/lib/healthConsent')>(), withdrawGuestHealthConsent: vi.fn(),
}));
vi.mock('../../../src/lib/pwaUpdate', async original => ({
    ...await original<typeof import('../../../src/lib/pwaUpdate')>(), checkForAvailablePWAUpdate: vi.fn(),
}));

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const showAlert = vi.mocked(useDialogStore.getState().showAlert);
beforeEach(async () => {
    vi.mocked(withdrawGuestHealthConsent).mockReset();
    showAlert.mockReset().mockResolvedValue(undefined);
    await prepareUnlockedTestArchive('guest');
});
afterEach(cleanup);

function openSettings(section: RegExp, logout = vi.fn(async () => {})) {
    render(<AuthContext.Provider value={{ ...defaultAuthContext, isGuest: true, logout: logout as typeof defaultAuthContext.logout }}>
        <SettingsView />
    </AuthContext.Provider>);
    fireEvent.click(button(section));
    return logout;
}

describe('guest health consent withdrawal', () => {
    const open = (logout?: ReturnType<typeof vi.fn<() => Promise<void>>>) => {
        const result = openSettings(/^Privacy/i, logout);
        fireEvent.click(button(/Revoca il consenso per i dati salute/));
        return result;
    };
    const confirm = () => act(async () => { fireEvent.click(button('Revoca il consenso e cancella i dati')); });

    it('records the withdrawal before clearing the device', async () => {
        expect(captureSession().owner).toBe('guest');
        const order: string[] = [];
        vi.mocked(withdrawGuestHealthConsent).mockImplementation(() => { order.push('withdrawn'); });
        const logout = open(vi.fn(async () => { order.push('cleared'); }));
        await confirm();
        expect(order).toEqual(['withdrawn', 'cleared']);
        expect(logout).toHaveBeenCalledExactlyOnceWith({ mode: 'force', skipConfirm: true });
        expect(screen.queryByRole('region', { name: 'Conferma revoca del consenso' })).toBeNull();
        expect(showAlert).not.toHaveBeenCalled();
    });

    it('clears nothing when the withdrawal could not be recorded', async () => {
        vi.mocked(withdrawGuestHealthConsent).mockImplementation(() => { throw new Error('storage'); });
        const logout = open();
        await confirm();
        expect(logout).not.toHaveBeenCalled();
        expect(showAlert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Non è stato possibile verificare o registrare la revoca'));
        expect(button('Revoca il consenso e cancella i dati').disabled).toBe(false);
    });

    it('says that the data are blocked but still present when clearing fails', async () => {
        open(vi.fn(async () => { throw new Error('purge'); }));
        await confirm();
        expect(showAlert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('la pulizia del dispositivo non è stata completata'));
    });

    it('runs once even when the person presses twice', async () => {
        let finish!: () => void;
        const logout = open(vi.fn(() => new Promise<void>(resolve => { finish = resolve; })));
        await confirm();
        expect(button('Revoca in corso…').disabled).toBe(true);
        expect(button('Annulla').disabled).toBe(true);
        fireEvent.click(button('Revoca in corso…'));
        await act(async () => { finish(); });
        expect(logout).toHaveBeenCalledOnce();
        expect(withdrawGuestHealthConsent).toHaveBeenCalledOnce();
    });
});

describe('manual update check', () => {
    it.each([
        ['available', 'Nuova versione trovata'],
        ['current', 'TheLogBook è aggiornato'],
        ['unavailable', 'Non è stato possibile verificare la versione'],
        ['error', 'Errore durante il controllo'],
    ])('reports %s', async (status, message) => {
        const check = vi.mocked(checkForAvailablePWAUpdate).mockReset();
        if (status === 'error') check.mockRejectedValue(new Error('offline'));
        else check.mockResolvedValue(status as Awaited<ReturnType<typeof checkForAvailablePWAUpdate>>);
        openSettings(/Aspetto e applicazione/i);
        await act(async () => { fireEvent.click(button(/Cerca aggiornamenti/i)); });
        expect(showAlert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(message));
        expect(button(/Cerca aggiornamenti/i).disabled).toBe(false);
    });
});
