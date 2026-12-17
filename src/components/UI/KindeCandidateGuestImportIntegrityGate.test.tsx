import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { get, set } from 'idb-keyval';
import { fireEvent, screen } from '@testing-library/react';
import { runKindeGuestImportD1Candidate } from '../../lib/auth/kindeCandidateGuestTransferD1Orchestrator';
import { finalizeKindeGuestImportCandidate } from '../../lib/auth/kindeCandidateGuestTransferCompletion';
import { reopenKindeGuestViewForReconciliation } from '../../lib/auth/kindeCandidateGuestModeRecovery';
import { readLocal } from '../../lib/sync/localArchiveBootstrap';
import { LocalCiphertextError } from '../../lib/sync/secureArchiveCipher';
import { registerGuestImportProgressFixture, OWNER, ESCROW_KEY, GUEST_KEY, mount } from './KindeCandidateGuestImportProgressFixture';

vi.mock('../../lib/auth/kindeCandidateGuestModeRecovery', () => ({
    reopenKindeGuestViewForReconciliation: vi.fn(),
}));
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
    it('blocks another send when a genuine D1 batch ACK is saved but the guest source changes before readback', async () => {
        const originalGuest = 'tlb-sealed:v1:guest-changed-after-ack';
        const sealedEscrow = 'tlb-sealed:v1:original-ciphertext-escrow';
        await set(GUEST_KEY, originalGuest);
        await set(ESCROW_KEY, sealedEscrow);
        vi.mocked(runKindeGuestImportD1Candidate).mockResolvedValueOnce({
            kind: 'account-batch-acknowledged-guest-diverged',
        });
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText(/La copia ospite è cambiata/)).toBeTruthy();
        expect(screen.getByText(/rilettura completa/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Riprendi il trasferimento' })).toBeNull();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(1);
        expect(finalizeKindeGuestImportCandidate).not.toHaveBeenCalled();
        expect(await get(GUEST_KEY)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(sealedEscrow);
    });

    it('does not offer another D1 import when the encrypted guest is missing or corrupted after ACK', async () => {
        const originalGuest = 'tlb-sealed:v1:guest-unreadable';
        const sealedEscrow = 'tlb-sealed:v1:escrow-unchanged';
        const accountBytes = 'tlb-sealed:v1:account-ack-unchanged';
        await set(GUEST_KEY, originalGuest);
        await set(ESCROW_KEY, sealedEscrow);
        await set('logbook:v2:' + OWNER, accountBytes);
        vi.mocked(readLocal).mockResolvedValue({
            owner: OWNER, guestKindeImport: { intentId: 'original-guest-intent' },
        } as unknown as Awaited<ReturnType<typeof readLocal>>);
        vi.mocked(runKindeGuestImportD1Candidate).mockRejectedValueOnce(new LocalCiphertextError());
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText(/Non posso verificare lo stato/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Riprendi il trasferimento' })).toBeNull();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(1);
        expect(finalizeKindeGuestImportCandidate).not.toHaveBeenCalled();
        expect(await get(GUEST_KEY)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(sealedEscrow);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
    });

    it('keeps guest and account copies intact, with retry disabled when guest consent cannot be confirmed after D1 ACK', async () => {
        const originalGuest = 'tlb-sealed:v1:guest-retained-after-withdrawal';
        const sealedEscrow = 'tlb-sealed:v1:original-guest-owner-escrow';
        const accountBytes = 'tlb-sealed:v1:account-ack-retained';
        await set(GUEST_KEY, originalGuest);
        await set(ESCROW_KEY, sealedEscrow);
        await set('logbook:v2:' + OWNER, accountBytes);
        vi.mocked(readLocal).mockResolvedValue({
            owner: OWNER, guestKindeImport: { intentId: 'original-guest-intent' },
        } as unknown as Awaited<ReturnType<typeof readLocal>>);
        vi.mocked(runKindeGuestImportD1Candidate).mockResolvedValueOnce({
            kind: 'guest-source-consent-unavailable',
        });
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText(/consenso sanitario della modalità ospite/)).toBeTruthy();
        expect(screen.queryByText(/La copia ospite è cambiata/)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Riprendi il trasferimento' })).toBeNull();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(1);
        expect(finalizeKindeGuestImportCandidate).not.toHaveBeenCalled();
        expect(await get(GUEST_KEY)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(sealedEscrow);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
    });

    it('blocks automatic re-send when the guest changed after an authenticated D1 prefix', async () => {
        const guest = 'tlb-sealed:v1:guest-changed-after-prefix';
        const escrow = 'tlb-sealed:v1:original-guest-copy';
        await set(GUEST_KEY, guest);
        await set(ESCROW_KEY, escrow);
        vi.mocked(runKindeGuestImportD1Candidate).mockResolvedValueOnce({
            kind: 'account-prefix-confirmed-guest-diverged', revision: 4,
            confirmedDocumentCount: 3, remainingDocumentCount: 4,
            remainingBatchCount: 1,
        });
        const reload = vi.fn();
        vi.mocked(reopenKindeGuestViewForReconciliation).mockResolvedValue({
            kind: 'original-guest-mode-restored-reload-required',
            generation: 'c'.repeat(32), intentId: 'd'.repeat(32),
        });
        mount(undefined, reload);
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText(/La copia ospite è cambiata/)).toBeTruthy();
        expect(screen.getByText(/3 documenti/)).toBeTruthy();
        expect(screen.getByText(/4 non verificati/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Riprendi il trasferimento' })).toBeNull();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get(GUEST_KEY)).toBe(guest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
        expect(finalizeKindeGuestImportCandidate).not.toHaveBeenCalled();
        expect(reopenKindeGuestViewForReconciliation).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Torna alla copia ospite per confrontare i dati' }));
        expect(await screen.findByRole('button', { name: 'Ricarica nella modalità ospite' })).toBeTruthy();
        expect(reopenKindeGuestViewForReconciliation).toHaveBeenCalledOnce();
        expect(reload).toHaveBeenCalledOnce();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledOnce();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
    });

    it('reports the complete D1 proof for the original escrow without claiming late guest edits were imported', async () => {
        const guest = 'tlb-sealed:v1:guest-resealed-after-ack';
        const escrow = 'tlb-sealed:v1:escrow-original-account-owned';
        await set(GUEST_KEY, guest);
        await set(ESCROW_KEY, escrow);
        vi.mocked(runKindeGuestImportD1Candidate).mockResolvedValueOnce({
            kind: 'account-readback-confirmed-guest-diverged', revision: 6,
            documentCount: 11,
        });
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText(/rilettura cifrata completa su Cloudflare/)).toBeTruthy();
        expect(screen.getByText(/11 documenti della copia originale/)).toBeTruthy();
        expect(screen.getByText(/modifiche successive/)).toBeTruthy();
        expect(screen.queryByText(/rilettura completa non è ancora dimostrata/)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Riprendi il trasferimento' })).toBeNull();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(1);
        expect(finalizeKindeGuestImportCandidate).not.toHaveBeenCalled();
        expect(await get(GUEST_KEY)).toBe(guest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
    });

    it('holds the account editor closed if durable D1 finalization is not verified', async () => {
        const guest = 'tlb-sealed:v1:preserved-guest';
        await set(GUEST_KEY, guest);
        await set(ESCROW_KEY, 'tlb-sealed:v1:preserved-escrow');
        vi.mocked(finalizeKindeGuestImportCandidate)
            .mockResolvedValueOnce({ kind: 'account-import-not-finalized' });
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText(/È necessaria una riconciliazione/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get(GUEST_KEY)).toBe(guest);
    });

    it('fails closed on an invalid account escrow rather than exposing the fitness editor', async () => {
        await set(ESCROW_KEY, { invalid: true });
        mount();
        expect(await screen.findByText(/Non posso verificare lo stato/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
    });
});
