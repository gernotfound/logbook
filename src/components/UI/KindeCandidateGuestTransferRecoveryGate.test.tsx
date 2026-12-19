import { describe, expect, it, vi } from 'vitest';
import type { KindeGuestTransferReservationState } from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beginKindeGuestTransferOAuth } from '../../lib/auth/kindeCandidateGuestTransferStart';
import { inspectKindeGuestTransferSource } from '../../lib/auth/kindeCandidateGuestTransferSource';
import { inspectKindeGuestTransferOAuthReturn } from '../../lib/auth/kindeCandidateGuestTransferPreflight';
import { inspectKindeGuestTransferReservation } from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { cancelKindeGuestTransferSafely } from '../../lib/auth/kindeCandidateGuestTransferCancellation';
import { recoverKindeGuestTransferTabExplicitly, retryOriginalKindeGuestRegistrationOAuth } from '../../lib/auth/kindeCandidateGuestTransferRecovery';
import { registerGuestTransitionGateFixture, mount, candidateDialog, confirmAdultForRegistration, ISSUER, intent, source } from './KindeCandidateGuestTransitionGateFixture';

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
vi.mock('../../lib/auth/kindeCandidateIdentity', () => ({
    readKindeCandidateIdentity: vi.fn(),
}));

let reservation: KindeGuestTransferReservationState;

describe('isolated candidate guest OAuth dialog (public gate unchanged)', () => {
    registerGuestTransitionGateFixture(
        () => reservation,
        value => { reservation = value; },
    );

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
        expect(await screen.findByRole('region', { name: 'Consenso iniziale' })).toBeTruthy();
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
        expect(screen.queryByRole('region', { name: 'Consenso iniziale' })).toBeNull();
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
        expect(await screen.findByText(/Non è stato possibile creare l’account. Puoi riprovare/)).toBeTruthy();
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
        expect(screen.queryByRole('button', { name: /Accedi al tuo account/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /Crea account/ })).toBeNull();
        expect(screen.getByText(/Se hai già un account, i progressi ospite non saranno importati automaticamente/)).toBeTruthy();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
        confirmAdultForRegistration();
        fireEvent.click(screen.getByRole('button', { name: 'Crea un account' }));
        await waitFor(() => {
            expect(beginKindeGuestTransferOAuth).toHaveBeenCalledTimes(1);
            expect(screen.getByRole('region', { name: 'Consenso iniziale' })).toBeTruthy();
        });
        const [args] = vi.mocked(beginKindeGuestTransferOAuth).mock.calls[0];
        expect(args).toMatchObject({ source, mode: 'register', issuerOrigin: ISSUER });
        expect(args.stillCurrent()).toBe(true);
        expect(inspectKindeGuestTransferOAuthReturn).toHaveBeenCalled();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });

});
