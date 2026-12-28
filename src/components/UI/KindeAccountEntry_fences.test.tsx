import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { A, B, REPLACEMENT_CSRF, browserWitness, principal, verified, required, confirmed } from './KindeAccountEntryTestFixture';
import { KindeAccountEntry } from './KindeAccountEntry';
// Loaded up front: their first lazy import must not consume a wait.
import './KindeCandidateAccountDeletionPanel';
import './KindeCandidateFitnessPanel';
import './KindeCandidateWithdrawalPanel';
import { readKindeCandidateIdentity } from '../../lib/auth/kindeCandidateIdentity';
import { readKindeCandidateAccess } from '../../lib/auth/kindeCandidateClient';
import { acceptKindeCandidateInitialConsent, acceptKindeCandidateLegalUpdate } from '../../lib/auth/kindeCandidateConsent';
import { unlockVaultForOwner } from '../../lib/sync/secureArchiveSession';
import {
    reconcileKindeCandidateWithdrawal, withdrawKindeCandidateHealthConsent,
} from '../../lib/auth/kindeCandidateWithdrawal';

describe('Kinde candidate entry: owner, cookie and consent fences', () => {
    it('never starts vault preparation for public identity-only, missing consent or guest sessions', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        const publicEntry = render(<KindeAccountEntry identityOnly candidateMode="preparation" />);
        await screen.findByText(/Sessione Kinde verificata/);
        expect(screen.queryByRole('button', { name: 'Continua' })).toBeNull();
        publicEntry.unmount();
        const publicFitness = render(<KindeAccountEntry identityOnly candidateMode="fitness" />);
        await screen.findByText(/Sessione Kinde verificata/);
        expect(screen.queryByRole('button', { name: 'Apri il diario' })).toBeNull();
        expect(readKindeCandidateAccess).not.toHaveBeenCalled();
        publicFitness.unmount();
        const candidate = render(<KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled />);
        await screen.findByRole('button', { name: 'Conferma consenso' });
        expect(screen.queryByRole('button', { name: 'Apri il diario' })).toBeNull();
        candidate.unmount();
        render(<KindeAccountEntry guestArchivePresent candidateMode="preparation" />);
        await screen.findByText(/archivio ospite/);
    });

    it('shows the documents before the consents, then sign-out and, last, the account deletion', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        render(<KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled />);
        await screen.findByRole('button', { name: 'Conferma consenso' });
        const order = [
            screen.getByText("Leggi l'informativa sulla privacy"),
            screen.getByText('Leggi i Termini e Condizioni'),
            ...screen.getAllByRole('checkbox', { name: /almeno 18|accetto i Termini|dati sanitari/ }),
            screen.getByRole('button', { name: 'Conferma consenso' }),
            screen.getByRole('button', { name: 'Esci' }),
            await screen.findByText('Eliminazione dell’account'),
        ];
        expect(order).toHaveLength(8);
        for (const [index, element] of order.slice(1).entries()) {
            expect(order[index].compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        }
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

    it.each([
        ['consent-required', 0, 'Consenso iniziale'],
        ['legal-update-required', 1, 'Nuovi testi legali'],
        ['consent-suspended', 2, 'Nuovo consenso sanitario'],
    ] as const)('keeps the choices already made on the open screen while the same session is checked again: %s', async (kind, revision, region) => {
        const owner = { ...principal, healthConsentRevision: revision };
        const access = { kind, principal: owner, ...(kind === 'consent-suspended' && { status: 'withdrawn' }) } as Awaited<ReturnType<typeof readKindeCandidateAccess>>;
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'email-verified', principal: owner });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue(access);
        render(<KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled />);
        if (kind === 'consent-suspended') fireEvent.click(await screen.findByRole('button', { name: 'Ridai il consenso sanitario' }));
        const boxes = within(await screen.findByRole('region', { name: region })).getAllByRole('checkbox').slice(0, 3);
        fireEvent.click(boxes[0]);
        const reads = vi.mocked(readKindeCandidateAccess).mock.calls.length;
        const back = () => act(async () => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
        await back();
        expect(readKindeCandidateAccess).toHaveBeenCalledTimes(reads + 1);
        expect(boxes.map(box => [box.isConnected, (box as HTMLInputElement).checked]))
            .toEqual([[true, true], [true, false], [true, false]]);

        // Another session of the same account starts from an untouched screen.
        browserWitness.csrf = REPLACEMENT_CSRF;
        await back();
        await waitFor(() => expect(boxes[0].isConnected).toBe(false));
        if (kind === 'consent-suspended') fireEvent.click(await screen.findByRole('button', { name: 'Ridai il consenso sanitario' }));
        const fresh = within(await screen.findByRole('region', { name: region })).getAllByRole('checkbox').slice(0, 3);
        for (const box of fresh) expect(box).toHaveProperty('checked', false);

        // So does the same session once the server no longer says the same.
        fireEvent.click(fresh[0]);
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'signed-out' });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue({ kind: 'signed-out' });
        await back();
        await screen.findByRole('button', { name: 'Accedi al tuo account' });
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
        expect(screen.getByRole('button', { name: 'Conferma consenso' })).toHaveProperty('disabled', true);
        expect(screen.queryByRole('button', { name: 'Apri il diario' })).toBeNull();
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
        expect(screen.queryByRole('button', { name: 'Conferma consenso' })).toBeNull();
        expect(acceptKindeCandidateLegalUpdate).not.toHaveBeenCalled();
    });

    it('shows the acceptance screen again for new legal texts, then opens the same account', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            kind: 'email-verified', principal: { ...principal, healthConsentRevision: 1 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue({
            kind: 'legal-update-required', principal: confirmed.principal,
        });
        vi.mocked(acceptKindeCandidateLegalUpdate).mockResolvedValue(confirmed);
        render(<KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled />);
        const form = within(await screen.findByRole('region', { name: 'Nuovi testi legali' }));
        expect(form.getByRole('heading', { name: 'Privacy e Termini sono cambiati' })).toBeDefined();
        const submit = form.getByRole('button', { name: 'Conferma consenso' });
        const decisions = form.getAllByRole('checkbox');
        expect(decisions).toHaveLength(3);
        for (const decision of decisions) {
            expect(decision).toHaveProperty('checked', false);
            expect(submit).toHaveProperty('disabled', true);
            fireEvent.click(decision);
        }
        expect(screen.queryByRole('button', { name: 'Apri impostazioni' })).toBeNull();
        fireEvent.click(submit);
        await screen.findByRole('button', { name: 'Apri impostazioni' });
        expect(screen.queryByRole('region', { name: 'Nuovi testi legali' })).toBeNull();
        expect(acceptKindeCandidateLegalUpdate).toHaveBeenCalledExactlyOnceWith({
            decision: { confirmsOver18: true, acceptedTerms: true, acceptedHealthData: true },
            expectedOwner: expect.objectContaining(confirmed.principal), stillCurrent: expect.any(Function),
        });
        expect(acceptKindeCandidateInitialConsent).not.toHaveBeenCalled();
    });

    it('a revocation started while the new texts are on screen wins over their acceptance', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            kind: 'email-verified', principal: { ...principal, healthConsentRevision: 1 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue({
            kind: 'legal-update-required', principal: confirmed.principal,
        });
        render(<KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled />);
        const form = within(await screen.findByRole('region', { name: 'Nuovi testi legali' }));
        for (const checkbox of form.getAllByRole('checkbox')) fireEvent.click(checkbox);
        localStorage.setItem('logbook:v2:user:' + A + ':health-consent-withdrawal', 'pending:1');
        fireEvent.click(form.getByRole('button', { name: 'Conferma consenso' }));
        await screen.findByRole('button', { name: 'Riprova la verifica' });
        expect(acceptKindeCandidateLegalUpdate).not.toHaveBeenCalled();
    });

    it('suspended consent and an old legal version do not expose the initial consent form', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(verified);
        for (const access of [
            { kind: 'consent-suspended' as const, principal, status: 'withdrawn' as const },
            { kind: 'legal-update-required' as const, principal },
        ]) {
            vi.mocked(readKindeCandidateAccess).mockResolvedValue(access);
            const rendered = render(<KindeAccountEntry />);
            await screen.findByRole('button', { name: 'Esci' });
            expect(screen.queryByRole('button', { name: 'Conferma consenso' })).toBeNull();
            rendered.unmount();
        }
    });
});
