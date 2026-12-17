import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { A, B, REPLACEMENT_CSRF, browserWitness, principal, verified, required, confirmed } from './KindeAccountEntryTestFixture';
import { KindeAccountEntry } from './KindeAccountEntry';
import { readKindeCandidateIdentity } from '../../lib/auth/kindeCandidateIdentity';
import { readKindeCandidateAccess } from '../../lib/auth/kindeCandidateClient';
import { acceptKindeCandidateInitialConsent } from '../../lib/auth/kindeCandidateConsent';
import { unlockVaultForOwner } from '../../lib/sync/secureArchiveSession';
import {
    reconcileKindeCandidateWithdrawal, withdrawKindeCandidateHealthConsent,
} from '../../lib/auth/kindeCandidateWithdrawal';
import { prepareKindeCandidateOwner } from '../../lib/sync/kindeCandidateOwnerBootstrap';

describe('Kinde candidate entry: owner, cookie and consent fences', () => {
    it('never starts vault preparation for public identity-only, missing consent or guest sessions', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        const publicEntry = render(<KindeAccountEntry identityOnly candidateMode="preparation" />);
        await screen.findByText(/Sessione Kinde verificata/);
        expect(screen.queryByRole('button', { name: 'Continua' })).toBeNull();
        publicEntry.unmount();
        const publicFitness = render(<KindeAccountEntry identityOnly candidateMode="fitness" />);
        await screen.findByText(/Sessione Kinde verificata/);
        expect(screen.queryByRole('button', { name: 'Apri archivio account' })).toBeNull();
        expect(readKindeCandidateAccess).not.toHaveBeenCalled();
        publicFitness.unmount();
        const candidate = render(<KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled />);
        await screen.findByRole('button', { name: 'Conferma consenso' });
        expect(screen.queryByRole('button', { name: 'Apri archivio account' })).toBeNull();
        candidate.unmount();
        render(<KindeAccountEntry guestArchivePresent candidateMode="preparation" />);
        await screen.findByText(/archivio ospite/);
        expect(prepareKindeCandidateOwner).not.toHaveBeenCalled();
    });

    it('discards consent checked before a replacement cookie even for the same account', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        render(<KindeAccountEntry />);
        const accept = await screen.findByRole('button', { name: 'Conferma consenso' });
        for (const checkbox of screen.getAllByRole('checkbox')) fireEvent.click(checkbox);

        browserWitness.csrf = REPLACEMENT_CSRF;
        fireEvent.click(accept);
        const retry = await screen.findByRole('button', { name: 'Riprova la verifica' });
        expect(acceptKindeCandidateInitialConsent).not.toHaveBeenCalled();

        fireEvent.click(retry);
        expect(await screen.findByRole('button', { name: 'Conferma consenso' })).toHaveProperty('disabled', true);
        for (const checkbox of screen.getAllByRole('checkbox')) expect(checkbox).toHaveProperty('checked', false);
    });

    it('rejects a cookie change between the identity and consent readbacks', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        vi.mocked(readKindeCandidateAccess).mockImplementationOnce(async () => {
            browserWitness.csrf = REPLACEMENT_CSRF;
            return required;
        });
        render(<KindeAccountEntry />);
        await screen.findByRole('button', { name: 'Riprova la verifica' });
        expect(screen.queryByRole('button', { name: 'Conferma consenso' })).toBeNull();
    });

    it('a contradictory identity/consent owner blocks the UI without publishing fitness', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        vi.mocked(readKindeCandidateAccess).mockResolvedValue({
            ...required, principal: { ...required.principal, uid: B },
        });
        render(<KindeAccountEntry />);
        await screen.findByRole('button', { name: 'Riprova la verifica' });
        expect(screen.queryByRole('button', { name: 'Conferma consenso' })).toBeNull();
        expect(acceptKindeCandidateInitialConsent).not.toHaveBeenCalled();
    });

    it('preserves guest archives: no Kinde network or login while a guest is active', async () => {
        render(<KindeAccountEntry guestArchivePresent />);
        await screen.findByText(/archivio ospite/);
        expect(readKindeCandidateIdentity).not.toHaveBeenCalled();
        expect(readKindeCandidateAccess).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', { name: 'Accedi al tuo account' })).toBeNull();
    });

    it('an ambiguous consent POST never unlocks the fitness UI', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        vi.mocked(acceptKindeCandidateInitialConsent).mockRejectedValue(new Error('unconfirmed'));
        render(<KindeAccountEntry />);
        const accept = await screen.findByRole('button', { name: 'Conferma consenso' });
        for (const checkbox of screen.getAllByRole('checkbox')) fireEvent.click(checkbox);
        fireEvent.click(accept);
        await screen.findByRole('button', { name: 'Riprova la verifica' });
        expect(screen.queryByText(/Identità e consenso verificati/)).toBeNull();
    });

    it('withdraws active consent when the legal versions have changed without accepting them', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            kind: 'email-verified', principal: { ...principal, healthConsentRevision: 1 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue({
            kind: 'legal-update-required', principal: confirmed.principal,
        });
        vi.mocked(withdrawKindeCandidateHealthConsent).mockImplementationOnce(async () => {
            localStorage.setItem('logbook:v2:user:' + A + ':health-consent-withdrawal', 'withdrawn');
            vi.mocked(readKindeCandidateAccess).mockResolvedValue({
                kind: 'consent-suspended', principal: confirmed.principal, status: 'withdrawn',
            });
            return { kind: 'withdrawal-recorded', deletionStatus: 'pending' };
        });

        render(<KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled />);
        const revoke = await screen.findByRole('button', { name: 'Revoca consenso e avvia cancellazione' });
        expect(revoke).toHaveProperty('disabled', true);
        expect(screen.getByText(/Puoi revocare il consenso senza accettare/)).toBeDefined();
        expect(screen.queryByRole('button', { name: 'Apri archivio account' })).toBeNull();
        expect(withdrawKindeCandidateHealthConsent).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('checkbox', { name: /Confermo di voler revocare/ }));
        fireEvent.click(revoke);

        await waitFor(() => expect(withdrawKindeCandidateHealthConsent).toHaveBeenCalledExactlyOnceWith({
            confirmsErasure: true,
            expected: { uid: A, fenceEpoch: 1, healthConsentRevision: 1 },
            stillCurrent: expect.any(Function),
        }));
        await waitFor(() => expect(screen.queryByRole('button', {
            name: 'Revoca consenso e avvia cancellazione',
        })).toBeNull());
        expect(acceptKindeCandidateInitialConsent).not.toHaveBeenCalled();
        expect(unlockVaultForOwner).not.toHaveBeenCalled();
    });

    it('checks a pending revocation when the legal versions have changed without resending it', async () => {
        localStorage.setItem('logbook:v2:user:' + A + ':health-consent-withdrawal', 'pending:1');
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            kind: 'email-verified', principal: { ...principal, healthConsentRevision: 1 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue({
            kind: 'legal-update-required', principal: confirmed.principal,
        });

        render(<KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled />);
        fireEvent.click(await screen.findByRole('button', { name: 'Verifica stato della revoca' }));

        await waitFor(() => expect(reconcileKindeCandidateWithdrawal).toHaveBeenCalledExactlyOnceWith({
            expected: { uid: A, fenceEpoch: 1, healthConsentRevision: 1 },
            stillCurrent: expect.any(Function),
        }));
        expect(withdrawKindeCandidateHealthConsent).not.toHaveBeenCalled();
        expect(acceptKindeCandidateInitialConsent).not.toHaveBeenCalled();
    });

    it('suspended consent and an old legal version do not expose the initial consent form', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        for (const access of [
            { kind: 'consent-suspended' as const, principal, status: 'withdrawn' as const },
            { kind: 'legal-update-required' as const, principal },
        ]) {
            vi.mocked(readKindeCandidateAccess).mockResolvedValue(access);
            const rendered = render(<KindeAccountEntry />);
            await screen.findByRole('button', { name: 'Termina sessione TheLogBook' });
            expect(screen.queryByRole('button', { name: 'Conferma consenso' })).toBeNull();
            rendered.unmount();
        }
    });
});
