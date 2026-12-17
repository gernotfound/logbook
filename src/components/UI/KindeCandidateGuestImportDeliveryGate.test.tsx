import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { get, set } from 'idb-keyval';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { runKindeGuestImportD1Candidate } from '../../lib/auth/kindeCandidateGuestTransferD1Orchestrator';
import { stageKindeGuestAccountBusinessImport } from '../../lib/auth/kindeCandidateGuestTransferAccountEscrow';
import { finalizeKindeGuestImportCandidate } from '../../lib/auth/kindeCandidateGuestTransferCompletion';
import { registerGuestImportProgressFixture, UID, ESCROW_KEY, GUEST_KEY, getSession, mount } from './KindeCandidateGuestImportProgressFixture';

vi.mock('../../lib/auth/kindeCandidateGuestTransferD1Orchestrator', () => ({
    runKindeGuestImportD1Candidate: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestEmptyRegistration', () => ({
    finalizeKindeGuestEmptyRegistrationCandidate: vi.fn(),
    inspectKindeGuestEmptyRegistrationLocal: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferAccountEscrow', () => ({
    stageKindeGuestAccountBusinessImport: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferCompletion', () => ({
    finalizeKindeGuestImportCandidate: vi.fn(),
    inspectKindeGuestImportCompletionLocal: vi.fn(),
}));
vi.mock('../../lib/sync/secureArchiveSession', () => ({
    unlockVaultForOwner: vi.fn(),
    isVaultUnlocked: vi.fn(),
}));
vi.mock('../../lib/sync/localArchiveBootstrap', () => ({
    readLocal: vi.fn(),
}));

vi.mock('../../lib/auth/accountFitnessProtocol', () => ({ ACCOUNT_FITNESS_PROTOCOL: 3 }));

registerGuestImportProgressFixture();

describe('Kinde candidate guest D1 progress gate', () => {
    it('opens the account only after finalization persists a complete D1 readback', async () => {
        const originalGuest = 'tlb-sealed:v1:guest-retained';
        const escrow = 'tlb-sealed:v1:account-escrow';
        await set(GUEST_KEY, originalGuest);
        await set(ESCROW_KEY, escrow);
        const session = getSession();
        mount(session);
        expect(await screen.findByRole('button', { name: 'Riprendi il trasferimento' })).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(session.prepareCandidateArchive).toHaveBeenCalledWith({ drainPendingJournal: false });
        expect(stageKindeGuestAccountBusinessImport).toHaveBeenCalledTimes(1);
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledWith({
            expected: { uid: UID, fenceEpoch: 1, healthConsentRevision: 1 },
            stillCurrent: expect.any(Function),
            onProgress: expect.any(Function),
        });
        expect(await get(GUEST_KEY)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
        expect(finalizeKindeGuestImportCandidate).toHaveBeenCalledWith({
            expected: { uid: UID, fenceEpoch: 1, healthConsentRevision: 1 },
            stillCurrent: expect.any(Function),
        });
    });

    it('keeps the original copies on ambiguous remote failure and offers explicit retry', async () => {
        await set(ESCROW_KEY, 'tlb-sealed:v1:retained');
        vi.mocked(runKindeGuestImportD1Candidate).mockRejectedValueOnce(new Error('offline'));
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(await get(ESCROW_KEY)).toBe('tlb-sealed:v1:retained');
        expect(screen.queryByText(/Il salvataggio e la verifica completa sono confermati/)).toBeNull();
        expect(screen.getByRole('button', { name: 'Riprendi il trasferimento' })).toBeTruthy();
    });

    it('continues a verified D1 prefix automatically and finalizes only after full readback', async () => {
        const originalGuest = 'tlb-sealed:v1:guest-retained';
        const escrow = 'tlb-sealed:v1:account-escrow';
        await set(GUEST_KEY, originalGuest);
        await set(ESCROW_KEY, escrow);
        vi.mocked(runKindeGuestImportD1Candidate)
            .mockResolvedValueOnce({
                kind: 'account-prefix-confirmed-guest-intact',
                revision: 3, confirmedDocumentCount: 2,
                remainingDocumentCount: 1, remainingBatchCount: 1,
            }).mockResolvedValueOnce({
                kind: 'account-readback-confirmed-guest-intact',
                revision: 4, documentCount: 3,
            });
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(2);
        expect(await get(GUEST_KEY)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
        expect(screen.getByText('Editor fitness account')).toBeTruthy();
    });

    it('bounds automatic continuation to eight confirmed prefixes and requires another explicit run', async () => {
        const escrow = 'tlb-sealed:v1:large-account-escrow';
        const guest = 'tlb-sealed:v1:large-guest';
        await set(GUEST_KEY, guest);
        await set(ESCROW_KEY, escrow);
        let round = 0;
        vi.mocked(runKindeGuestImportD1Candidate).mockImplementation(async () => {
            round += 1;
            return {
                kind: 'account-prefix-confirmed-guest-intact',
                revision: round + 2, confirmedDocumentCount: round,
                remainingDocumentCount: 12 - round, remainingBatchCount: 12 - round,
            };
        });
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText(/Verificati 8 documenti/)).toBeTruthy();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(8);
        expect(screen.getByRole('button', { name: 'Riprendi il trasferimento' })).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get(GUEST_KEY)).toBe(guest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
    });

    it('refuses to spin when a subsequent prefix does not advance its D1 revision', async () => {
        await set(ESCROW_KEY, 'tlb-sealed:v1:retained');
        vi.mocked(runKindeGuestImportD1Candidate).mockResolvedValue({
            kind: 'account-prefix-confirmed-guest-intact',
            revision: 3, confirmedDocumentCount: 2,
            remainingDocumentCount: 3, remainingBatchCount: 2,
        });
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText(/È necessaria una riconciliazione/)).toBeTruthy();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(2);
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get(ESCROW_KEY)).toBe('tlb-sealed:v1:retained');
    });

    it('stops automatic continuation after a lost response and preserves original ciphertext', async () => {
        const guest = 'tlb-sealed:v1:guest-not-deleted';
        const escrow = 'tlb-sealed:v1:account-not-deleted';
        await set(GUEST_KEY, guest);
        await set(ESCROW_KEY, escrow);
        vi.mocked(runKindeGuestImportD1Candidate)
            .mockResolvedValueOnce({
                kind: 'account-prefix-confirmed-guest-intact',
                revision: 3, confirmedDocumentCount: 2,
                remainingDocumentCount: 1, remainingBatchCount: 1,
            })
            .mockRejectedValueOnce(new Error('Lost D1 receipt'));
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(2);
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get(GUEST_KEY)).toBe(guest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
    });

    it('does not continue a stale prefix after the tab loses its foreground lease', async () => {
        const guest = 'tlb-sealed:v1:original-guest';
        const escrow = 'tlb-sealed:v1:original-escrow';
        await set(GUEST_KEY, guest);
        await set(ESCROW_KEY, escrow);
        let release!: (result: Awaited<ReturnType<typeof runKindeGuestImportD1Candidate>>) => void;
        vi.mocked(runKindeGuestImportD1Candidate).mockImplementationOnce(
            () => new Promise<Awaited<ReturnType<typeof runKindeGuestImportD1Candidate>>>(
                resolve => { release = resolve; },
            ),
        );
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
        await waitFor(() => expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(1));
        window.dispatchEvent(new Event('focus'));
        await act(async () => {
            release({
                kind: 'account-prefix-confirmed-guest-intact',
                revision: 3, confirmedDocumentCount: 2,
                remainingDocumentCount: 1, remainingBatchCount: 1,
            });
        });
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(1);
        expect(screen.queryByText(/Verificati 2 documenti/)).toBeNull();
        expect(screen.getByRole('button', { name: 'Riprendi il trasferimento' })
            .hasAttribute('disabled')).toBe(false);
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get(GUEST_KEY)).toBe(guest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
    });

});
