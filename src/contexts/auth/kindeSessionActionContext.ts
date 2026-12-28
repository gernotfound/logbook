import type { readKindeCandidateIdentity } from '../../lib/auth/kindeCandidateIdentity';
import { KindeCandidateBoundaryError, type captureKindeCandidatePresenceFence } from '../../lib/auth/kindeCandidateClient';

type Status = 'checking' | 'guest-blocked';
type AccountStatus = 'email-unverified' | 'identity-verified' | 'consent-required'
    | 'consent-confirmed' | 'legal-update-required' | 'consent-suspended' | 'withdrawal-pending';
type Principal = Exclude<Awaited<ReturnType<typeof readKindeCandidateIdentity>>,
    { kind: 'signed-out' }>['principal'];
export type KindeSessionView = { phase: Status; generation: number }
    | { phase: 'signed-out'; generation: number; sessionEnded?: boolean;
        /** After «Esci»: whether the account copy has left this device. */
        accountCopy?: 'removed' | 'still-here' }
    | { phase: 'unavailable'; generation: number; allowLocalGuest: boolean; rateLimited?: boolean;
        /** «Esci» was pressed and its outcome is not known. */
        signOutUnconfirmed?: boolean }
    | { phase: AccountStatus; generation: number; principal: Principal };

export type KindeSessionActionContext = {
    view: KindeSessionView;
    identityOnly: boolean;
    candidatePreparationEnabled: boolean;
    candidateLifecycleEnabled: boolean;
    canAct: () => boolean;
    viewIsCurrent: () => boolean;
    getObserved: () => ReturnType<typeof captureKindeCandidatePresenceFence> | null;
    runCandidate: <T>(action: () => Promise<T>, options?: { publishBusy?: boolean }) => Promise<T>;
    refresh: () => Promise<void>;
};

/**
 * The caller checks canAct synchronously before taking this shared lock.
 * Deletion navigation must keep the realm mounted until the reload barrier
 * succeeds, so it takes the lock without publishing busy to React.
 */
export async function withKindeCandidateActionLock<T>(
    { busyRef, mounted, setBusy }: {
        busyRef: { current: boolean }; mounted: { current: boolean };
        setBusy: (busy: boolean) => void;
    },
    action: () => Promise<T>,
    { publishBusy = true }: { publishBusy?: boolean } = {},
): Promise<T> {
    busyRef.current = true;
    if (publishBusy) setBusy(true);
    try {
        return await action();
    } finally {
        busyRef.current = false;
        if (publishBusy && mounted.current) setBusy(false);
    }
}

/** One shared preflight for consent-confirmed account and portability actions.
 * Rights after withdrawal, initial consent and identity-only preparation
 * intentionally have different contracts and must not use this guard.
 */
export function requireConsentedKindeCandidateAction(ctx: KindeSessionActionContext) {
    const { view } = ctx;
    if (ctx.identityOnly || !ctx.candidatePreparationEnabled || !ctx.canAct()
        || view.phase !== 'consent-confirmed' || !view.principal.emailVerified
        || view.principal.healthConsentRevision < 1) {
        throw new KindeCandidateBoundaryError();
    }
    const session = ctx.getObserved();
    if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
    const current = () => ctx.viewIsCurrent() && session.stillCurrent();
    const expected = {
        uid: view.principal.uid,
        fenceEpoch: view.principal.fenceEpoch,
        healthConsentRevision: view.principal.healthConsentRevision,
    };
    return { expected, current };
}
