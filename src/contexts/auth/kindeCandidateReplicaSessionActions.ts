import { KindeCandidateBoundaryError } from '../../lib/auth/kindeCandidateClient';
import type { prepareKindeCandidateOwner } from '../../lib/sync/kindeCandidateOwnerBootstrap';
import type { KindeSessionActionContext } from './kindeSessionActionContext';

type CandidatePreparationResult = Awaited<ReturnType<typeof prepareKindeCandidateOwner>>;
type CandidateReplicaRegistryResult = Awaited<ReturnType<typeof import('../../lib/sync/kindeCandidateReplicaRegistry').inspectKindeCandidateReplicaRegistry>>;
type CandidateOfflineReplicaJournalResult = Awaited<ReturnType<typeof import('../../lib/sync/kindeCandidateOfflineReplicaJournal').inspectKindeCandidateOfflineReplicaJournal>>;
type CandidateRetiredReplicaPreflightResult = Awaited<ReturnType<typeof import('../../lib/sync/kindeCandidateRetiredReplicaReadOnly').inspectKindeCandidateRetiredReplicaWithExistingKey>>;
type CandidateRetiredConflictPreservationResult = Awaited<ReturnType<typeof import('../../lib/sync/kindeCandidateRetiredReplicaConflictRecovery').preserveKindeCandidateRetiredReplicaConflicts>>;
type CandidateRetiredTransferDraftResult = Awaited<ReturnType<typeof import('../../lib/sync/kindeCandidateRetiredReplicaTransferDraft').preserveKindeCandidateRetiredReplicaTransferDraft>>;
type CandidateRetiredConflictDecisionResult = Awaited<ReturnType<typeof import('../../lib/sync/kindeCandidateRetiredConflictDecisionBridge').inspectOrChooseKindeCandidateRetiredConflicts>>;
type CandidateRetiredConflictSelection = import('../../lib/sync/kindeCandidateRetiredConflictDecisionBridge').RetiredConflictSelection;
type CandidateStagedReceiptResult = Awaited<ReturnType<typeof import('../../lib/sync/kindeCandidateStagedReceiptRecovery').recoverKindeCandidateStagedReceipt>>;
type CandidateRetirementWitness = import('../../lib/sync/kindeCandidateReplicaRetirementBridge').CandidateReplicaRetirementWitness;
type CandidateRetirementOutcome = Awaited<ReturnType<typeof import('../../lib/sync/kindeCandidateReplicaRetirementBridge').retireKindeCandidateReplica>>;
type CandidatePendingMutation = Awaited<ReturnType<typeof import('../../lib/sync/kindeCandidateReplicaCancellationBridge').inspectKindeCandidatePendingReplicaMutation>>;
type CandidateCancellationOutcome = Awaited<ReturnType<typeof import('../../lib/sync/kindeCandidateReplicaCancellationBridge').cancelKindeCandidatePendingReplicaMutation>>;

export function createKindeCandidateReplicaSessionActions(ctx: KindeSessionActionContext) {
    const { view, identityOnly, candidatePreparationEnabled, canAct, viewIsCurrent, observed, runCandidate } = ctx;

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
        const session = observed.current;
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

    /** Read-only membership inspection stays available before a replica claim. */
    const inspectCandidateReplicas = async (): Promise<CandidateReplicaRegistryResult> => {
        if (identityOnly || !candidatePreparationEnabled || !canAct()
            || view.phase !== 'consent-confirmed' || !view.principal.emailVerified
            || view.principal.healthConsentRevision < 1) {
            throw new KindeCandidateBoundaryError();
        }
        const session = observed.current;
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const current = () => viewIsCurrent() && session.stillCurrent();
        const expected = {
            uid: view.principal.uid, fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: view.principal.healthConsentRevision,
        };
        return runCandidate(async () => {
            const { inspectKindeCandidateReplicaRegistry } = await import('../../lib/sync/kindeCandidateReplicaRegistry');
            if (!current()) throw new KindeCandidateBoundaryError();
            const result = await inspectKindeCandidateReplicaRegistry({ expected, stillCurrent: current });
            if (!current()) throw new KindeCandidateBoundaryError();
            return result;
        });
    };

    /** Inspect old offline operations without requesting a replica or acquiring an ADK. */
    const inspectCandidateOfflineReplicaJournal = async (): Promise<CandidateOfflineReplicaJournalResult> => {
        if (identityOnly || !candidatePreparationEnabled || !canAct()
            || view.phase !== 'consent-confirmed' || !view.principal.emailVerified
            || view.principal.healthConsentRevision < 1) throw new KindeCandidateBoundaryError();
        const session = observed.current;
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const current = () => viewIsCurrent() && session.stillCurrent();
        const expected = {
            uid: view.principal.uid, fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: view.principal.healthConsentRevision,
        };
        return runCandidate(async () => {
            const { inspectKindeCandidateOfflineReplicaJournal } = await import('../../lib/sync/kindeCandidateOfflineReplicaJournal');
            if (!current()) throw new KindeCandidateBoundaryError();
            const result = await inspectKindeCandidateOfflineReplicaJournal({ expected, stillCurrent: current });
            if (!current()) throw new KindeCandidateBoundaryError();
            return result;
        });
    };

    /** Read the old journal against an authenticated full D1 scan; no claim, provisioning or ACK. */
    const inspectCandidateRetiredReplicaPreflight = async (): Promise<CandidateRetiredReplicaPreflightResult> => {
        if (identityOnly || !candidatePreparationEnabled || !canAct()
            || view.phase !== 'consent-confirmed' || !view.principal.emailVerified
            || view.principal.healthConsentRevision < 1) throw new KindeCandidateBoundaryError();
        const session = observed.current;
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const current = () => viewIsCurrent() && session.stillCurrent();
        const expected = {
            uid: view.principal.uid, fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: view.principal.healthConsentRevision,
        };
        return runCandidate(async () => {
            const { inspectKindeCandidateRetiredReplicaWithExistingKey } = await import('../../lib/sync/kindeCandidateRetiredReplicaReadOnly');
            if (!current()) throw new KindeCandidateBoundaryError();
            const result = await inspectKindeCandidateRetiredReplicaWithExistingKey({ expected, stillCurrent: current });
            if (!current()) throw new KindeCandidateBoundaryError();
            return result;
        });
    };

    /** Save historical alternatives locally, never a new writer or a cloud ACK. */
    const preserveCandidateRetiredReplicaConflicts = async (): Promise<CandidateRetiredConflictPreservationResult> => {
        if (identityOnly || !candidatePreparationEnabled || !canAct()
            || view.phase !== 'consent-confirmed' || !view.principal.emailVerified
            || view.principal.healthConsentRevision < 1) throw new KindeCandidateBoundaryError();
        const session = observed.current;
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const current = () => viewIsCurrent() && session.stillCurrent();
        const expected = {
            uid: view.principal.uid, fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: view.principal.healthConsentRevision,
        };
        return runCandidate(async () => {
            const { preserveKindeCandidateRetiredReplicaConflicts } =
                await import('../../lib/sync/kindeCandidateRetiredReplicaConflictRecovery');
            if (!current()) throw new KindeCandidateBoundaryError();
            const result = await preserveKindeCandidateRetiredReplicaConflicts({ expected, stillCurrent: current });
            if (!current()) throw new KindeCandidateBoundaryError();
            return result;
        });
    };

    /** Owner-vault-only proposal after authenticated recovery scans; never cloud delivery. */
    const preserveCandidateRetiredReplicaTransferDraft = async (): Promise<CandidateRetiredTransferDraftResult> => {
        if (identityOnly || !candidatePreparationEnabled || !canAct()
            || view.phase !== 'consent-confirmed' || !view.principal.emailVerified
            || view.principal.healthConsentRevision < 1) throw new KindeCandidateBoundaryError();
        const session = observed.current;
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const current = () => viewIsCurrent() && session.stillCurrent();
        const expected = {
            uid: view.principal.uid, fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: view.principal.healthConsentRevision,
        };
        return runCandidate(async () => {
            const { preserveKindeCandidateRetiredReplicaTransferDraft } =
                await import('../../lib/sync/kindeCandidateRetiredReplicaTransferDraft');
            if (!current()) throw new KindeCandidateBoundaryError();
            const result = await preserveKindeCandidateRetiredReplicaTransferDraft({ expected, stillCurrent: current });
            if (!current()) throw new KindeCandidateBoundaryError();
            return result;
        });
    };

    /** Explicit preferences are sealed in the owner vault; never an ACK or a writer grant. */
    const inspectCandidateRetiredConflictDecisions = async (
        selection?: CandidateRetiredConflictSelection,
    ): Promise<CandidateRetiredConflictDecisionResult> => {
        if (identityOnly || !candidatePreparationEnabled || !canAct()
            || view.phase !== 'consent-confirmed' || !view.principal.emailVerified
            || view.principal.healthConsentRevision < 1) throw new KindeCandidateBoundaryError();
        const session = observed.current;
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const current = () => viewIsCurrent() && session.stillCurrent();
        const expected = {
            uid: view.principal.uid, fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: view.principal.healthConsentRevision,
        };
        return runCandidate(async () => {
            const { inspectOrChooseKindeCandidateRetiredConflicts } =
                await import('../../lib/sync/kindeCandidateRetiredConflictDecisionBridge');
            if (!current()) throw new KindeCandidateBoundaryError();
            const result = await inspectOrChooseKindeCandidateRetiredConflicts({
                expected, stillCurrent: current, ...(selection ? { selection } : {}),
            });
            if (!current()) throw new KindeCandidateBoundaryError();
            return result;
        });
    };

    /** Receipt-only recovery cannot create a new writer or re-send an old batch. */
    const recoverCandidateStagedReceipt = async (): Promise<CandidateStagedReceiptResult> => {
        if (identityOnly || !candidatePreparationEnabled || !canAct()
            || view.phase !== 'consent-confirmed' || !view.principal.emailVerified
            || view.principal.healthConsentRevision < 1) throw new KindeCandidateBoundaryError();
        const session = observed.current;
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const current = () => viewIsCurrent() && session.stillCurrent();
        const expected = {
            uid: view.principal.uid, fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: view.principal.healthConsentRevision,
        };
        return runCandidate(async () => {
            const { recoverKindeCandidateStagedReceipt } = await import('../../lib/sync/kindeCandidateStagedReceiptRecovery');
            if (!current()) throw new KindeCandidateBoundaryError();
            const result = await recoverKindeCandidateStagedReceipt({ expected, stillCurrent: current });
            if (!current()) throw new KindeCandidateBoundaryError();
            return result;
        });
    };

    /** Explicit, isolated maintenance only; no public fitness grant or ACK. */
    const manageCandidateReplicaRetirement = async (witness?: CandidateRetirementWitness): Promise<CandidateRetirementOutcome> => {
        if (identityOnly || !candidatePreparationEnabled || !canAct()
            || view.phase !== 'consent-confirmed' || !view.principal.emailVerified
            || view.principal.healthConsentRevision < 1) throw new KindeCandidateBoundaryError();
        const session = observed.current;
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const current = () => viewIsCurrent() && session.stillCurrent();
        const expected = {
            uid: view.principal.uid, fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: view.principal.healthConsentRevision,
        };
        return runCandidate(async () => {
            const bridge = await import('../../lib/sync/kindeCandidateReplicaRetirementBridge');
            if (!current()) throw new KindeCandidateBoundaryError();
            const result = witness
                ? await bridge.retireKindeCandidateReplica({ expected, witness, stillCurrent: current })
                : await bridge.recoverKindeCandidateReplicaRetirement({ expected, stillCurrent: current });
            if (!current()) throw new KindeCandidateBoundaryError();
            return result;
        });
    };

    /** Read or cancel only an already sealed membership intent in the isolated candidate. */
    async function manageCandidateReplicaCancellation(): Promise<CandidatePendingMutation>;
    async function manageCandidateReplicaCancellation(mutationId: string): Promise<CandidateCancellationOutcome>;
    async function manageCandidateReplicaCancellation(mutationId?: string): Promise<CandidatePendingMutation | CandidateCancellationOutcome> {
        if (identityOnly || !candidatePreparationEnabled || !canAct()
            || view.phase !== 'consent-confirmed' || !view.principal.emailVerified
            || view.principal.healthConsentRevision < 1) throw new KindeCandidateBoundaryError();
        const session = observed.current;
        if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
        const current = () => viewIsCurrent() && session.stillCurrent();
        const expected = {
            uid: view.principal.uid, fenceEpoch: view.principal.fenceEpoch,
            healthConsentRevision: view.principal.healthConsentRevision,
        };
        return runCandidate(async () => {
            const bridge = await import('../../lib/sync/kindeCandidateReplicaCancellationBridge');
            if (!current()) throw new KindeCandidateBoundaryError();
            const result = mutationId === undefined
                ? await bridge.inspectKindeCandidatePendingReplicaMutation({ expected, stillCurrent: current })
                : await bridge.cancelKindeCandidatePendingReplicaMutation({ expected, stillCurrent: current, mutationId });
            if (!current()) throw new KindeCandidateBoundaryError();
            return result;
        });
    }

    return {
        prepareCandidateArchive, inspectCandidateReplicas, inspectCandidateOfflineReplicaJournal, inspectCandidateRetiredReplicaPreflight, preserveCandidateRetiredReplicaConflicts, preserveCandidateRetiredReplicaTransferDraft, inspectCandidateRetiredConflictDecisions, recoverCandidateStagedReceipt, manageCandidateReplicaRetirement, manageCandidateReplicaCancellation,
    };
}
