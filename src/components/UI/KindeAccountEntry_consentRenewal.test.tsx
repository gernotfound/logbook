import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { A, principal, confirmed } from './KindeAccountEntryTestFixture';
import { KindeAccountEntry } from './KindeAccountEntry';
// Loaded up front: the page opens these panels lazily and their first import must not consume a wait.
import './KindeCandidateAccountDeletionPanel';
import './KindeCandidateFitnessPanel';
import './KindeCandidateGuestImportProgressGate';
import './KindeCandidateRightsPanel';
import './KindeCandidateShareImportPanel';
import './KindeCandidateWithdrawalPanel';
import { readKindeCandidateIdentity } from '../../lib/auth/kindeCandidateIdentity';
import { readKindeCandidateAccess } from '../../lib/auth/kindeCandidateClient';
import { withdrawKindeCandidateHealthConsent } from '../../lib/auth/kindeCandidateWithdrawal';
import { acceptKindeCandidateInitialConsent } from '../../lib/auth/kindeCandidateConsent';

describe('public fitness consent revocation page', () => {
    it('opens Privacy, revokes without alerts, and offers a re-grant button', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            kind: 'email-verified', principal: { ...principal, healthConsentRevision: 1 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(confirmed);
        vi.mocked(withdrawKindeCandidateHealthConsent).mockImplementationOnce(async () => {
            localStorage.setItem('logbook:v2:user:' + A + ':health-consent-withdrawal', 'withdrawn');
            vi.mocked(readKindeCandidateAccess).mockResolvedValue({
                kind: 'consent-suspended', principal: confirmed.principal, status: 'withdrawn',
            });
            return { kind: 'withdrawal-recorded', deletionStatus: 'pending' };
        });
        render(<KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled />);
        fireEvent.click(await screen.findByRole('button', { name: 'Apri impostazioni' }));
        fireEvent.click(await screen.findByRole('button', { name: /Privacy/ }));
        await screen.findByRole('heading', { name: 'Revoca del consenso sanitario' });
        expect(screen.queryByText(/clic sul download/i)).toBeNull();
        expect(screen.queryByText(/job di cancellazione/i)).toBeNull();
        expect(screen.queryAllByRole('alert')).toEqual([]);
        fireEvent.click(screen.getByRole('checkbox', { name: /Confermo di voler revocare il consenso/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Revoca consenso e avvia cancellazione' }));
        await waitFor(() => expect(withdrawKindeCandidateHealthConsent).toHaveBeenCalledOnce());
        await screen.findByText(/funzioni fitness sono sospese/);
        expect(screen.getByText(/Il consenso sanitario è revocato/)).toBeDefined();
        expect(screen.queryByText(/Revoca in verifica/)).toBeNull();
        expect(screen.queryByText(/risposta può essere andata persa/)).toBeNull();
        expect(screen.queryAllByRole('alert')).toEqual([]);
        fireEvent.click(screen.getByRole('button', { name: 'Ridai il consenso sanitario' }));
        expect(screen.getByText(/quando la cancellazione dei dati sanitari è completata/)).toBeDefined();
        expect(screen.queryByRole('region', { name: 'Nuovo consenso sanitario' })).toBeNull();
        expect(acceptKindeCandidateInitialConsent).not.toHaveBeenCalled();
    });

    it('reveals the renewed consent form only after terminal erasure', async () => {
        localStorage.setItem('logbook:v2:user:' + A + ':health-consent-withdrawal', 'withdrawn');
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            kind: 'email-verified', principal: { ...principal, healthConsentRevision: 2 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue({
            kind: 'consent-suspended',
            principal: { ...confirmed.principal, healthConsentRevision: 2 },
            status: 'withdrawn',
        });
        render(<KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled />);
        await screen.findByText(/funzioni fitness sono sospese/);
        expect(screen.queryByRole('region', { name: 'Nuovo consenso sanitario' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Verifica dati cloud ancora disponibili' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Ridai il consenso sanitario' }));
        expect(screen.getByRole('region', { name: 'Nuovo consenso sanitario' })).toBeDefined();
        expect(screen.getByRole('button', { name: 'Conferma consenso' })).toBeDefined();
    });
});
