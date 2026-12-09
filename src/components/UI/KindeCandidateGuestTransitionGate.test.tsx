import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LEGAL_VERSIONS } from '../../lib/legalVersions';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KindeGuestTransferSource } from '../../lib/auth/kindeCandidateGuestTransferSource';
import type {
    KindeGuestTransferIntent, KindeGuestTransferReservationState,
} from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { GuestKindeTransitionGate } from './AppGuestAccess';
import { beginKindeGuestTransferOAuth } from '../../lib/auth/kindeCandidateGuestTransferStart';
import { inspectKindeGuestTransferSource } from '../../lib/auth/kindeCandidateGuestTransferSource';
import { inspectKindeGuestTransferOAuthReturn } from '../../lib/auth/kindeCandidateGuestTransferPreflight';
import {
    inspectKindeGuestTransferReservation,
} from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { cancelKindeGuestTransferSafely } from '../../lib/auth/kindeCandidateGuestTransferCancellation';
import {
    recoverKindeGuestTransferTabExplicitly,
    retryOriginalKindeGuestRegistrationOAuth,
} from '../../lib/auth/kindeCandidateGuestTransferRecovery';
import { readKindeCandidateAccess } from '../../lib/auth/kindeCandidateClient';
import { acceptKindeCandidateInitialConsent } from '../../lib/auth/kindeCandidateConsent';
import { inspectStagedKindeGuestHandoff } from '../../lib/auth/kindeCandidateGuestTransferHandoff';
import { prepareKindeGuestAccountEscrowCandidate } from '../../lib/auth/kindeCandidateGuestTransferEscrowPreparation';
import { inspectKindeGuestOwnerSwitchPreflight } from '../../lib/auth/kindeCandidateGuestOwnerSwitchPreflight';
import { selectKindeGuestAccountModeCandidate } from '../../lib/auth/kindeCandidateGuestOwnerModeHandoff';
import { inspectKindeGuestReconciliationCandidate } from '../../lib/auth/kindeCandidateGuestReconciliationInspection';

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

const ISSUER = 'https://kinde.example';
const intent: KindeGuestTransferIntent = {
    version: 1, id: 'a'.repeat(32), mode: 'register', startedAt: Date.now(),
    source: {
        guestGeneration: 'c'.repeat(32), sourceRevision: 7,
        vaultEpoch: 'd'.repeat(32), guestConsentMarker: null,
    },
};
const source: KindeGuestTransferSource = {
    kind: 'source-observed',
    witness: intent.source,
    data: {} as KindeGuestTransferSource['data'],
};
let reservation: KindeGuestTransferReservationState;

const mount = (issuerOrigin: string | null = ISSUER, onClose = vi.fn(),
    candidateReload?: () => void) => {
    const props = issuerOrigin === null ? {} : { candidateIssuerOrigin: issuerOrigin, candidateReload };
    return {
        onClose,
        ...render(<GuestKindeTransitionGate onClose={onClose} {...props} />),
    };
};
const candidateDialog = () => screen.findByRole('dialog', { name: 'Accesso Kinde per archivio locale' });
const confirmAdultForRegistration = () => {
    const checkbox = screen.getByRole('checkbox', { name: 'Dichiaro di avere almeno 18 anni.' });
    const register = screen.getByRole('button', { name: 'Crea un account' });
    expect(checkbox).toHaveProperty('checked', false);
    expect(register).toHaveProperty('disabled', true);
    fireEvent.click(register);
    expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
    fireEvent.click(checkbox);
    expect(register).toHaveProperty('disabled', false);
};

describe('isolated candidate guest OAuth dialog (public gate unchanged)', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        reservation = { kind: 'absent' };
        vi.mocked(inspectKindeGuestTransferReservation).mockImplementation(() => reservation);
        vi.mocked(inspectKindeGuestTransferSource).mockResolvedValue(source);
        vi.mocked(beginKindeGuestTransferOAuth).mockImplementation(async () => {
            reservation = { kind: 'own-tab', intent, expired: false };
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
            reservation = { kind: 'own-tab', intent, expired: false };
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
            reservation = { kind: 'absent' };
        });
    });

    it('shows only evidence from an explicitly requested original guest comparison, never a merge action', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        mount();
        await candidateDialog();
        expect(inspectKindeGuestReconciliationCandidate).not.toHaveBeenCalled();
        expect(screen.queryByRole('status', { name: 'Confronto dati ospite e copia Kinde' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Confronta le copie preparate (sola lettura)' }));
        expect(await screen.findByRole('status', { name: 'Confronto dati ospite e copia Kinde' })).toBeTruthy();
        expect(screen.getByText(/1 aggiunti/)).toBeTruthy();
        expect(screen.getByText(/1 rimosse/)).toBeTruthy();
        expect(screen.getByText(/Altre sezioni modificate: 2/)).toBeTruthy();
        expect(screen.getByText(/nessuna fusione automatica/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Passa all’account conservando i dati ospite' })).toBeNull();
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });

    it('labels local collisions as diagnostic, never as recovered D1 changes', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        vi.mocked(inspectKindeGuestReconciliationCandidate).mockResolvedValueOnce({
            kind: 'guest-business-comparison-observed',
            guestCiphertextMatchesEscrow: false,
            comparison: {
                kind: 'business-different', rootFieldsChanged: 0,
                workouts: { additions: 1, edits: 1, removals: 0 },
                nutritionDays: { additions: 0, edits: 0, removals: 0 },
                unclassifiedChanges: false,
            },
            localAccountComparison: {
                kind: 'local-conflicts', independentGuestChanges: 1,
                alreadyPresentLocally: 0, conflictingGuestChanges: 1,
            },
        });
        mount();
        await candidateDialog();
        fireEvent.click(screen.getByRole('button', { name: 'Confronta le copie preparate (sola lettura)' }));
        expect(await screen.findByText(/Confronto con la copia locale dell’account/)).toBeTruthy();
        expect(screen.getByText(/in conflitto: /)).toBeTruthy();
        expect(screen.getByText(/non verifica la copia D1/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: /unisci|recupera modifiche/i })).toBeNull();
    });

    it('invalidates an old comparison on a new tab-focus lease', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        mount();
        await candidateDialog();
        fireEvent.click(screen.getByRole('button', { name: 'Confronta le copie preparate (sola lettura)' }));
        expect(await screen.findByRole('status', { name: 'Confronto dati ospite e copia Kinde' })).toBeTruthy();
        window.dispatchEvent(new Event('focus'));
        await waitFor(() => expect(screen.queryByRole('status', {
            name: 'Confronto dati ospite e copia Kinde',
        })).toBeNull());
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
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
        fireEvent.click(screen.getByRole('button', { name: 'Verifica il ritorno da Kinde' }));
        fireEvent.click(await screen.findByRole('button', {
            name: 'Prepara copia cifrata per il nuovo account',
        }));
        fireEvent.click(await screen.findByRole('button', { name: 'Verifica le due copie cifrate' }));
        expect(await screen.findByRole('button', {
            name: 'Passa all’account conservando i dati ospite',
        })).toBeTruthy();
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', {
            name: 'Passa all’account conservando i dati ospite',
        }));
        await waitFor(() => {
            expect(selectKindeGuestAccountModeCandidate).toHaveBeenCalledTimes(1);
            expect(reload).toHaveBeenCalledTimes(1);
        });
        expect(screen.getByText(/Modalità account selezionata/)).toBeTruthy();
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
        fireEvent.click(screen.getByRole('button', { name: 'Verifica il ritorno da Kinde' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Prepara copia cifrata per il nuovo account' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Verifica le due copie cifrate' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Passa all’account conservando i dati ospite' }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Torna alla modalità locale' })).toBeTruthy();
        expect(reload).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });

    it('explains unresolved guest drafts without starting OAuth or discarding the archive', async () => {
        vi.mocked(inspectKindeGuestTransferSource).mockRejectedValueOnce(
            new Error('Archivio ospite con dati o recuperi ancora da gestire: nessun trasferimento.'),
        );
        mount();
        await candidateDialog();
        confirmAdultForRegistration();
        fireEvent.click(screen.getByRole('button', { name: 'Crea un account' }));
        expect(await screen.findByText(/Completa o verifica queste operazioni/)).toBeTruthy();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });

    it('recovers a lost-tab reservation only after an explicit server-bound action', async () => {
        reservation = { kind: 'other-tab', intent, expired: false };
        mount();
        await candidateDialog();
        expect(recoverKindeGuestTransferTabExplicitly).not.toHaveBeenCalled();
        expect(inspectKindeGuestTransferOAuthReturn).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', {
            name: 'Riprendi la registrazione verificando Kinde',
        }));
        await waitFor(() => expect(recoverKindeGuestTransferTabExplicitly).toHaveBeenCalledTimes(1));
        expect(await screen.findByRole('button', { name: 'Verifica il ritorno da Kinde' })).toBeTruthy();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });

    it('preserves a lost receipt if the matching Kinde session cannot be proved', async () => {
        reservation = { kind: 'other-tab', intent, expired: true };
        vi.mocked(recoverKindeGuestTransferTabExplicitly).mockRejectedValueOnce(
            new Error('Current Kinde session is not the original OAuth registration'),
        );
        mount();
        await candidateDialog();
        fireEvent.click(screen.getByRole('button', {
            name: 'Riprendi la registrazione verificando Kinde',
        }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Annulla in sicurezza il tentativo di un’altra scheda' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Verifica il ritorno da Kinde' })).toBeNull();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });

    it('restarts the original guest Kinde OAuth only after an explicit user click', async () => {
        reservation = { kind: 'other-tab', intent, expired: true };
        mount();
        await candidateDialog();
        expect(retryOriginalKindeGuestRegistrationOAuth).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', {
            name: 'Riprova Kinde con la registrazione originale',
        }));
        await waitFor(() => {
            expect(retryOriginalKindeGuestRegistrationOAuth).toHaveBeenCalledTimes(1);
        });
        expect(retryOriginalKindeGuestRegistrationOAuth).toHaveBeenCalledWith({
            issuerOrigin: expect.any(String), stillCurrent: expect.any(Function),
        });
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
        expect(inspectKindeGuestTransferOAuthReturn).not.toHaveBeenCalled();
    });

    it('keeps the original reservation when a fresh Kinde callback cannot be started', async () => {
        reservation = { kind: 'other-tab', intent, expired: true };
        vi.mocked(retryOriginalKindeGuestRegistrationOAuth).mockRejectedValueOnce(
            new Error('The previous Kinde account admission cannot be recovered'),
        );
        mount();
        await candidateDialog();
        fireEvent.click(screen.getByRole('button', {
            name: 'Riprova Kinde con la registrazione originale',
        }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(screen.getByRole('button', {
            name: 'Annulla in sicurezza il tentativo di un’altra scheda',
        })).toBeTruthy();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
    });

    it('never mounts the candidate without an explicitly configured trusted issuer', () => {
        mount(null);
        expect(screen.getByRole('dialog', { name: 'Passaggio a Kinde non disponibile' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Crea un account' })).toBeNull();
        expect(inspectKindeGuestTransferReservation).not.toHaveBeenCalled();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
    });

    it('offers guest registration only, not a login that imports into an existing account', async () => {
        mount();
        await candidateDialog();
        expect(screen.queryByRole('button', { name: /Accedi con Kinde/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /Registrati con Kinde/ })).toBeNull();
        expect(screen.getByText(/Se Kinde riconosce un account già usato/)).toBeTruthy();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
        confirmAdultForRegistration();
        fireEvent.click(screen.getByRole('button', { name: 'Crea un account' }));
        await waitFor(() => {
            expect(beginKindeGuestTransferOAuth).toHaveBeenCalledTimes(1);
            expect(screen.getByRole('button', { name: 'Verifica il ritorno da Kinde' })).toBeTruthy();
        });
        const [args] = vi.mocked(beginKindeGuestTransferOAuth).mock.calls[0];
        expect(args).toMatchObject({ source, mode: 'register', issuerOrigin: ISSUER });
        expect(args.stillCurrent()).toBe(true);
        expect(inspectKindeGuestTransferOAuthReturn).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });

    it('requires an explicit return check and never displays an owner grant or an ACK', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        mount();
        await candidateDialog();
        expect(inspectKindeGuestTransferOAuthReturn).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Verifica il ritorno da Kinde' }));
        expect(await screen.findByText(/Sessione Kinde e ritorno OAuth verificati/)).toBeTruthy();
        expect(inspectKindeGuestTransferOAuthReturn).toHaveBeenCalledTimes(1);
        expect(readKindeCandidateAccess).toHaveBeenCalledTimes(1);
        const [args] = vi.mocked(inspectKindeGuestTransferOAuthReturn).mock.calls[0];
        expect(args.stillCurrent()).toBe(true);
        expect(screen.getByText(/Il trasferimento dei progressi non è ancora abilitato/)).toBeTruthy();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
    });

    it('requires three unprefilled account consents and a separate explicit escrow action', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        mount();
        await candidateDialog();
        fireEvent.click(screen.getByRole('button', { name: 'Verifica il ritorno da Kinde' }));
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
        const prepare = await screen.findByRole('button', {
            name: 'Prepara copia cifrata per il nuovo account',
        });
        expect(prepareKindeGuestAccountEscrowCandidate).not.toHaveBeenCalled();
        fireEvent.click(prepare);
        expect(await screen.findByText(/Copia cifrata dell’account conservata/)).toBeTruthy();
        expect(prepareKindeGuestAccountEscrowCandidate).toHaveBeenCalledTimes(1);
        expect(screen.getByText(/La sincronizzazione Cloudflare/)).toBeTruthy();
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
        fireEvent.click(screen.getByRole('button', { name: 'Verifica il ritorno da Kinde' }));
        fireEvent.click(await screen.findByRole('button', {
            name: 'Prepara copia cifrata per il nuovo account',
        }));
        const verify = await screen.findByRole('button', { name: 'Verifica le due copie cifrate' });
        expect(inspectKindeGuestOwnerSwitchPreflight).not.toHaveBeenCalled();
        fireEvent.click(verify);
        expect(await screen.findByText(/Le due copie sono integre in questo momento/)).toBeTruthy();
        expect(inspectKindeGuestOwnerSwitchPreflight).toHaveBeenCalledWith({
            stillCurrent: expect.any(Function),
        });
        expect(screen.getByText(/Per passare alla schermata account occorre una nuova verifica/)).toBeTruthy();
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
        fireEvent.click(screen.getByRole('button', { name: 'Verifica il ritorno da Kinde' }));
        fireEvent.click(await screen.findByRole('button', {
            name: 'Prepara copia cifrata per il nuovo account',
        }));
        fireEvent.click(await screen.findByRole('button', { name: 'Verifica le due copie cifrate' }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(screen.queryByText(/Copie ospite e account verificate in questo momento/)).toBeNull();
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
        fireEvent.click(screen.getByRole('button', { name: 'Verifica il ritorno da Kinde' }));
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
        fireEvent.click(screen.getByRole('button', { name: 'Verifica il ritorno da Kinde' }));
        expect(await screen.findByRole('button', {
            name: 'Prepara copia cifrata per il nuovo account',
        })).toBeTruthy();
        expect(screen.queryByText(/Sessione Kinde e ritorno OAuth verificati/)).toBeNull();
        expect(readKindeCandidateAccess).not.toHaveBeenCalled();
        expect(inspectKindeGuestTransferOAuthReturn).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', {
            name: 'Prepara copia cifrata per il nuovo account',
        }));
        expect(await screen.findByText(/Copia cifrata dell’account conservata/)).toBeTruthy();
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
        fireEvent.click(screen.getByRole('button', { name: 'Verifica il ritorno da Kinde' }));
        fireEvent.click(await screen.findByRole('button', {
            name: 'Prepara copia cifrata per il nuovo account',
        }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(screen.queryByText(/Copia cifrata dell’account conservata/)).toBeNull();
        expect(screen.getByRole('button', { name: 'Prepara copia cifrata per il nuovo account' })).toBeTruthy();
    });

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
