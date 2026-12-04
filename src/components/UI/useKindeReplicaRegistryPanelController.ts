import { useEffect, useRef, useState } from 'react';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import type { CloudReplicaControlSnapshot } from '../../lib/sync/cloudReplicaTransport';
import type { CandidateReplicaRetirementWitness } from '../../lib/sync/kindeCandidateReplicaRetirementBridge';
import type { CandidatePendingReplicaMutation } from '../../lib/sync/kindeCandidateReplicaCancellationBridge';

export type KindeReplicaRegistrySession = ReturnType<typeof useKindeAccountSession>;
type Session = KindeReplicaRegistrySession;
type State = { kind: 'idle' | 'loading' | 'unavailable' }
    | { kind: 'observed'; control: CloudReplicaControlSnapshot };
type PendingState = { kind: 'idle' | 'loading' | 'none' | 'unavailable' }
    | { kind: 'observed'; mutation: CandidatePendingReplicaMutation };
type OfflineState = { kind: 'idle' | 'loading' | 'unavailable' }
    | { kind: 'observed'; result: Awaited<ReturnType<Session['inspectCandidateOfflineReplicaJournal']>> };
type RecoveryState = { kind: 'idle' | 'loading' | 'unavailable' }
    | { kind: 'observed'; result: Awaited<ReturnType<Session['inspectCandidateRetiredReplicaPreflight']>> };
type ConflictPreservationState = { kind: 'idle' | 'working' | 'unavailable' }
    | { kind: 'saved'; count: number; revision: number; automatic: number; manual: number };
type TransferDraftState = { kind: 'idle' | 'working' | 'unavailable' }
    | { kind: 'saved'; revision: number; pending: number; conflicts: number };
type ConflictDecisionsState = { kind: 'idle' | 'loading' | 'saving' | 'unavailable' }
    | { kind: 'observed'; result: Awaited<ReturnType<Session['inspectCandidateRetiredConflictDecisions']>> };

export function useKindeReplicaRegistryPanelController(session: Session) {
    const [state, setState] = useState<State>({ kind: 'idle' });
    const [selected, setSelected] = useState<CandidateReplicaRetirementWitness | null>(null);
    const [confirmed, setConfirmed] = useState(false);
    const [maintenance, setMaintenance] = useState<'idle' | 'working' | 'retired' | 'pending' | 'none' | 'unknown'>('idle');
    const [pendingState, setPendingState] = useState<PendingState>({ kind: 'idle' });
    const [cancelConfirmed, setCancelConfirmed] = useState(false);
    const [cancelOutcome, setCancelOutcome] = useState<'idle' | 'working' | 'cancelled' | 'committed' | 'pending' | 'unknown'>('idle');
    const [offlineState, setOfflineState] = useState<OfflineState>({ kind: 'idle' });
    const [recoveryState, setRecoveryState] = useState<RecoveryState>({ kind: 'idle' });
    const [conflictPreservation, setConflictPreservation] = useState<ConflictPreservationState>({ kind: 'idle' });
    const [transferDraft, setTransferDraft] = useState<TransferDraftState>({ kind: 'idle' });
    const [conflictDecisions, setConflictDecisions] = useState<ConflictDecisionsState>({ kind: 'idle' });
    const [conflictIndex, setConflictIndex] = useState(0);
    const [receiptState, setReceiptState] = useState<'idle' | 'working' | 'acknowledged' | 'unconfirmed' | 'none' | 'unknown'>('idle');
    const mounted = useRef(false);
    const running = useRef(false);

    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);


    const clearSelection = () => {
        setSelected(null);
        setConfirmed(false);
    };

    const clearPendingInspection = () => {
        setPendingState({ kind: 'idle' });
        setCancelConfirmed(false);
        setCancelOutcome('idle');
    };

    const clearOfflineInspection = () => {
        setOfflineState({ kind: 'idle' });
        setRecoveryState({ kind: 'idle' });
        setConflictPreservation({ kind: 'idle' });
        setTransferDraft({ kind: 'idle' });
        setConflictDecisions({ kind: 'idle' });
        setReceiptState('idle');
    };

    const resetInspections = () => {
        setState({ kind: 'idle' });
        clearSelection();
        setMaintenance('idle');
        clearPendingInspection();
        clearOfflineInspection();
    };

    const inspect = () => {
        if (running.current || session.busy) return;
        running.current = true;
        resetInspections();
        setState({ kind: 'loading' });
        void session.inspectCandidateReplicas().then(observed => {
            if (mounted.current) setState({ kind: 'observed', control: observed.control });
        }).catch(() => {
            if (mounted.current) setState({ kind: 'unavailable' });
        }).finally(() => { running.current = false; });
    };

    const manage = (witness?: CandidateReplicaRetirementWitness) => {
        if (running.current || session.busy || (witness && !confirmed)) return;
        running.current = true;
        setMaintenance('working');
        clearPendingInspection();
        clearOfflineInspection();
        void session.manageCandidateReplicaRetirement(witness).then(outcome => {
            if (!mounted.current) return;
            // The previously observed registry is no longer an authorization
            // for a second retirement, even if the first response was lost.
            setState({ kind: 'idle' });
            clearSelection();
            setMaintenance(outcome === 'retired' || outcome === 'superseded' ? 'retired'
                : outcome === 'idle' ? 'none' : 'pending');
        }).catch(() => {
            if (!mounted.current) return;
            setState({ kind: 'idle' });
            clearSelection();
            setMaintenance('unknown');
        }).finally(() => { running.current = false; });
    };

    const inspectPending = () => {
        if (running.current || session.busy) return;
        running.current = true;
        resetInspections();
        setPendingState({ kind: 'loading' });
        void session.manageCandidateReplicaCancellation().then(mutation => {
            if (mounted.current) setPendingState(mutation ? { kind: 'observed', mutation } : { kind: 'none' });
        }).catch(() => {
            if (mounted.current) setPendingState({ kind: 'unavailable' });
        }).finally(() => { running.current = false; });
    };

    const cancelPending = () => {
        if (running.current || session.busy || pendingState.kind !== 'observed' || !cancelConfirmed) return;
        running.current = true;
        setPendingState({ kind: 'idle' });
        setCancelConfirmed(false);
        setCancelOutcome('working');
        void session.manageCandidateReplicaCancellation(pendingState.mutation.mutationId).then(outcome => {
            if (mounted.current) setCancelOutcome(outcome === 'cancelled' ? 'cancelled'
                : outcome === 'committed' ? 'committed' : 'pending');
        }).catch(() => {
            if (mounted.current) setCancelOutcome('unknown');
        }).finally(() => { running.current = false; });
    };

    const inspectOffline = () => {
        if (running.current || session.busy) return;
        running.current = true;
        resetInspections();
        setOfflineState({ kind: 'loading' });
        void session.inspectCandidateOfflineReplicaJournal().then(result => {
            if (mounted.current) setOfflineState({ kind: 'observed', result });
        }).catch(() => {
            if (mounted.current) setOfflineState({ kind: 'unavailable' });
        }).finally(() => { running.current = false; });
    };

    const inspectRecovery = () => {
        if (running.current || session.busy || offlineState.kind !== 'observed'
            || offlineState.result.kind !== 'retired-pending') return;
        running.current = true;
        setRecoveryState({ kind: 'loading' });
        // Both encrypted escrows are historical evidence. Only transient states
        // become stale when another cloud observation starts.
        if (conflictPreservation.kind !== 'saved') setConflictPreservation({ kind: 'idle' });
        if (transferDraft.kind !== 'saved') setTransferDraft({ kind: 'idle' });
        setConflictDecisions({ kind: 'idle' });
        void session.inspectCandidateRetiredReplicaPreflight().then(result => {
            if (mounted.current) setRecoveryState({ kind: 'observed', result });
        }).catch(() => {
            if (mounted.current) setRecoveryState({ kind: 'unavailable' });
        }).finally(() => { running.current = false; });
    };

    const preserveConflicts = () => {
        if (running.current || session.busy || recoveryState.kind !== 'observed'
            || recoveryState.result.kind !== 'reconciliation-required'
            || recoveryState.result.reason !== 'cloud-diverged'
            || recoveryState.result.evidence.entitiesWithCompetingVersions === 0) return;
        running.current = true;
        setConflictPreservation({ kind: 'working' });
        void session.preserveCandidateRetiredReplicaConflicts().then(result => {
            if (mounted.current) setConflictPreservation({ kind: 'saved',
                count: result.preservedEntities, revision: result.cloudRevision,
                automatic: result.automaticCandidates, manual: result.manualRequired });
        }).catch(() => {
            if (mounted.current) setConflictPreservation({ kind: 'unavailable' });
        }).finally(() => { running.current = false; });
    };

    const saveTransferDraft = () => {
        if (running.current || session.busy || offlineState.kind !== 'observed'
            || offlineState.result.kind !== 'retired-pending' || recoveryState.kind !== 'observed') return;
        running.current = true;
        setTransferDraft({ kind: 'working' });
        void session.preserveCandidateRetiredReplicaTransferDraft().then(result => {
            if (mounted.current) setTransferDraft({ kind: 'saved', revision: result.cloudRevision,
                pending: result.pendingOperations, conflicts: result.conflictingEntities });
        }).catch(() => {
            if (mounted.current) setTransferDraft({ kind: 'unavailable' });
        }).finally(() => { running.current = false; });
    };

    const inspectDecisions = () => {
        if (running.current || session.busy || offlineState.kind !== 'observed'
            || offlineState.result.kind !== 'retired-pending') return;
        running.current = true;
        setConflictDecisions({ kind: 'loading' });
        void session.inspectCandidateRetiredConflictDecisions().then(result => {
            if (!mounted.current) return;
            setConflictIndex(0);
            setConflictDecisions({ kind: 'observed', result });
        }).catch(() => {
            if (mounted.current) setConflictDecisions({ kind: 'unavailable' });
        }).finally(() => { running.current = false; });
    };

    const chooseConflict = (choice: 'device' | 'cloud' | 'combined' | null) => {
        if (running.current || session.busy || conflictDecisions.kind !== 'observed') return;
        const result = conflictDecisions.result;
        const entry = result.entries[conflictIndex];
        if (!entry) return;
        running.current = true;
        setConflictDecisions({ kind: 'saving' });
        void session.inspectCandidateRetiredConflictDecisions({
            expectedRevision: result.revision,
            identity: { kind: entry.kind, entityId: entry.entityId }, choice,
        }).then(saved => {
            if (mounted.current) setConflictDecisions({ kind: 'observed', result: saved });
        }).catch(() => {
            if (mounted.current) setConflictDecisions({ kind: 'unavailable' });
        }).finally(() => { running.current = false; });
    };

    const recoverReceipt = () => {
        if (running.current || session.busy || offlineState.kind !== 'observed'
            || offlineState.result.kind !== 'transition-pending'
            || offlineState.result.transition !== 'sealed-delivery') return;
        running.current = true;
        setReceiptState('working');
        void session.recoverCandidateStagedReceipt().then(result => {
            if (!mounted.current) return;
            setOfflineState({ kind: 'idle' });
            setReceiptState(result === 'acknowledged' ? 'acknowledged'
                : result === 'unconfirmed' ? 'unconfirmed' : 'none');
        }).catch(() => {
            if (mounted.current) setReceiptState('unknown');
        }).finally(() => { running.current = false; });
    };

    const entries = state.kind === 'observed'
        ? Object.entries(state.control.replicas).sort(([a], [b]) => a.localeCompare(b)) : [];
    const active = entries.filter(([, entry]) => entry.status === 'active').length;
    const disabled = session.busy || state.kind === 'loading' || pendingState.kind === 'loading'
        || offlineState.kind === 'loading'
        || recoveryState.kind === 'loading'
        || conflictPreservation.kind === 'working'
        || transferDraft.kind === 'working'
        || conflictDecisions.kind === 'loading' || conflictDecisions.kind === 'saving'
        || receiptState === 'working'
        || maintenance === 'working' || cancelOutcome === 'working';

    return {
        state, selected, setSelected, confirmed, setConfirmed, maintenance,
        pendingState, setPendingState, cancelConfirmed, setCancelConfirmed, cancelOutcome,
        offlineState, recoveryState, conflictPreservation, transferDraft,
        conflictDecisions, conflictIndex, setConflictIndex, receiptState,
        inspect, manage, inspectPending, cancelPending, inspectOffline,
        inspectRecovery, preserveConflicts, saveTransferDraft,
        inspectDecisions, chooseConflict, recoverReceipt, entries, active, disabled,
    };
}
