import type { readKindeCandidateIdentity } from '../../lib/auth/kindeCandidateIdentity';
import type { captureKindeCandidatePresenceFence } from '../../lib/auth/kindeCandidateClient';

type Status = 'checking' | 'signed-out' | 'guest-blocked';
type AccountStatus = 'email-unverified' | 'identity-verified' | 'consent-required'
    | 'consent-confirmed' | 'legal-update-required' | 'consent-suspended';
type Principal = Exclude<Awaited<ReturnType<typeof readKindeCandidateIdentity>>,
    { kind: 'signed-out' }>['principal'];
export type KindeSessionView = { phase: Status; generation: number }
    | { phase: 'unavailable'; generation: number; allowLocalGuest: boolean; rateLimited?: boolean }
    | { phase: AccountStatus; generation: number; principal: Principal };

export type KindeSessionActionContext = {
    view: KindeSessionView;
    identityOnly: boolean;
    candidatePreparationEnabled: boolean;
    candidateLifecycleEnabled: boolean;
    canAct: () => boolean;
    viewIsCurrent: () => boolean;
    observed: { current: ReturnType<typeof captureKindeCandidatePresenceFence> | null };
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
