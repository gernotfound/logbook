import { vi } from 'vitest';
import { confirmed, principal } from './KindeAccountEntryTestFixture';
import { readKindeCandidateIdentity } from '../../lib/auth/kindeCandidateIdentity';
import { readKindeCandidateAccess } from '../../lib/auth/kindeCandidateClient';
import { inspectKindeCandidateReplicaRegistry } from '../../lib/sync/kindeCandidateReplicaRegistry';
import { retireKindeCandidateReplica, recoverKindeCandidateReplicaRetirement } from '../../lib/sync/kindeCandidateReplicaRetirementBridge';
import { inspectKindeCandidatePendingReplicaMutation, cancelKindeCandidatePendingReplicaMutation } from '../../lib/sync/kindeCandidateReplicaCancellationBridge';
import { inspectKindeCandidateOfflineReplicaJournal } from '../../lib/sync/kindeCandidateOfflineReplicaJournal';
import { inspectKindeCandidateRetiredReplicaWithExistingKey } from '../../lib/sync/kindeCandidateRetiredReplicaReadOnly';
import { preserveKindeCandidateRetiredReplicaConflicts } from '../../lib/sync/kindeCandidateRetiredReplicaConflictRecovery';
import { preserveKindeCandidateRetiredReplicaTransferDraft } from '../../lib/sync/kindeCandidateRetiredReplicaTransferDraft';
import { inspectOrChooseKindeCandidateRetiredConflicts } from '../../lib/sync/kindeCandidateRetiredConflictDecisionBridge';
import { recoverKindeCandidateStagedReceipt } from '../../lib/sync/kindeCandidateStagedReceiptRecovery';

export const registry = {
    kind: 'replica-registry-observed' as const,
    control: { uid: principal.uid, revision: 5, fenceEpoch: 1, consentRevision: 1,
        replicas: { s04: { status: 'active' as const, replicaId: 'replica-05', generation: 2,
            leaseUntilMs: 1_800_000_000_000, checkpointAtMs: 1_790_000_000_000,
            lastSeq: 13, checkpointClock: { s04: 13 } } },
    },
};

export function authenticated() {
    vi.mocked(readKindeCandidateIdentity).mockResolvedValue({
        kind: 'email-verified', principal: { ...principal, healthConsentRevision: 1 },
    });
    vi.mocked(readKindeCandidateAccess).mockResolvedValue(confirmed);
    vi.mocked(inspectKindeCandidateReplicaRegistry).mockResolvedValue(registry);
    vi.mocked(retireKindeCandidateReplica).mockResolvedValue('retired');
    vi.mocked(recoverKindeCandidateReplicaRetirement).mockResolvedValue('idle');
    vi.mocked(inspectKindeCandidatePendingReplicaMutation).mockResolvedValue(null);
    vi.mocked(cancelKindeCandidatePendingReplicaMutation).mockResolvedValue('cancelled');
    vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockResolvedValue({ kind: 'no-pending' });
    vi.mocked(inspectKindeCandidateRetiredReplicaWithExistingKey).mockResolvedValue({
        kind: 'baseline-unchanged', pendingOperations: 3, cloudRevision: 5,
    });
    vi.mocked(recoverKindeCandidateStagedReceipt).mockResolvedValue('unconfirmed');
    vi.mocked(preserveKindeCandidateRetiredReplicaConflicts).mockResolvedValue({
        preservedEntities: 1, cloudRevision: 5, automaticCandidates: 1, manualRequired: 0,
    });
    vi.mocked(preserveKindeCandidateRetiredReplicaTransferDraft).mockResolvedValue({
        cloudRevision: 5, savedRevision: 10, pendingOperations: 3, conflictingEntities: 0,
    });
    vi.mocked(inspectOrChooseKindeCandidateRetiredConflicts).mockReset().mockImplementation(async request => ({
        revision: request.selection ? request.selection.expectedRevision + 1 : 9,
        entries: [{ kind: 'nutrition', entityId: '2026-11-13',
            baseline: { docPath: 'nutrition_months/2026-11', value: { weight: 70 }, sync: null },
            device: { docPath: 'nutrition_months/2026-11', value: { weight: 71 }, sync: null },
            cloud: { docPath: 'nutrition_months/2026-11', value: { sleepHours: '08:00' }, sync: null },
        }],
        drafts: [{ kind: 'automatic-candidate', entityKind: 'nutrition', entityId: '2026-11-13',
            docPath: 'nutrition_months/2026-11', value: { weight: 71, sleepHours: '08:00' } }],
        decisions: request.selection?.choice ? [{ ...request.selection.identity, choice: request.selection.choice }] : [],
    }));
}
