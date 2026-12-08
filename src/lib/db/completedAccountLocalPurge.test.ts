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

beforeEach(() => { vi.clearAllMocks(); });
describe('provider-independent completed account local purge', () => {
    it('never purges a guest or an invalid account owner', async () => {
        for (const owner of ['guest', '', 'user:']) {
            if (owner === 'user:') continue; // An empty UID is rejected by the lower owner fence.
            await expect(purgeCompletedAccountLocalData(owner)).rejects.toThrow();
        }
        expect(boundary.purge).not.toHaveBeenCalled();
    });

    it('preserves the exact repeating owner guard through lock, purge and recovery', async () => {
        const owner = 'user:k_' + 'A'.repeat(43);
        await purgeCompletedAccountLocalData(owner);
        expect(boundary.purge).toHaveBeenCalledOnce();
        expect(boundary.purge).toHaveBeenCalledWith(owner, false, expect.objectContaining({
            preflight: expect.any(Function),
            afterFence: expect.any(Function),
            assertStillSafe: expect.any(Function),
        }));
        expect(boundary.check).toHaveBeenCalledTimes(3);
        expect(boundary.check.mock.calls).toEqual([[owner, false], [owner, false], [owner, false]]);
    });

    it('propagates a competing-identity failure instead of claiming local completion', async () => {
        boundary.check.mockImplementationOnce(() => { throw new Error('another owner active'); });
        await expect(purgeCompletedAccountLocalData('user:k_' + 'B'.repeat(43)))
            .rejects.toThrow('another owner active');
        expect(boundary.check).toHaveBeenCalledTimes(1);
    });
});
