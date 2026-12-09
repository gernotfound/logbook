import 'fake-indexeddb/auto';
import { get, set } from 'idb-keyval';
import { describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../store/useAppStore';
import { readLocal } from '../sync/localArchiveBootstrap';
import { lockAllVaults, unlockVaultForOwner } from '../sync/secureArchiveSession';
import { assertGuestTransferDeviceWriteAllowed } from '../sync/guestKindeTransferMutationFence';
import { isActiveGuestSession } from '../sync/session';
import { reopenKindeGuestViewForReconciliation,
    reopenOriginalKindeGuestViewCandidate } from './kindeCandidateGuestModeRecovery';
import { registerKindeGuestEscrowFixture, OWNER, ESCROW_KEY, cookie, guestKey,
    principal, mockedAccess, preparedGuestD1Readback, preparedGuestPartialD1Readback,
    reply } from './kindeCandidateGuestTransferAccountEscrowFixture';

registerKindeGuestEscrowFixture();

async function divergentAccount(partial = false) {
    const f = partial ? await preparedGuestPartialD1Readback() : await preparedGuestD1Readback();
    useAppStore.getState().resetStore({ force: true });
    await set(guestKey, f.lateGuestCopy);
    const accountBytes = await get('logbook:v2:' + OWNER);
    const escrowBytes = await get(ESCROW_KEY);
    const access = mockedAccess(false, 2);
    const witness = vi.fn(async () => reply({
        status: 'matched', uid: principal.uid, fenceEpoch: principal.fenceEpoch,
    }));
    const send: typeof fetch = (route, init) => {
        if (route !== '/api/auth/kinde/transfer/status') return access(route, init);
        expect(new Headers(init?.headers).get('X-Logbook-Guest-Transfer-Intent'))
            .toBe(f.escrow.handoff.intentId);
        return witness();
    };
    return { ...f, accountBytes, escrowBytes, witness, request: {
        expected: principal, stillCurrent: () => true, browserCookies: cookie, send,
    } };
}

describe('candidate guest mode recovery after divergent D1 import', () => {
    it.each([false, true])('reopens the original generation from an authenticated D1 readback (partial=%s)', async (partial) => {
        const f = await divergentAccount(partial);
        await expect(reopenOriginalKindeGuestViewCandidate()).rejects.toThrow();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');

        await expect(reopenKindeGuestViewForReconciliation(f.request)).resolves.toEqual({
            kind: 'original-guest-mode-restored-reload-required',
            generation: f.escrow.handoff.guestGeneration,
            intentId: f.escrow.handoff.intentId,
        });
        expect(f.controlRead).toHaveBeenCalledTimes(2);
        expect(f.witness).toHaveBeenCalledOnce();
        expect(f.commit).toHaveBeenCalledOnce();
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(isActiveGuestSession()).toBe(true);
        // Drop in-memory keys as a reload would. The ordinary guest local
        // read can reopen the same ciphertext but the reservation denies edits.
        lockAllVaults();
        const grant = await unlockVaultForOwner('guest');
        try {
            expect((await readLocal('guest'))?.data.profile?.height).toBe('184');
            expect(() => assertGuestTransferDeviceWriteAllowed('guest')).toThrow();
        } finally {
            grant.release();
        }
        expect(await get(guestKey)).toBe(f.lateGuestCopy);
        expect(await get('logbook:v2:' + OWNER)).toBe(f.accountBytes);
        expect(await get(ESCROW_KEY)).toBe(f.escrowBytes);
    });

    it('does not restore the guest using an old ACK after the D1 checkpoint has advanced', async () => {
        const f = await divergentAccount();
        f.controlRead.mockResolvedValueOnce({ ...f.control, revision: f.control.revision + 1 });
        await expect(reopenKindeGuestViewForReconciliation(f.request)).rejects.toThrow();
        expect(f.witness).not.toHaveBeenCalled();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(await get(guestKey)).toBe(f.lateGuestCopy);
        expect(await get('logbook:v2:' + OWNER)).toBe(f.accountBytes);
        expect(await get(ESCROW_KEY)).toBe(f.escrowBytes);
    });

    it('does not restore a guest under a session that lost the original Kinde intent', async () => {
        const f = await divergentAccount();
        f.witness.mockResolvedValueOnce(reply({ status: 'unmatched' }));
        await expect(reopenKindeGuestViewForReconciliation(f.request)).rejects.toThrow();
        expect(f.witness).toHaveBeenCalledOnce();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(await get(guestKey)).toBe(f.lateGuestCopy);
        expect(await get('logbook:v2:' + OWNER)).toBe(f.accountBytes);
    });

    it('keeps account mode if another tab changes the guest after the D1 proof', async () => {
        const f = await divergentAccount();
        f.witness.mockImplementationOnce(async () => {
            await set(guestKey, f.guestCopy);
            return reply({ status: 'matched', uid: principal.uid, fenceEpoch: principal.fenceEpoch });
        });
        await expect(reopenKindeGuestViewForReconciliation(f.request)).rejects.toThrow();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(await get('logbook:v2:' + OWNER)).toBe(f.accountBytes);
        expect(await get(ESCROW_KEY)).toBe(f.escrowBytes);
    });
});
