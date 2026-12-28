import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { clear, get, set } from 'idb-keyval';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { isVaultUnlocked, unlockVaultForOwner } from '../../lib/sync/secureArchiveSession';
import { LocalCiphertextError } from '../../lib/sync/secureArchiveCipher';
import { inspectOnlineGuestLocalAdmission } from '../../lib/sync/onlineGuestImport';
import { runKindeOnlineGuestImport } from '../../lib/auth/kindeOnlineFitnessReadiness';
import { reopenUnlinkedGuestDiary } from '../../lib/auth/unlinkedGuestDiary';
import { reopenKindeOnlineGuestViewForReconciliation } from '../../lib/auth/kindeCandidateGuestModeRecovery';
import { readGuestKindeAccountEscrow } from '../../lib/sync/guestKindeAccountEscrowRepository';
import { retireTransferredGuestCopyAfterVerifiedImport } from '../../lib/auth/kindeCandidateGuestTransferredCopyRetirement';
import { deviceKey, WORKOUT_GRANT_NAME } from '../../lib/sync/deviceStorageKeys';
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
vi.mock('../../lib/auth/unlinkedGuestDiary', async original => ({
    ...await original<typeof import('../../lib/auth/unlinkedGuestDiary')>(), reopenUnlinkedGuestDiary: vi.fn(),
}));
vi.mock('../../lib/sync/guestKindeAccountEscrowRepository', () => ({
    readGuestKindeAccountEscrow: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferredCopyRetirement', () => ({
    retireTransferredGuestCopyAfterVerifiedImport: vi.fn(),
}));

registerGuestImportProgressFixture();

/** Let an inspection started by an event finish: its result must be on screen. */
const settled = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
async function returnWith(event: Event, target: EventTarget = window) {
    act(() => { target.dispatchEvent(event); });
    await settled();
}

describe('Kinde candidate guest import progress gate', () => {
    it('keeps the editor closed until an unresolved guest transfer is confirmed', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:original-guest');
        await set(ESCROW_KEY, 'tlb-sealed:v1:escrow');
        vi.mocked(inspectOnlineGuestLocalAdmission).mockResolvedValue('escrow-present');
        vi.mocked(runKindeOnlineGuestImport).mockResolvedValueOnce({ kind: 'receipt-recovery-required' })
            .mockResolvedValueOnce({ kind: 'account-import-finalized-guest-preserved', documentCount: 2 });
        mount();
        expect(await screen.findByText(/Non sappiamo ancora se i dati sono arrivati nell’account/)).toBeTruthy();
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
        expect(screen.queryByRole('button', { name: 'Riapri il diario senza account (sola lettura)' })).toBeNull();
        expect(await screen.findByText(/Non sappiamo ancora se i dati sono arrivati nell’account/)).toBeTruthy();
        fireEvent.click(await screen.findByRole('button', { name: 'Riapri il diario senza account (sola lettura)' }));
        expect(await screen.findByText('Ricarica la pagina per rileggere il diario. Per ora non potrai modificarlo.')).toBeTruthy();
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
        const recover = await screen.findByRole('button', { name: 'Riapri il diario senza account (sola lettura)' });
        expect(screen.queryByRole('button', { name: 'Riprendi il trasferimento' })).toBeNull();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        fireEvent.click(recover);
        expect(await screen.findByText(/Non è stato possibile riaprire il diario/)).toBeTruthy();
        expect(reload).not.toHaveBeenCalled();
        fireEvent.click(recover);
        await screen.findByText('Ricarica la pagina per rileggere il diario. Per ora non potrai modificarlo.');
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
        const confirm = await screen.findByRole('button', { name: 'Trasferisci di nuovo' });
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
            for (const name of ['focus', 'pageshow', 'storage']) await returnWith(new Event(name));
            expect(screen.getByText('Editor fitness account')).toBeTruthy();
            expect(inspectOnlineGuestLocalAdmission).toHaveBeenCalledOnce();
            expect(runKindeOnlineGuestImport).not.toHaveBeenCalled();
        });

    it('keeps the original copies and the editor closed on an ambiguous failure, then retries explicitly', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:original-guest');
        await set(ESCROW_KEY, 'tlb-sealed:v1:escrow');
        vi.mocked(runKindeOnlineGuestImport).mockRejectedValueOnce(new Error('Lost receipt'));
        mount();
        expect(await screen.findByText(/Il trasferimento non è confermato/)).toBeTruthy();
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
        expect(await screen.findByText(/Non è possibile verificare se il diario/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Riprendi il trasferimento' })).toBeNull();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get(GUEST_KEY)).toBe('tlb-sealed:v1:guest-unreadable');
        expect(await get(ESCROW_KEY)).toBe('tlb-sealed:v1:escrow');
    });

    it('fails closed on an invalid account escrow without contacting the server', async () => {
        await set(ESCROW_KEY, { plaintext: true });
        mount();
        expect(await screen.findByText(/Non è possibile verificare se il diario/)).toBeTruthy();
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
        await screen.findByText(/È un diario usato senza account/);
        const recovery = screen.getByText('Gestione dell’account').closest('details');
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
        expect(screen.queryByText('Gestione dell’account')).toBeNull();
        expect(screen.queryByText('Gestione diritti account')).toBeNull();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        await screen.findByText(/È un diario usato senza account/);
        expect(screen.getByText('Gestione dell’account')).toBeTruthy();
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
        await returnWith(new Event('focus'));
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
            await settled();
            expect(editor.isConnected).toBe(true);
        }
        expect(unlockVaultForOwner).not.toHaveBeenCalled();
        // The repeated check still closes the diary over a guest copy.
        await set(GUEST_KEY, 'tlb-sealed:v1:late-guest');
        act(() => { window.dispatchEvent(new Event('focus')); });
        expect(await screen.findByText(/È un diario usato senza account/)).toBeTruthy();
        expect(editor.isConnected).toBe(false);
    });

    it('fails closed on unreadable owner bytes without creating a fresh account', async () => {
        const original = 'tlb-sealed:v1:unreadable-owner';
        await set('logbook:v2:' + OWNER, original);
        vi.mocked(inspectOnlineGuestLocalAdmission).mockRejectedValueOnce(new Error('Corrupt authenticated envelope'));
        mount();
        expect(await screen.findByText(/Non è possibile verificare se il diario/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get('logbook:v2:' + OWNER)).toBe(original);
        expect(unlockVaultForOwner).toHaveBeenCalledOnce();
    });

    it('does not open account editors over orphan guest ciphertext even if its reservation was lost', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:orphan-guest-no-intent');
        mount();
        expect(await screen.findByText(/È un diario usato senza account/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get(GUEST_KEY)).toBe('tlb-sealed:v1:orphan-guest-no-intent');
    });

    it('reopens the diary left on this device only when asked, and says when it could not', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:orphan-guest-no-intent');
        vi.mocked(reopenUnlinkedGuestDiary).mockRejectedValueOnce(new LocalCiphertextError()).mockResolvedValueOnce();
        const reload = vi.fn();
        mount(undefined, reload);
        const reopen = { name: 'Riapri il diario senza account' };
        fireEvent.click(await screen.findByRole('button', reopen));
        expect(await screen.findByText(/Non è stato possibile riaprire il diario/)).toBeTruthy();
        expect(reload).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', reopen));
        expect(await screen.findByText('Ricarica la pagina per aprire il diario.')).toBeTruthy();
        expect(reload).toHaveBeenCalledOnce();
        expect(runKindeOnlineGuestImport).not.toHaveBeenCalled();
    });

    it('does not offer to reopen a diary the person had chosen to delete', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:orphan-guest-no-intent');
        localStorage.setItem('logbook_guest_revoked_v1', 'a'.repeat(32));
        mount();
        expect(await screen.findByText(/la sua eliminazione non è finita/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: /Riapri il diario/ })).toBeNull();
        expect(await get(GUEST_KEY)).toBe('tlb-sealed:v1:orphan-guest-no-intent');
    });

    it.each<[string, () => Event, () => EventTarget]>([
        ['focus', () => new Event('focus'), () => window],
        ['page restore', () => new Event('pageshow'), () => window],
        ['lost connection', () => new Event('offline'), () => window],
        ['change made by another tab', () => new StorageEvent('storage', { key: 'logbook_is_guest' }), () => window],
        ['visibility change', () => new Event('visibilitychange'), () => document],
    ])('checks the copies again after a %s', async (_name, event, target) => {
        await set(GUEST_KEY, 'tlb-sealed:v1:orphan-guest-no-intent');
        mount();
        await screen.findByText(/È un diario usato senza account/);
        await clear();
        await returnWith(event(), target());
        expect(screen.getByText('Editor fitness account')).toBeTruthy();
    });

    it('does not check again when another tab only rewrites the workout permission', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:orphan-guest-no-intent');
        mount();
        await screen.findByText(/È un diario usato senza account/);
        await clear();
        await returnWith(new StorageEvent('storage', { key: deviceKey(WORKOUT_GRANT_NAME, 'user:k_' + 'A'.repeat(43)) }));
        expect(screen.queryByText('Editor fitness account')).toBeNull();
    });

    it('waits for an explicit choice when the user returns to an interrupted transfer', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:original-guest');
        await set(ESCROW_KEY, 'tlb-sealed:v1:escrow');
        vi.mocked(runKindeOnlineGuestImport).mockRejectedValueOnce(new Error('Lost receipt'));
        mount();
        await screen.findByText(/Il trasferimento non è confermato/);
        await returnWith(new Event('focus'));
        expect(runKindeOnlineGuestImport).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByRole('button', { name: 'Riprendi il trasferimento' }));
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
    });

    it.each([
        ['is missing', undefined],
        ['belongs to another account', { uid: 'k_' + 'B'.repeat(43), guestCiphertextDigest: 'd'.repeat(64) }],
    ])('does not declare the transfer finished when the account copy %s', async (_name, escrow) => {
        await set(GUEST_KEY, 'tlb-sealed:v1:original-guest');
        await set(ESCROW_KEY, 'tlb-sealed:v1:escrow');
        vi.mocked(readGuestKindeAccountEscrow).mockResolvedValue(escrow as Awaited<ReturnType<typeof readGuestKindeAccountEscrow>>);
        mount();
        expect(await screen.findByText(/Il trasferimento non è confermato/)).toBeTruthy();
        expect(retireTransferredGuestCopyAfterVerifiedImport).not.toHaveBeenCalled();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
    });

    describe('a finished transfer found at a later opening', () => {
        const finished = async () => {
            await set(ESCROW_KEY, 'tlb-sealed:v1:escrow');
            await set('logbook:v2:' + OWNER, 'tlb-sealed:v1:account-archive');
            vi.mocked(inspectOnlineGuestLocalAdmission).mockResolvedValue('account-import-complete');
        };

        it.each<[string, () => Promise<void> | void]>([
            ['archive', () => set(GUEST_KEY, 'tlb-sealed:v1:transferred-guest')],
            ['reservation', () => { localStorage.setItem('logbook:v2:guest:kinde-transfer-intent', 'guest-attempt'); }],
        ])('retires a guest %s left behind before opening the diary', async (_name, leave) => {
            await finished();
            await leave();
            mount();
            expect(await screen.findByText('Editor fitness account')).toBeTruthy();
            expect(retireTransferredGuestCopyAfterVerifiedImport).toHaveBeenCalledOnce();
        });

        it('does not touch the guest side when nothing was left behind', async () => {
            await finished();
            mount();
            expect(await screen.findByText('Editor fitness account')).toBeTruthy();
            expect(retireTransferredGuestCopyAfterVerifiedImport).not.toHaveBeenCalled();
        });

        it('keeps the diary closed when the leftover cannot be retired', async () => {
            await finished();
            await set(GUEST_KEY, 'tlb-sealed:v1:transferred-guest');
            vi.mocked(retireTransferredGuestCopyAfterVerifiedImport).mockRejectedValueOnce(new Error('Digest changed'));
            mount();
            expect(await screen.findByText(/Non è possibile verificare se il diario/)).toBeTruthy();
            expect(screen.queryByText('Editor fitness account')).toBeNull();
        });

        it.each([['account archive', 'logbook:v2:' + OWNER], ['account copy', ESCROW_KEY]])(
            'keeps the diary closed when the %s changes during the check', async (_name, key) => {
                await finished();
                vi.mocked(inspectOnlineGuestLocalAdmission).mockImplementationOnce(async () => {
                    await set(key, 'tlb-sealed:v1:written-meanwhile');
                    return 'account-import-complete';
                });
                mount();
                expect(await screen.findByText(/Non è possibile verificare se il diario/)).toBeTruthy();
                expect(screen.queryByText('Editor fitness account')).toBeNull();
            });
    });

    it('blocks account editors if a guest reservation survived without an account escrow', async () => {
        localStorage.setItem('logbook:v2:guest:kinde-transfer-intent', 'guest-attempt');
        mount();
        expect(await screen.findByText(/Il diario non è stato trasferito/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
    });

});
