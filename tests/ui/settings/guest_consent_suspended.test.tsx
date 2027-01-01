import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GuestHealthConsentSuspended } from '../../../src/components/UI/GuestHealthConsentSuspended';
import { AuthContext, defaultAuthContext } from '../../../src/contexts/AuthContextDef';
import { reloadSuspendedConsent } from '../../../src/lib/sync/reloadSuspendedConsent';
import { useDialogStore } from '../../../src/store/useDialogStore';

vi.mock('../../../src/lib/sync/reloadSuspendedConsent', () => ({ reloadSuspendedConsent: vi.fn() }));

const logout = vi.fn(async (_options?: unknown) => {});
const showConfirm = vi.mocked(useDialogStore.getState().showConfirm);
const showAlert = vi.mocked(useDialogStore.getState().showAlert);
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const show = (status: 'withdrawn' | 'error') => render(<AuthContext.Provider value={{ ...defaultAuthContext, isGuest: true, logout }}>
    <GuestHealthConsentSuspended status={status} /></AuthContext.Provider>);

beforeEach(() => {
    logout.mockReset().mockResolvedValue(undefined);
    showConfirm.mockReset().mockResolvedValue(true);
    showAlert.mockReset().mockResolvedValue(undefined);
    vi.mocked(reloadSuspendedConsent).mockReset().mockResolvedValue(undefined);
});

describe('guest archive suspended after the consent was withdrawn', () => {
    it('deletes the data of this device only after a confirmation', async () => {
        show('withdrawn');
        showConfirm.mockResolvedValueOnce(false);
        await press('Elimina dati di questo dispositivo');
        expect(logout).not.toHaveBeenCalled();
        await press('Elimina dati di questo dispositivo');
        expect(logout).toHaveBeenCalledExactlyOnceWith({ mode: 'force' });
    });

    it('leaves without deleting, and explains a failure', async () => {
        show('withdrawn');
        logout.mockRejectedValueOnce(new Error('Uscita bloccata.'));
        await press('Esci dalla modalità locale');
        expect(logout).toHaveBeenCalledExactlyOnceWith({ mode: 'normal' });
        expect(showConfirm).not.toHaveBeenCalled();
        expect(showAlert).toHaveBeenCalledExactlyOnceWith(
            'L’uscita non è riuscita e i dati non sono stati cancellati. Riapri TheLogBook e riprova.');
    });

    it('does not offer a deletion when the consent cannot be verified', () => {
        show('error');
        expect(screen.getByRole('alert').textContent).toContain('Non è possibile leggere il consenso');
        expect(screen.queryByRole('button', { name: 'Elimina dati di questo dispositivo' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Prepara backup JSON' })).toBeDefined();
    });

    it('shows why the page could not be reloaded, until the next attempt', async () => {
        show('withdrawn');
        vi.mocked(reloadSuspendedConsent).mockRejectedValueOnce(new Error('Archivio occupato.'));
        await press('Ricarica pagina');
        expect(screen.getByRole('alert').textContent).toMatch(/^La pagina non è stata ricaricata/);
        await press('Ricarica pagina');
        expect(screen.queryByRole('alert')).toBeNull();
        expect(reloadSuspendedConsent).toHaveBeenCalledTimes(2);
    });

    it('opens the legal texts without a new consent', async () => {
        show('withdrawn');
        await press('Leggi l’informativa privacy');
        expect(screen.getByRole('dialog').textContent).toMatch(/privacy/i);
        await press('Leggi i termini e condizioni');
        expect((await screen.findByRole('dialog', { name: 'Termini e condizioni' })).textContent).toMatch(/termini/i);
    });
});
