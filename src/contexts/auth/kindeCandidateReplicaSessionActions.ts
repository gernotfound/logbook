import { KindeCandidateBoundaryError } from '../../lib/auth/kindeCandidateClient';
import type { prepareKindeCandidateOwner } from '../../lib/sync/kindeCandidateOwnerBootstrap';
import type { KindeSessionActionContext } from './kindeSessionActionContext';

type CandidatePreparationResult = Awaited<ReturnType<typeof prepareKindeCandidateOwner>>;
export function useKindeCandidateReplicaSessionActions(ctx: KindeSessionActionContext) {
    const { view, candidatePreparationEnabled, canAct, viewIsCurrent, getObserved, runCandidate } = ctx;

    /**
     * Explicit candidate-only handoff from the observed Kinde session to the
     * existing D1 bootstrap. The live provider leaves this capability disabled;
     * no readiness result installs an authenticated fitness owner or grant.
     */
    const prepareCandidateArchive = async ({ drainPendingJournal = false }: {
        drainPendingJournal?: boolean;
    } = {}): Promise<CandidatePreparationResult> => {
        if (!candidatePreparationEnabled || !canAct()
            || (view.phase !== 'identity-verified' && view.phase !== 'consent-confirmed')
            || view.principal.emailVerified !== true
            || view.principal.healthConsentRevision < 1) {
            throw new KindeCandidateBoundaryError();
        }
        const session = getObserved();
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const current = () => viewIsCurrent() && session.stillCurrent();
        const expected = {
            uid: view.principal.uid,
            fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: view.principal.healthConsentRevision,
        };
        return runCandidate(async () => {
            // The candidate D1/storage modules stay out of the initial guest
            // and identity-only runtime module graph.
            const { prepareKindeCandidateOwner } = await import('../../lib/sync/kindeCandidateOwnerBootstrap');
            if (!current()) throw new KindeCandidateBoundaryError();
            const result = await prepareKindeCandidateOwner({
                expected, stillCurrent: current,
                drainPendingJournal, retainDeviceVault: false,
            });
            if (!current()) throw new KindeCandidateBoundaryError();
            return result;
        });
    };

    return { prepareCandidateArchive };
}
