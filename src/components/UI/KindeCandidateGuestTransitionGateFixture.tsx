import { beforeEach, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LEGAL_VERSIONS } from '../../lib/legalVersions';
import type { KindeGuestTransferSource } from '../../lib/auth/kindeCandidateGuestTransferSource';
import type { KindeGuestTransferIntent, KindeGuestTransferReservationState } from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { GuestKindeTransitionGate } from './AppGuestAccess';
import { beginKindeGuestTransferOAuth } from '../../lib/auth/kindeCandidateGuestTransferStart';
import { inspectKindeGuestTransferSource } from '../../lib/auth/kindeCandidateGuestTransferSource';
import { inspectKindeGuestTransferOAuthReturn } from '../../lib/auth/kindeCandidateGuestTransferPreflight';
import { inspectKindeGuestTransferReservation } from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { cancelKindeGuestTransferSafely } from '../../lib/auth/kindeCandidateGuestTransferCancellation';
import { recoverKindeGuestTransferTabExplicitly } from '../../lib/auth/kindeCandidateGuestTransferRecovery';
import { readKindeCandidateAccess } from '../../lib/auth/kindeCandidateClient';
import { acceptKindeCandidateInitialConsent } from '../../lib/auth/kindeCandidateConsent';
import { inspectStagedKindeGuestHandoff } from '../../lib/auth/kindeCandidateGuestTransferHandoff';
import { prepareKindeGuestAccountEscrowCandidate } from '../../lib/auth/kindeCandidateGuestTransferEscrowPreparation';
import { inspectKindeGuestOwnerSwitchPreflight } from '../../lib/auth/kindeCandidateGuestOwnerSwitchPreflight';
import { selectKindeGuestAccountModeCandidate } from '../../lib/auth/kindeCandidateGuestOwnerModeHandoff';
import { inspectKindeGuestReconciliationCandidate } from '../../lib/auth/kindeCandidateGuestReconciliationInspection';
import { readKindeCandidateIdentity } from '../../lib/auth/kindeCandidateIdentity';

export const ISSUER = 'https://kinde.example';
export const intent: KindeGuestTransferIntent = {
    version: 1, id: 'a'.repeat(32), mode: 'register', startedAt: Date.now(),
    source: {
        guestGeneration: 'c'.repeat(32), sourceRevision: 7,
        vaultEpoch: 'd'.repeat(32), guestConsentMarker: null,
    },
};
export const source: KindeGuestTransferSource = {
    kind: 'source-observed',
    witness: intent.source,
    data: {} as KindeGuestTransferSource['data'],
};

export const mount = (issuerOrigin: string | null = ISSUER, onClose = vi.fn(),
    candidateReload?: () => void) => {
    const props = issuerOrigin === null ? {} : { candidateIssuerOrigin: issuerOrigin, candidateReload };
    return {
        onClose,
        ...render(<GuestKindeTransitionGate onClose={onClose} {...props} />),
    };
};
export const candidateDialog = () => screen.findByRole('dialog', { name: 'Crea il tuo account' });
export const confirmAdultForRegistration = () => {
    const checkbox = screen.getByRole('checkbox', { name: 'Dichiaro di avere almeno 18 anni.' });
    const register = screen.getByRole('button', { name: 'Crea un account' });
    expect(checkbox).toHaveProperty('checked', false);
    expect(register).toHaveProperty('disabled', true);
    fireEvent.click(register);
    expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
    fireEvent.click(checkbox);
    expect(register).toHaveProperty('disabled', false);
};
export function registerGuestTransitionGateFixture(
    readReservation: () => KindeGuestTransferReservationState,
    setReservation: (next: KindeGuestTransferReservationState) => void,
) {
    beforeEach(() => {
        vi.resetAllMocks();
        localStorage.setItem('logbook_invite_entered', 'true');
        setReservation({ kind: 'absent' });
        vi.mocked(inspectKindeGuestTransferReservation).mockImplementation(() => readReservation());
        vi.mocked(inspectKindeGuestTransferSource).mockResolvedValue(source);
        vi.mocked(beginKindeGuestTransferOAuth).mockImplementation(async () => {
            setReservation({ kind: 'own-tab', intent, expired: false });
        });
        vi.mocked(inspectKindeGuestTransferOAuthReturn).mockResolvedValue({
            kind: 'oauth-return-observed', reservationId: intent.id,
            principal: { uid: 'k_' + 'A'.repeat(43), fenceEpoch: 1, healthConsentRevision: 0 },
        });
        vi.mocked(inspectStagedKindeGuestHandoff).mockResolvedValue({ kind: 'absent' });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue({
            kind: 'consent-required',
            principal: { uid: 'k_' + 'A'.repeat(43), fenceEpoch: 1,
                healthConsentRevision: 0 },
        });
        vi.mocked(acceptKindeCandidateInitialConsent).mockResolvedValue({
            kind: 'consent-confirmed',
            principal: { uid: 'k_' + 'A'.repeat(43), fenceEpoch: 1,
                healthConsentRevision: 1 },
            legalConsent: { hasAcceptedTerms: true, hasAcceptedHealthData: true,
                privacyVersion: LEGAL_VERSIONS.privacy, termsVersion: LEGAL_VERSIONS.terms, acceptedAt: new Date().toISOString() },
        });
        vi.mocked(prepareKindeGuestAccountEscrowCandidate).mockResolvedValue('account-escrow-preserved');
        vi.mocked(inspectKindeGuestOwnerSwitchPreflight).mockResolvedValue({
            kind: 'guest-and-account-copies-intact',
            intentId: intent.id, targetUid: 'k_' + 'A'.repeat(43),
            sourceDigest: 'a'.repeat(64),
        });
        vi.mocked(selectKindeGuestAccountModeCandidate).mockResolvedValue({
            kind: 'account-mode-selected-guest-preserved', reloadRequired: true,
            uid: 'k_' + 'A'.repeat(43), intentId: intent.id,
        });
        vi.mocked(recoverKindeGuestTransferTabExplicitly).mockImplementation(async () => {
            setReservation({ kind: 'own-tab', intent, expired: false });
            return intent;
        });
        vi.mocked(inspectKindeGuestReconciliationCandidate).mockResolvedValue({
            kind: 'guest-business-comparison-observed', guestCiphertextMatchesEscrow: false,
            comparison: {
                kind: 'business-different', rootFieldsChanged: 2,
                workouts: { additions: 1, edits: 1, removals: 0 },
                nutritionDays: { additions: 0, edits: 0, removals: 1 },
                unclassifiedChanges: false,
            },
            localAccountComparison: null,
        });
        vi.mocked(cancelKindeGuestTransferSafely).mockImplementation(async () => {
            setReservation({ kind: 'absent' });
        });
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'signed-out' });
    });
}
