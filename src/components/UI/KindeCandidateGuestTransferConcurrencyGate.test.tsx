import { describe, expect, it, vi } from 'vitest';
import type { KindeGuestTransferReservationState } from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { LEGAL_VERSIONS } from '../../lib/legalVersions';
import { beginKindeGuestTransferOAuth } from '../../lib/auth/kindeCandidateGuestTransferStart';
import { inspectKindeGuestTransferSource } from '../../lib/auth/kindeCandidateGuestTransferSource';
import { inspectKindeGuestTransferOAuthReturn } from '../../lib/auth/kindeCandidateGuestTransferPreflight';
import { inspectKindeGuestTransferReservation } from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { cancelKindeGuestTransferSafely } from '../../lib/auth/kindeCandidateGuestTransferCancellation';
import { readKindeCandidateAccess } from '../../lib/auth/kindeCandidateClient';
import { inspectKindeGuestOwnerSwitchPreflight } from '../../lib/auth/kindeCandidateGuestOwnerSwitchPreflight';
import { selectKindeGuestAccountModeCandidate } from '../../lib/auth/kindeCandidateGuestOwnerModeHandoff';
import { registerGuestTransitionGateFixture, mount, candidateDialog, confirmAdultForRegistration, intent } from './KindeCandidateGuestTransitionGateFixture';

vi.mock('../../lib/auth/kindeCandidateGuestTransferStart', () => ({
    beginKindeGuestTransferOAuth: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferSource', () => ({
    inspectKindeGuestTransferSource: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferPreflight', () => ({
    inspectKindeGuestTransferOAuthReturn: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferIntent', () => ({
    inspectKindeGuestTransferReservation: vi.fn(),
 
}));

vi.mock('../../lib/auth/kindeCandidateGuestTransferRecovery', () => ({
    recoverKindeGuestTransferTabExplicitly: vi.fn(),
    retryOriginalKindeGuestRegistrationOAuth: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferCancellation', () => ({
    cancelKindeGuestTransferSafely: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateClient', async importOriginal => ({
    ...await importOriginal<typeof import('../../lib/auth/kindeCandidateClient')>(),
    readKindeCandidateAccess: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateConsent', () => ({
    acceptKindeCandidateInitialConsent: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferHandoff', () => ({
    inspectStagedKindeGuestHandoff: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferEscrowPreparation', () => ({
    prepareKindeGuestAccountEscrowCandidate: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestOwnerSwitchPreflight', () => ({
    inspectKindeGuestOwnerSwitchPreflight: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestOwnerModeHandoff', () => ({
    selectKindeGuestAccountModeCandidate: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestReconciliationInspection', () => ({
    inspectKindeGuestReconciliationCandidate: vi.fn(),
}));

let reservation: KindeGuestTransferReservationState;

describe('isolated candidate guest OAuth dialog (public gate unchanged)', () => {
    registerGuestTransitionGateFixture(
        () => reservation,
        value => { reservation = value; },
    );

    it('keeps an ambiguous OAuth request recoverable instead of auto-retrying or clearing data', async () => {
        vi.mocked(beginKindeGuestTransferOAuth).mockImplementationOnce(async () => {
            reservation = { kind: 'own-tab', intent, expired: false };
            throw new Error('lost network response');
        });
        mount();
        await candidateDialog();
        confirmAdultForRegistration();
        fireEvent.click(screen.getByRole('button', { name: 'Crea un account' }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Annulla in sicurezza il tentativo corrente' })).toBeTruthy();
        expect(beginKindeGuestTransferOAuth).toHaveBeenCalledTimes(1);
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });

    it('never resumes another tab implicitly and requires explicit abandonment', async () => {
        reservation = { kind: 'other-tab', intent, expired: false };
        mount();
        await candidateDialog();
        expect(screen.queryByRole('button', { name: 'Verifica il ritorno da Kinde' })).toBeNull();
        expect(screen.getByText(/tentativo associato a un’altra scheda/)).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Annulla in sicurezza il tentativo di un’altra scheda' }));
        await waitFor(() => expect(cancelKindeGuestTransferSafely).toHaveBeenCalledTimes(1));
        expect(cancelKindeGuestTransferSafely).toHaveBeenCalledWith({
            intentId: intent.id, stillCurrent: expect.any(Function),
        });
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Crea un account' })).toHaveProperty('disabled', true);
        expect(screen.getByRole('checkbox', { name: 'Dichiaro di avere almeno 18 anni.' })).toHaveProperty('checked', false);
    });

    it('does not verify an expired intent, but permits explicit safe cancellation', async () => {
        reservation = { kind: 'own-tab', intent, expired: true };
        mount();
        await candidateDialog();
        expect(screen.queryByRole('button', { name: 'Verifica il ritorno da Kinde' })).toBeNull();
        expect(screen.getByText(/La prenotazione è scaduta/)).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Riprendi la registrazione verificando Kinde' })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Annulla in sicurezza il tentativo corrente' }));
        await waitFor(() => expect(cancelKindeGuestTransferSafely).toHaveBeenCalledWith({
            intentId: intent.id, stillCurrent: expect.any(Function),
        }));
        expect(inspectKindeGuestTransferOAuthReturn).not.toHaveBeenCalled();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
    });

    it('fails closed on unreadable storage, leaving the guest screen available to close', async () => {
        vi.mocked(inspectKindeGuestTransferReservation).mockImplementation(() => {
            throw new Error('Corrupt envelope');
        });
        const { onClose } = mount();
        await candidateDialog();
        expect(screen.getByRole('alert').textContent).toContain('I progressi locali rimangono conservati');
        expect(screen.queryByRole('button', { name: 'Crea un account' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Annulla in sicurezza il tentativo corrente' })).toBeNull();
        expect(inspectKindeGuestTransferSource).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Torna alla modalità locale' }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('a change in another tab clears the visible OAuth attestation without new HTTP I/O', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        mount();
        await candidateDialog();
        fireEvent.click(screen.getByRole('button', { name: 'Verifica il ritorno da Kinde' }));
        await screen.findByText(/Sessione Kinde e ritorno OAuth verificati/);
        reservation = { kind: 'own-tab', intent, expired: true };
        await act(async () => { window.dispatchEvent(new Event('storage')); });
        expect(screen.queryByText(/Sessione Kinde e ritorno OAuth verificati/)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Verifica il ritorno da Kinde' })).toBeNull();
        expect(inspectKindeGuestTransferOAuthReturn).toHaveBeenCalledTimes(1);
    });

    it.each(['focus', 'visibilitychange'] as const)(
        'a %s return hides a stale copy verification before any account-mode pivot', async eventName => {
            reservation = { kind: 'own-tab', intent, expired: false };
            const uid = 'k_' + 'A'.repeat(43);
            vi.mocked(inspectKindeGuestTransferOAuthReturn).mockResolvedValue({
                kind: 'oauth-return-observed', reservationId: intent.id,
                principal: { uid, fenceEpoch: 1, healthConsentRevision: 1 },
            });
            vi.mocked(readKindeCandidateAccess).mockResolvedValue({
                kind: 'consent-confirmed',
                principal: { uid, fenceEpoch: 1, healthConsentRevision: 1 },
                legalConsent: { hasAcceptedTerms: true, hasAcceptedHealthData: true,
                    privacyVersion: LEGAL_VERSIONS.privacy, termsVersion: LEGAL_VERSIONS.terms,
                    acceptedAt: new Date().toISOString() },
            });
            mount();
            await candidateDialog();
            fireEvent.click(screen.getByRole('button', { name: 'Verifica il ritorno da Kinde' }));
            fireEvent.click(await screen.findByRole('button', {
                name: 'Prepara copia cifrata per il nuovo account',
            }));
            fireEvent.click(await screen.findByRole('button', { name: 'Verifica le due copie cifrate' }));
            expect(await screen.findByRole('button', {
                name: 'Passa all’account conservando i dati ospite',
            })).toBeTruthy();
            await act(async () => {
                (eventName === 'visibilitychange' ? document : window).dispatchEvent(new Event(eventName));
            });
            expect(screen.queryByRole('button', {
                name: 'Passa all’account conservando i dati ospite',
            })).toBeNull();
            expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
            expect(inspectKindeGuestOwnerSwitchPreflight).toHaveBeenCalledTimes(1);
    });

    it.each(['pageshow', 'pagehide', 'focus', 'visibilitychange'] as const)(
        'a %s event invalidates an in-flight redirect without dropping the guest', async eventName => {
            let capturedCurrent: (() => boolean) | null = null;
            let release!: () => void;
            vi.mocked(beginKindeGuestTransferOAuth).mockImplementationOnce(async args => {
                capturedCurrent = args.stillCurrent;
                await new Promise<void>(resolve => { release = resolve; });
                if (!args.stillCurrent()) throw new Error('restore superseded action');
            });
            mount();
            await candidateDialog();
            confirmAdultForRegistration();
            fireEvent.click(screen.getByRole('button', { name: 'Crea un account' }));
            await waitFor(() => expect(capturedCurrent).not.toBeNull());
            expect(capturedCurrent!()).toBe(true);
            await act(async () => {
                (eventName === 'visibilitychange' ? document : window).dispatchEvent(new Event(eventName));
            });
            expect(capturedCurrent!()).toBe(false);
            await act(async () => { release(); });
            expect(await screen.findByRole('button', { name: 'Crea un account' })).toBeTruthy();
            expect(beginKindeGuestTransferOAuth).toHaveBeenCalledTimes(1);
    });

    it('keeps the wait dialog open while a transfer-critical action is running', async () => {
        let capturedCurrent: (() => boolean) | null = null;
        let release!: () => void;
        vi.mocked(beginKindeGuestTransferOAuth).mockImplementationOnce(async args => {
            capturedCurrent = args.stillCurrent;
            await new Promise<void>(resolve => { release = resolve; });
            if (!args.stillCurrent()) throw new Error('closed');
        });
        const { onClose } = mount();
        await candidateDialog();
        confirmAdultForRegistration();
        fireEvent.click(screen.getByRole('button', { name: 'Crea un account' }));
        await waitFor(() => expect(capturedCurrent).not.toBeNull());
        expect(capturedCurrent!()).toBe(true);
        const close = screen.getByRole('button', { name: 'Torna alla modalità locale' });
        expect(close).toHaveProperty('disabled', true);
        fireEvent.click(close);
        expect(onClose).not.toHaveBeenCalled();
        expect(capturedCurrent!()).toBe(true);
        await act(async () => { release(); });
        await waitFor(() => expect(close).toHaveProperty('disabled', false));
        fireEvent.click(close);
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(capturedCurrent!()).toBe(false);
        expect(beginKindeGuestTransferOAuth).toHaveBeenCalledTimes(1);
    });
});
