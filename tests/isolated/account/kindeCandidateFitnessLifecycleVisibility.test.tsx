import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { authenticatedIdentitySource } from '../../../src/lib/sync/authenticatedIdentitySource';
import type { KindeCandidateFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { openKindeCandidateFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { useKindeCandidateFitnessLifecycle } from '../../../src/contexts/auth/useKindeCandidateFitnessLifecycle';
import { registerKindeCandidateFitnessLifecycleFixture, confirmed, mockRealm } from './kindeCandidateFitnessLifecycleFixture';

vi.mock('../../../src/lib/auth/kindeCandidateFitnessRealm', () => ({
    openKindeCandidateFitnessRealm: vi.fn(),
}));

registerKindeCandidateFitnessLifecycleFixture();

describe('React candidate lifecycle: explicit owner access without promoting Kinde to Firebase Auth', () => {
    it('hides a stale snapshot when the realm deadline expires without any browser event', async () => {
        vi.useFakeTimers();
        try {
            const fake = mockRealm();
            vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
            const session = confirmed();
            const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
            await act(async () => { await result.current.open(); });
            expect(result.current.state.phase).toBe('ready');
            fake.isCurrent.mockReturnValue(false);
            act(() => { vi.advanceTimersByTime(1000); });
            expect(result.current.state.phase).toBe('closed');
            expect(fake.close).toHaveBeenCalledTimes(1);
            expect(authenticatedIdentitySource.hasReader()).toBe(false);
        } finally { vi.useRealTimers(); }
    });

    it('checks the view permit immediately when the browser goes offline', async () => {
        const fake = mockRealm();
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
        await act(async () => { await result.current.open(); });
        expect(result.current.state.phase).toBe('ready');
        act(() => { window.dispatchEvent(new Event('offline')); });
        expect(result.current.state.phase).toBe('ready');
        expect(fake.close).not.toHaveBeenCalled();
        const witness = result.current.captureEditWitness();
        expect(witness?.isCurrent()).toBe(true);

        fake.isCurrent.mockReturnValue(false);
        act(() => { window.dispatchEvent(new Event('offline')); });

        expect(result.current.state.phase).toBe('closed');
        expect(result.current.captureEditWitness()).toBeNull();
        expect(witness?.isCurrent()).toBe(false);
        expect(fake.close).toHaveBeenCalledTimes(1);
    });

    it('removes plaintext before the document enters the back-forward cache', async () => {
        const fake = mockRealm();
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
        await act(async () => { await result.current.open(); });
        expect(result.current.state.phase).toBe('ready');
        const witness = result.current.captureEditWitness();
        expect(witness?.isCurrent()).toBe(true);

        act(() => {
            window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
            // The browser may freeze the document before a deferred render.
            expect(result.current.state.phase).toBe('closed');
            expect(witness?.isCurrent()).toBe(false);
        });

        expect(fake.close).toHaveBeenCalledTimes(1);
        expect(openKindeCandidateFitnessRealm).toHaveBeenCalledTimes(1);
    });

});
