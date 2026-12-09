import { describe, expect, it, vi } from 'vitest';
import { requireConsentedKindeCandidateAction, withKindeCandidateActionLock,
    type KindeSessionActionContext } from '../../../src/contexts/auth/kindeSessionActionContext';
import { KindeCandidateBoundaryError } from '../../../src/lib/auth/kindeCandidateClient';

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

describe('consent-confirmed Kinde action preflight', () => {
    const make = () => {
        let sessionCurrent = true;
        const observed = { csrfToken: 'csrf-token', stillCurrent: () => sessionCurrent };
        const ctx: KindeSessionActionContext = {
            view: {
                phase: 'consent-confirmed', generation: 1,
                principal: {
                    uid: 'k_' + 'A'.repeat(43), emailVerified: true,
                    fenceEpoch: 5, healthConsentRevision: 1,
                },
            },
            identityOnly: false, candidatePreparationEnabled: true, candidateLifecycleEnabled: false,
            canAct: () => true, viewIsCurrent: () => true,
            getObserved: () => observed,
            runCandidate: async action => action(), refresh: async () => {},
        };
        return { ctx, observed, setCurrent: (next: boolean) => { sessionCurrent = next; } };
    };

    it('captures exact owner and rejects a session that changes after the preflight', () => {
        const { ctx, setCurrent } = make();
        const result = requireConsentedKindeCandidateAction(ctx);
        expect(result.expected).toEqual({
            uid: 'k_' + 'A'.repeat(43), fenceEpoch: 5, healthConsentRevision: 1,
        });
        expect(result.current()).toBe(true);
        setCurrent(false);
        expect(result.current()).toBe(false);
    });

    it('fails closed for public identity, inactive consent, unverified email or missing session witness', () => {
        const cases: Array<(ctx: KindeSessionActionContext) => KindeSessionActionContext> = [
            ctx => ({ ...ctx, identityOnly: true }),
            ctx => ({ ...ctx, candidatePreparationEnabled: false }),
            ctx => ({ ...ctx, canAct: () => false }),
            ctx => ({ ...ctx, getObserved: () => null }),
            ctx => ({ ...ctx, getObserved: () => ({ csrfToken: null, stillCurrent: () => true }) }),
            ctx => ({ ...ctx, getObserved: () => ({ csrfToken: 'csrf-token', stillCurrent: () => false }) }),
            ctx => ({ ...ctx, view: { ...ctx.view, phase: 'consent-required',
                principal: (ctx.view as Extract<KindeSessionActionContext['view'], { phase: 'consent-confirmed' }>).principal } }),
            ctx => ({ ...ctx, view: { ...ctx.view, phase: 'consent-confirmed',
                principal: { ...(ctx.view as Extract<KindeSessionActionContext['view'], { phase: 'consent-confirmed' }>).principal, emailVerified: false } } }),
            ctx => ({ ...ctx, view: { ...ctx.view, phase: 'consent-confirmed',
                principal: { ...(ctx.view as Extract<KindeSessionActionContext['view'], { phase: 'consent-confirmed' }>).principal, healthConsentRevision: 0 } } }),
        ];
        for (const change of cases) {
            const { ctx } = make();
            expect(() => requireConsentedKindeCandidateAction(change(ctx)))
                .toThrow(KindeCandidateBoundaryError);
        }
    });
});
