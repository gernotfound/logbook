import {
    assertKindeCandidatePreWithdrawalSourcesStable,
} from '../auth/kindeCandidatePreWithdrawalExport';
import { KindeCandidateBoundaryError } from '../auth/kindeCandidateClient';
import { buildRetiredReplicaConflictCapsule, stageRetiredReplicaConflictCapsule } from './retiredReplicaConflictCapsule';
import { previewRetiredReplicaConflictResolution } from './retiredReplicaConflictResolution';
import {
    withVerifiedRetiredReplicaSources, type RetiredReplicaSourcesOptions,
} from './kindeCandidateRetiredReplicaSources';

/**
 * Candidate-only, explicit preservation of competing versions in the existing
 * encrypted device vault. The cloud scan is authenticated with a pre-existing
 * ADK; this path never provisions a key, selects a winner or sends a commit.
 */
export async function preserveKindeCandidateRetiredReplicaConflicts(
    options: RetiredReplicaSourcesOptions,
): Promise<{ preservedEntities: number; cloudRevision: number;
    automaticCandidates: number; manualRequired: number }> {
    return withVerifiedRetiredReplicaSources(options, async ({ owner, local, sources, control, catalog, current }) => {
        const capsule = buildRetiredReplicaConflictCapsule(options.expected.uid, local,
            sources.observed.checkpoint, control, catalog);
        const drafts = previewRetiredReplicaConflictResolution(capsule);
        await assertKindeCandidatePreWithdrawalSourcesStable(sources);
        if (!current()) throw new KindeCandidateBoundaryError();
        const preservedEntities = await stageRetiredReplicaConflictCapsule(owner, local, capsule, current);
        if (!current()) throw new KindeCandidateBoundaryError();
        return { preservedEntities, cloudRevision: capsule.cloudRevision,
            automaticCandidates: drafts.filter(draft => draft.kind === 'automatic-candidate').length,
            manualRequired: drafts.filter(draft => draft.kind === 'manual-required').length };
    });
}
