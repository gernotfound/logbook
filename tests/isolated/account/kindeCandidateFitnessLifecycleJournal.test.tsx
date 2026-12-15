import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useKindeOnlineEditor } from '../../../src/hooks/useKindeOnlineEditor';
import { KindeCandidateBoundaryError } from '../../../src/lib/auth/kindeCandidateClient';
import { KindeDraftConflictError } from '../../../src/lib/auth/kindeCandidateCatalogDraft';
import type { KindePlanningDraft } from '../../../src/lib/auth/kindeCandidatePlanningDraft';
import { authenticatedIdentitySource } from '../../../src/lib/sync/authenticatedIdentitySource';
import type { KindeCandidateFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { openKindeCandidateFitnessRealm, openKindeOnlineFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { useKindeCandidateFitnessLifecycle } from '../../../src/contexts/auth/useKindeCandidateFitnessLifecycle';
import { registerKindeCandidateFitnessLifecycleFixture, snapshot, confirmed, mockRealm } from './kindeCandidateFitnessLifecycleFixture';

vi.mock('../../../src/lib/auth/kindeCandidateFitnessRealm', () => ({
    openKindeCandidateFitnessRealm: vi.fn(),
    openKindeOnlineFitnessRealm: vi.fn(),
}));

import * as protocol from '../../../src/lib/auth/accountFitnessProtocol';

registerKindeCandidateFitnessLifecycleFixture();

describe('React candidate lifecycle: explicit owner access without promoting Kinde to Firebase Auth', () => {
    it('clears the snapshot on focus/background and reports a pending write without presenting old data', async () => {
        const fake = mockRealm();
        fake.submit.mockResolvedValueOnce({ kind: 'local-pending', pendingCount: 1 } as never);
        fake.snapshot.mockReturnValueOnce(snapshot);
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({
            session, enabled: true,
        }));
        await act(async () => { await result.current.open(); });
        await act(async () => {
            await expect(result.current.submit({ type: 'profile.patch', patch: { height: '182' } }))
                .resolves.toMatchObject({ kind: 'local-pending' });
        });
        expect(result.current.state.phase).toBe('recheck-required');
        act(() => { window.dispatchEvent(new Event('focus')); });
        expect(fake.close).toHaveBeenCalledTimes(1);
        expect(result.current.state.phase).toBe('suspended');
        expect(result.current.captureEditWitness()).toBeNull();
        expect(fake.submit).toHaveBeenCalledOnce();
    });

    it('reports the verified local save after losing the offline view and hides it on invalidation', async () => {
        const fake = mockRealm();
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
        await act(async () => { await result.current.open(); });
        const witness = result.current.captureEditWitness();
        fake.submit.mockImplementationOnce(async () => {
            fake.isCurrent.mockReturnValue(false);
            fake.isOfflinePendingCurrent.mockReturnValue(true);
            window.dispatchEvent(new Event('offline'));
            return { kind: 'local-pending', pendingCount: 1 } as never;
        });

        await act(async () => {
            await expect(result.current.submit({ type: 'profile.patch', patch: { height: '181' } }))
                .resolves.toEqual({ kind: 'local-pending', pendingCount: 1 });
        });
        expect(result.current.state).toEqual({ phase: 'offline-pending', view: session.view });
        expect(result.current.captureEditWitness()).toBeNull();
        expect(witness?.isCurrent()).toBe(false);
        expect(fake.snapshot).toHaveBeenCalledOnce();
        act(() => { window.dispatchEvent(new Event('offline')); });
        expect(result.current.state.phase).toBe('offline-pending');
        await expect(result.current.recheck()).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(fake.refresh).not.toHaveBeenCalled();
        expect(fake.submit).toHaveBeenCalledOnce();

        fake.isOfflinePendingCurrent.mockReturnValue(false);
        act(() => { window.dispatchEvent(new Event('offline')); });
        expect(result.current.state.phase).toBe('suspended');
        expect(fake.close).toHaveBeenCalledOnce();
    });

    it('keeps only the verified cloud status when the post-save view is unavailable', async () => {
        const fake = mockRealm();
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result, rerender } = renderHook(({ observed }) => useKindeCandidateFitnessLifecycle({
            session: observed, enabled: true,
        }), { initialProps: { observed: session } });
        await act(async () => { await result.current.open(); });
        const witness = result.current.captureEditWitness();
        fake.submit.mockImplementationOnce(async () => {
            fake.isCurrent.mockReturnValue(false);
            fake.isConfirmedRefreshCurrent.mockReturnValue(true);
            return { kind: 'cloud-acknowledged', operations: 1 };
        });

        await act(async () => {
            await expect(result.current.submit({ type: 'profile.patch', patch: { height: '181' } }))
                .resolves.toEqual({ kind: 'cloud-acknowledged', operations: 1 });
        });
        expect(result.current.state).toEqual({ phase: 'refresh-required', view: session.view });
        expect(result.current.captureEditWitness()).toBeNull();
        expect(witness?.isCurrent()).toBe(false);
        act(() => { window.dispatchEvent(new Event('offline')); });
        expect(result.current.state.phase).toBe('refresh-required');
        await expect(result.current.submit({ type: 'profile.patch', patch: { height: '192' } }))
            .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(fake.submit).toHaveBeenCalledOnce();
        expect(fake.snapshot).toHaveBeenCalledOnce();
        await act(async () => { rerender({ observed: confirmed(2) }); });
        expect(result.current.state.phase).toBe('closed');
        expect(fake.close).toHaveBeenCalledOnce();
    });

    it('rechecks a pending ciphertext journal without dispatching the same intent twice', async () => {
        const fake = mockRealm();
        fake.submit.mockResolvedValueOnce({ kind: 'local-pending', pendingCount: 1 } as never);
        fake.snapshot.mockReturnValueOnce(snapshot);
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
        await act(async () => { await result.current.open(); });
        await act(async () => {
            await expect(result.current.submit({ type: 'profile.patch', patch: { height: '181' } }))
                .resolves.toMatchObject({ kind: 'local-pending' });
        });
        expect(result.current.state.phase).toBe('recheck-required');
        expect(fake.submit).toHaveBeenCalledTimes(1);
        await act(async () => { await result.current.recheck(); });
        expect(result.current.state.phase).toBe('ready');
        expect(fake.refresh).toHaveBeenCalledTimes(1);
        expect(fake.submit).toHaveBeenCalledTimes(1);
        expect(openKindeCandidateFitnessRealm).toHaveBeenCalledTimes(1);
        expect(authenticatedIdentitySource.hasReader()).toBe(false);
    });

    it('retires P4 editor witnesses after a pending save even if reconciliation reuses the realm', async () => {
        const selected = vi.spyOn(protocol, 'accountFitnessProtocol').mockReturnValue(4);
        try {
            const fake = mockRealm();
            fake.submit.mockResolvedValueOnce({ kind: 'local-pending', pendingCount: 1 } as never);
            vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValueOnce(fake as KindeCandidateFitnessRealm);
            const confirmedView = confirmed();
            const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session: confirmedView, enabled: true }));
            await act(async () => { await result.current.open(); });
            const witness = result.current.captureEditWitness();
            expect(witness?.isCurrent()).toBe(true);
            await act(async () => { await result.current.submit({ type: 'profile.patch', patch: { height: '181' } }); });
            expect(result.current.state.phase).toBe('recheck-required');
            expect(witness?.isCurrent()).toBe(false);
            expect(result.current.captureEditWitness()).toBeNull();
            await act(async () => { await result.current.recheck(); });
            expect(result.current.state.phase).toBe('ready');
            expect(result.current.captureEditWitness()?.isCurrent()).toBe(true);
            expect(witness?.isCurrent()).toBe(false);
            expect(fake.submit).toHaveBeenCalledOnce();
        } finally { selected.mockRestore(); }
    });

    it.each([true, false])('only preserves a P4 realm for a pre-stage editor conflict (%s)', async beforeStage => {
        const selected = vi.spyOn(protocol, 'accountFitnessProtocol').mockReturnValue(4);
        try {
            const fake = mockRealm();
            const error = new KindeDraftConflictError('Anteprima non più valida');
            const draft = { close: vi.fn(), discard: vi.fn() } as unknown as KindePlanningDraft;
            fake.openPlanningDraft.mockResolvedValue(draft);
            fake.savePlanningDraft.mockImplementationOnce(async () => {
                if (!beforeStage) fake.snapshot.mockReturnValue(null as never);
                throw error;
            });
            vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValueOnce(fake as KindeCandidateFitnessRealm);
            const session = confirmed();
            const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
            await act(async () => { await result.current.open(); });
            const witness = result.current.captureEditWitness();
            await act(async () => { expect(await result.current.openPlanningDraft()).toBe(draft); });
            await act(async () => { await expect(result.current.savePlanningDraft(draft)).rejects.toBe(error); });
            expect(result.current.state.phase).toBe(beforeStage ? 'ready' : 'unavailable');
            expect(fake.close).toHaveBeenCalledTimes(beforeStage ? 0 : 1);
            expect(witness?.isCurrent()).toBe(false);
            expect(fake.savePlanningDraft).toHaveBeenCalledOnce();
            expect(fake.submit).not.toHaveBeenCalled();
            if (beforeStage) {
                expect(result.current.captureEditWitness()?.isCurrent()).toBe(true);
                expect(result.current.state).toMatchObject({ snapshot });
            }
        } finally { selected.mockRestore(); }
    });

    it('releases the old editor lease after a deferred rejected save and reopens without a new account', async () => {
        const selected = vi.spyOn(protocol, 'accountFitnessProtocol').mockReturnValue(4);
        try {
            const fake = mockRealm();
            const first = { close: vi.fn(), discard: vi.fn() } as unknown as KindePlanningDraft;
            const second = { close: vi.fn(), discard: vi.fn() } as unknown as KindePlanningDraft;
            fake.openPlanningDraft.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
            let reject!: (error: Error) => void;
            fake.savePlanningDraft.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
            // The real realm returns a fresh snapshot after a pre-stage conflict.
            fake.snapshot.mockReturnValueOnce(snapshot).mockReturnValueOnce({ ...snapshot });
            vi.mocked(openKindeOnlineFitnessRealm).mockResolvedValueOnce(fake as KindeCandidateFitnessRealm);
            const session = confirmed();
            const { result } = renderHook(() => {
                const realm = useKindeCandidateFitnessLifecycle({ session, enabled: true });
                const editor = useKindeOnlineEditor({ realm, snapshot: realm.state.phase === 'ready' ? realm.state.snapshot : null,
                    open: active => active.openPlanningDraft(), saveDraft: (active, draft) => active.savePlanningDraft(draft) });
                return { realm, editor };
            });
            await act(async () => { await result.current.realm.open(); });
            await waitFor(() => expect(result.current.editor.entry?.draft).toBe(first));
            let rejected!: Promise<unknown>;
            act(() => { rejected = result.current.editor.save().catch(error => error); });
            expect(result.current.realm.state.phase).toBe('opening');
            expect(first.close).not.toHaveBeenCalled();
            const conflict = new KindeDraftConflictError('Anteprima non più valida');
            await act(async () => { reject(conflict); expect(await rejected).toBe(conflict); });
            await waitFor(() => expect(result.current.editor.entry?.draft).toBe(second));
            expect(first.close).toHaveBeenCalledOnce();
            expect(second.close).not.toHaveBeenCalled();
            expect(fake.close).not.toHaveBeenCalled();
            expect(openKindeOnlineFitnessRealm).toHaveBeenCalledOnce();
            expect(fake.submit).not.toHaveBeenCalled();
        } finally { selected.mockRestore(); }
    });

    it('does not expose an editable snapshot after an interrupted save', async () => {
        const fake = mockRealm();
        fake.submit.mockResolvedValueOnce({ kind: 'local-pending', pendingCount: 1 } as never);
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
        await act(async () => { await result.current.open(); });
        expect(result.current.state).toMatchObject({ phase: 'ready', hasPendingJournal: false });
        await act(async () => {
            await result.current.submit({ type: 'profile.patch', patch: { height: '181' } });
        });
        expect(result.current.state.phase).toBe('recheck-required');
        expect(result.current.captureEditWitness()).toBeNull();
    });

    it('closes a failed reconciliation and permits a fresh trusted realm opening', async () => {
        const fake = mockRealm();
        fake.submit.mockResolvedValueOnce({ kind: 'local-pending', pendingCount: 1 } as never);
        fake.snapshot.mockReturnValueOnce(snapshot);
        fake.refresh.mockRejectedValueOnce(new Error('consent no longer trusted'));
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const session = confirmed();
        const { result } = renderHook(() => useKindeCandidateFitnessLifecycle({ session, enabled: true }));
        await act(async () => { await result.current.open(); });
        await act(async () => {
            await result.current.submit({ type: 'profile.patch', patch: { height: '185' } });
        });
        await act(async () => {
            await expect(result.current.recheck()).rejects.toThrow('consent no longer trusted');
        });
        expect(result.current.state.phase).toBe('unavailable');
        expect(fake.close).toHaveBeenCalledTimes(1);
        expect(fake.submit).toHaveBeenCalledTimes(1);
        await act(async () => { await result.current.open(); });
        expect(result.current.state.phase).toBe('ready');
        expect(openKindeCandidateFitnessRealm).toHaveBeenCalledTimes(2);
    });

    it('rejects a late journal recovery after the account session changes', async () => {
        const fake = mockRealm();
        fake.submit.mockResolvedValueOnce({ kind: 'local-pending', pendingCount: 1 } as never);
        fake.snapshot.mockReturnValueOnce(snapshot);
        let finish!: () => void;
        fake.refresh.mockImplementationOnce(async () => {
            await new Promise<void>(resolve => { finish = resolve; });
            return snapshot;
        });
        vi.mocked(openKindeCandidateFitnessRealm).mockResolvedValue(fake as KindeCandidateFitnessRealm);
        const { result, rerender } = renderHook(
            ({ session }) => useKindeCandidateFitnessLifecycle({ session, enabled: true }),
            { initialProps: { session: confirmed(1) } },
        );
        await act(async () => { await result.current.open(); });
        await act(async () => {
            await result.current.submit({ type: 'profile.patch', patch: { height: '185' } });
        });
        let pending!: Promise<void>;
        act(() => { pending = result.current.recheck(); });
        rerender({ session: confirmed(2) });
        await act(async () => {
            finish();
            await expect(pending).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        });
        expect(result.current.state.phase).toBe('closed');
        expect(fake.submit).toHaveBeenCalledTimes(1);
        expect(fake.close).toHaveBeenCalledTimes(1);
        expect(authenticatedIdentitySource.readUid()).toBeNull();
    });

});
