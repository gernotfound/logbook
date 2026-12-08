import { beforeEach, describe, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({
    check: vi.fn(),
    purge: vi.fn(async (_owner: string, _resumeOnly: boolean, gate: {
        preflight: () => Promise<void>;
        afterFence: () => Promise<void>;
        assertStillSafe: () => void;
    }) => {
        await gate.preflight();
        await gate.afterFence();
        gate.assertStillSafe();
    }),
}));
vi.mock('./ownerPurgeIdentityFence', () => ({ assertPurgeIdentitySafe: boundary.check }));
vi.mock('./ownerLocalPurge', () => ({ purgeOwnerLocalData: boundary.purge }));

import { purgeCompletedAccountLocalData } from './completedAccountLocalPurge';

beforeEach(() => vi.resetAllMocks());

describe('completed deletion: owner-scoped local purge', () => {
    it('never enters device deletion for an invalid account owner', async () => {
        for (const owner of ['guest', '', 'other:uid']) {
            await expect(purgeCompletedAccountLocalData(owner)).rejects.toThrow();
        }
        expect(boundary.purge).not.toHaveBeenCalled();
    });

    it('rechecks the same owner before and after the deletion fence', async () => {
        const owner = 'user:k_' + 'A'.repeat(43);
        await purgeCompletedAccountLocalData(owner);
        expect(boundary.purge).toHaveBeenCalledExactlyOnceWith(owner, false, expect.objectContaining({
            preflight: expect.any(Function),
            afterFence: expect.any(Function),
            assertStillSafe: expect.any(Function),
        }));
        expect(boundary.check.mock.calls).toEqual([[owner, false], [owner, false], [owner, false]]);
    });

    it('does not continue the purge after a competing account appears during the guard', async () => {
        boundary.check.mockImplementationOnce(() => { throw new Error('competing identity'); });
        await expect(purgeCompletedAccountLocalData('user:k_' + 'B'.repeat(43)))
            .rejects.toThrow('competing identity');
        expect(boundary.check).toHaveBeenCalledTimes(1);
    });
});
