import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { KindeCandidateBoundaryError } from '../../../src/lib/auth/kindeCandidateClient';
import type { KindeCandidateFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { openKindeOnlineFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { KindeCandidateFitnessInterruptedError, useKindeCandidateFitnessLifecycle } from '../../../src/contexts/auth/useKindeCandidateFitnessLifecycle';
import { registerKindeCandidateFitnessLifecycleFixture, owner, snapshot, confirmed, signedOut, mockRealm } from './kindeCandidateFitnessLifecycleFixture';

vi.mock('../../../src/lib/auth/kindeCandidateFitnessRealm', () => ({
    openKindeOnlineFitnessRealm: vi.fn(),
}));

registerKindeCandidateFitnessLifecycleFixture();

describe('React candidate lifecycle: explicit owner access without promoting Kinde to Account Auth', () => {
    it('opens only after explicit verified consent and never installs a global owner reader', async () => {
        const fake = mockRealm();
        vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({
            session, enabled: true,
        }));
        expect(result.current.state.phase).toBe('closed');
        expect(openKindeOnlineFitnessRealm).not.toHaveBeenCalled();
        await act(async () => { await result.current.open(); });
        expect(result.current.state).toMatchObject({
            phase: 'ready', snapshot: { owner, principal: snapshot.principal },
        });
        expect(vi.mocked(openKindeOnlineFitnessRealm).mock.calls[0][0]).toMatchObject({
            expected: snapshot.principal,
        });
    });

    it('reopens only on request after a refused realm opening', async () => {
        const fake = mockRealm();
        vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValueOnce(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
        await act(async () => { await result.current.open(); });
        expect(result.current.state.phase).toBe('ready');
        expect(openKindeOnlineFitnessRealm).toHaveBeenCalledWith(expect.objectContaining({ expected: snapshot.principal }));
        act(() => result.current.suspend());
        vi.mocked(openKindeOnlineFitnessRealm).mockRejectedValueOnce(new KindeCandidateBoundaryError());
        await act(async () => { await expect(result.current.open()).rejects.toBeInstanceOf(KindeCandidateBoundaryError); });
        expect(openKindeOnlineFitnessRealm).toHaveBeenCalledTimes(2);
        expect(result.current.state.phase).toBe('unavailable');
    });

    it('rechecks identity once after a diary authorization denial, without retrying the operation', async () => {
        const fake = mockRealm();
        vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
        await act(async () => { await result.current.open(); });
        fake.submit.mockRejectedValueOnce(new KindeCandidateBoundaryError(401));
        await act(async () => {
            await expect(result.current.submit({ type: 'profile.patch', patch: { height: '181' } }))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        });
        expect(session.recheckSessionDenial).toHaveBeenCalledOnce();
        expect(fake.submit).toHaveBeenCalledOnce();
        expect(fake.close).toHaveBeenCalledOnce();
        expect(result.current.state.phase).toBe('unavailable');
    });

    it('keeps public identity-only callers disabled even with a verified identity', async () => {
        const fake = mockRealm();
        vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({
            session, enabled: false,
        }));
        await act(async () => {
            await expect(result.current.open()).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        });
        expect(openKindeOnlineFitnessRealm).not.toHaveBeenCalled();
        expect(result.current.state.phase).toBe('closed');
    });

    it('discards plaintext after a same-UID generation switch or signed-out view', async () => {
        const fake = mockRealm();
        vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const initialProps = { session: confirmed(1), enabled: true };
        const { result, rerender } = renderHook(
            ({ session, enabled }) => useKindeCandidateFitnessLifecycle({ session, enabled }),
            { initialProps },
        );
        await act(async () => { await result.current.open(); });
        expect(result.current.state.phase).toBe('ready');

        rerender({ session: confirmed(2), enabled: true });
        expect(fake.close).toHaveBeenCalledTimes(1);
        expect(result.current.state.phase).toBe('closed');
        rerender({ session: signedOut(), enabled: true });
        await act(async () => {
            await expect(result.current.open()).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        });
        expect(vi.mocked(openKindeOnlineFitnessRealm)).toHaveBeenCalledTimes(1);
    });

    it('refuses an old asynchronous open after unmount or a session replacement', async () => {
        const fake = mockRealm();
        let release!: (value: KindeCandidateFitnessRealm) => void;
        vi.mocked(openKindeOnlineFitnessRealm).mockImplementation(() =>
            new Promise(resolve => { release = resolve; }));
        const { result, rerender } = renderHook(
            ({ session }) => useKindeCandidateFitnessLifecycle({ session, enabled: true }),
            { initialProps: { session: confirmed() } },
        );
        let pending!: Promise<void>;
        act(() => { pending = result.current.open(); });
        expect(result.current.state.phase).toBe('opening');
        rerender({ session: signedOut() });
        await act(async () => {
            release(fake as KindeCandidateFitnessRealm);
            await expect(pending).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        });
        expect(fake.close).toHaveBeenCalledTimes(1);
        expect(result.current.state.phase).toBe('closed');
    });

    it('classifies a late refusal after a foreground invalidation as an interrupted observation', async () => {
        let reject!: (error: Error) => void;
        vi.mocked(openKindeOnlineFitnessRealm).mockImplementation(() =>
            new Promise((_resolve, fail) => { reject = fail; }));
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
        let pending!: Promise<void>;
        act(() => { pending = result.current.open(); });
        expect(result.current.state.phase).toBe('opening');
        act(() => { window.dispatchEvent(new Event('focus')); });
        await act(async () => {
            reject(new Error('late refusal'));
            await expect(pending).rejects.toBeInstanceOf(KindeCandidateFitnessInterruptedError);
        });
        expect(result.current.state.phase).toBe('suspended');
    });

    it('closes a late successful owner scope after React unmount instead of publishing plaintext', async () => {
        const fake = mockRealm();
        let release!: (value: KindeCandidateFitnessRealm) => void;
        vi.mocked(openKindeOnlineFitnessRealm).mockImplementation(() =>
            new Promise(resolve => { release = resolve; }));
        const session = confirmed();
        const { result, unmount } = renderHook(() => useKindeCandidateFitnessLifecycle({
            session, enabled: true,
        }));
        let pending!: Promise<void>;
        act(() => { pending = result.current.open(); });
        unmount();
        await act(async () => {
            release(fake as KindeCandidateFitnessRealm);
            await expect(pending).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        });
        expect(fake.close).toHaveBeenCalledTimes(1);
    });

});
