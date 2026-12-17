import { isActiveConsentRevision, isTerminalConsentRevision } from '../../lib/auth/kindeConsentRevision';
import { KindeCandidateBoundaryError } from '../../lib/auth/kindeCandidateClient';
import type {
    withdrawKindeCandidateHealthConsent, reconcileKindeCandidateWithdrawal,
} from '../../lib/auth/kindeCandidateWithdrawal';
import type { KindeSessionActionContext } from './kindeSessionActionContext';

export function useKindeCandidateLifecycleSessionActions(ctx: KindeSessionActionContext) {
    const { view, identityOnly, candidatePreparationEnabled, candidateLifecycleEnabled,
        canAct, viewIsCurrent, getObserved, runCandidate, refresh } = ctx;

    /**
     * Destructive Kinde consent withdrawal remains behind a second,
     * explicit candidate lifecycle flag. The caller must have shown the
     * optional pre-withdrawal export before requesting confirmation.
     * A lost response leaves the durable local marker pending. Only a
     * distinct explicit confirmation can resume that same revision; the
     * reconciler never sends a withdrawal POST.
     */
    const withdrawCandidateConsent = async (confirmsErasure: boolean, resumePending = false):
        Promise<Awaited<ReturnType<typeof withdrawKindeCandidateHealthConsent>>> => {
        if (!confirmsErasure || identityOnly || !candidatePreparationEnabled
            || !candidateLifecycleEnabled || !canAct()
            || (view.phase !== 'consent-confirmed' && view.phase !== 'email-unverified'
                && view.phase !== 'legal-update-required'
                && !(resumePending && (view.phase === 'consent-suspended'
                    || view.phase === 'withdrawal-pending')))
            || !isActiveConsentRevision(view.principal.healthConsentRevision)) {
            throw new KindeCandidateBoundaryError();
        }
        const session = getObserved();
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const current = () => viewIsCurrent() && session.stillCurrent();
        const expected = {
            uid: view.principal.uid, fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: view.principal.healthConsentRevision,
        };
        return runCandidate(async () => {
            const { withdrawKindeCandidateHealthConsent: withdraw } =
                await import('../../lib/auth/kindeCandidateWithdrawal');
            if (!current()) throw new KindeCandidateBoundaryError();
            const proof = await withdraw({
                confirmsErasure: true, expected, stillCurrent: current,
                ...(resumePending ? { resumePending: true } : {}),
            });
            if (!current()) throw new KindeCandidateBoundaryError();
            // A verified withdrawal receipt does not prove that the erasure
            // job is complete. Refresh only the identity/consent UI.
            await refresh();
            return proof;
        });
    };

    const reconcileCandidateWithdrawal = async ():
        Promise<Awaited<ReturnType<typeof reconcileKindeCandidateWithdrawal>>> => {
        if (identityOnly || !candidatePreparationEnabled || !candidateLifecycleEnabled
            || !canAct() || !('principal' in view)
            || !['consent-confirmed', 'consent-suspended', 'email-unverified',
                'legal-update-required', 'withdrawal-pending'].includes(view.phase)
            // Revision 2 is a terminal, read-only status observation. Only a
            // pre-existing local withdrawal marker can be reconciled; there
            // is no new revocation POST or fitness grant in this phase.
            || (!isActiveConsentRevision(view.principal.healthConsentRevision) && !(
                isTerminalConsentRevision(view.principal.healthConsentRevision)
                && (view.phase === 'consent-suspended' || view.phase === 'email-unverified')))) {
            throw new KindeCandidateBoundaryError();
        }
        const session = getObserved();
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const current = () => viewIsCurrent() && session.stillCurrent();
        const expected = {
            uid: view.principal.uid, fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: isTerminalConsentRevision(view.principal.healthConsentRevision)
                ? view.principal.healthConsentRevision - 1 : view.principal.healthConsentRevision,
        };
        return runCandidate(async () => {
            const { reconcileKindeCandidateWithdrawal: reconcile } =
                await import('../../lib/auth/kindeCandidateWithdrawal');
            if (!current()) throw new KindeCandidateBoundaryError();
            const result = await reconcile({ expected, stillCurrent: current });
            if (!current()) throw new KindeCandidateBoundaryError();
            if (result.kind === 'withdrawal-proven') await refresh();
            return result;
        });
    };

    const finalizeCandidateHealthLocalErasure = async () => {
        if (identityOnly || !candidatePreparationEnabled || !candidateLifecycleEnabled
            || !canAct() || (view.phase !== 'consent-suspended' && view.phase !== 'email-unverified')
            || !isTerminalConsentRevision(view.principal.healthConsentRevision)) {
            throw new KindeCandidateBoundaryError();
        }
        const session = getObserved();
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const current = () => viewIsCurrent() && session.stillCurrent();
        const expected = {
            uid: view.principal.uid, fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: isTerminalConsentRevision(view.principal.healthConsentRevision)
                ? view.principal.healthConsentRevision - 1 : view.principal.healthConsentRevision,
        };
        return runCandidate(async () => {
            const { finalizeKindeCandidateHealthLocalErasure: finalize } =
                await import('../../lib/auth/kindeCandidateWithdrawal');
            if (!current()) throw new KindeCandidateBoundaryError();
            await finalize({ expected, stillCurrent: current });
            if (!current()) throw new KindeCandidateBoundaryError();
        });
    };

    /**
     * Rights-only export does not use a device vault or a fitness grant. It
     * remains available with a previously accepted but unverified email only
     * after the Worker proves that withdrawal and erasure allow the read.
     */
    const prepareCandidateRightsJson = async () => {
        if (identityOnly || !candidatePreparationEnabled || !candidateLifecycleEnabled
            || !canAct() || !('principal' in view)
            || (view.phase !== 'consent-suspended' && view.phase !== 'email-unverified')
            || !isActiveConsentRevision(view.principal.healthConsentRevision)) {
            throw new KindeCandidateBoundaryError();
        }
        const session = getObserved();
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const current = () => viewIsCurrent() && session.stillCurrent();
        const expected = {
            uid: view.principal.uid, fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: view.principal.healthConsentRevision,
        };
        return runCandidate(async () => {
            const [{ prepareKindeCandidateRightsJson }, { createKindeCandidatePreparedJson }] =
                await Promise.all([
                    import('../../lib/auth/kindeCandidateRightsExport'),
                    import('../../lib/auth/kindeCandidatePreparedJson'),
                ]);
            if (!current()) throw new KindeCandidateBoundaryError();
            const file = await prepareKindeCandidateRightsJson({
                expected, stillCurrent: current,
            });
            if (!current()) throw new KindeCandidateBoundaryError();
            return createKindeCandidatePreparedJson(file, current);
        });
    };


    const startCandidateAccountDeletion = async (confirmsDeletion: boolean): Promise<void> => {
        if (!confirmsDeletion || identityOnly || !candidatePreparationEnabled || !candidateLifecycleEnabled
            || !canAct() || !('principal' in view)) throw new KindeCandidateBoundaryError();
        const session = getObserved();
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const current = () => viewIsCurrent() && session.stillCurrent();
        const expectedCsrfToken = session.csrfToken;
        // Keep the open realm alive until its durability is checked for the
        // navigation. Publishing session.busy would suspend that realm first.
        return runCandidate(async () => {
            const { prepareForReload, isReloadSessionCurrent } = await import('../../lib/sync/reloadBarrier');
            if (!current()) throw new KindeCandidateBoundaryError();
            const prepared = await prepareForReload();
            if (!current() || !isReloadSessionCurrent(prepared)) throw new KindeCandidateBoundaryError();
            const { rememberKindeCandidateDeletion, requestKindeCandidateAccountDeletion } =
                await import('../../lib/auth/kindeCandidateAccountDeletion');
            const authorization = await requestKindeCandidateAccountDeletion({
                expectedCsrfToken, stillCurrent: current,
            });
            // A write may have begun while the gateway prepared OAuth.
            const navigationSession = await prepareForReload();
            const mayNavigate = () => current() && isReloadSessionCurrent(navigationSession);
            await rememberKindeCandidateDeletion(view.principal.uid, authorization.receiptBinding, mayNavigate);
            if (!mayNavigate()) throw new KindeCandidateBoundaryError();
            window.location.assign(authorization.authorizationUrl);
        }, { publishBusy: false });
    };

    const verifyCandidateAccountDeletion = async () => {
        if (identityOnly || !candidatePreparationEnabled || !candidateLifecycleEnabled || !canAct()) {
            throw new KindeCandidateBoundaryError();
        }
        return runCandidate(async () => {
            const { readKindeCandidateDeletionReceipt, recoverKindeCandidateDeletion } =
                await import('../../lib/auth/kindeCandidateAccountDeletion');
            if (!viewIsCurrent()) throw new KindeCandidateBoundaryError();
            if (view.phase === 'signed-out') return await recoverKindeCandidateDeletion({ stillCurrent: viewIsCurrent });
            return { receipt: await readKindeCandidateDeletionReceipt(), localPurgePerformed: false };
        });
    };

    return {
        withdrawCandidateConsent, reconcileCandidateWithdrawal, finalizeCandidateHealthLocalErasure, prepareCandidateRightsJson, startCandidateAccountDeletion, verifyCandidateAccountDeletion,
    };
}
