import { beforeEach, describe, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({ reload: vi.fn(), confirm: vi.fn() }));

vi.mock('../../../src/lib/sync/safeReload', () => ({ safeHardReload: boundary.reload }));
vi.mock('../../../src/store/useDialogStore', () => ({
    useDialogStore: { getState: () => ({ showConfirm: boundary.confirm }) },
}));

import { UnverifiedTabSnapshotError } from '../../../src/lib/sync/reloadBarrier';
import { reloadSuspendedConsent } from '../../../src/lib/sync/reloadSuspendedConsent';

beforeEach(() => {
    vi.resetAllMocks();
    boundary.reload.mockResolvedValue(undefined);
    boundary.confirm.mockResolvedValue(false);
});

describe('suspended guest consent reload preserves unverified RAM', () => {
    it('uses the ordinary durable reload barrier without requesting permission to discard memory', async () => {
        await expect(reloadSuspendedConsent()).resolves.toBeUndefined();
        expect(boundary.reload).toHaveBeenCalledExactlyOnceWith();
        expect(boundary.confirm).not.toHaveBeenCalled();
    });

    it('preserves uncertain memory when the user declines explicit recovery', async () => {
        boundary.reload.mockRejectedValueOnce(new UnverifiedTabSnapshotError());
        await expect(reloadSuspendedConsent()).resolves.toBeUndefined();
        expect(boundary.reload).toHaveBeenCalledTimes(1);
        expect(boundary.confirm).toHaveBeenCalledOnce();
        expect(boundary.confirm.mock.calls[0]?.[0]).toContain('potrebbero andare persi');
    });

    it('passes the unsafe-memory override only after explicit positive confirmation', async () => {
        boundary.reload.mockRejectedValueOnce(new UnverifiedTabSnapshotError());
        boundary.confirm.mockResolvedValueOnce(true);
        await expect(reloadSuspendedConsent()).resolves.toBeUndefined();
        expect(boundary.reload).toHaveBeenCalledTimes(2);
        expect(boundary.reload).toHaveBeenNthCalledWith(1);
        expect(boundary.reload).toHaveBeenNthCalledWith(2, undefined, { discardUnverifiedInMemoryData: true });
    });

    it('never retries an unrelated failure with an unsafe-memory override', async () => {
        boundary.reload.mockRejectedValueOnce(new Error('IndexedDB unavailable'));
        await expect(reloadSuspendedConsent()).rejects.toThrow('IndexedDB unavailable');
        expect(boundary.confirm).not.toHaveBeenCalled();
        expect(boundary.reload).toHaveBeenCalledTimes(1);
    });

    it('does not silently succeed when confirmation or the guarded retry fails', async () => {
        boundary.reload.mockRejectedValueOnce(new UnverifiedTabSnapshotError());
        boundary.confirm.mockRejectedValueOnce(new Error('User decision unavailable'));
        await expect(reloadSuspendedConsent()).rejects.toThrow('User decision unavailable');
        expect(boundary.reload).toHaveBeenCalledTimes(1);

        vi.clearAllMocks();
        boundary.reload.mockRejectedValueOnce(new UnverifiedTabSnapshotError())
            .mockRejectedValueOnce(new Error('Session replaced'));
        boundary.confirm.mockResolvedValueOnce(true);
        await expect(reloadSuspendedConsent()).rejects.toThrow('Session replaced');
        expect(boundary.reload).toHaveBeenCalledTimes(2);
        expect(boundary.reload).toHaveBeenNthCalledWith(2, undefined, { discardUnverifiedInMemoryData: true });
    });
});
