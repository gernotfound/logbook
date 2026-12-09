import { KindeCandidateBoundaryError } from '../../lib/auth/kindeCandidateClient';
import type { restoreKindeCandidateBackup } from '../../lib/auth/kindeCandidateRestore';
import type { KindeSessionActionContext } from './kindeSessionActionContext';

type CandidateRestoreResult = Awaited<ReturnType<typeof restoreKindeCandidateBackup>>;

export function createKindeCandidatePortableSessionActions(ctx: KindeSessionActionContext) {
    const { view, identityOnly, candidatePreparationEnabled, canAct, viewIsCurrent, observed, runCandidate } = ctx;

    /**
     * Candidate-only explicit export. Unlock an already provisioned device
     * vault for this operation, then release the exact grant even on failure.
     * Prepare a blob URL without a synthetic browser-save acknowledgement:
     * the UI must offer a separate, synchronous download gesture.
     */
    const prepareCandidateBackup = async (): Promise<{
        url: string; filename: string; isCurrent: () => boolean; dispose: () => void;
    }> => {
        if (identityOnly || !candidatePreparationEnabled || !canAct()
            || view.phase !== 'consent-confirmed'
            || !view.principal.emailVerified || view.principal.healthConsentRevision < 1) {
            throw new KindeCandidateBoundaryError();
        }
        const session = observed.current;
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const expected = {
            uid: view.principal.uid,
            fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: view.principal.healthConsentRevision,
        };
        const owner = 'user:' + expected.uid;
        const current = () => viewIsCurrent() && session.stillCurrent();
        return runCandidate(async () => {
            // Neither import nor read is performed in the public identity-only
            // module graph. A missing vault is NOT permission to provision one.
            const [{ unlockVaultForOwner }, { isKindeAccountLocalFitnessClear }] = await Promise.all([
                import('../../lib/sync/secureArchiveSession'),
                import('../../lib/sync/kindeOwnerLocalFitnessFence'),
            ]);
            const allowed = () => current()
                && isKindeAccountLocalFitnessClear(owner, expected.healthConsentRevision);
            if (!allowed()) throw new KindeCandidateBoundaryError();
            const grant = await unlockVaultForOwner(owner, allowed);
            let json: string;
            let filename: string;
            try {
                if (!grant.isCurrent() || !allowed()) throw new KindeCandidateBoundaryError();
                const { prepareKindeCandidatePortableBackupJson } =
                    await import('../../lib/auth/kindeCandidatePortableBackup');
                if (!grant.isCurrent() || !allowed()) throw new KindeCandidateBoundaryError();
                const result = await prepareKindeCandidatePortableBackupJson({
                    expected, stillCurrent: () => allowed() && grant.isCurrent(),
                });
                if (!grant.isCurrent() || !allowed()) throw new KindeCandidateBoundaryError();
                json = result.json;
                filename = result.filename;
            } finally {
                grant.release();
            }
            if (!allowed()) throw new KindeCandidateBoundaryError();
            const { createKindeCandidatePreparedJson } =
                await import('../../lib/auth/kindeCandidatePreparedJson');
            return createKindeCandidatePreparedJson({ json, filename }, allowed);
        });
    };

    /** Retired-device evidence is optional and never replaces a recovery ACK. */
    const prepareCandidateRetiredReplicaEvidence = async () => {
        if (identityOnly || !candidatePreparationEnabled || !canAct()
            || view.phase !== 'consent-confirmed' || !view.principal.emailVerified
            || view.principal.healthConsentRevision < 1) throw new KindeCandidateBoundaryError();
        const session = observed.current;
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const expected = {
            uid: view.principal.uid, fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: view.principal.healthConsentRevision,
        };
        const current = () => viewIsCurrent() && session.stillCurrent();
        return runCandidate(async () => {
            const [{ prepareKindeCandidateRetiredReplicaEvidenceJson },
                { createKindeCandidatePreparedJson }, { isKindeAccountLocalFitnessClear }] = await Promise.all([
                import('../../lib/auth/kindeCandidateRetiredReplicaEvidence'),
                import('../../lib/auth/kindeCandidatePreparedJson'),
                import('../../lib/sync/kindeOwnerLocalFitnessFence'),
            ]);
            const allowed = () => current()
                && isKindeAccountLocalFitnessClear('user:' + expected.uid, expected.healthConsentRevision);
            if (!allowed()) throw new KindeCandidateBoundaryError();
            const file = await prepareKindeCandidateRetiredReplicaEvidenceJson({
                expected, stillCurrent: allowed,
            });
            if (!allowed()) throw new KindeCandidateBoundaryError();
            return createKindeCandidatePreparedJson(file, allowed);
        });
    };

    /**
     * Candidate-only explicit restore. The import file is parsed before this
     * entrypoint; its schema/owner/coverage is checked before provisioning.
     * Neither a local commit nor an ambiguous D1 response is a cloud ACK.
     */
    const restoreCandidateBackup = async (backup: unknown): Promise<CandidateRestoreResult> => {
        if (identityOnly || !candidatePreparationEnabled || !canAct()
            || view.phase !== 'consent-confirmed' || !view.principal.emailVerified
            || view.principal.healthConsentRevision < 1) {
            throw new KindeCandidateBoundaryError();
        }
        const session = observed.current;
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const expected = {
            uid: view.principal.uid, fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: view.principal.healthConsentRevision,
        };
        const current = () => viewIsCurrent() && session.stillCurrent();
        return runCandidate(async () => {
            const { restoreKindeCandidateBackup } = await import('../../lib/auth/kindeCandidateRestore');
            if (!current()) throw new KindeCandidateBoundaryError();
            const result = await restoreKindeCandidateBackup({
                backup, expected, stillCurrent: current,
            });
            if (!current()) throw new KindeCandidateBoundaryError();
            return result;
        });
    };

    return {
        prepareCandidateBackup, prepareCandidateRetiredReplicaEvidence, restoreCandidateBackup,
    };
}
