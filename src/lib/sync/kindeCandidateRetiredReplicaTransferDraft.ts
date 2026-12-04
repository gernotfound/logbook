import {
    assertKindeCandidatePreWithdrawalSourcesStable,
} from '../auth/kindeCandidatePreWithdrawalExport';
import { KindeCandidateBoundaryError } from '../auth/kindeCandidateClient';
import { buildRetiredReplicaTransferDraft, stageRetiredReplicaTransferDraft } from './retiredReplicaTransferDraft';
import {
    withVerifiedRetiredReplicaSources, type RetiredReplicaSourcesOptions,
} from './kindeCandidateRetiredReplicaSources';

/** Explicit owner-vault-only escrow; the candidate fitness API remains disabled. */
export async function preserveKindeCandidateRetiredReplicaTransferDraft(
    options: RetiredReplicaSourcesOptions,
): Promise<{ cloudRevision: number; savedRevision: number; pendingOperations: number; conflictingEntities: number }> {
    return withVerifiedRetiredReplicaSources(options, async ({ owner, local, sources, control, catalog, current }) => {
        const draft = buildRetiredReplicaTransferDraft(options.expected.uid, local,
            sources.observed.checkpoint, control, catalog);
        await assertKindeCandidatePreWithdrawalSourcesStable(sources);
        if (!current()) throw new KindeCandidateBoundaryError();
        const savedRevision = await stageRetiredReplicaTransferDraft(owner, local, draft, current);
        if (!current()) throw new KindeCandidateBoundaryError();
        return { cloudRevision: draft.cloudRevision, savedRevision,
            pendingOperations: draft.sourcePending.length, conflictingEntities: draft.selectedConflicts.length };
    });
}
