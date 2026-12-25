import { describe, expect, it, vi } from 'vitest';
import type { KindeGuestTransferReservationState } from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { LEGAL_VERSIONS } from '../../lib/legalVersions';
import { inspectKindeGuestTransferOAuthReturn } from '../../lib/auth/kindeCandidateGuestTransferPreflight';
import { cancelKindeGuestTransferSafely } from '../../lib/auth/kindeCandidateGuestTransferCancellation';
import { beginKindeGuestTransferOAuth } from '../../lib/auth/kindeCandidateGuestTransferStart';
import { KindeCandidateBoundaryError, readKindeCandidateAccess } from '../../lib/auth/kindeCandidateClient';
import { selectKindeGuestAccountModeCandidate } from '../../lib/auth/kindeCandidateGuestOwnerModeHandoff';
import { registerGuestTransitionGateFixture, mount, candidateDialog, confirmAdultForRegistration, ISSUER, intent } from './KindeCandidateGuestTransitionGateFixture';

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
vi.mock('../../lib/auth/kindeCandidateIdentity', () => ({
    readKindeCandidateIdentity: vi.fn(),
}));

let reservation: KindeGuestTransferReservationState;

describe('isolated candidate guest OAuth dialog (public gate unchanged)', () => {
    registerGuestTransitionGateFixture(
        () => reservation,
        value => { reservation = value; },
    );

    it('asks the guest for an invite code before any registration attempt', async () => {
        localStorage.removeItem('logbook_invite_entered');
        vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
        mount();
        await candidateDialog();
        expect(screen.queryByRole('button', { name: 'Crea un account' })).toBeNull();
        // Whoever already has an account learns that the code is not for them.
        expect(screen.getByText(/Per accedere, senza codice invito/)).toBeTruthy();
        fireEvent.change(screen.getByLabelText('Codice invito'), { target: { value: 'ABCD-EFGH-JKMN' } });
        fireEvent.click(screen.getByRole('button', { name: 'Continua' }));
        expect(await screen.findByRole('button', { name: 'Crea un account' })).toBeTruthy();
        expect(screen.queryByLabelText('Codice invito')).toBeNull();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
    });

    it('asks again when the server refuses the registration start', async () => {
        // A refused start did not navigate to the provider and cannot have a
        // verified return, even if the local reservation was already created.
        vi.mocked(inspectKindeGuestTransferOAuthReturn).mockRejectedValue(new KindeCandidateBoundaryError());
        vi.mocked(beginKindeGuestTransferOAuth).mockImplementation(async () => {
            reservation = { kind: 'own-tab', intent, expired: false };
            throw new KindeCandidateBoundaryError(403);
        });
        mount();
        await candidateDialog();
        confirmAdultForRegistration();
        fireEvent.click(screen.getByRole('button', { name: 'Crea un account' }));
        expect(await screen.findByText(/Il codice non è più valido/)).toBeTruthy();
        expect(await screen.findByLabelText('Codice invito')).toBeTruthy();
        // The hint is cleared by an effect after the message is on screen.
        await waitFor(() => expect(localStorage.getItem('logbook_invite_entered')).toBeNull());
        await waitFor(() => expect(inspectKindeGuestTransferOAuthReturn).toHaveBeenCalled());
        expect(screen.getByLabelText('Codice invito')).toBeTruthy();
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });


    it('offers the candidate mode pivot only after explicit account consent, escrow and copy verification', async () => {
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
        const onClose = vi.fn();
        const reload = vi.fn();
        mount(ISSUER, onClose, reload);
        await candidateDialog();
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
                        expect(await screen.findByRole('button', {
            name: 'Passa all’account e porta con te i tuoi dati',
        })).toBeTruthy();
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', {
            name: 'Passa all’account e porta con te i tuoi dati',
        }));
        await waitFor(() => {
            expect(selectKindeGuestAccountModeCandidate).toHaveBeenCalledTimes(1);
            expect(reload).toHaveBeenCalledTimes(1);
        });
        expect(screen.getByText(/Le copie sono conservate/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: /Annulla in sicurezza/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Torna alla modalità locale' })).toBeNull();
        await act(async () => { window.dispatchEvent(new Event('storage')); });
        expect(screen.getByRole('button', { name: 'Ricarica per continuare nell’account' })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Ricarica per continuare nell’account' }));
        expect(reload).toHaveBeenCalledTimes(2);
        expect(onClose).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });

    it('keeps the original guest controls when the account mode pivot fails', async () => {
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
        vi.mocked(selectKindeGuestAccountModeCandidate).mockRejectedValueOnce(new Error('Old guest tab changed'));
        const reload = vi.fn();
        mount(ISSUER, vi.fn(), reload);
        await candidateDialog();
                                fireEvent.click(await screen.findByRole('button', { name: 'Passa all’account e porta con te i tuoi dati' }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Torna alla modalità locale' })).toBeTruthy();
        expect(reload).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });

});
