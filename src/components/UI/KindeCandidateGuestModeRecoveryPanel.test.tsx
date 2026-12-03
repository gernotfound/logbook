import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KindeCandidateGuestModeRecoveryPanel } from './KindeCandidateGuestModeRecoveryPanel';
import { readKindeGuestTransferIntentForModeRecovery } from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { reopenOriginalKindeGuestViewCandidate } from '../../lib/auth/kindeCandidateGuestModeRecovery';

vi.mock('../../lib/auth/kindeCandidateGuestTransferIntent', () => ({
    readKindeGuestTransferIntentForModeRecovery: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestModeRecovery', () => ({
    reopenOriginalKindeGuestViewCandidate: vi.fn(),
}));

const intent = {
    version: 1 as const,
    id: 'a'.repeat(32),
    mode: 'register' as const,
    startedAt: Date.now(),
    source: {
        guestGeneration: 'c'.repeat(32), sourceRevision: 7,
        vaultEpoch: 'd'.repeat(32), guestConsentMarker: null,
    },
};

function mount(reloadDocument = vi.fn()) {
    render(<KindeCandidateGuestModeRecoveryPanel reloadDocument={reloadDocument}>
        <button type="button">Accesso account candidato</button>
    </KindeCandidateGuestModeRecoveryPanel>);
    return reloadDocument;
}

beforeEach(() => {
    localStorage.clear();
    vi.resetAllMocks();
    localStorage.setItem('logbook_is_guest', 'false');
    vi.mocked(readKindeGuestTransferIntentForModeRecovery).mockReturnValue(intent);
    vi.mocked(reopenOriginalKindeGuestViewCandidate).mockResolvedValue({
        kind: 'original-guest-mode-restored-reload-required',
        generation: intent.source.guestGeneration, intentId: intent.id,
    });
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

describe('candidate account-side recovery without an available Kinde session', () => {
    it('does not present recovery over an unrelated account with no guest intent', () => {
        vi.mocked(readKindeGuestTransferIntentForModeRecovery).mockReturnValue(null);
        mount();
        expect(screen.getByRole('button', { name: 'Accesso account candidato' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: /Torna alla copia locale/ })).toBeNull();
        expect(reopenOriginalKindeGuestViewCandidate).not.toHaveBeenCalled();
    });

    it('requires an explicit action, preserves the account UI until then and reloads only after verified recovery', async () => {
        const reload = mount();
        expect(screen.getByRole('button', { name: 'Accesso account candidato' })).toBeTruthy();
        expect(reopenOriginalKindeGuestViewCandidate).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', {
            name: 'Torna alla copia locale conservata (sola lettura)',
        }));
        await waitFor(() => {
            expect(reopenOriginalKindeGuestViewCandidate).toHaveBeenCalledTimes(1);
            expect(reload).toHaveBeenCalledOnce();
        });
        expect(screen.queryByRole('button', { name: 'Accesso account candidato' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Ricarica nella modalità locale' })).toBeTruthy();
        await act(async () => { window.dispatchEvent(new Event('storage')); });
        expect(screen.getByRole('button', { name: 'Ricarica nella modalità locale' })).toBeTruthy();
        expect(reopenOriginalKindeGuestViewCandidate).toHaveBeenCalledTimes(1);
    });

    it('fails closed and leaves the original account controls if guest recovery cannot authenticate', async () => {
        vi.mocked(reopenOriginalKindeGuestViewCandidate)
            .mockRejectedValueOnce(new Error('Encrypted marker does not match intent'));
        const reload = mount();
        fireEvent.click(screen.getByRole('button', {
            name: 'Torna alla copia locale conservata (sola lettura)',
        }));
        expect(await screen.findByText(/Non è stato possibile verificare la copia originale/)).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Accesso account candidato' })).toBeTruthy();
        expect(reload).not.toHaveBeenCalled();
        expect(reopenOriginalKindeGuestViewCandidate).toHaveBeenCalledTimes(1);
    });

    it('does not reinterpret unreadable local reservation as an empty account', () => {
        vi.mocked(readKindeGuestTransferIntentForModeRecovery)
            .mockImplementation(() => { throw new Error('Corrupt reservation'); });
        mount();
        expect(screen.getByRole('alert', { name: 'Recupero ospite non verificabile' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Accesso account candidato' })).toBeNull();
        expect(reopenOriginalKindeGuestViewCandidate).not.toHaveBeenCalled();
    });

    it.each(['storage', 'pageshow', 'focus', 'pagehide', 'visibilitychange'] as const)(
        'invalidates an in-flight recovery after %s, never confirming reload', async eventName => {
            let capturedCurrent: (() => boolean) | undefined;
            let release!: () => void;
            vi.mocked(reopenOriginalKindeGuestViewCandidate).mockImplementationOnce(async options => {
                const stillCurrent = options?.stillCurrent;
                capturedCurrent = stillCurrent;
                await new Promise<void>(resolve => { release = resolve; });
                if (!stillCurrent?.()) throw new Error('Guest changed during verification');
                return { kind: 'original-guest-mode-restored-reload-required',
                    generation: intent.source.guestGeneration, intentId: intent.id };
            });
            const reload = mount();
            fireEvent.click(screen.getByRole('button', {
                name: 'Torna alla copia locale conservata (sola lettura)',
            }));
            await waitFor(() => expect(capturedCurrent).toBeDefined());
            expect(capturedCurrent?.()).toBe(true);
            await act(async () => {
                (eventName === 'visibilitychange' ? document : window).dispatchEvent(new Event(eventName));
            });
            expect(capturedCurrent?.()).toBe(false);
            // An invalidated in-flight recovery cannot re-expose account actions
            // until its original key/intent promise has settled safely.
            expect(screen.queryByRole('button', { name: 'Accesso account candidato' })).toBeNull();
            expect(screen.getByText(/Verifica della prenotazione e della copia ospite cifrata/)).toBeTruthy();
            await act(async () => { release(); });
            expect(await screen.findByText(/Non è stato possibile verificare la copia originale/)).toBeTruthy();
            expect(reload).not.toHaveBeenCalled();
    });
});
