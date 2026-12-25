import React from 'react';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useDialogStore } from '../../../src/store/useDialogStore';
import SettingsView from '../../../src/components/SettingsView';
import { GuestHealthConsentSuspended } from '../../../src/components/UI/GuestHealthConsentSuspended';
import { render } from '@testing-library/react';
import { AuthContext, defaultAuthContext } from '../../../src/contexts/AuthContextDef';

// Presentation fixture: settings belong to the guest realm, not Account Auth.
function renderGuestSettings(view: React.ReactElement) {
    return render(<AuthContext.Provider value={{ ...defaultAuthContext, isGuest: true }}>{view}</AuthContext.Provider>);
}

describe('SettingsView hierarchical navigation', () => {
    it('suspended guest rights remain local and voluntary without Account account controls', () => {
        renderGuestSettings(<GuestHealthConsentSuspended status="withdrawn" />);
        expect(screen.getByRole('button', { name: 'Elimina dati di questo dispositivo' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Prepara backup JSON' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Esci dalla modalità locale' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: /Presta un nuovo consenso/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /Elimina.*account/ })).toBeNull();
        expect(screen.queryByRole('link', { name: 'Scarica backup JSON' })).toBeNull();
    });

    it('opens the settings areas and preserves privacy/data content', () => {
        const onClose = vi.fn();
        renderGuestSettings(<SettingsView onClose={onClose} />);

        expect(screen.getByRole('heading', { name: 'Impostazioni' })).toBeDefined();
        expect(screen.getByRole('button', { name: /Account e accesso/i })).toBeDefined();
        expect(screen.getByRole('button', { name: /^Privacy/i })).toBeDefined();
        expect(screen.getByRole('button', { name: /Dati e backup/i })).toBeDefined();
        expect(screen.getByRole('button', { name: /Aspetto e applicazione/i })).toBeDefined();

        fireEvent.click(screen.getByRole('button', { name: /^Privacy/i }));
        expect(screen.getByRole('heading', { name: 'Privacy' })).toBeDefined();
        expect(screen.getByRole('button', { name: /Termini e condizioni/i })).toBeDefined();
        expect(screen.getByRole('button', { name: /Informativa sulla privacy/i })).toBeDefined();
        expect(screen.queryByRole('checkbox', { name: 'Statistiche di utilizzo' })).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Torna alle impostazioni' }));
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByRole('heading', { name: 'Impostazioni' })).toBeDefined();
        fireEvent.click(screen.getByRole('button', { name: /Dati e backup/i }));
        expect(screen.getByRole('heading', { name: 'Dati e backup' })).toBeDefined();
        expect(screen.getByRole('button', { name: /Esporta JSON/i })).toBeDefined();
        expect(screen.getByRole('button', { name: /Backup JSON/i })).toBeDefined();
        expect(screen.getByRole('button', { name: /Esporta dati \(CSV\)/i })).toBeDefined();
    });

    it('explains irreversible deletion and offers an optional export before consent withdrawal', () => {
        renderGuestSettings(<SettingsView />);
        fireEvent.click(screen.getByRole('button', { name: /^Privacy/i }));
        fireEvent.click(screen.getByRole('button', { name: /Revoca il consenso per i dati salute/ }));
        const section = screen.getByRole('region', { name: 'Conferma revoca del consenso' });
        expect(section.textContent).toMatch(/cancellazione dei dati e delle chiavi dell’ospite/i);
        expect(section.textContent).toMatch(/Non esiste un account cloud da eliminare/i);
        expect(section.textContent).toMatch(/esportazione è facoltativa/i);
        expect(section.textContent).toMatch(/informazioni sulla salute in chiaro/i);
        expect(screen.getByRole('button', { name: 'Esporta prima i miei dati' })).toBeDefined();
        expect(screen.getByRole('button', { name: 'Revoca il consenso e cancella i dati' })).toBeDefined();
        fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
        expect(screen.queryByRole('region', { name: 'Conferma revoca del consenso' })).toBeNull();
    });

    it.each([
        ['Informativa sulla privacy', 'Chiudi informativa'],
        ['Termini e condizioni', 'Chiudi termini'],
    ])('opens and dismisses the %s dialog without leaving settings', async (label, closeLabel) => {
        const onClose = vi.fn();
        renderGuestSettings(<SettingsView onClose={onClose} />);
        fireEvent.click(screen.getByRole('button', { name: /^Privacy/i }));

        fireEvent.click(screen.getByRole('button', { name: label }));
        const dialog = await screen.findByRole('dialog', { name: label });
        expect(dialog.getAttribute('aria-modal')).toBe('true');
        expect(screen.getByRole('button', { name: closeLabel })).toBeDefined();
        fireEvent.click(screen.getByRole('button', { name: closeLabel }));

        expect(screen.queryByRole('dialog', { name: label })).toBeNull();
        expect(screen.getByRole('heading', { name: 'Privacy' })).toBeDefined();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('groups theme, updates and storage diagnostics under Aspetto e applicazione', () => {
        renderGuestSettings(<SettingsView />);
        fireEvent.click(screen.getByRole('button', { name: /Aspetto e applicazione/i }));

        expect(screen.getByRole('heading', { name: 'Aspetto e applicazione' })).toBeDefined();
        expect(screen.getByRole('radio', { name: 'Sistema' })).toBeDefined();
        expect(screen.getByRole('radio', { name: 'Chiaro' })).toBeDefined();
        expect(screen.getByRole('radio', { name: 'Scuro' })).toBeDefined();
        expect(screen.getByRole('heading', { name: 'Tema' })).toBeDefined();
        expect(screen.getByRole('button', { name: /Cerca aggiornamenti/i })).toBeDefined();
        expect(screen.getByText(/Diagnostica archiviazione/i)).toBeDefined();
        expect(screen.getByText(/Versione .* build/i)).toBeDefined();
    });

    it('tells the person the outcome of an update check', async () => {
        const showAlert = vi.spyOn(useDialogStore.getState(), 'showAlert').mockResolvedValue();
        renderGuestSettings(<SettingsView />);
        fireEvent.click(screen.getByRole('button', { name: /Aspetto e applicazione/i }));
        fireEvent.click(screen.getByRole('button', { name: /Cerca aggiornamenti/i }));
        await waitFor(() => expect(showAlert).toHaveBeenCalledOnce());
        showAlert.mockRestore();
    });

    it('updates the offline notice on connectivity events without leaving application settings', () => {
        renderGuestSettings(<SettingsView />);
        fireEvent.click(screen.getByRole('button', { name: /Aspetto e applicazione/i }));

        fireEvent(window, new Event('offline'));
        const notice = screen.getByText('Connessione assente').closest('[role="status"]');
        expect(notice?.classList.contains('settings-offline-card')).toBe(true);
        expect(screen.getByRole('heading', { name: 'Aspetto e applicazione' })).toBeDefined();

        fireEvent(window, new Event('online'));
        expect(screen.queryByText('Connessione assente')).toBeNull();
        expect(screen.getByRole('heading', { name: 'Aspetto e applicazione' })).toBeDefined();
    });

    it('returns to Home from the settings landing', () => {
        const onClose = vi.fn();
        renderGuestSettings(<SettingsView onClose={onClose} />);
        fireEvent.click(screen.getByRole('button', { name: 'Torna alla Home' }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
