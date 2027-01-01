import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { A, principal, verified } from './KindeAccountEntryTestFixture';
import { KindeAccountEntry } from './KindeAccountEntry';
import { readKindeCandidateIdentity } from '../../lib/auth/kindeCandidateIdentity';
import { readKindeCandidateAccess, revokeKindeCandidateSession, submitKindeHostedSignIn } from '../../lib/auth/kindeCandidateClient';
import { acceptKindeCandidateInitialConsent } from '../../lib/auth/kindeCandidateConsent';

// The device already accepted an invite code; KindeInviteGate.test.tsx covers it.
beforeEach(() => localStorage.setItem('logbook_invite_entered', 'true'));

describe('Kinde candidate entry: identity and verified consent', () => {
    it('offers only hosted sign-in after a trusted signed-out read', async () => {
        render(<KindeAccountEntry />);
        const start = await screen.findByRole('button', { name: 'Accedi al tuo account' });
        expect(readKindeCandidateAccess).not.toHaveBeenCalled();
        fireEvent.click(start);
        expect(submitKindeHostedSignIn).toHaveBeenCalledTimes(1);
        expect(screen.queryByText(/Identità e consenso verificati/)).toBeNull();
    });

    it('opens signup as its own step without opening health or guest account data', async () => {
        render(<KindeAccountEntry identityOnly />);
        const register = await screen.findByRole('button', { name: 'Crea un account' });
        fireEvent.click(register);
        expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Crea un account' }));
        expect(screen.queryByRole('button', { name: 'Accedi al tuo account' })).toBeNull();
        expect(submitKindeHostedSignIn).not.toHaveBeenCalled();
        const startRegistration = screen.getByRole('button', { name: 'Crea account' });
        expect(startRegistration.hasAttribute('disabled')).toBe(true);
        fireEvent.click(screen.getByRole('checkbox', { name: 'Dichiaro di avere almeno 18 anni.' }));
        fireEvent.click(startRegistration);
        expect(submitKindeHostedSignIn).toHaveBeenCalledWith(document, expect.any(Function), 'register');
        expect(readKindeCandidateAccess).not.toHaveBeenCalled();
        expect(acceptKindeCandidateInitialConsent).not.toHaveBeenCalled();
    });

    it('a missing backend is an explicit blocked state, never a guest or fitness success', async () => {
        vi.mocked(readKindeCandidateIdentity).mockRejectedValue(new Error('HTTP 503'));
        render(<KindeAccountEntry />);
        await screen.findByRole('button', { name: 'Riprova la verifica' });
        expect(readKindeCandidateAccess).not.toHaveBeenCalled();
        expect(submitKindeHostedSignIn).not.toHaveBeenCalled();
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'signed-out' });
        fireEvent.click(screen.getByRole('button', { name: 'Riprova la verifica' }));
        await screen.findByRole('button', { name: 'Accedi al tuo account' });
    });

    it('an unverified email cannot start consent or fitness, but can revoke its session', async () => {
        vi.mocked(readKindeCandidateIdentity)
            .mockResolvedValueOnce({ kind: 'email-unverified', principal: { ...principal, emailVerified: false } })
            .mockResolvedValueOnce({ kind: 'signed-out' });
        render(<KindeAccountEntry />);
        await screen.findByText(/Il tuo indirizzo email non è ancora verificato/);
        expect(readKindeCandidateAccess).not.toHaveBeenCalled();
        expect(acceptKindeCandidateInitialConsent).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Esci' }));
        await waitFor(() => expect(revokeKindeCandidateSession).toHaveBeenCalledTimes(1));
        await screen.findByRole('button', { name: 'Accedi al tuo account' });
    });

    it('requires all three separate decisions and only trusts the consent readback helper', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        render(<KindeAccountEntry />);
        const accept = await screen.findByRole('button', { name: 'Conferma consenso' });
        expect(accept.hasAttribute('disabled')).toBe(true);
        const boxes = screen.getAllByRole('checkbox');
        expect(boxes).toHaveLength(3);
        expect(screen.getByText(/Informativa privacy di prova/)).not.toBeNull();
        expect(screen.queryByText(/Termini di prova/)).toBeNull();
        fireEvent.click(screen.getByText('Leggi i Termini e Condizioni'));
        expect(await screen.findByText(/Termini di prova/)).not.toBeNull();
        fireEvent.click(boxes[0]);
        fireEvent.click(boxes[1]);
        expect(accept.hasAttribute('disabled')).toBe(true);
        fireEvent.click(boxes[2]);
        expect(accept.hasAttribute('disabled')).toBe(false);
        fireEvent.click(accept);
        await waitFor(() => expect(acceptKindeCandidateInitialConsent).toHaveBeenCalledWith(
            expect.objectContaining({
                expectedOwner: expect.objectContaining({ uid: A, fenceEpoch: 1 }),
                decision: {
                    confirmsOver18: true, acceptedTerms: true, acceptedHealthData: true,
                },
                stillCurrent: expect.any(Function),
            }),
        ));
        await screen.findByText(/Identità e consenso verificati/);
        expect(submitKindeHostedSignIn).not.toHaveBeenCalled();
    });

    it('keeps verified consent in preparation mode without the retired replica setup or a fitness grant', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        render(<KindeAccountEntry candidateMode="preparation" />);
        const consent = await screen.findByRole('button', { name: 'Conferma consenso' });
        for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box);
        fireEvent.click(consent);
        await screen.findByText(/Identità e consenso verificati/);
        expect(screen.queryByRole('region', { name: 'Preparazione account cifrato' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Continua$/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Apri il diario' })).toBeNull();
    });
});
