import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { KindeSessionContext } from './kinde_session_runtime_boundary.test';

export function registerKindeSessionEpochCases(ctx: KindeSessionContext): void {
    const { readyPrincipal, readKindeCandidateIdentity, useKindeAccountSession } = ctx;

    it('does not treat a consent refusal as lost identity, but confirms a real identity denial', async () => {
        const identity = { kind: 'email-verified' as const, principal: readyPrincipal };
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue(identity);
        const { result } = renderHook(() => useKindeAccountSession({
            guestArchivePresent: false, identityOnly: true,
        }));
        await waitFor(() => expect(result.current.view.phase).toBe('identity-verified'));
        await act(async () => {
            expect(await result.current.recheckSessionDenial()).toBe(false);
        });
        expect(result.current.view.phase).toBe('identity-verified');
        const readsBeforeDenial = vi.mocked(readKindeCandidateIdentity).mock.calls.length;
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({ kind: 'signed-out' });
        await act(async () => {
            expect(await result.current.recheckSessionDenial()).toBe(true);
        });
        expect(result.current.view).toMatchObject({ phase: 'signed-out', sessionEnded: true });
        expect(readKindeCandidateIdentity).toHaveBeenCalledTimes(readsBeforeDenial + 1);
    });

    it('does not publish an identity denial from an obsolete cookie', async () => {
        vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
            kind: 'email-verified', principal: readyPrincipal,
        });
        const { result } = renderHook(() => useKindeAccountSession({
            guestArchivePresent: false, identityOnly: true,
        }));
        await waitFor(() => expect(result.current.view.phase).toBe('identity-verified'));
        vi.mocked(readKindeCandidateIdentity).mockImplementationOnce(async () => {
            ctx.setCsrf('B'.repeat(42) + 'A');
            return { kind: 'signed-out' };
        });
        await act(async () => {
            expect(await result.current.recheckSessionDenial()).toBe(false);
        });
        expect(result.current.view.phase).not.toBe('signed-out');
    });
}
