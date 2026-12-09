import { describe, expect, it, vi } from 'vitest';
import { withKindeCandidateActionLock } from '../../../src/contexts/auth/kindeSessionActionContext';

describe('shared Kinde candidate action lock', () => {
    it('holds the lock synchronously through an awaited candidate operation', async () => {
        const busyRef = { current: false };
        const mounted = { current: true };
        const setBusy = vi.fn();
        let complete!: () => void;
        const pending = new Promise<void>(resolve => { complete = resolve; });
        const attempt = withKindeCandidateActionLock({ busyRef, mounted, setBusy }, async () => {
            await pending;
            return 'receipt-observed';
        });
        expect(busyRef.current).toBe(true);
        expect(setBusy.mock.calls).toEqual([[true]]);
        complete();
        await expect(attempt).resolves.toBe('receipt-observed');
        expect(busyRef.current).toBe(false);
        expect(setBusy.mock.calls).toEqual([[true], [false]]);
    });

    it('propagates failure and releases the lock without pretending success', async () => {
        const busyRef = { current: false };
        const mounted = { current: true };
        const setBusy = vi.fn();
        const error = new Error('incomplete cloud receipt');
        await expect(withKindeCandidateActionLock({ busyRef, mounted, setBusy },
            async () => { throw error; })).rejects.toBe(error);
        expect(busyRef.current).toBe(false);
        expect(setBusy.mock.calls).toEqual([[true], [false]]);
    });

    it('does not publish busy during deletion navigation, but still releases on rejection', async () => {
        const busyRef = { current: false };
        const mounted = { current: true };
        const setBusy = vi.fn();
        await expect(withKindeCandidateActionLock({ busyRef, mounted, setBusy },
            async () => { throw new Error('reload barrier'); }, { publishBusy: false }))
            .rejects.toThrow('reload barrier');
        expect(busyRef.current).toBe(false);
        expect(setBusy).not.toHaveBeenCalled();
    });

    it('does not publish a completed operation into an unmounted session', async () => {
        const busyRef = { current: false };
        const mounted = { current: true };
        const setBusy = vi.fn();
        await withKindeCandidateActionLock({ busyRef, mounted, setBusy }, async () => {
            mounted.current = false;
        });
        expect(busyRef.current).toBe(false);
        expect(setBusy.mock.calls).toEqual([[true]]);
    });
});
