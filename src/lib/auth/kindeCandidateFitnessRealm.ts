import equal from 'fast-deep-equal';
import { CloudReplicaTransportError } from '../sync/cloudReplicaTransport';
import { captureKindeCandidateSessionFence, KindeCandidateBoundaryError, observePinnedKindeFitnessAccess, type KindeCandidateAccess } from './kindeCandidateClient';
import { withKindeCandidateLocalReadiness } from './kindeCandidateLocalReadiness';
import { withKindeOnlineFitnessReadiness, submitKindeOnlineDomainIntent } from './kindeOnlineFitnessReadiness';
import { assertOnlineLocalArchiveDurable, inspectOnlineDraftAttempt } from '../sync/onlineSessionLocal';
import { revalidateKindeArchiveProof } from './kindeCandidateReadinessContinuity';
import type { KindeArchiveContinuity } from '../sync/kindeArchiveContinuity';
import { submitKindeCandidateDomainIntent } from './kindeCandidateDomainIntent';
import { isKindeSessionDeadlineCurrent, type KindeSessionDeadline } from './kindeCandidateSessionDeadline';
import { openKindeCandidateSupplementDraft, type KindeSupplementDraft, type KindeSupplementController, type SupplementIntakeSelection, type SupplementRecoveryReview } from './kindeCandidateSupplementDraft';
import { openKindeCandidateMealPortionDraft, type KindeMealPortionDraft, type KindeMealPortionController, type MealPortionRecoveryReview } from './kindeCandidateMealPortionDraft';
import { openKindeCandidateCustomFoodDraft, type KindeCustomFoodDraft, type KindeCustomFoodController, type CustomFoodRecoveryReview } from './kindeCandidateCustomFoodDraft';
import { openKindeCandidateProfileDraft, type KindeProfileDraft, type KindeProfileController, type ProfileRecoverySelection } from './kindeCandidateProfileDraft';
import { openKindeCandidatePlanningDraft, type KindePlanningDraft, type KindePlanningController, type PlanningRecoveryReview } from './kindeCandidatePlanningDraft';
import { openKindeCandidateRoutineDraft, type KindeRoutineDraft } from './kindeCandidateRoutineDraft';
import { openKindeCandidateExerciseDraft, type KindeExerciseDraft } from './kindeCandidateExerciseDraft';
import { openKindeCandidateMeasurementDraft, type KindeMeasurementDraft } from './kindeCandidateMeasurementDraft';
import { openKindeCandidateSleepDraft, type KindeSleepDraft } from './kindeCandidateSleepDraft';
import { openKindeCandidateStepsDraft, type KindeStepsDraft } from './kindeCandidateStepsDraft';
import { openKindeCandidateCardioDraft, type KindeCardioDraft } from './kindeCandidateCardioDraft';
import { openKindeCandidateCycleDraft, type KindeCycleDraft } from './kindeCandidateCycleDraft';
import { openKindeCandidateHistoryWorkoutDraft, type KindeHistoryWorkoutDraft } from './kindeCandidateHistoryWorkoutDraft';
import {
    openKindeCandidateWorkoutDraft, type KindeWorkoutClosure, type KindeWorkoutDraft, type KindeWorkoutOrigin,
} from './kindeCandidateWorkoutDraft';
import type { KindeCatalogDraftController, KindeDraftScope, KindeDraftWriteGuard } from './kindeCandidateCatalogDraft';
import { authenticatedIdentitySource } from '../sync/authenticatedIdentitySource';
import { isKindeAccountLocalFitnessClear } from '../sync/kindeOwnerLocalFitnessFence';
import { readLocal } from '../sync/localArchiveBootstrap';
import { assertNoLocalPurge } from '../sync/localPurgeFence';
import { readVaultControl, unlockVaultForOwner, type PersistedVaultControl } from '../sync/secureArchiveSession';
import { registerKindeCandidateReloadGuard } from '../sync/kindeCandidateReloadFence';
import { userOwner } from '../sync/owner';
import type { DomainOperationBatch } from '../sync/domainOperations';
import type { UserData } from '../../types';

type Principal = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>['principal'];

type Options = {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
    continuity?: KindeArchiveContinuity;
};

export type KindeCandidateFitnessSnapshot = Readonly<{
    owner: string;
    principal: Readonly<Principal>;
    data: UserData;
    recoveryCount?: number;
}>;

type MutationOutcome = Awaited<ReturnType<typeof submitKindeCandidateDomainIntent>> | { kind: 'cloud-acknowledged' };
type RealmReadiness = { vault: PersistedVaultControl } & (
    { protocol: 3; leaseUntilMs: number } |
    { protocol: 4; revision: number; recoveryGeneration: number; sessionWitness: string }
);
type SaveStatus = { kind: 'local-pending' | 'cloud-acknowledged'; vault: PersistedVaultControl };
type DraftHandle = KindeSupplementDraft | KindeMealPortionDraft | KindeCustomFoodDraft | KindeProfileDraft | KindePlanningDraft | KindeRoutineDraft | KindeExerciseDraft | KindeMeasurementDraft
    | KindeSleepDraft | KindeStepsDraft | KindeCardioDraft | KindeCycleDraft | KindeWorkoutDraft | KindeHistoryWorkoutDraft;
type DraftSave = { outcome: MutationOutcome; draftCleared: boolean };
class OnlineDraftViewChanged extends Error {}

export type KindeCandidateFitnessRealm = {
    isCurrent: () => boolean;
    isOfflinePendingCurrent: () => boolean;
    isConfirmedRefreshCurrent: () => boolean;
    snapshot: () => KindeCandidateFitnessSnapshot | null;
    refresh: () => Promise<KindeCandidateFitnessSnapshot>;
    retainForeground: () => boolean;
    revalidateForeground: () => Promise<boolean>;
    submit: (operation: DomainOperationBatch, verifyBasis?: (data: Readonly<UserData>) => boolean) => Promise<MutationOutcome>;
    openSupplementDraft: () => Promise<KindeSupplementDraft>;
    saveSupplementDraft: (draft: KindeSupplementDraft, selection?: SupplementRecoveryReview) => Promise<DraftSave>;
    saveSupplementIntakeDraft: (draft: KindeSupplementDraft, selection: SupplementIntakeSelection) => Promise<DraftSave>;
    openMealPortionDraft: () => Promise<KindeMealPortionDraft>;
    saveMealPortionDraft: (draft: KindeMealPortionDraft, selection?: MealPortionRecoveryReview) => Promise<DraftSave>;
    removeMealPortionDraft: (draft: KindeMealPortionDraft) => Promise<DraftSave>;
    openCustomFoodDraft: () => Promise<KindeCustomFoodDraft>;
    saveCustomFoodDraft: (draft: KindeCustomFoodDraft, selection?: CustomFoodRecoveryReview) => Promise<DraftSave>;
    openProfileDraft: () => Promise<KindeProfileDraft>;
    saveProfileDraft: (draft: KindeProfileDraft, selection?: ProfileRecoverySelection) => Promise<DraftSave>;
    openPlanningDraft: () => Promise<KindePlanningDraft>;
    savePlanningDraft: (draft: KindePlanningDraft, selection?: PlanningRecoveryReview) => Promise<DraftSave>;
    openRoutineDraft: (routineId?: string) => Promise<KindeRoutineDraft>;
    saveRoutineDraft: (draft: KindeRoutineDraft) => Promise<DraftSave>;
    openExerciseDraft: (exerciseId?: string) => Promise<KindeExerciseDraft>;
    saveExerciseDraft: (draft: KindeExerciseDraft) => Promise<DraftSave>;
    openMeasurementDraft: (date: string) => Promise<KindeMeasurementDraft>;
    saveMeasurementDraft: (draft: KindeMeasurementDraft) => Promise<DraftSave>;
    openSleepDraft: (date: string) => Promise<KindeSleepDraft>;
    saveSleepDraft: (draft: KindeSleepDraft) => Promise<DraftSave>;
    openStepsDraft: (date: string) => Promise<KindeStepsDraft>;
    saveStepsDraft: (draft: KindeStepsDraft) => Promise<DraftSave>;
    openCardioDraft: (date: string, sessionId: string | null) => Promise<KindeCardioDraft>;
    saveCardioDraft: (draft: KindeCardioDraft) => Promise<DraftSave>;
    openCycleDraft: (id?: string) => Promise<KindeCycleDraft>;
    saveCycleDraft: (draft: KindeCycleDraft) => Promise<DraftSave>;
    openWorkoutDraft: (origin?: KindeWorkoutOrigin, expectedRaw?: string) => Promise<KindeWorkoutDraft>;
    saveWorkoutDraft: (draft: KindeWorkoutDraft) => Promise<DraftSave>;
    closeWorkoutDraft: (draft: KindeWorkoutDraft, closure: KindeWorkoutClosure) => Promise<DraftSave>;
    openHistoryWorkoutDraft: (id?: string) => Promise<KindeHistoryWorkoutDraft>;
    saveHistoryWorkoutDraft: (draft: KindeHistoryWorkoutDraft) => Promise<DraftSave>;
    close: () => void;
};

/**
 * Candidate React owner boundary, deliberately separate from the legacy
 * Firebase AuthContext and global authenticatedIdentitySource. A Kinde identity
 * alone cannot install an application owner while the legacy store still uses
 * Firebase consent and writer gates.
 *
 * Account editors need an online, trusted readiness check. A lost connection
 * suspends new edits; only the already durable journal and drafts survive.
 */
export function openKindeCandidateFitnessRealm(options: Options): Promise<KindeCandidateFitnessRealm> {
    return openFitnessRealm(options, 3);
}

// Called only by the coordinated replacement path; no public selection from
// cookies, storage or URL. The current app still opens Protocol 3 until cutover.
export function openKindeOnlineFitnessRealm(options: Options): Promise<KindeCandidateFitnessRealm> {
    return openFitnessRealm(options, 4);
}

async function openFitnessRealm({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie, continuity,
}: Options, protocol: 3 | 4): Promise<KindeCandidateFitnessRealm> {
    const principal = { ...expected };
    const owner = userOwner(principal.uid);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    let closed = false;
    let busy = false;
    let visible: KindeCandidateFitnessSnapshot | null = null;
    let supplementDraft: KindeSupplementController | null = null;
    let mealPortionDraft: KindeMealPortionController | null = null;
    let customFoodDraft: KindeCustomFoodController | null = null;
    let profileDraft: KindeProfileController | null = null;
    let planningDraft: KindePlanningController | null = null;
    let routineDraft: KindeCatalogDraftController<KindeRoutineDraft> | null = null;
    let exerciseDraft: KindeCatalogDraftController<KindeExerciseDraft> | null = null;
    let measurementDraft: KindeCatalogDraftController<KindeMeasurementDraft> | null = null;
    let sleepDraft: KindeCatalogDraftController<KindeSleepDraft> | null = null;
    let stepsDraft: KindeCatalogDraftController<KindeStepsDraft> | null = null;
    let cardioDraft: KindeCatalogDraftController<KindeCardioDraft> | null = null;
    let cycleDraft: KindeCatalogDraftController<KindeCycleDraft> | null = null;
    let workoutDraft: Awaited<ReturnType<typeof openKindeCandidateWorkoutDraft>> | null = null;
    let historyWorkoutDraft: KindeCatalogDraftController<KindeHistoryWorkoutDraft> | null = null;
    let needsReconciliation = false;
    let saveStatus: SaveStatus | null = null;
    let sessionPermit: KindeSessionDeadline | null = null;
    let readiness: RealmReadiness | null = null;
    let retainingForeground = false;
    let foregroundCheck: Promise<boolean> | null = null;
    const offline = () => navigator.onLine === false;
    let connectionInterrupted = false;
    let connectionEpoch = 0;
    const interruptConnection = () => {
        connectionInterrupted = true;
        connectionEpoch += 1;
    };
    const detachConnectivity = () => {
        if (typeof window !== 'undefined') window.removeEventListener('offline', interruptConnection);
    };
    const connectedForEdits = () => {
        if (offline()) {
            if (!connectionInterrupted) interruptConnection();
            return false;
        }
        // navigator.onLine is only a negative signal. Coming back online
        // does not restore the old authorization; load must verify it again.
        return !connectionInterrupted;
    };
    const current = () => {
        try {
            return !closed && fence.stillCurrent()
                && !authenticatedIdentitySource.hasReader()
                && isKindeAccountLocalFitnessClear(owner, principal.healthConsentRevision);
        } catch { return false; }
    };
    const requireCurrent = () => {
        if (!current()) throw new KindeCandidateBoundaryError();
    };
    const permitted = () => {
        if (!sessionPermit || !readiness) return false;
        try {
            assertNoLocalPurge(owner);
            if (current() && isKindeSessionDeadlineCurrent(sessionPermit, readiness.protocol === 3 ? readiness.leaseUntilMs : undefined)
                && equal(readVaultControl(owner), readiness.vault)) return true;
        } catch { /* Missing or malformed local control invalidates the permit. */ }
        // Once observed, a broken fence cannot be repaired by restoring
        // browser metadata. Only a new trusted readiness can issue a permit.
        sessionPermit = null;
        return false;
    };
    const requirePermit = () => {
        if (!permitted()) throw new KindeCandidateBoundaryError();
    };
    // Connectivity gates new edits, not the proof of a save that already
    // committed. The latter must remain classifiable across a transport loss.
    const viewPermitted = () => connectedForEdits() && permitted();
    // A verified save can outlive the view. Its status holds no plaintext
    // and is valid only for the session and vault that performed the save.
    const sameSaveScope = (vault: PersistedVaultControl) => {
        try {
            assertNoLocalPurge(owner);
            return permitted() && equal(readVaultControl(owner), vault);
        } catch { return false; }
    };
    const isSaveStatusCurrent = (kind: SaveStatus['kind']) => {
        if (saveStatus?.kind !== kind) return false;
        if (sameSaveScope(saveStatus.vault)) return true;
        saveStatus = null;
        if (kind === 'cloud-acknowledged') sessionPermit = null;
        return false;
    };
    const isOfflinePendingCurrent = () => offline() && isSaveStatusCurrent('local-pending');
    const isConfirmedRefreshCurrent = () => isSaveStatusCurrent('cloud-acknowledged');
    const request = { expected: principal, stillCurrent: current, send, browserCookies };
    const readinessRequest = { ...request, ...(continuity ? { continuity } : {}) };
    const closeDrafts = () => {
        supplementDraft?.handle.close();
        supplementDraft = null;
        mealPortionDraft?.handle.close();
        mealPortionDraft = null;
        customFoodDraft?.handle.close();
        customFoodDraft = null;
        profileDraft?.handle.close();
        profileDraft = null;
        planningDraft?.handle.close();
        planningDraft = null;
        routineDraft?.handle.close();
        exerciseDraft?.handle.close();
        measurementDraft?.handle.close();
        sleepDraft?.handle.close();
        stepsDraft?.handle.close();
        cardioDraft?.handle.close();
        cycleDraft?.handle.close();
        workoutDraft?.handle.close();
        historyWorkoutDraft?.handle.close();
        routineDraft = null;
        exerciseDraft = null;
        measurementDraft = null;
        sleepDraft = null;
        stepsDraft = null;
        cardioDraft = null;
        cycleDraft = null;
        workoutDraft = null;
        historyWorkoutDraft = null;
    };

    const load = async (): Promise<KindeCandidateFitnessSnapshot> => {
        requireCurrent();
        if (offline()) throw new KindeCandidateBoundaryError();
        const epoch = connectionEpoch;
        const onlineAttempt = () => current() && !offline() && connectionEpoch === epoch;
        type Observed = { snapshot: KindeCandidateFitnessSnapshot; permit: KindeSessionDeadline; localReadiness: RealmReadiness | null };
        let observed: Observed;
        if (protocol === 4) {
            const result = await withKindeOnlineFitnessReadiness({
                ...request, stillCurrent: onlineAttempt,
            }, async ready => {
                const permit = ready.access.sessionDeadline;
                const vault = readVaultControl(owner);
                if (!ready.isCurrent() || ready.owner !== owner || !permit || !isKindeSessionDeadlineCurrent(permit)
                    || ready.access.recoveryGeneration === undefined || vault?.phase !== 'active') throw new KindeCandidateBoundaryError();
                return {
                    snapshot: { owner, principal: { ...principal }, data: structuredClone(ready.snapshot.data),
                        recoveryCount: ready.snapshot.recoveryCount },
                    permit, localReadiness: { protocol: 4 as const, vault, revision: ready.snapshot.revision,
                        recoveryGeneration: ready.access.recoveryGeneration, sessionWitness: ready.sessionWitness },
                };
            }, true);
            if (result.kind !== 'ready') throw new KindeCandidateBoundaryError();
            observed = result.value;
        } else {
            observed = await withKindeCandidateLocalReadiness({
                ...readinessRequest, stillCurrent: onlineAttempt,
            }, async ready => {
                if (!ready.isCurrent() || ready.owner !== owner) throw new KindeCandidateBoundaryError();
                const local = ready.local;
                const permit = ready.access.sessionDeadline;
                if (!permit || !isKindeSessionDeadlineCurrent(permit)) throw new KindeCandidateBoundaryError();
                return {
                    snapshot: { owner, principal: { ...principal }, data: structuredClone(local.data) },
                    permit,
                    localReadiness: (() => {
                        const vault = readVaultControl(owner);
                        return vault?.phase === 'active' && local.replica
                            ? { protocol: 3 as const, vault, leaseUntilMs: local.replica.leaseUntilMs } : null;
                    })(),
                };
            });
        }
        const { snapshot, permit, localReadiness } = observed;
        requireCurrent();
        if (!onlineAttempt() || !localReadiness || !isKindeSessionDeadlineCurrent(permit,
            localReadiness.protocol === 3 ? localReadiness.leaseUntilMs : undefined)
            || !equal(readVaultControl(owner), localReadiness.vault)) throw new KindeCandidateBoundaryError();
        assertNoLocalPurge(owner);
        sessionPermit = permit;
        readiness = localReadiness;
        retainingForeground = false;
        connectionInterrupted = false;
        needsReconciliation = false;
        saveStatus = null;
        visible = snapshot;
        return structuredClone(snapshot);
    };

    // Ordinary same-document foreground is not a new identity generation.
    // Keep only an already permitted, clean view while obtaining a new
    // complete comparison. The old deadline (including replica lease) is
    // never extended until the primary, local ciphertext and cloud agree.
    const retainForeground = () => {
        if (busy || !visible || needsReconciliation || saveStatus || !viewPermitted()) return false;
        if (protocol === 3) {
            const proof = continuity?.peek();
            if (!proof || !equal(proof.principal, principal)
                || proof.sessionWitness !== fence.csrfToken || !equal(proof.vault, readiness?.vault)) return false;
        } else if (readiness?.protocol !== 4) return false;
        retainingForeground = true;
        return true;
    };
    const revalidateForeground = (): Promise<boolean> => {
        if (foregroundCheck) return foregroundCheck;
        const proof = protocol === 3 ? continuity?.peek() : undefined;
        if (!retainForeground()) return Promise.resolve(false);
        const previous = readiness;
        const retainingCurrent = () => viewPermitted() && readiness === previous
            && (protocol === 4 || continuity?.peek() === proof);
        const task = (async () => {
            try {
                if (protocol === 4) {
                    if (previous?.protocol !== 4) return false;
                    const verified = await withKindeOnlineFitnessReadiness({
                        ...request, stillCurrent: retainingCurrent,
                    }, async ready => {
                        const vault = readVaultControl(owner);
                        const permit = ready.access.sessionDeadline;
                        if (!ready.isCurrent() || !visible || ready.owner !== owner || !permit
                            || !isKindeSessionDeadlineCurrent(permit) || !equal(vault, previous.vault)
                            || ready.sessionWitness !== previous.sessionWitness
                            || ready.access.recoveryGeneration !== previous.recoveryGeneration
                            || ready.snapshot.revision !== previous.revision
                            || ready.snapshot.recoveryCount !== visible.recoveryCount
                            || !equal(ready.snapshot.data, visible.data)) return null;
                        return permit;
                    });
                    if (verified.kind !== 'ready' || !verified.value || !retainingCurrent()) return false;
                    sessionPermit = verified.value;
                    retainingForeground = false;
                    return true;
                }
                if (!proof) return false;
                // Classify a genuine session/consent change separately from
                // malformed or rate-limited replies; only the former can
                // enter the ordinary blocking identity observer.
                const access = await observePinnedKindeFitnessAccess({ ...request, stillCurrent: retainingCurrent });
                if (access.kind !== 'consent-confirmed' || !retainingCurrent()) return false;
                const verified = await revalidateKindeArchiveProof(proof, {
                    ...request, owner, csrfToken: fence.csrfToken, stillCurrent: retainingCurrent,
                }, async ready => {
                    const vault = readVaultControl(owner);
                    const permit = ready.access.sessionDeadline;
                    const replica = ready.local.replica;
                    if (!ready.isCurrent() || ready.owner !== owner || !visible
                        || !equal(visible.data, ready.local.data)
                        || !vault || vault.phase !== 'active' || !replica || !permit) {
                        return null;
                    }
                    if (!isKindeSessionDeadlineCurrent(permit, replica.leaseUntilMs)) return null;
                    return { permit, localReadiness: { protocol: 3 as const, vault, leaseUntilMs: replica.leaseUntilMs } };
                });
                if (!verified?.value || !retainingCurrent()) return false;
                sessionPermit = verified.value.permit;
                readiness = verified.value.localReadiness;
                retainingForeground = false;
                return true;
            } catch (error) {
                if ((error instanceof KindeCandidateBoundaryError || error instanceof CloudReplicaTransportError)
                    && error.status === 429) throw error;
                if (!retainingCurrent()) return false;
                throw error;
            } finally {
                if (retainingForeground) {
                    // A mismatch or failed proof cannot leave an editor or
                    // snapshot authorized while the observer changes view.
                    sessionPermit = null;
                    visible = null;
                    closeDrafts();
                    if (current() && proof && continuity?.peek() === proof) continuity.clear();
                }
            }
        })();
        foregroundCheck = task;
        const finished = () => { if (foregroundCheck === task) foregroundCheck = null; };
        void task.then(finished, finished);
        return task;
    };

    if (typeof window !== 'undefined') window.addEventListener('offline', interruptConnection);
    let releaseReloadGuard: () => void;
    try {
        await load();

        // The public identity-only entry has no fitness realm. Once the candidate
        // opens, its owner vault is independent of the legacy Zustand session;
        // a PWA reload must prove the archived ciphertext is still readable.
        releaseReloadGuard = registerKindeCandidateReloadGuard({
            current: () => !busy && !closed && permitted(),
            verifyDurable: async () => {
                const vault = readVaultControl(owner);
                if (!vault || vault.phase !== 'active') throw new KindeCandidateBoundaryError();
                // The realm intentionally does not retain the device DEK after an
                // operation. Reopen it locally for this read-only check, including
                // offline, and release exactly this temporary capability.
                const grant = await unlockVaultForOwner(owner, () => !busy && !closed && permitted());
                try {
                    if (protocol === 4) {
                        const proof = readiness;
                        if (proof?.protocol !== 4) throw new KindeCandidateBoundaryError();
                        await assertOnlineLocalArchiveDurable({ owner, fenceEpoch: principal.fenceEpoch,
                            consentRevision: principal.healthConsentRevision, recoveryGeneration: proof.recoveryGeneration,
                            sessionWitness: proof.sessionWitness });
                        if (readiness !== proof) throw new KindeCandidateBoundaryError();
                    } else {
                        const saved = await readLocal(owner);
                        if (!saved || saved.owner !== owner || saved.consentRevision !== principal.healthConsentRevision) {
                            throw new KindeCandidateBoundaryError();
                        }
                    }
                    if (!equal(vault, readVaultControl(owner)) || closed || busy
                        || !permitted() || !grant.isCurrent()) throw new KindeCandidateBoundaryError();
                } finally { grant.release(); }
            },
        });
    } catch (error) {
        detachConnectivity();
        closed = true;
        visible = null;
        sessionPermit = null;
        throw error;
    }

    const submit = async (operation: DomainOperationBatch, beforeCommit?: KindeDraftWriteGuard, saved?: () => Promise<void>) => {
        if (busy || !viewPermitted() || needsReconciliation) throw new KindeCandidateBoundaryError();
        busy = true;
        continuity?.clear();
        // The previous plaintext snapshot becomes stale as soon as this
        // operation starts, including when the remote response is lost.
        visible = null;
        try {
            const vaultBeforeSubmit = readVaultControl(owner);
            let result: MutationOutcome;
            if (protocol === 4) {
                const proof = readiness;
                if (proof?.protocol !== 4) throw new KindeCandidateBoundaryError();
                const delivered = await submitKindeOnlineDomainIntent({
                    ...request, stillCurrent: permitted, expectedBase: proof, operation,
                    beforeCommit: (record, register) => viewPermitted() && (!beforeCommit || beforeCommit(record, register)),
                });
                if (delivered.kind === 'acknowledged' || delivered.kind === 'acknowledged-refresh-required') result = { kind: 'cloud-acknowledged' };
                else if (delivered.kind === 'unchanged') result = { kind: 'local-only' };
                else if (delivered.kind === 'pending') result = { kind: 'local-pending', pendingCount: 1 };
                else {
                    // A previous pending save or a recovery-only/refresh-required
                    // outcome cannot clear this draft or grant a new editable view.
                    needsReconciliation = true;
                    throw new KindeCandidateBoundaryError();
                }
            } else {
                result = await submitKindeCandidateDomainIntent({
                    ...request, stillCurrent: permitted, operation,
                    // Recheck at the atomic local commit, not only before its awaits.
                    beforeCommit: record => viewPermitted() && (!beforeCommit || beforeCommit(record)),
                });
            }
            requirePermit();
            // A P4 pending intent is durable but not confirmed. Preserve the
            // editor-only witness until exact cloud ACK (or explicit recovery).
            if (protocol !== 4) await saved?.();
            if (result.kind === 'local-pending') {
                needsReconciliation = true;
                saveStatus = vaultBeforeSubmit?.phase === 'active'
                    ? { kind: result.kind, vault: vaultBeforeSubmit } : null;
            } else {
                try {
                    await load();
                    if (protocol === 4) await saved?.();
                } catch {
                    visible = null;
                    // The writer verified the exact receipt. A newer head may
                    // still require local reconciliation; neither failed
                    // hydration nor its pending marker negates the receipt.
                    if (result.kind === 'cloud-acknowledged'
                        && vaultBeforeSubmit?.phase === 'active' && sameSaveScope(vaultBeforeSubmit)) {
                        needsReconciliation = true;
                        saveStatus = { kind: result.kind, vault: vaultBeforeSubmit };
                        return result;
                    }
                    sessionPermit = null;
                }
            }
            requirePermit();
            return result;
        } finally {
            busy = false;
        }
    };

    const openDraft = async <C extends KindeCatalogDraftController<DraftHandle>>(
        create: (data: UserData, scope: KindeDraftScope) => Promise<C>,
        register: (controller: C) => void,
    ): Promise<C['handle']> => {
        if (foregroundCheck && !await foregroundCheck) throw new KindeCandidateBoundaryError();
        if (busy || !visible || !viewPermitted()) throw new KindeCandidateBoundaryError();
        busy = true;
        try {
            const draftCurrent = () => viewPermitted() && !needsReconciliation;
            const scope: KindeDraftScope = { owner, revision: principal.healthConsentRevision, permitted: draftCurrent };
            if (protocol === 4) scope.resolveAttempt = async (name, marker, freshlyLoaded) => {
                const proof = readiness;
                if (proof?.protocol !== 4 || !draftCurrent()) throw new KindeCandidateBoundaryError();
                const observed = visible;
                if (!observed) throw new KindeCandidateBoundaryError();
                if (freshlyLoaded) {
                    // Cleanup runs just after a complete trusted load; do not
                    // repeat its cloud scan. Any competing local revision fails closed.
                    const grant = await unlockVaultForOwner(owner, () => draftCurrent() && readiness === proof);
                    try {
                        const result = await inspectOnlineDraftAttempt({ owner, fenceEpoch: principal.fenceEpoch,
                            consentRevision: principal.healthConsentRevision, recoveryGeneration: proof.recoveryGeneration,
                            sessionWitness: proof.sessionWitness }, name, marker, { revision: proof.revision, data: observed.data });
                        if (!draftCurrent() || readiness !== proof || !grant.isCurrent()) throw new KindeCandidateBoundaryError();
                        return result;
                    } finally { grant.release(); }
                }
                const result = await withKindeOnlineFitnessReadiness({ ...request, stillCurrent: draftCurrent }, async ready => {
                    if (ready.sessionWitness !== proof.sessionWitness || ready.access.recoveryGeneration !== proof.recoveryGeneration) {
                        throw new KindeCandidateBoundaryError();
                    }
                    if (ready.snapshot.revision !== proof.revision || !equal(ready.snapshot.data, observed.data)) {
                        // The initializer was built from the older visible data.
                        // Never clear a draft and then initialize from that data.
                        throw new OnlineDraftViewChanged();
                    }
                    return ready.inspectDraftAttempt(name, marker);
                });
                if (result.kind !== 'ready' || !draftCurrent() || readiness !== proof) throw new KindeCandidateBoundaryError();
                return result.value;
            };
            let opened: C;
            try {
                opened = await create(visible.data, scope);
            } catch (error) {
                if (!(error instanceof OnlineDraftViewChanged) || protocol !== 4 || !draftCurrent()) throw error;
                // No device cleanup occurred before the mismatch. Retry the
                // open once on a freshly verified same-session view; this is
                // not a rebase or a retry of the original business intent.
                const refreshed = await load();
                if (!draftCurrent()) throw new KindeCandidateBoundaryError();
                opened = await create(refreshed.data, scope);
            }
            if (!draftCurrent()) {
                opened.handle.close();
                throw new KindeCandidateBoundaryError();
            }
            register(opened);
            return opened.handle;
        } finally { busy = false; }
    };

    const verifyDatedDraftEffect = (permitted: () => boolean) => protocol === 4
        ? async (check: (data: UserData) => boolean): Promise<boolean> => {
            const proof = readiness;
            const observed = visible;
            if (proof?.protocol !== 4 || !observed || !permitted()) return false;
            const checked = await withKindeOnlineFitnessReadiness({
                ...request, stillCurrent: permitted,
            }, async ready => ready.sessionWitness === proof.sessionWitness &&
                ready.access.recoveryGeneration === proof.recoveryGeneration &&
                ready.snapshot.revision === proof.revision &&
                equal(ready.snapshot.data, observed.data) && check(ready.snapshot.data));
            return checked.kind === 'ready' && checked.value && readiness === proof && permitted();
        } : undefined;

    const requireDraft = <C extends KindeCatalogDraftController<DraftHandle>>(controller: C | null, handle: DraftHandle): C => {
        if (!controller || controller.handle !== handle) throw new KindeCandidateBoundaryError();
        return controller;
    };

    const saveDraft = async (handle: DraftHandle, prepare?: KindeCatalogDraftController<DraftHandle>['prepare']): Promise<DraftSave> => {
        if (foregroundCheck && !await foregroundCheck) throw new KindeCandidateBoundaryError();
        const active = [supplementDraft, mealPortionDraft, customFoodDraft, profileDraft, planningDraft, routineDraft, exerciseDraft, measurementDraft, sleepDraft, stepsDraft, cardioDraft, cycleDraft,
            workoutDraft, historyWorkoutDraft]
            .find(draft => draft?.handle === handle);
        if (busy || !visible || !viewPermitted() || !active) throw new KindeCandidateBoundaryError();
        const prepared = (prepare ?? active.prepare)(visible.data);
        const { operation, beforeCommit, clearAfterCommit, verifyConfirmed } = prepared;
        let draftCleared = false;
        try {
            const outcome = await submit(operation, beforeCommit, async () => {
                if (!clearAfterCommit) return;
                try {
                    if (protocol === 4 && (!verifyConfirmed || !await verifyConfirmed())) return;
                    clearAfterCommit(); draftCleared = true;
                }
                catch { /* The business save is durable even if the exact draft cannot be cleared. */ }
            });
            return { outcome, draftCleared };
        } finally { closeDrafts(); }
    };

    return {
        isCurrent: () => saveStatus?.kind !== 'cloud-acknowledged' && viewPermitted(),
        isOfflinePendingCurrent,
        isConfirmedRefreshCurrent,
        snapshot: () => viewPermitted() && visible && !needsReconciliation
            ? structuredClone(visible) : null,
        close: () => {
            closed = true;
            detachConnectivity();
            releaseReloadGuard();
            closeDrafts();
            visible = null;
            saveStatus = null;
            sessionPermit = null;
        },
        retainForeground,
        revalidateForeground,
        refresh: async () => {
            if (foregroundCheck && !await foregroundCheck) throw new KindeCandidateBoundaryError();
            if (busy || offline()) throw new KindeCandidateBoundaryError();
            requireCurrent();
            closeDrafts();
            busy = true;
            visible = null;
            saveStatus = null;
            sessionPermit = null;
            try { return await load(); }
            finally { busy = false; }
        },
        submit: async (operation, verifyBasis) => {
            if (foregroundCheck && !await foregroundCheck) throw new KindeCandidateBoundaryError();
            if (!busy) closeDrafts();
            return submit(operation, verifyBasis ? record => !!record && verifyBasis(record.data) : undefined);
        },
        openSupplementDraft: () => {
            if (protocol !== 4) throw new KindeCandidateBoundaryError();
            return openDraft((data, scope) => {
                supplementDraft?.handle.close();
                supplementDraft = null;
                return openKindeCandidateSupplementDraft(scope, data);
            }, draft => { supplementDraft = draft; });
        },
        saveSupplementDraft: (draft, selection) => saveDraft(draft, selection
            ? data => requireDraft(supplementDraft, draft).prepareRecovery(data, selection) : undefined),
        saveSupplementIntakeDraft: (draft, selection) => saveDraft(draft,
            data => requireDraft(supplementDraft, draft).prepareIntake(data, selection)),
        openMealPortionDraft: () => {
            if (protocol !== 4) throw new KindeCandidateBoundaryError();
            return openDraft((data, scope) => {
                mealPortionDraft?.handle.close();
                mealPortionDraft = null;
                return openKindeCandidateMealPortionDraft(scope, data);
            }, draft => { mealPortionDraft = draft; });
        },
        saveMealPortionDraft: (draft, selection) => saveDraft(draft, selection
            ? data => requireDraft(mealPortionDraft, draft).prepareRecovery(data, selection) : undefined),
        removeMealPortionDraft: draft => saveDraft(draft, data => requireDraft(mealPortionDraft, draft).prepareRemoval(data)),
        openCustomFoodDraft: () => {
            if (protocol !== 4) throw new KindeCandidateBoundaryError();
            return openDraft((data, scope) => {
                customFoodDraft?.handle.close();
                customFoodDraft = null;
                return openKindeCandidateCustomFoodDraft(scope, data);
            }, draft => { customFoodDraft = draft; });
        },
        saveCustomFoodDraft: (draft, selection) => saveDraft(draft, selection
            ? data => requireDraft(customFoodDraft, draft).prepareRecovery(data, selection) : undefined),
        openProfileDraft: () => {
            if (protocol !== 4) throw new KindeCandidateBoundaryError();
            return openDraft((data, scope) => {
                profileDraft?.handle.close();
                profileDraft = null;
                return openKindeCandidateProfileDraft(scope, data);
            }, draft => { profileDraft = draft; });
        },
        saveProfileDraft: (draft, selection) => saveDraft(draft, selection
            ? data => requireDraft(profileDraft, draft).prepareRecovery(data, selection) : undefined),
        openPlanningDraft: () => {
            if (protocol !== 4) throw new KindeCandidateBoundaryError();
            return openDraft((data, scope) => {
                planningDraft?.handle.close();
                planningDraft = null;
                return openKindeCandidatePlanningDraft(scope, data);
            }, draft => { planningDraft = draft; });
        },
        savePlanningDraft: (draft, selection) => saveDraft(draft, selection
            ? data => requireDraft(planningDraft, draft).prepareRecovery(data, selection) : undefined),
        openRoutineDraft: routineId => openDraft((data, scope) => {
            const routine = routineId === undefined ? undefined : data.routines?.find(item => item.id === routineId);
            if (routineId !== undefined && !routine) throw new KindeCandidateBoundaryError();
            routineDraft?.handle.close();
            routineDraft = null;
            return openKindeCandidateRoutineDraft({ ...scope, routine });
        }, draft => { routineDraft = draft; }),
        openExerciseDraft: exerciseId => openDraft((data, scope) => {
            const exercise = exerciseId === undefined ? undefined : data.library?.find(item => item.id === exerciseId && !item.isDefault);
            if (exerciseId !== undefined && !exercise) throw new KindeCandidateBoundaryError();
            exerciseDraft?.handle.close();
            exerciseDraft = null;
            return openKindeCandidateExerciseDraft({ ...scope, exercise });
        }, draft => { exerciseDraft = draft; }),
        openMeasurementDraft: date => openDraft((data, scope) => {
            measurementDraft?.handle.close();
            measurementDraft = null;
            return openKindeCandidateMeasurementDraft({
                ...scope, date, day: data.nutrition?.[date], profile: data.profile, nutrition: data.nutrition,
                verifyEquivalent: verifyDatedDraftEffect(scope.permitted),
            });
        }, draft => { measurementDraft = draft; }),
        saveRoutineDraft: saveDraft,
        saveExerciseDraft: saveDraft,
        saveMeasurementDraft: saveDraft,
        openSleepDraft: date => openDraft((data, scope) => {
            sleepDraft?.handle.close();
            sleepDraft = null;
            return openKindeCandidateSleepDraft({
                ...scope, date, day: data.nutrition?.[date], nutrition: data.nutrition,
                verifyEquivalent: verifyDatedDraftEffect(scope.permitted),
            });
        }, draft => { sleepDraft = draft; }),
        saveSleepDraft: saveDraft,
        openStepsDraft: date => openDraft((data, scope) => {
            stepsDraft?.handle.close();
            stepsDraft = null;
            return openKindeCandidateStepsDraft({ ...scope, date, day: data.nutrition?.[date],
                verifyEquivalent: verifyDatedDraftEffect(scope.permitted) });
        }, draft => { stepsDraft = draft; }),
        saveStepsDraft: saveDraft,
        openCardioDraft: (date, sessionId) => openDraft((data, scope) => {
            cardioDraft?.handle.close();
            cardioDraft = null;
            return openKindeCandidateCardioDraft({ ...scope, date, sessionId, day: data.nutrition?.[date],
                verifyEquivalent: verifyDatedDraftEffect(scope.permitted) });
        }, draft => { cardioDraft = draft; }),
        saveCardioDraft: saveDraft,
        openCycleDraft: cycleId => openDraft((data, scope) => {
            cycleDraft?.handle.close();
            cycleDraft = null;
            return openKindeCandidateCycleDraft({ ...scope, cycleId, cycles: data.trainingCycles ?? [] });
        }, draft => { cycleDraft = draft; }),
        saveCycleDraft: saveDraft,
        openWorkoutDraft: (origin, expectedRaw) => openDraft((data, scope) => {
            workoutDraft?.handle.close();
            workoutDraft = null;
            return openKindeCandidateWorkoutDraft({ ...scope, origin, data, expectedRaw });
        }, draft => { workoutDraft = draft; }),
        saveWorkoutDraft: saveDraft,
        closeWorkoutDraft: (draft, closure) => saveDraft(draft, data => requireDraft(workoutDraft, draft).prepare(data, closure)),
        openHistoryWorkoutDraft: workoutId => openDraft((data, scope) => {
            historyWorkoutDraft?.handle.close();
            historyWorkoutDraft = null;
            return openKindeCandidateHistoryWorkoutDraft({ ...scope, workoutId, history: data.history });
        }, draft => { historyWorkoutDraft = draft; }),
        saveHistoryWorkoutDraft: saveDraft,
    };
}
