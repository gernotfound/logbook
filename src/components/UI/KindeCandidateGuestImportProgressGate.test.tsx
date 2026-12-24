import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { get, set } from 'idb-keyval';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { isVaultUnlocked, unlockVaultForOwner } from '../../lib/sync/secureArchiveSession';
import { LocalCiphertextError } from '../../lib/sync/secureArchiveCipher';
import { inspectOnlineGuestLocalAdmission } from '../../lib/sync/onlineGuestImport';
import { runKindeOnlineGuestImport } from '../../lib/auth/kindeOnlineFitnessReadiness';
import { reopenKindeOnlineGuestViewForReconciliation } from '../../lib/auth/kindeCandidateGuestModeRecovery';
import { retireTransferredGuestCopyAfterVerifiedImport } from '../../lib/auth/kindeCandidateGuestTransferredCopyRetirement';
import { registerGuestImportProgressFixture, OWNER, ESCROW_KEY, GUEST_KEY, mount } from './KindeCandidateGuestImportProgressFixture';

vi.mock('../../lib/sync/secureArchiveSession', () => ({
    unlockVaultForOwner: vi.fn(),
    isVaultUnlocked: vi.fn(),
}));
vi.mock('../../lib/sync/onlineGuestImport', () => ({ inspectOnlineGuestLocalAdmission: vi.fn() }));
vi.mock('../../lib/auth/kindeOnlineFitnessReadiness', () => ({ runKindeOnlineGuestImport: vi.fn() }));

vi.mock('../../lib/auth/kindeCandidateGuestModeRecovery', () => ({
    reopenKindeOnlineGuestViewForReconciliation: vi.fn(),
}));
vi.mock('../../lib/sync/guestKindeAccountEscrowRepository', () => ({
    readGuestKindeAccountEscrow: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferredCopyRetirement', () => ({
    retireTransferredGuestCopyAfterVerifiedImport: vi.fn(),
}));

registerGuestImportProgressFixture();

describe('Kinde candidate guest import progress gate', () => {
    it('keeps the editor closed until an unresolved guest transfer is confirmed', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:original-guest');
        await set(ESCROW_KEY, 'tlb-sealed:v1:escrow');
        vi.mocked(inspectOnlineGuestLocalAdmission).mockResolvedValue('escrow-present');
        vi.mocked(runKindeOnlineGuestImport).mockResolvedValueOnce({ kind: 'receipt-recovery-required' })
            .mockResolvedValueOnce({ kind: 'account-import-finalized-guest-preserved', documentCount: 2 });
        mount();
        expect(await screen.findByText(/È necessaria una riconciliazione/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(runKindeOnlineGuestImport).toHaveBeenCalledTimes(2);
        expect(await get(GUEST_KEY)).toBe('tlb-sealed:v1:original-guest');
        expect(await get(ESCROW_KEY)).toBe('tlb-sealed:v1:escrow');
    });

    it('offers the read-only guest proof after an unresolved transfer and never repeats upload on recovery', async () => {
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
        expect(await screen.findByText(/È necessaria una riconciliazione/)).toBeTruthy();
        fireEvent.click(await screen.findByRole('button', { name: 'Verifica la copia ospite in sola lettura' }));
        expect(await screen.findByText('Ricarica la scheda per consultare la copia ospite in sola lettura.')).toBeTruthy();
        expect(reload).toHaveBeenCalledOnce();
        expect(runKindeOnlineGuestImport).toHaveBeenCalledOnce();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
    });

    it('offers guest read-only access for a changed source after a completed transfer', async () => {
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
    });

    it('requires a separate explicit confirmation for a replacement guest transfer', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:original-guest');
        await set(ESCROW_KEY, 'tlb-sealed:v1:escrow');
        vi.mocked(inspectOnlineGuestLocalAdmission).mockResolvedValue('escrow-present');
        const witness = { batchId: 'original-guest-batch-01', requestHash: 'a'.repeat(64),
            sessionWitness: 'b'.repeat(64), recoveryGeneration: 2 };
        vi.mocked(runKindeOnlineGuestImport).mockResolvedValueOnce({ kind: 'replacement-confirmation-required', witness })
            .mockResolvedValueOnce({ kind: 'account-import-finalized-guest-preserved', documentCount: 2 });
        mount();
        const confirm = await screen.findByRole('button', { name: 'Conferma nuovo trasferimento' });
        expect(runKindeOnlineGuestImport).toHaveBeenCalledTimes(1);
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        fireEvent.click(confirm);
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(runKindeOnlineGuestImport).toHaveBeenCalledTimes(2);
        expect(runKindeOnlineGuestImport).toHaveBeenLastCalledWith(expect.objectContaining({ restart: witness }));
    });

    it.each(['account-no-import-required', 'account-import-finalized-guest-preserved'] as const)(
        'opens the editors after %s and only then retires the transferred copy', async kind => {
            await set(GUEST_KEY, 'tlb-sealed:v1:original-guest');
            await set(ESCROW_KEY, 'tlb-sealed:v1:escrow');
            let finish!: (result: Awaited<ReturnType<typeof runKindeOnlineGuestImport>>) => void;
            vi.mocked(runKindeOnlineGuestImport).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
            mount();
            await waitFor(() => expect(runKindeOnlineGuestImport).toHaveBeenCalledOnce());
            expect(screen.queryByText('Editor fitness account')).toBeNull();
            expect(retireTransferredGuestCopyAfterVerifiedImport).not.toHaveBeenCalled();
            finish(kind === 'account-no-import-required' ? { kind } : { kind, documentCount: 3 });
            expect(await screen.findByText('Editor fitness account')).toBeTruthy();
            expect(retireTransferredGuestCopyAfterVerifiedImport).toHaveBeenCalledOnce();
        });

    it.each(['account-no-import-required', 'account-import-complete'] as const)(
        'recovers the authenticated %s marker after a reload without another transfer or vault rotation', async state => {
            await set(ESCROW_KEY, 'tlb-sealed:v1:escrow');
            await set('logbook:v2:' + OWNER, 'tlb-sealed:v1:account-archive');
            vi.mocked(inspectOnlineGuestLocalAdmission).mockResolvedValue(state);
            mount();
            expect(await screen.findByText('Editor fitness account')).toBeTruthy();
            for (const name of ['focus', 'pageshow', 'storage']) window.dispatchEvent(new Event(name));
            expect(screen.getByText('Editor fitness account')).toBeTruthy();
            expect(inspectOnlineGuestLocalAdmission).toHaveBeenCalledOnce();
            expect(runKindeOnlineGuestImport).not.toHaveBeenCalled();
        });

    it('keeps the original copies and the editor closed on an ambiguous failure, then retries explicitly', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:original-guest');
        await set(ESCROW_KEY, 'tlb-sealed:v1:escrow');
        vi.mocked(runKindeOnlineGuestImport).mockRejectedValueOnce(new Error('Lost receipt'));
        mount();
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(runKindeOnlineGuestImport).toHaveBeenCalledOnce();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get(GUEST_KEY)).toBe('tlb-sealed:v1:original-guest');
        expect(await get(ESCROW_KEY)).toBe('tlb-sealed:v1:escrow');
        fireEvent.click(screen.getByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
    });

    it('does not offer another transfer when an encrypted copy is missing or corrupted', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:guest-unreadable');
        await set(ESCROW_KEY, 'tlb-sealed:v1:escrow');
        vi.mocked(runKindeOnlineGuestImport).mockRejectedValueOnce(new LocalCiphertextError());
        mount();
        expect(await screen.findByText(/Non posso verificare lo stato/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Riprendi il trasferimento' })).toBeNull();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get(GUEST_KEY)).toBe('tlb-sealed:v1:guest-unreadable');
        expect(await get(ESCROW_KEY)).toBe('tlb-sealed:v1:escrow');
    });

    it('fails closed on an invalid account escrow without contacting the server', async () => {
        await set(ESCROW_KEY, { plaintext: true });
        mount();
        expect(await screen.findByText(/Non posso verificare lo stato/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeOnlineGuestImport).not.toHaveBeenCalled();
    });

    it('discards a result that arrives after the tab lost its foreground lease', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:original-guest');
        await set(ESCROW_KEY, 'tlb-sealed:v1:escrow');
        let release!: (result: Awaited<ReturnType<typeof runKindeOnlineGuestImport>>) => void;
        vi.mocked(runKindeOnlineGuestImport).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
        mount();
        await waitFor(() => expect(runKindeOnlineGuestImport).toHaveBeenCalledOnce());
        window.dispatchEvent(new Event('focus'));
        await act(async () => { release({ kind: 'account-import-finalized-guest-preserved', documentCount: 3 }); });
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(retireTransferredGuestCopyAfterVerifiedImport).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Riprendi il trasferimento' }).hasAttribute('disabled')).toBe(false);
        expect(runKindeOnlineGuestImport).toHaveBeenCalledOnce();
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

    it('does not start a transfer or block an account with no escrow', async () => {
        mount();
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
    });

    it('accepts a verified ordinary account without escrow and does not rotate its unlocked vault', async () => {
        await set('logbook:v2:' + OWNER, 'tlb-sealed:v1:ordinary-account');
        vi.mocked(inspectOnlineGuestLocalAdmission).mockResolvedValue('absent');
        vi.mocked(isVaultUnlocked).mockReturnValue(true);
        mount();
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(unlockVaultForOwner).not.toHaveBeenCalled();
        window.dispatchEvent(new Event('focus'));
        expect(screen.getByText('Editor fitness account')).toBeTruthy();
        expect(inspectOnlineGuestLocalAdmission).toHaveBeenCalledTimes(1);
        expect(unlockVaultForOwner).not.toHaveBeenCalled();
    });

    it('keeps the diary mounted when the user returns after its first archive was created here', async () => {
        mount(undefined, undefined, true);
        const editor = await screen.findByText('Editor fitness account');
        await set('logbook:v2:' + OWNER, 'tlb-sealed:v1:first-account-archive');
        for (const event of ['focus', 'pageshow']) {
            act(() => { window.dispatchEvent(new Event(event)); });
            expect(editor.isConnected).toBe(true);
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
            expect(editor.isConnected).toBe(true);
        }
        expect(unlockVaultForOwner).not.toHaveBeenCalled();
        // The repeated check still closes the diary over a guest copy.
        await set(GUEST_KEY, 'tlb-sealed:v1:late-guest');
        act(() => { window.dispatchEvent(new Event('focus')); });
        expect(await screen.findByText(/Sul dispositivo esiste ancora un archivio ospite/)).toBeTruthy();
        expect(editor.isConnected).toBe(false);
    });

    it('fails closed on unreadable owner bytes without creating a fresh account', async () => {
        const original = 'tlb-sealed:v1:unreadable-owner';
        await set('logbook:v2:' + OWNER, original);
        vi.mocked(inspectOnlineGuestLocalAdmission).mockRejectedValueOnce(new Error('Corrupt authenticated envelope'));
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
        expect(await get(GUEST_KEY)).toBe('tlb-sealed:v1:orphan-guest-no-intent');
    });

    it('blocks account editors if a guest reservation survived without an account escrow', async () => {
        localStorage.setItem('logbook:v2:guest:kinde-transfer-intent', 'guest-attempt');
        mount();
        expect(await screen.findByText(/La preparazione ospite è ancora in sospeso/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
    });

});
