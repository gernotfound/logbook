import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import ErrorBoundary from '../../../src/components/UI/ErrorBoundary';
import * as guestPurge from '../../../src/lib/db/guestLocalPurge';
import * as safeReloadModule from '../../../src/lib/sync/safeReload';
import { useDialogStore } from '../../../src/store/useDialogStore';
import { idbStore, localStorageMock, startTestGuestSession } from '../../setup';
import { activateGuestSession, GUEST_REVOCATION_KEY, GUEST_SESSION_KEY, storageOwner, isActiveGuestSession, invalidateSession } from '../../../src/lib/sync/session';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';

const ProblemChild = ({ shouldThrow, message = 'Test error boundary explosion' }: { shouldThrow: boolean; message?: string }) => {
    if (shouldThrow) {
        throw new Error(message);
    }
    return <div>Normal Content</div>;
};

describe('ErrorBoundary & Dialog Hardening Suite', () => {
    const originalLocation = window.location;

    beforeEach(() => {
        vi.clearAllMocks();
        window.localStorage.clear();
        startTestGuestSession();
        vi.spyOn(guestPurge, 'purgeGuestLocalData');

        Object.defineProperty(window, 'location', {
            configurable: true,
            value: {
                ...originalLocation,
                reload: vi.fn()
            }
        });
    });

    afterEach(() => {
        Object.defineProperty(window, 'location', {
            configurable: true,
            value: originalLocation
        });
        vi.restoreAllMocks();
    });

    it('renders children when no uncaught error occurs', () => {
        render(
            <ErrorBoundary>
                <div>Hello Safe World</div>
            </ErrorBoundary>
        );

        expect(screen.getByText('Hello Safe World')).toBeDefined();
    });

    it('renders fallback error UI when a child throws', () => {
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        render(
            <ErrorBoundary>
                <ProblemChild shouldThrow={true} />
            </ErrorBoundary>
        );

        expect(screen.getByText('Qualcosa non ha funzionato')).toBeDefined();
        expect(screen.getByText(/Ricarica pagina/i)).toBeDefined();
        expect(screen.getByText(/Azzera dati locali/i)).toBeDefined();

        consoleErrorSpy.mockRestore();
    });

    it('offers no guest deletion when the guest diary is not the one in use', () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        window.localStorage.clear();
        invalidateSession();
        render(<ErrorBoundary><ProblemChild shouldThrow={true} /></ErrorBoundary>);
        expect(screen.getByRole('button', { name: /Ricarica pagina/i })).toBeDefined();
        expect(screen.queryByRole('button', { name: /Azzera dati locali/i })).toBeNull();
        log.mockRestore();
    });

    it('reloads page safely when "Ricarica pagina" button is clicked', async () => {
        await prepareUnlockedTestArchive(storageOwner());
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        render(
            <ErrorBoundary>
                <ProblemChild shouldThrow={true} />
            </ErrorBoundary>
        );

        await act(async () => {
            fireEvent.click(screen.getByText(/Ricarica pagina/i));
        });
        expect(window.location.reload).toHaveBeenCalledTimes(1);

        consoleErrorSpy.mockRestore();
    });

    it('keeps the error screen and reports a blocked protected reload', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(safeReloadModule, 'safeHardReload').mockRejectedValueOnce(new Error('Durable copy missing'));

        render(<ErrorBoundary><ProblemChild shouldThrow={true} /></ErrorBoundary>);
        await act(async () => { fireEvent.click(screen.getByText(/Ricarica pagina/i)); });

        expect(window.location.reload).not.toHaveBeenCalled();
        expect(screen.getByText('Qualcosa non ha funzionato')).toBeDefined();
        expect(useDialogStore.getState().showAlert).toHaveBeenCalledWith(
            'La pagina non è stata ricaricata: le ultime modifiche potrebbero non essere ancora salvate. Riprova tra qualche secondo.'
        );
        log.mockRestore();
    });

    it.each([
        'Failed to fetch dynamically imported module: /assets/DataView.js',
        'error loading dynamically imported module: /assets/DataView.js',
        'Importing a module script failed.',
        'Unable to preload CSS for /assets/DataView.css',
    ])('shows the offline recovery fallback for a failed section download: %s', message => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        render(<ErrorBoundary><ProblemChild shouldThrow={true} message={message} /></ErrorBoundary>);
        expect(screen.getByRole('heading', { name: 'Questa sezione non si è caricata' })).toBeDefined();
        expect(screen.getByText(/Controlla la connessione/i)).toBeDefined();
        expect(screen.getByRole('button', { name: /Ricarica pagina/i })).toBeDefined();
        log.mockRestore();
    });

    it('asks for explicit confirmation before deleting local data', async () => {
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.mocked(useDialogStore.getState().showConfirm).mockResolvedValue(false);

        render(
            <ErrorBoundary>
                <ProblemChild shouldThrow={true} />
            </ErrorBoundary>
        );

        await act(async () => {
            fireEvent.click(screen.getByText(/Azzera dati locali/i));
        });

        expect(useDialogStore.getState().showConfirm).toHaveBeenCalledWith(
            'Vuoi eliminare tutto il diario da questo dispositivo? Senza account non esiste una copia online: non potrai recuperarlo.',
            'Azzera dati locali'
        );
        expect(guestPurge.purgeGuestLocalData).not.toHaveBeenCalled();
        expect(window.location.reload).not.toHaveBeenCalled();

        consoleErrorSpy.mockRestore();
    });

    it('purges the current owner envelope without clearing unrelated localStorage, then reloads', async () => {
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.mocked(useDialogStore.getState().showConfirm).mockResolvedValue(true);
        idbStore['logbook:v2:guest'] = { data: { profile: { name: 'Luigi' } } };
        localStorage.setItem('logbook:v2:guest:workout', '{"id":"w1"}');
        localStorage.setItem('unrelated-app-key', 'keep-me');
        vi.mocked(localStorageMock.clear).mockClear();
        vi.mocked(window.location.reload).mockClear();

        render(
            <ErrorBoundary>
                <ProblemChild shouldThrow={true} />
            </ErrorBoundary>
        );

        await act(async () => {
            fireEvent.click(screen.getByText(/Azzera dati locali/i));
        });

        expect(guestPurge.purgeGuestLocalData).toHaveBeenCalledOnce();
        expect(isActiveGuestSession()).toBe(false);
        expect(idbStore['logbook:v2:guest']).toBeUndefined();
        expect(localStorage.getItem('logbook:v2:guest:workout')).toBeNull();
        expect(localStorage.getItem('unrelated-app-key')).toBe('keep-me');
        expect(localStorageMock.clear).not.toHaveBeenCalled();
        expect(window.location.reload).toHaveBeenCalledTimes(1);

        consoleErrorSpy.mockRestore();
    });

    it('does not reload and reports the failure when local purge is incomplete', async () => {
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.mocked(useDialogStore.getState().showConfirm).mockResolvedValue(true);
        vi.mocked(guestPurge.purgeGuestLocalData).mockRejectedValueOnce(new Error('IndexedDB delete failed'));
        vi.mocked(window.location.reload).mockClear();

        render(
            <ErrorBoundary>
                <ProblemChild shouldThrow={true} />
            </ErrorBoundary>
        );

        await act(async () => {
            fireEvent.click(screen.getByText(/Azzera dati locali/i));
        });

        expect(guestPurge.purgeGuestLocalData).toHaveBeenCalledTimes(1);
        expect(window.location.reload).not.toHaveBeenCalled();
        expect(useDialogStore.getState().showAlert).toHaveBeenCalledWith(
            'L’eliminazione non è completa: una parte dei dati può essere ancora su questo dispositivo. Ricarica la pagina e riprova.'
        );

        consoleErrorSpy.mockRestore();
    });
    it('runs only one local reset while confirmation or purge is still pending', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        let approve!: (approved: boolean) => void;
        const confirm = vi.mocked(useDialogStore.getState().showConfirm).mockImplementationOnce(
            () => new Promise(resolve => { approve = resolve; }),
        );
        let finishPurge!: () => void;
        const purge = vi.mocked(guestPurge.purgeGuestLocalData).mockImplementationOnce(
            () => new Promise<void>(resolve => { finishPurge = resolve; }),
        );
        const reload = vi.spyOn(safeReloadModule, 'safeHardReload').mockResolvedValue(undefined);

        render(<ErrorBoundary><ProblemChild shouldThrow={true} /></ErrorBoundary>);
        const reset = screen.getByRole('button', { name: /Azzera dati locali/i });
        fireEvent.click(reset);
        fireEvent.click(reset);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(purge).not.toHaveBeenCalled();

        await act(async () => { approve(true); });
        expect(purge).toHaveBeenCalledOnce();
        fireEvent.click(reset);
        fireEvent.click(screen.getByRole('button', { name: /Ricarica pagina/i }));
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(purge).toHaveBeenCalledTimes(1);
        expect(reload).not.toHaveBeenCalled();
        expect(window.location.reload).not.toHaveBeenCalled();

        await act(async () => { finishPurge(); });
        expect(window.location.reload).toHaveBeenCalledTimes(1);
        log.mockRestore();
    });

    it('does not begin a destructive reset during the reload durability check', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        let finishReload!: () => void;
        const reload = vi.spyOn(safeReloadModule, 'safeHardReload').mockImplementationOnce(
            () => new Promise<void>(resolve => { finishReload = resolve; }),
        );
        const confirm = vi.mocked(useDialogStore.getState().showConfirm).mockResolvedValue(true);

        render(<ErrorBoundary><ProblemChild shouldThrow={true} /></ErrorBoundary>);
        fireEvent.click(screen.getByRole('button', { name: /Ricarica pagina/i }));
        fireEvent.click(screen.getByRole('button', { name: /Azzera dati locali/i }));
        expect(reload).toHaveBeenCalledTimes(1);
        expect(confirm).not.toHaveBeenCalled();
        expect(guestPurge.purgeGuestLocalData).not.toHaveBeenCalled();

        await act(async () => { finishReload(); });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Azzera dati locali/i })); });
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(guestPurge.purgeGuestLocalData).toHaveBeenCalledOnce();
        log.mockRestore();
    });

    it('revokes the guest generation before a failed error-recovery purge', async () => {
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.mocked(useDialogStore.getState().showConfirm).mockResolvedValue(true);
        localStorage.setItem('logbook_is_guest', 'true');
        localStorage.setItem(GUEST_SESSION_KEY, 'error-recovery-guest');
        activateGuestSession('error-recovery-guest');
        vi.spyOn(guestPurge, 'purgeGuestLocalData').mockRejectedValueOnce(new Error('simulated partial IndexedDB failure'));

        render(<ErrorBoundary><ProblemChild shouldThrow={true} /></ErrorBoundary>);
        await act(async () => { fireEvent.click(screen.getByText(/Azzera dati locali/i)); });

        expect(localStorage.getItem(GUEST_REVOCATION_KEY)).not.toBeNull();
        expect(isActiveGuestSession()).toBe(false);
        expect(window.location.reload).not.toHaveBeenCalled();
        expect(useDialogStore.getState().showAlert).toHaveBeenCalled();
        spy.mockRestore();
    });

    it('refuses a destructive reset when the confirmed session has changed', async () => {
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
        let approve!: (allowed: boolean) => void;
        vi.mocked(useDialogStore.getState().showConfirm).mockImplementationOnce(() =>
            new Promise(resolve => { approve = resolve; })
        );

        render(<ErrorBoundary><ProblemChild shouldThrow={true} /></ErrorBoundary>);
        fireEvent.click(screen.getByText(/Azzera dati locali/i));
        invalidateSession(); // Simulate a login/logout while the confirm dialog is open.
        await act(async () => { approve(true); });

        expect(guestPurge.purgeGuestLocalData).not.toHaveBeenCalled();
        expect(window.location.reload).not.toHaveBeenCalled();
        expect(useDialogStore.getState().showAlert).not.toHaveBeenCalled();
        spy.mockRestore();
    });

    it('suppresses obsolete local purge failure alerts after session A→B→A', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.mocked(useDialogStore.getState().showConfirm).mockResolvedValueOnce(true);
        const alert = vi.mocked(useDialogStore.getState().showAlert);
        let failPurge!: (error: Error) => void;
        const purge = vi.mocked(guestPurge.purgeGuestLocalData).mockImplementationOnce(
            () => new Promise<void>((_resolve, reject) => { failPurge = reject; }),
        );

        render(<ErrorBoundary><ProblemChild shouldThrow={true} /></ErrorBoundary>);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Azzera dati locali/i })); });
        expect(purge).toHaveBeenCalledOnce();

        // The same owner label after two session transitions is not the old epoch.
        invalidateSession();
        invalidateSession();
        await act(async () => { failPurge(new Error('obsolete IndexedDB cleanup error')); });
        expect(window.location.reload).not.toHaveBeenCalled();
        expect(alert).not.toHaveBeenCalled();
        log.mockRestore();
    });

});
