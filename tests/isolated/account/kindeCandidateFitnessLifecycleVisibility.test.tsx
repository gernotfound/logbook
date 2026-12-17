import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { authenticatedIdentitySource } from '../../../src/lib/sync/authenticatedIdentitySource';
import type { KindeCandidateFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { openKindeCandidateFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { useKindeCandidateFitnessLifecycle } from '../../../src/contexts/auth/useKindeCandidateFitnessLifecycle';
import { registerKindeCandidateFitnessLifecycleFixture, confirmed, mockRealm } from './kindeCandidateFitnessLifecycleFixture';

vi.mock('../../../src/lib/auth/accountFitnessProtocol', () => ({ ACCOUNT_FITNESS_PROTOCOL: 3 }));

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

    it('suspends the account realm immediately on disconnect and invalidates the old edit witness', async () => {
        const fake = mockRealm();
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
        await act(async () => { await result.current.open(); });
        expect(result.current.state.phase).toBe('ready');
        const witness = result.current.captureEditWitness();
        act(() => { window.dispatchEvent(new Event('offline')); });
        expect(result.current.state.phase).toBe('suspended');
        expect(result.current.captureEditWitness()).toBeNull();
        expect(witness?.isCurrent()).toBe(false);
        expect(fake.close).toHaveBeenCalledOnce();
    });

    it('hides the realm during an interrupted editor opening and closes the late draft', async () => {
        const fake = mockRealm();
        const draft = { close: vi.fn() } as unknown as Awaited<ReturnType<KindeCandidateFitnessRealm['openWorkoutDraft']>>;
        let finish!: () => void;
        fake.openWorkoutDraft.mockImplementationOnce(async () => {
            await new Promise<void>(resolve => { finish = resolve; });
            return draft;
        });
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
        await act(async () => { await result.current.open(); });
        let pending!: Promise<typeof draft>;
        act(() => { pending = result.current.openWorkoutDraft(); });
        act(() => { window.dispatchEvent(new Event('offline')); });
        expect(result.current.state.phase).toBe('suspended');
        expect(result.current.captureEditWitness()).toBeNull();
        expect(fake.close).toHaveBeenCalledOnce();
        await act(async () => {
            finish();
            await expect(pending).rejects.toThrow();
        });
        expect(draft.close).toHaveBeenCalledOnce();
        expect(fake.submit).not.toHaveBeenCalled();
    });

    it('ignores a presentation-only storage event but discards a realm on any unclassified change', async () => {
        const fake = mockRealm();
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
        await act(async () => { await result.current.open(); });
        const witness = result.current.captureEditWitness();
        act(() => { window.dispatchEvent(new StorageEvent('storage', {
            key: 'logbook:appearance:v1', newValue: 'dark',
        })); });
        expect(result.current.state.phase).toBe('ready');
        expect(witness?.isCurrent()).toBe(true);
        expect(fake.close).not.toHaveBeenCalled();
        act(() => { window.dispatchEvent(new StorageEvent('storage', { key: null })); });
        expect(result.current.state.phase).toBe('suspended');
        expect(result.current.captureEditWitness()).toBeNull();
        expect(witness?.isCurrent()).toBe(false);
        expect(fake.close).toHaveBeenCalledOnce();
    });

    it('does not retain an offline realm on focus even without an offline event', async () => {
        const fake = mockRealm();
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
        await act(async () => { await result.current.open(); });
        const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
        try {
            act(() => { window.dispatchEvent(new Event('focus')); });
            expect(result.current.state.phase).toBe('suspended');
            expect(result.current.captureEditWitness()).toBeNull();
            expect(fake.close).toHaveBeenCalledOnce();
        } finally { online.mockRestore(); }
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
            expect(result.current.state.phase).toBe('suspended');
            expect(witness?.isCurrent()).toBe(false);
        });

        expect(fake.close).toHaveBeenCalledTimes(1);
        expect(openKindeCandidateFitnessRealm).toHaveBeenCalledTimes(1);
    });

});
