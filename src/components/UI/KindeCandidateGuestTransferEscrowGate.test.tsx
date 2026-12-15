import { describe, expect, it, vi } from 'vitest';
import type { KindeGuestTransferReservationState } from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { LEGAL_VERSIONS } from '../../lib/legalVersions';
import { beginKindeGuestTransferOAuth } from '../../lib/auth/kindeCandidateGuestTransferStart';
import { inspectKindeGuestTransferOAuthReturn } from '../../lib/auth/kindeCandidateGuestTransferPreflight';
import { readKindeCandidateAccess } from '../../lib/auth/kindeCandidateClient';
import { acceptKindeCandidateInitialConsent } from '../../lib/auth/kindeCandidateConsent';
import { inspectStagedKindeGuestHandoff } from '../../lib/auth/kindeCandidateGuestTransferHandoff';
import { prepareKindeGuestAccountEscrowCandidate } from '../../lib/auth/kindeCandidateGuestTransferEscrowPreparation';
import { inspectKindeGuestOwnerSwitchPreflight } from '../../lib/auth/kindeCandidateGuestOwnerSwitchPreflight';
import { selectKindeGuestAccountModeCandidate } from '../../lib/auth/kindeCandidateGuestOwnerModeHandoff';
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
vi.mock('../../lib/auth/kindeCandidateGuestReconciliationInspection', () => ({
    inspectKindeGuestReconciliationCandidate: vi.fn(),
}));

let reservation: KindeGuestTransferReservationState;

describe('isolated candidate guest OAuth dialog (public gate unchanged)', () => {
    registerGuestTransitionGateFixture(
        () => reservation,
        value => { reservation = value; },
    );

    it('requires an explicit return check and never displays an owner grant or an ACK', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        mount();
        await candidateDialog();
        expect(inspectKindeGuestTransferOAuthReturn).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Verifica l’accesso all’account' }));
        expect(await screen.findByText(/Accesso all’account verificato/)).toBeTruthy();
        expect(inspectKindeGuestTransferOAuthReturn).toHaveBeenCalledTimes(1);
        expect(readKindeCandidateAccess).toHaveBeenCalledTimes(1);
        const [args] = vi.mocked(inspectKindeGuestTransferOAuthReturn).mock.calls[0];
        expect(args.stillCurrent()).toBe(true);
        expect(screen.getByText(/Il trasferimento dei progressi non è ancora completato/)).toBeTruthy();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
    });

    it('requires three unprefilled account consents and a separate explicit escrow action', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        mount();
        await candidateDialog();
        fireEvent.click(screen.getByRole('button', { name: 'Verifica l’accesso all’account' }));
        expect(await screen.findByRole('region', { name: 'Consenso iniziale' })).toBeTruthy();
        expect(acceptKindeCandidateInitialConsent).not.toHaveBeenCalled();
        expect(prepareKindeGuestAccountEscrowCandidate).not.toHaveBeenCalled();
        const confirm = screen.getByRole('button', { name: 'Conferma consenso' });
        expect(confirm).toHaveProperty('disabled', true);
        for (const name of [
            'Confermo di avere almeno 18 anni.',
            'Ho letto e accetto i Termini e Condizioni.',
            'Acconsento esplicitamente al trattamento dei miei dati relativi alla salute, inclusi quelli che possono emergere da allenamenti, alimentazione, misurazioni e annotazioni, per le funzioni del diario descritte nell\'informativa sulla privacy.',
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
        const prepare = await screen.findByRole('button', {
            name: 'Prepara copia cifrata per il nuovo account',
        });
        expect(prepareKindeGuestAccountEscrowCandidate).not.toHaveBeenCalled();
        fireEvent.click(prepare);
        expect(await screen.findByText(/La copia per il nuovo account è stata salvata in modo protetto/)).toBeTruthy();
        expect(prepareKindeGuestAccountEscrowCandidate).toHaveBeenCalledTimes(1);
        expect(screen.getByText(/Il trasferimento dei dati nell’account/)).toBeTruthy();
    });

    it('verifies guest and destination escrow only on explicit click, without mode change', async () => {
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
        mount();
        await candidateDialog();
        fireEvent.click(screen.getByRole('button', { name: 'Verifica l’accesso all’account' }));
        fireEvent.click(await screen.findByRole('button', {
            name: 'Prepara copia cifrata per il nuovo account',
        }));
        const verify = await screen.findByRole('button', { name: 'Verifica le due copie cifrate' });
        expect(inspectKindeGuestOwnerSwitchPreflight).not.toHaveBeenCalled();
        fireEvent.click(verify);
        expect(await screen.findByText(/Le due copie sono state verificate/)).toBeTruthy();
        expect(inspectKindeGuestOwnerSwitchPreflight).toHaveBeenCalledWith({
            stillCurrent: expect.any(Function),
        });
        expect(screen.getByText(/Puoi passare all’account dopo/)).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Passa all’account conservando i dati ospite' })).toBeTruthy();
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
    });

    it('preserves the waiting state when the new integrity check cannot finish', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        vi.mocked(inspectStagedKindeGuestHandoff).mockResolvedValueOnce({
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
        vi.mocked(inspectKindeGuestOwnerSwitchPreflight).mockRejectedValueOnce(new Error('offline'));
        mount();
        await candidateDialog();
        fireEvent.click(screen.getByRole('button', { name: 'Verifica l’accesso all’account' }));
        fireEvent.click(await screen.findByRole('button', {
            name: 'Prepara copia cifrata per il nuovo account',
        }));
        fireEvent.click(await screen.findByRole('button', { name: 'Verifica le due copie cifrate' }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(screen.queryByText(/Le due copie sono state verificate/)).toBeNull();
        expect(screen.getByRole('button', { name: 'Verifica le due copie cifrate' })).toBeTruthy();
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
        fireEvent.click(screen.getByRole('button', { name: 'Verifica l’accesso all’account' }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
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
        mount();
        await candidateDialog();
        fireEvent.click(screen.getByRole('button', { name: 'Verifica l’accesso all’account' }));
        expect(await screen.findByRole('button', {
            name: 'Prepara copia cifrata per il nuovo account',
        })).toBeTruthy();
        expect(screen.queryByText(/Accesso all’account verificato/)).toBeNull();
        expect(readKindeCandidateAccess).not.toHaveBeenCalled();
        expect(inspectKindeGuestTransferOAuthReturn).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', {
            name: 'Prepara copia cifrata per il nuovo account',
        }));
        expect(await screen.findByText(/La copia per il nuovo account è stata salvata in modo protetto/)).toBeTruthy();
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
        fireEvent.click(screen.getByRole('button', { name: 'Verifica l’accesso all’account' }));
        fireEvent.click(await screen.findByRole('button', {
            name: 'Prepara copia cifrata per il nuovo account',
        }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(screen.queryByText(/La copia per il nuovo account è stata salvata in modo protetto/)).toBeNull();
        expect(screen.getByRole('button', { name: 'Prepara copia cifrata per il nuovo account' })).toBeTruthy();
    });

});
