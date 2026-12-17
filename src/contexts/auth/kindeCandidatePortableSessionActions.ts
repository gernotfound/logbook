import { KindeCandidateBoundaryError } from '../../lib/auth/kindeCandidateClient';
import { ACCOUNT_FITNESS_PROTOCOL } from '../../lib/auth/accountFitnessProtocol';
import type { restoreKindeCandidateBackup } from '../../lib/auth/kindeCandidateRestore';
import { requireConsentedKindeCandidateAction, type KindeSessionActionContext } from './kindeSessionActionContext';

type CandidateRestoreResult = Awaited<ReturnType<typeof restoreKindeCandidateBackup>>;
type RecoveryOptions = Parameters<typeof import('../../lib/auth/kindeOnlineFitnessReadiness').recoverKindeOnlineSelection>[0];

export function useKindeCandidatePortableSessionActions(ctx: KindeSessionActionContext) {
    const { runCandidate } = ctx;

    /**
     * Candidate-only explicit export. Unlock an already provisioned device
     * vault for this operation, then release the exact grant even on failure.
     * Prepare a blob URL without a synthetic browser-save acknowledgement:
     * the UI must offer a separate, synchronous download gesture.
     */
    const prepareBackup = async (mode: 'portable' | 'separate-evidence' | 'device-evidence'): Promise<{
        url: string; filename: string; isCurrent: () => boolean; dispose: () => void;
    }> => {
        const { expected, current } = requireConsentedKindeCandidateAction(ctx);
        const owner = 'user:' + expected.uid;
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
                const options = { expected, stillCurrent: () => allowed() && grant.isCurrent() };
                let result: { json: string; filename: string };
                if (ACCOUNT_FITNESS_PROTOCOL === 4) {
                    const { prepareKindeOnlinePortableBackupJson, prepareKindeOnlineRecoveryEvidenceJson, prepareKindeOnlineDeviceEvidenceJson } =
                        await import('../../lib/auth/kindeOnlineExport');
                    if (!options.stillCurrent()) throw new KindeCandidateBoundaryError();
                    const prepare = mode === 'portable' ? prepareKindeOnlinePortableBackupJson
                        : mode === 'device-evidence' ? prepareKindeOnlineDeviceEvidenceJson : prepareKindeOnlineRecoveryEvidenceJson;
                    result = await prepare(options);
                } else {
                    if (mode !== 'portable') throw new KindeCandidateBoundaryError();
                    const { prepareKindeCandidatePortableBackupJson } = await import('../../lib/auth/kindeCandidatePortableBackup');
                    if (!options.stillCurrent()) throw new KindeCandidateBoundaryError();
                    result = await prepareKindeCandidatePortableBackupJson(options);
                }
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

    const prepareCandidateBackup = () => prepareBackup('portable');
    const prepareOnlineRecoveryEvidence = () => prepareBackup('separate-evidence');
    const prepareOnlineDeviceEvidence = () => prepareBackup('device-evidence');

    /** Retired-device evidence is optional and never replaces a recovery ACK. */
    const prepareCandidateRetiredReplicaEvidence = async () => {
        if (ACCOUNT_FITNESS_PROTOCOL !== 3) throw new KindeCandidateBoundaryError();
        const { expected, current } = requireConsentedKindeCandidateAction(ctx);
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
    const applyPortableFile = async (backup: unknown, mode: 'restore' | 'merge',
        confirm: (summary: string) => Promise<boolean>, selectionCurrent: () => boolean): Promise<CandidateRestoreResult> => {
        const { expected, current } = requireConsentedKindeCandidateAction(ctx);
        const allowed = () => current() && selectionCurrent();
        return runCandidate(async () => {
            const apply = ACCOUNT_FITNESS_PROTOCOL === 4
                ? await import('../../lib/auth/kindeOnlineFitnessReadiness').then(module =>
                    mode === 'merge' ? module.importKindeOnlineBackup : module.restoreKindeOnlineBackup)
                : await import('../../lib/auth/kindeCandidateRestore').then(module =>
                    mode === 'merge' ? module.importKindeCandidateBackup : module.restoreKindeCandidateBackup);
            if (!allowed()) throw new KindeCandidateBoundaryError();
            const result = await apply({ backup, expected, stillCurrent: allowed, confirm });
            if (!allowed()) throw new KindeCandidateBoundaryError();
            return result;
        });
    };

    const restoreCandidateBackup = (backup: unknown, confirm: (summary: string) => Promise<boolean>, selectionCurrent: () => boolean) =>
        applyPortableFile(backup, 'restore', confirm, selectionCurrent);
    const importCandidateBackup = (backup: unknown, confirm: (summary: string) => Promise<boolean>, selectionCurrent: () => boolean) =>
        applyPortableFile(backup, 'merge', confirm, selectionCurrent);

    const recoverOnlineChanges = async (choose: RecoveryOptions['choose'], selectionCurrent: () => boolean) => {
        if (ACCOUNT_FITNESS_PROTOCOL !== 4) throw new KindeCandidateBoundaryError();
        const { expected, current } = requireConsentedKindeCandidateAction(ctx);
        const allowed = () => current() && selectionCurrent();
        return runCandidate(async () => {
            const { recoverKindeOnlineSelection } = await import('../../lib/auth/kindeOnlineFitnessReadiness');
            if (!allowed()) throw new KindeCandidateBoundaryError();
            const result = await recoverKindeOnlineSelection({ expected, stillCurrent: allowed, choose });
            if (!allowed()) throw new KindeCandidateBoundaryError();
            return result;
        });
    };

    return {
        recoverOnlineChanges, prepareCandidateBackup, prepareCandidateRetiredReplicaEvidence, restoreCandidateBackup, importCandidateBackup,
        prepareOnlineRecoveryEvidence, prepareOnlineDeviceEvidence,
    };
}
