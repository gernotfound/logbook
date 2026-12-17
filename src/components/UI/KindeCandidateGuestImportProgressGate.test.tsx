import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { get, set } from 'idb-keyval';
import { fireEvent, screen } from '@testing-library/react';
import { runKindeGuestImportD1Candidate } from '../../lib/auth/kindeCandidateGuestTransferD1Orchestrator';
import { stageKindeGuestAccountBusinessImport } from '../../lib/auth/kindeCandidateGuestTransferAccountEscrow';
import { finalizeKindeGuestEmptyRegistrationCandidate, inspectKindeGuestEmptyRegistrationLocal } from '../../lib/auth/kindeCandidateGuestEmptyRegistration';
import { finalizeKindeGuestImportCandidate, inspectKindeGuestImportCompletionLocal } from '../../lib/auth/kindeCandidateGuestTransferCompletion';
import { isVaultUnlocked, unlockVaultForOwner } from '../../lib/sync/secureArchiveSession';
import { readLocal } from '../../lib/sync/localArchiveBootstrap';
import * as protocol from '../../lib/auth/accountFitnessProtocol';
import { inspectOnlineGuestLocalAdmission } from '../../lib/sync/onlineSessionLocal';
import { runKindeOnlineGuestImport } from '../../lib/auth/kindeOnlineFitnessReadiness';
import { reopenKindeGuestViewForReconciliation, reopenKindeOnlineGuestViewForReconciliation } from '../../lib/auth/kindeCandidateGuestModeRecovery';
import { registerGuestImportProgressFixture, UID, OWNER, ESCROW_KEY, GUEST_KEY, mount } from './KindeCandidateGuestImportProgressFixture';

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

vi.mock('../../lib/sync/onlineSessionLocal', () => ({ inspectOnlineGuestLocalAdmission: vi.fn() }));
vi.mock('../../lib/auth/kindeOnlineFitnessReadiness', () => ({ runKindeOnlineGuestImport: vi.fn() }));

vi.mock('../../lib/auth/kindeCandidateGuestModeRecovery', () => ({
    reopenKindeGuestViewForReconciliation: vi.fn(),
    reopenKindeOnlineGuestViewForReconciliation: vi.fn(),
}));

registerGuestImportProgressFixture();

describe('Kinde candidate guest D1 progress gate', () => {
    it('uses only P4 local admission and guest transfer when the build selects P4', async () => {
        const selected = vi.spyOn(protocol, 'accountFitnessProtocol').mockReturnValue(4);
        try {
            await set(GUEST_KEY, 'tlb-sealed:v1:original-guest');
            await set(ESCROW_KEY, 'tlb-sealed:v1:escrow');
            vi.mocked(inspectOnlineGuestLocalAdmission).mockResolvedValue('escrow-present');
            vi.mocked(runKindeOnlineGuestImport).mockResolvedValueOnce({ kind: 'receipt-recovery-required' })
                .mockResolvedValueOnce({ kind: 'account-import-finalized-guest-preserved', documentCount: 2 });
            mount();
            fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
            expect(await screen.findByText(/È necessaria una riconciliazione/)).toBeTruthy();
            expect(screen.queryByText('Editor fitness account')).toBeNull();
            fireEvent.click(screen.getByRole('button', { name: 'Riprendi il trasferimento' }));
            expect(await screen.findByText('Editor fitness account')).toBeTruthy();
            expect(runKindeOnlineGuestImport).toHaveBeenCalledTimes(2);
            expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
            expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
            expect(finalizeKindeGuestEmptyRegistrationCandidate).not.toHaveBeenCalled();
            expect(await get(GUEST_KEY)).toBe('tlb-sealed:v1:original-guest');
            expect(await get(ESCROW_KEY)).toBe('tlb-sealed:v1:escrow');
        } finally { selected.mockRestore(); }
    });

    it('offers the read-only P4 guest proof after an unresolved transfer and never repeats upload on recovery', async () => {
        const selected = vi.spyOn(protocol, 'accountFitnessProtocol').mockReturnValue(4);
        try {
            await set(GUEST_KEY, 'tlb-sealed:v1:original-guest');
            await set(ESCROW_KEY, 'tlb-sealed:v1:escrow');
            vi.mocked(inspectOnlineGuestLocalAdmission).mockResolvedValue('escrow-present');
            vi.mocked(runKindeOnlineGuestImport).mockResolvedValue({ kind: 'receipt-recovery-required' });
            vi.mocked(reopenKindeOnlineGuestViewForReconciliation).mockImplementation(async ({ stillCurrent }) => {
                expect(stillCurrent()).toBe(true);
                localStorage.setItem('logbook_is_guest', 'true');
                expect(stillCurrent()).toBe(true);
                return { kind: 'original-guest-mode-restored-reload-required', generation: 'c'.repeat(32), intentId: 'd'.repeat(32) };
            });
            const reload = vi.fn();
            mount(undefined, reload);
            expect(screen.queryByRole('button', { name: 'Verifica la copia ospite in sola lettura' })).toBeNull();
            fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
            fireEvent.click(await screen.findByRole('button', { name: 'Verifica la copia ospite in sola lettura' }));
            expect(await screen.findByText('Ricarica la scheda per consultare la copia ospite in sola lettura.')).toBeTruthy();
            expect(reload).toHaveBeenCalledOnce();
            expect(runKindeOnlineGuestImport).toHaveBeenCalledOnce();
            expect(reopenKindeGuestViewForReconciliation).not.toHaveBeenCalled();
            expect(screen.queryByText('Editor fitness account')).toBeNull();
        } finally { selected.mockRestore(); }
    });

    it('offers guest read-only access for a changed source after a completed P4 transfer', async () => {
        const selected = vi.spyOn(protocol, 'accountFitnessProtocol').mockReturnValue(4);
        try {
            await set(GUEST_KEY, 'tlb-sealed:v1:changed-guest');
            await set(ESCROW_KEY, 'tlb-sealed:v1:escrow');
            vi.mocked(inspectOnlineGuestLocalAdmission).mockResolvedValue('guest-source-changed');
            const receiptFailure = new Error('Unverified receipt');
            vi.mocked(reopenKindeOnlineGuestViewForReconciliation).mockRejectedValueOnce(receiptFailure)
                .mockResolvedValueOnce({ kind: 'original-guest-mode-restored-reload-required',
                    generation: 'c'.repeat(32), intentId: 'd'.repeat(32) });
            const reload = vi.fn();
            mount(undefined, reload);
            const recover = await screen.findByRole('button', { name: 'Verifica la copia ospite in sola lettura' });
            expect(screen.queryByRole('button', { name: 'Riprendi il trasferimento' })).toBeNull();
            expect(screen.queryByText('Editor fitness account')).toBeNull();
            fireEvent.click(recover);
            expect(await screen.findByText(/Impossibile verificare la copia ospite/)).toBeTruthy();
            expect(reload).not.toHaveBeenCalled();
            fireEvent.click(recover);
            await screen.findByText('Ricarica la scheda per consultare la copia ospite in sola lettura.');
            expect(reload).toHaveBeenCalledOnce();
            expect(runKindeOnlineGuestImport).not.toHaveBeenCalled();
            expect(await get(GUEST_KEY)).toBe('tlb-sealed:v1:changed-guest');
        } finally { selected.mockRestore(); }
    });

    it('requires a separate explicit confirmation for a replacement P4 guest transfer', async () => {
        const selected = vi.spyOn(protocol, 'accountFitnessProtocol').mockReturnValue(4);
        try {
            await set(GUEST_KEY, 'tlb-sealed:v1:original-guest');
            await set(ESCROW_KEY, 'tlb-sealed:v1:escrow');
            vi.mocked(inspectOnlineGuestLocalAdmission).mockResolvedValue('escrow-present');
            const witness = { batchId: 'original-guest-batch-01', requestHash: 'a'.repeat(64),
                sessionWitness: 'b'.repeat(64), recoveryGeneration: 2 };
            vi.mocked(runKindeOnlineGuestImport).mockResolvedValueOnce({ kind: 'replacement-confirmation-required', witness })
                .mockResolvedValueOnce({ kind: 'account-import-finalized-guest-preserved', documentCount: 2 });
            mount();
            fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
            const confirm = await screen.findByRole('button', { name: 'Conferma nuovo trasferimento' });
            expect(runKindeOnlineGuestImport).toHaveBeenCalledTimes(1);
            expect(screen.queryByText('Editor fitness account')).toBeNull();
            fireEvent.click(confirm);
            expect(await screen.findByText('Editor fitness account')).toBeTruthy();
            expect(runKindeOnlineGuestImport).toHaveBeenCalledTimes(2);
            expect(runKindeOnlineGuestImport).toHaveBeenLastCalledWith(expect.objectContaining({ restart: witness }));
            expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
        } finally { selected.mockRestore(); }
    });

    it('finishes a new registration after a data-free guest visit without staging business or inventing D1 receipts', async () => {
        const guest = 'tlb-sealed:v1:original-guest-unchanged';
        const escrow = 'tlb-sealed:v1:empty-source-escrow';
        await set(GUEST_KEY, guest);
        await set(ESCROW_KEY, escrow);
        vi.mocked(finalizeKindeGuestEmptyRegistrationCandidate)
            .mockResolvedValue('empty-guest-registration-verified');
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(finalizeKindeGuestEmptyRegistrationCandidate).toHaveBeenCalledTimes(1);
        expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
        expect(finalizeKindeGuestImportCandidate).not.toHaveBeenCalled();
        expect(await get(GUEST_KEY)).toBe(guest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
    });

    it('recovers the separately authenticated no-import marker after a reload', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:original-guest');
        await set(ESCROW_KEY, 'tlb-sealed:v1:original-empty-escrow');
        await set('logbook:v2:' + OWNER, 'tlb-sealed:v1:account-archive');
        vi.mocked(inspectKindeGuestEmptyRegistrationLocal).mockResolvedValue({
            format: 1, uid: UID, intentId: 'a'.repeat(32), sourceDigest: 'b'.repeat(64),
            guestGeneration: 'c'.repeat(32), guestCiphertextDigest: 'd'.repeat(64),
            consentRevision: 1, fenceEpoch: 1, verifiedAt: new Date().toISOString(),
        });
        mount();
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(inspectKindeGuestEmptyRegistrationLocal).toHaveBeenCalledTimes(1);
        expect(inspectKindeGuestImportCompletionLocal).not.toHaveBeenCalled();
        expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
    });

    it('keeps the editor locked when empty guest verification fails', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:original-guest');
        await set(ESCROW_KEY, 'tlb-sealed:v1:empty-escrow');
        vi.mocked(finalizeKindeGuestEmptyRegistrationCandidate).mockRejectedValue(
            new Error('D1 historical journal is not pristine'));
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
        expect(await get(GUEST_KEY)).toBeDefined();
    });

    it('keeps recovery controls available but collapsed when transfer state cannot be verified', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:orphan-guest-no-intent');
        mount();
        await screen.findByText(/Sul dispositivo esiste ancora un archivio ospite/);
        const recovery = screen.getByText('Gestione account e recupero').closest('details');
        expect(recovery).not.toBeNull();
        expect(recovery?.open).toBe(false);
        expect(recovery?.contains(screen.getByText('Gestione diritti account'))).toBe(true);
        expect(screen.queryByText('Editor fitness account')).toBeNull();
    });

    it('does not show a transfer prompt during an ordinary diary check and still exposes real transfer blockers', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:orphan-guest-no-intent');
        mount(undefined, undefined, true);
        expect(screen.getByRole('status', { name: 'Caricamento del diario' })).toBeTruthy();
        expect(screen.queryByText('Trasferisci i tuoi progressi')).toBeNull();
        expect(screen.queryByText('Gestione account e recupero')).toBeNull();
        expect(screen.queryByText('Gestione diritti account')).toBeNull();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        await screen.findByText(/Sul dispositivo esiste ancora un archivio ospite/);
        expect(screen.getByText('Gestione account e recupero')).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
    });

    it('does not contact D1 or block an account with no escrow', async () => {
        mount();
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
    });

    it.each(['unfinished import', 'completed import'] as const)(
        'blocks an orphan %s without guest escrow or ciphertext', async kind => {
            const ownerBytes = 'tlb-sealed:v1:account-import-preserved';
            await set('logbook:v2:' + OWNER, ownerBytes);
            vi.mocked(readLocal).mockResolvedValue({
                owner: OWNER,
                guestKindeImport: { intentId: 'original-guest' },
                ...(kind === 'completed import'
                    ? { guestKindeCompletion: { intentId: 'original-guest' } } : {}),
            } as unknown as Awaited<ReturnType<typeof readLocal>>);
            mount();
            expect(await screen.findByText(/Non posso verificare lo stato/)).toBeTruthy();
            expect(screen.queryByText('Editor fitness account')).toBeNull();
            expect(await get('logbook:v2:' + OWNER)).toBe(ownerBytes);
            expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
            expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
            expect(unlockVaultForOwner).toHaveBeenCalledOnce();
        },
    );

    it('does not open a no-import registration if its original sealed escrow is missing', async () => {
        const ownerBytes = 'tlb-sealed:v1:empty-registration-account';
        await set('logbook:v2:' + OWNER, ownerBytes);
        vi.mocked(readLocal).mockResolvedValue({
            owner: OWNER,
            guestKindeEmptyRegistration: {
                format: 1, uid: UID, intentId: 'a'.repeat(32),
                sourceDigest: 'b'.repeat(64), guestGeneration: 'c'.repeat(32),
                guestCiphertextDigest: 'd'.repeat(64), consentRevision: 1,
                fenceEpoch: 1, verifiedAt: new Date().toISOString(),
            },
        } as unknown as Awaited<ReturnType<typeof readLocal>>);
        mount();
        expect(await screen.findByText(/Non posso verificare lo stato/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get('logbook:v2:' + OWNER)).toBe(ownerBytes);
        expect(inspectKindeGuestEmptyRegistrationLocal).not.toHaveBeenCalled();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
        expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
    });

    it('accepts a verified ordinary account without escrow and does not rotate its unlocked vault', async () => {
        await set('logbook:v2:' + OWNER, 'tlb-sealed:v1:ordinary-account');
        vi.mocked(readLocal).mockResolvedValue({
            owner: OWNER,
        } as unknown as Awaited<ReturnType<typeof readLocal>>);
        vi.mocked(isVaultUnlocked).mockReturnValue(true);
        mount();
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(unlockVaultForOwner).not.toHaveBeenCalled();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
        window.dispatchEvent(new Event('focus'));
        expect(screen.getByText('Editor fitness account')).toBeTruthy();
        expect(readLocal).toHaveBeenCalledTimes(1);
        expect(unlockVaultForOwner).not.toHaveBeenCalled();
    });

    it('fails closed on unreadable owner bytes without creating a fresh account', async () => {
        const original = 'tlb-sealed:v1:unreadable-owner';
        await set('logbook:v2:' + OWNER, original);
        vi.mocked(readLocal).mockRejectedValueOnce(new Error('Corrupt authenticated envelope'));
        mount();
        expect(await screen.findByText(/Non posso verificare lo stato/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get('logbook:v2:' + OWNER)).toBe(original);
        expect(unlockVaultForOwner).toHaveBeenCalledOnce();
    });

    it('does not open account editors over orphan guest ciphertext even if its reservation was lost', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:orphan-guest-no-intent');
        mount();
        expect(await screen.findByText(/Sul dispositivo esiste ancora un archivio ospite/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
        expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
        expect(await get(GUEST_KEY)).toBe('tlb-sealed:v1:orphan-guest-no-intent');
    });

    it('blocks account editors if a guest reservation survived without an account escrow', async () => {
        localStorage.setItem('logbook:v2:guest:kinde-transfer-intent', 'guest-attempt');
        mount();
        expect(await screen.findByText(/La preparazione ospite è ancora in sospeso/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
        expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
    });

});
