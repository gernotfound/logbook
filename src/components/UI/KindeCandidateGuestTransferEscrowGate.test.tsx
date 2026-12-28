import { describe, expect, it, vi } from 'vitest';
import type { KindeGuestTransferReservationState } from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { LEGAL_VERSIONS } from '../../lib/legalVersions';
import { inspectKindeGuestTransferOAuthReturn } from '../../lib/auth/kindeCandidateGuestTransferPreflight';
import { readKindeCandidateAccess } from '../../lib/auth/kindeCandidateClient';
import { acceptKindeCandidateInitialConsent } from '../../lib/auth/kindeCandidateConsent';
import { inspectStagedKindeGuestHandoff } from '../../lib/auth/kindeCandidateGuestTransferHandoff';
import { prepareKindeGuestAccountEscrowCandidate } from '../../lib/auth/kindeCandidateGuestTransferEscrowPreparation';
import { inspectKindeGuestOwnerSwitchPreflight } from '../../lib/auth/kindeCandidateGuestOwnerSwitchPreflight';
import { readKindeCandidateIdentity } from '../../lib/auth/kindeCandidateIdentity';
import { retryOriginalKindeGuestRegistrationOAuth } from '../../lib/auth/kindeCandidateGuestTransferRecovery';
import { cancelKindeGuestTransferSafely } from '../../lib/auth/kindeCandidateGuestTransferCancellation';
import { selectKindeGuestAccountModeCandidate } from '../../lib/auth/kindeCandidateGuestOwnerModeHandoff';
import { beginKindeGuestTransferOAuth } from '../../lib/auth/kindeCandidateGuestTransferStart';
import { registerGuestTransitionGateFixture, mount, candidateDialog, intent } from './KindeCandidateGuestTransitionGateFixture';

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

    it('verifies the OAuth return automatically and never displays an owner grant or an ACK', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        mount();
        await candidateDialog();
        expect(await screen.findByRole('region', { name: 'Consenso iniziale' })).toBeTruthy();
        expect(inspectKindeGuestTransferOAuthReturn).toHaveBeenCalledTimes(1);
        expect(readKindeCandidateAccess).toHaveBeenCalledTimes(1);
        const [args] = vi.mocked(inspectKindeGuestTransferOAuthReturn).mock.calls[0];
        expect(args.stillCurrent()).toBe(true);
        expect(screen.queryByRole('button', { name: 'Passa all’account e porta con te i tuoi dati' })).toBeNull();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
    });

    it('requires three unprefilled account consents before the single transfer action', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        mount();
        await candidateDialog();
        expect(await screen.findByRole('region', { name: 'Consenso iniziale' })).toBeTruthy();
        expect(acceptKindeCandidateInitialConsent).not.toHaveBeenCalled();
        expect(prepareKindeGuestAccountEscrowCandidate).not.toHaveBeenCalled();
        const confirm = screen.getByRole('button', { name: 'Conferma consenso' });
        expect(confirm).toHaveProperty('disabled', true);
        for (const name of [
            'Confermo di avere almeno 18 anni.',
            'Ho letto e accetto i Termini e Condizioni.',
            'Acconsento esplicitamente al trattamento dei dati sanitari per il servizio.',
        ]) {
            fireEvent.click(screen.getByRole('checkbox', { name }));
        }
        expect(confirm).toHaveProperty('disabled', false);
        fireEvent.click(confirm);
        await waitFor(() => expect(acceptKindeCandidateInitialConsent).toHaveBeenCalledTimes(1));
        expect(acceptKindeCandidateInitialConsent).toHaveBeenCalledWith({
            expectedOwner: { uid: 'k_' + 'A'.repeat(43), fenceEpoch: 1 },
            decision: { acceptedHealthData: true, acceptedTerms: true, confirmsOver18: true },
            stillCurrent: expect.any(Function),
        });
        expect(await screen.findByRole('button', {
            name: 'Passa all’account e porta con te i tuoi dati',
        })).toBeTruthy();
        expect(prepareKindeGuestAccountEscrowCandidate).not.toHaveBeenCalled();
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
    });

    it('runs escrow, copy verification and mode pivot from the single post-consent button', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        vi.mocked(readKindeCandidateAccess).mockResolvedValue({
            kind: 'consent-confirmed',
            principal: { uid: 'k_' + 'A'.repeat(43), fenceEpoch: 1,
                healthConsentRevision: 1 },
            legalConsent: { hasAcceptedTerms: true, hasAcceptedHealthData: true,
                privacyVersion: LEGAL_VERSIONS.privacy,
                termsVersion: LEGAL_VERSIONS.terms, acceptedAt: new Date().toISOString() },
        });
        vi.mocked(inspectKindeGuestTransferOAuthReturn).mockResolvedValue({
            kind: 'oauth-return-observed', reservationId: intent.id,
            principal: { uid: 'k_' + 'A'.repeat(43), fenceEpoch: 1, healthConsentRevision: 1 },
        });
        const reload = vi.fn();
        mount('https://kinde.example', vi.fn(), reload);
        await candidateDialog();
        const transfer = await screen.findByRole('button', {
            name: 'Passa all’account e porta con te i tuoi dati',
        });
        expect(prepareKindeGuestAccountEscrowCandidate).not.toHaveBeenCalled();
        expect(inspectKindeGuestOwnerSwitchPreflight).not.toHaveBeenCalled();
        fireEvent.click(transfer);
        await waitFor(() => expect(selectKindeGuestAccountModeCandidate).toHaveBeenCalledTimes(1));
        expect(prepareKindeGuestAccountEscrowCandidate).toHaveBeenCalledTimes(1);
        expect(inspectKindeGuestOwnerSwitchPreflight).toHaveBeenCalledWith({
            stillCurrent: expect.any(Function),
        });
        expect(reload).toHaveBeenCalledTimes(1);
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
    });

    it('preserves the waiting state when the new integrity check cannot finish', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        vi.mocked(readKindeCandidateAccess).mockResolvedValue({
            kind: 'consent-confirmed',
            principal: { uid: 'k_' + 'A'.repeat(43), fenceEpoch: 1,
                healthConsentRevision: 1 },
            legalConsent: { hasAcceptedTerms: true, hasAcceptedHealthData: true,
                privacyVersion: LEGAL_VERSIONS.privacy, termsVersion: LEGAL_VERSIONS.terms,
                acceptedAt: new Date().toISOString() },
        });
        vi.mocked(inspectKindeGuestTransferOAuthReturn).mockResolvedValue({
            kind: 'oauth-return-observed', reservationId: intent.id,
            principal: { uid: 'k_' + 'A'.repeat(43), fenceEpoch: 1, healthConsentRevision: 1 },
        });
        vi.mocked(inspectKindeGuestOwnerSwitchPreflight).mockRejectedValueOnce(new Error('offline'));
        mount();
        await candidateDialog();
        fireEvent.click(await screen.findByRole('button', {
            name: 'Passa all’account e porta con te i tuoi dati',
        }));
        expect(await screen.findByText(/Operazione non riuscita/)).toBeTruthy();
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Passa all’account e porta con te i tuoi dati' })).toBeTruthy();
    });

    it('does not trust an OAuth return for an unrelated account or a suspended consent', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        vi.mocked(readKindeCandidateAccess).mockResolvedValueOnce({
            kind: 'consent-suspended',
            status: 'withdrawn',
            principal: { uid: 'k_' + 'B'.repeat(43), fenceEpoch: 1,
                healthConsentRevision: 0 },
        });
        mount();
        await candidateDialog();
        expect(await screen.findByText(/Non è stato possibile creare l’account. Il diario su questo dispositivo non è cambiato. Riprova./)).toBeTruthy();
        expect(acceptKindeCandidateInitialConsent).not.toHaveBeenCalled();
        expect(prepareKindeGuestAccountEscrowCandidate).not.toHaveBeenCalled();
    });

    it('resumes an intact guest marker without inventing a fresh OAuth attestation', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        vi.mocked(inspectStagedKindeGuestHandoff).mockResolvedValue({
            kind: 'staged', source: 'intact',
            record: {
                format: 1, intentId: intent.id,
                guestGeneration: intent.source.guestGeneration,
                sourceRevision: intent.source.sourceRevision,
                vaultEpoch: intent.source.vaultEpoch,
                guestConsentMarker: intent.source.guestConsentMarker,
                stagedRevision: intent.source.sourceRevision + 1,
                sourceDigest: 'f'.repeat(64), targetUid: 'k_' + 'A'.repeat(43),
                fenceEpoch: 1, consentRevision: 1,
                capturedAt: new Date().toISOString(),
            },
        });
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'email-verified',
            principal: { uid: 'k_' + 'A'.repeat(43), fenceEpoch: 1, healthConsentRevision: 1, emailVerified: true } });
        mount();
        await candidateDialog();
        expect(await screen.findByRole('button', {
            name: 'Passa all’account e porta con te i tuoi dati',
        })).toBeTruthy();
        expect(readKindeCandidateAccess).not.toHaveBeenCalled();
        expect(inspectKindeGuestTransferOAuthReturn).not.toHaveBeenCalled();
        expect(prepareKindeGuestAccountEscrowCandidate).not.toHaveBeenCalled();
    });

    it('asks to sign in again, not to register, when the account of a staged transfer was left', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        vi.mocked(inspectStagedKindeGuestHandoff).mockResolvedValue({
            kind: 'staged', source: 'intact',
            record: {
                format: 1, intentId: intent.id,
                guestGeneration: intent.source.guestGeneration,
                sourceRevision: intent.source.sourceRevision,
                vaultEpoch: intent.source.vaultEpoch,
                guestConsentMarker: intent.source.guestConsentMarker,
                stagedRevision: intent.source.sourceRevision + 1,
                sourceDigest: 'f'.repeat(64), targetUid: 'k_' + 'A'.repeat(43),
                fenceEpoch: 1, consentRevision: 1,
                capturedAt: new Date().toISOString(),
            },
        });
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'signed-out' });
        vi.mocked(cancelKindeGuestTransferSafely).mockRejectedValueOnce(new Error('signed out'));
        mount();
        await candidateDialog();
        fireEvent.click(await screen.findByRole('button', { name: 'Annulla la registrazione' }));
        expect(await screen.findByText(/Per annullare la registrazione devi prima accedere/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: /Passa all’account/ })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Accedi e riprendi il trasferimento' }));
        await waitFor(() => expect(retryOriginalKindeGuestRegistrationOAuth).toHaveBeenCalledOnce());
    });

    it('names a wrong account and offers a new sign-in instead of a dead end', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        vi.mocked(inspectStagedKindeGuestHandoff).mockResolvedValue({
            kind: 'staged', source: 'intact',
            record: {
                format: 1, intentId: intent.id,
                guestGeneration: intent.source.guestGeneration,
                sourceRevision: intent.source.sourceRevision,
                vaultEpoch: intent.source.vaultEpoch,
                guestConsentMarker: intent.source.guestConsentMarker,
                stagedRevision: intent.source.sourceRevision + 1,
                sourceDigest: 'f'.repeat(64), targetUid: 'k_' + 'A'.repeat(43),
                fenceEpoch: 1, consentRevision: 1,
                capturedAt: new Date().toISOString(),
            },
        });
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'email-verified',
            principal: { uid: 'k_' + 'B'.repeat(43), fenceEpoch: 1, healthConsentRevision: 1, emailVerified: true } });
        mount();
        await candidateDialog();
        expect(await screen.findByText(/Hai fatto l’accesso con un altro account/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: /Passa all’account/ })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Accedi e riprendi il trasferimento' }));
        await waitFor(() => expect(retryOriginalKindeGuestRegistrationOAuth).toHaveBeenCalledOnce());
    });

    it('keeps an interrupted escrow preparation recoverable without claiming success', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        vi.mocked(readKindeCandidateAccess).mockResolvedValue({
            kind: 'consent-confirmed',
            principal: { uid: 'k_' + 'A'.repeat(43), fenceEpoch: 1,
                healthConsentRevision: 1 },
            legalConsent: { hasAcceptedTerms: true, hasAcceptedHealthData: true,
                privacyVersion: LEGAL_VERSIONS.privacy, termsVersion: LEGAL_VERSIONS.terms, acceptedAt: new Date().toISOString() },
        });
        vi.mocked(inspectKindeGuestTransferOAuthReturn).mockResolvedValue({
            kind: 'oauth-return-observed', reservationId: intent.id,
            principal: { uid: 'k_' + 'A'.repeat(43), fenceEpoch: 1, healthConsentRevision: 1 },
        });
        vi.mocked(prepareKindeGuestAccountEscrowCandidate)
            .mockRejectedValueOnce(new Error('Lost escrow response'));
        mount();
        await candidateDialog();
        fireEvent.click(await screen.findByRole('button', {
            name: 'Passa all’account e porta con te i tuoi dati',
        }));
        expect(await screen.findByText(/Operazione non riuscita/)).toBeTruthy();
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Passa all’account e porta con te i tuoi dati' })).toBeTruthy();
    });

});
