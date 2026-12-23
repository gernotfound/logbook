import { KindeCandidateBoundaryError } from '../../lib/auth/kindeCandidateClient';
import { ACCOUNT_FITNESS_PROTOCOL } from '../../lib/auth/accountFitnessProtocol';
import { requireConsentedKindeCandidateAction, type KindeSessionActionContext } from './kindeSessionActionContext';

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

    /** Adds shared exercises, routines and cycles from an already parsed file. */
    const importCandidateShare = async (file: unknown, confirm: (summary: string) => Promise<boolean>, selectionCurrent: () => boolean) => {
        const { expected, current } = requireConsentedKindeCandidateAction(ctx);
        const allowed = () => current() && selectionCurrent();
        return runCandidate(async () => {
            if (ACCOUNT_FITNESS_PROTOCOL !== 4) throw new KindeCandidateBoundaryError();
            const { importKindeOnlineShare } = await import('../../lib/auth/kindeOnlineFitnessReadiness');
            if (!allowed()) throw new KindeCandidateBoundaryError();
            const result = await importKindeOnlineShare({ file, expected, stillCurrent: allowed, confirm });
            if (!allowed()) throw new KindeCandidateBoundaryError();
            return result;
        });
    };

    return {
        prepareCandidateBackup, importCandidateShare,
        prepareOnlineRecoveryEvidence, prepareOnlineDeviceEvidence,
    };
}
