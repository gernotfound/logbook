import 'fake-indexeddb/auto';
import { get, set } from 'idb-keyval';
import { describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../store/useAppStore';
import { readLocal } from '../sync/localArchiveBootstrap';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import { inspectKindeGuestReconciliationCandidate } from './kindeCandidateGuestReconciliationInspection';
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
    const grant = await unlockVaultForOwner(OWNER);
    const priorAccount = await readLocal(OWNER);
    grant.release();
    if (!priorAccount) throw new Error('Missing fixture account');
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
    return { ...f, accountBytes, escrowBytes, priorAccount, witness, request: {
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
            const access = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: cookie, send: mockedAccess(true, 2),
            });
            expect(access.historicalD1Readback).toEqual({
                d1Revision: f.control.revision, coverage: partial ? 'prefix' : 'complete',
            });
        } finally {
            grant.release();
        }

        expect(await get(guestKey)).toBe(f.lateGuestCopy);
        expect(await get(ESCROW_KEY)).toBe(f.escrowBytes);
        const accountGrant = await unlockVaultForOwner(OWNER);
        try {
            expect(await readLocal(OWNER)).toEqual({
                ...f.priorAccount, revision: f.priorAccount.revision + 1,
                guestKindeReconciliationProof: expect.objectContaining({
                    intentId: f.escrow.handoff.intentId,
                    d1Revision: f.control.revision,
                    coverage: partial ? 'prefix' : 'complete',
                }),
            });
        } finally {
            accountGrant.release();
        }
    });

    it('drops the historical readback after the same account receives a different session', async () => {
        const f = await divergentAccount();
        await reopenKindeGuestViewForReconciliation(f.request);
        const guestGrant = await unlockVaultForOwner('guest');
        try {
            const comparison = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: () => '__Host-logbook_csrf=' + 'I'.repeat(43),
                send: mockedAccess(true, 2),
            });
            expect(comparison.historicalD1Readback).toBeUndefined();
            expect(comparison.guestCiphertextMatchesEscrow).toBe(false);
        } finally {
            guestGrant.release();
        }
    });

    it('drops the historical readback when account business changes at the same local revision', async () => {
        const f = await divergentAccount();
        await reopenKindeGuestViewForReconciliation(f.request);
        const accountGrant = await unlockVaultForOwner(OWNER);
        try {
            await updateArchiveRecord<LocalEnvelope>(OWNER, saved => {
                if (!saved) throw new Error('Missing fixture account');
                return { ...saved, data: { ...saved.data, profile: { ...saved.data.profile, height: '185' } } };
            });
        } finally {
            accountGrant.release();
        }
        const guestGrant = await unlockVaultForOwner('guest');
        try {
            const comparison = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: cookie, send: mockedAccess(true, 2),
            });
            expect(comparison.historicalD1Readback).toBeUndefined();
        } finally {
            guestGrant.release();
        }
    });

    it('drops the historical readback when the guest ciphertext is replaced', async () => {
        const f = await divergentAccount();
        await reopenKindeGuestViewForReconciliation(f.request);
        await set(guestKey, f.guestCopy);
        const guestGrant = await unlockVaultForOwner('guest');
        try {
            const comparison = await inspectKindeGuestReconciliationCandidate({
                stillCurrent: () => true, browserCookies: cookie, send: mockedAccess(true, 2),
            });
            expect(comparison.historicalD1Readback).toBeUndefined();
            expect(comparison.guestCiphertextMatchesEscrow).toBe(true);
        } finally {
            guestGrant.release();
        }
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
