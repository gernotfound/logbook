import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { KindeCandidateFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { openKindeOnlineFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { useKindeCandidateFitnessLifecycle } from '../../../src/contexts/auth/useKindeCandidateFitnessLifecycle';
import { deviceKey, WORKOUT_GRANT_NAME } from '../../../src/lib/sync/deviceStorageKeys';
import { registerKindeCandidateFitnessLifecycleFixture, confirmed, mockRealm } from './kindeCandidateFitnessLifecycleFixture';


vi.mock('../../../src/lib/auth/kindeCandidateFitnessRealm', () => ({
    openKindeOnlineFitnessRealm: vi.fn(),
}));

registerKindeCandidateFitnessLifecycleFixture();

describe('React candidate lifecycle: explicit owner access without promoting Kinde to Account Auth', () => {
    it('hides a stale snapshot when the realm deadline expires without any browser event', async () => {
        vi.useFakeTimers();
        try {
            const fake = mockRealm();
            vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
            const session = confirmed();
            const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
            await act(async () => { await result.current.open(); });
            expect(result.current.state.phase).toBe('ready');
            fake.isCurrent.mockReturnValue(false);
            act(() => { vi.advanceTimersByTime(1000); });
            expect(result.current.state.phase).toBe('closed');
            expect(fake.close).toHaveBeenCalledTimes(1);
        } finally { vi.useRealTimers(); }
    });

    it('suspends the account realm immediately on disconnect and invalidates the old edit witness', async () => {
        const fake = mockRealm();
        vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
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
        vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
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

    it('ignores the rewritten workout permission but discards a realm on any unclassified change', async () => {
        const fake = mockRealm();
        vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
        await act(async () => { await result.current.open(); });
        const witness = result.current.captureEditWitness();
        act(() => { window.dispatchEvent(new StorageEvent('storage', {
            key: deviceKey(WORKOUT_GRANT_NAME, 'user:k_' + 'A'.repeat(43)),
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
        vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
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
        vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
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
        expect(openKindeOnlineFitnessRealm).toHaveBeenCalledTimes(1);
    });

});

describe('account view kept across an ordinary tab switch', () => {
    async function retained() {
        const fake = mockRealm();
        fake.retainForeground.mockReturnValue(true);
        vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const registerForegroundContinuity = vi.fn((_observer: { retain: () => boolean; verify: () => Promise<boolean> }) => () => {});
        const session = { ...confirmed(), registerForegroundContinuity } as ReturnType<typeof confirmed>;
        const hook = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
        await act(async () => { await hook.result.current.open(); });
        const phase = () => hook.result.current.state.phase;
        expect(phase()).toBe('ready');
        return { ...hook, fake, phase, observer: registerForegroundContinuity.mock.lastCall![0] };
    }
    const visibility = (state: DocumentVisibilityState) => act(() => {
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
        document.dispatchEvent(new Event('visibilitychange'));
    });

    it('keeps the diary while the realm vouches for it and hides it as soon as it does not', async () => {
        const { fake, phase, observer } = await retained();
        visibility('hidden');
        visibility('visible');
        act(() => { window.dispatchEvent(new Event('focus')); });
        expect(phase()).toBe('ready');
        expect(observer.retain()).toBe(true);
        fake.retainForeground.mockReturnValue(false);
        expect(observer.retain()).toBe(false);
        visibility('hidden');
        expect(phase()).toBe('suspended');
        expect(fake.close).toHaveBeenCalledOnce();
    });

    it('closes a view that expired while the tab was hidden', async () => {
        const { fake, phase } = await retained();
        visibility('hidden');
        fake.isCurrent.mockReturnValue(false);
        visibility('visible');
        expect(phase()).toBe('closed');
        expect(fake.close).toHaveBeenCalledOnce();
    });

    it.each([
        ['confirmed', true, 'ready'],
        ['not confirmed', false, 'suspended'],
    ] as const)('follows a verification that is %s', async (_name, answer, expected) => {
        const { fake, phase, observer } = await retained();
        fake.revalidateForeground.mockResolvedValueOnce(answer);
        await act(async () => { expect(await observer.verify()).toBe(answer); });
        expect(phase()).toBe(expected);
    });

    it('hides the diary and reports the reason when the verification fails', async () => {
        const { fake, phase, observer } = await retained();
        fake.revalidateForeground.mockRejectedValueOnce(new Error('refused'));
        await act(async () => { await expect(observer.verify()).rejects.toThrow('refused'); });
        expect(phase()).toBe('suspended');
    });

    it('ignores the answer about a realm already closed', async () => {
        const { fake, phase, observer } = await retained();
        let finish!: (value: boolean) => void;
        fake.revalidateForeground.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
        const verification = observer.verify();
        act(() => { window.dispatchEvent(new Event('offline')); });
        await act(async () => { finish(true); expect(await verification).toBe(false); });
        expect(phase()).toBe('suspended');
        expect(await observer.verify()).toBe(false);
    });

    it('removes the diary before the browser freezes the page', async () => {
        const { fake, phase } = await retained();
        act(() => { document.dispatchEvent(new Event('freeze')); });
        expect(phase()).toBe('suspended');
        expect(fake.close).toHaveBeenCalledOnce();
    });
});
