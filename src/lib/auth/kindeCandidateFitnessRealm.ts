import equal from 'fast-deep-equal';
import { captureKindeCandidateSessionFence, KindeCandidateBoundaryError, type KindeCandidateAccess } from './kindeCandidateClient';
import { withKindeOnlineFitnessReadiness, submitKindeOnlineDomainIntent } from './kindeOnlineFitnessReadiness';
import { assertOnlineLocalArchiveDurable } from '../sync/onlineSessionLocal';
import { inspectOnlineDraftAttempt } from '../sync/onlineSessionRecovery';
import type { OnlineDraftAttempt, OnlineDraftOutcome } from '../sync/onlineDraftAttempt';
import { isKindeSessionDeadlineCurrent, kindeServerNow, type KindeSessionDeadline } from './kindeCandidateSessionDeadline';
import { openKindeCandidateSupplementDraft, type KindeSupplementDraft, type KindeSupplementController, type SupplementIntakeSelection } from './kindeCandidateSupplementDraft';
import { openKindeCandidateMealPortionDraft, type KindeMealPortionDraft, type KindeMealPortionController } from './kindeCandidateMealPortionDraft';
import { openKindeCandidateCustomFoodDraft, type KindeCustomFoodDraft, type KindeCustomFoodController } from './kindeCandidateCustomFoodDraft';
import { openKindeCandidateProfileDraft, type KindeProfileDraft, type KindeProfileController } from './kindeCandidateProfileDraft';
import { openKindeCandidatePlanningDraft, type KindePlanningDraft, type KindePlanningController } from './kindeCandidatePlanningDraft';
import { openKindeCandidateRoutineDraft, type KindeRoutineDraft } from './kindeCandidateRoutineDraft';
import { openKindeCandidateExerciseDraft, type KindeExerciseDraft } from './kindeCandidateExerciseDraft';
import { openKindeCandidateMeasurementDraft, type KindeMeasurementDraft } from './kindeCandidateMeasurementDraft';
import { openKindeCandidateSleepDraft, type KindeSleepDraft } from './kindeCandidateSleepDraft';
import { openKindeCandidateStepsDraft, type KindeStepsDraft } from './kindeCandidateStepsDraft';
import { openKindeCandidateCardioDraft, type KindeCardioDraft } from './kindeCandidateCardioDraft';
import { openKindeCandidateCycleDraft, type KindeCycleDraft } from './kindeCandidateCycleDraft';
import { openKindeCandidateHistoryWorkoutDraft, type KindeHistoryWorkoutDraft } from './kindeCandidateHistoryWorkoutDraft';
import { openKindeCandidateWorkoutDraft, type KindeWorkoutDraft } from './kindeCandidateWorkoutDraft';
import { rememberKindeWorkoutGrant } from './kindeWorkoutGrant';
import { hasStoredCatalogDraft, releaseSettledCatalogDraft,
    type KindeCatalogDraftController, type KindeDraftScope, type KindeDraftWriteGuard, RESUMABLE_DRAFT_KEYS, type SettledCopies } from './kindeCandidateCatalogDraft';
import { openScopedDeviceRecord, type UnreadableDeviceCopy } from '../sync/scopedDeviceRecord';
import { isKindeAccountLocalFitnessClear } from '../sync/kindeOwnerLocalFitnessFence';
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
};

export type KindeCandidateFitnessSnapshot = Readonly<{
    owner: string;
    principal: Readonly<Principal>;
    data: UserData;
    /** Seen with this view: pages must not offer to resume them. */
    settledCopies?: Readonly<SettledCopies>;
}>;

type MutationOutcome = { kind: 'cloud-acknowledged' } | { kind: 'local-only' } | { kind: 'local-pending'; pendingCount: number };
type RealmReadiness = { vault: PersistedVaultControl; revision: number; recoveryGeneration: number; sessionWitness: string };
type SaveStatus = { kind: 'local-pending' | 'cloud-acknowledged'; vault: PersistedVaultControl };
/** Al più una bozza aperta per tipo di editor. */
type DraftControllers = {
    supplement: KindeSupplementController;
    mealPortion: KindeMealPortionController;
    customFood: KindeCustomFoodController;
    profile: KindeProfileController;
    planning: KindePlanningController;
    routine: KindeCatalogDraftController<KindeRoutineDraft>;
    exercise: KindeCatalogDraftController<KindeExerciseDraft>;
    measurement: KindeCatalogDraftController<KindeMeasurementDraft>;
    sleep: KindeCatalogDraftController<KindeSleepDraft>;
    steps: KindeCatalogDraftController<KindeStepsDraft>;
    cardio: KindeCatalogDraftController<KindeCardioDraft>;
    cycle: KindeCatalogDraftController<KindeCycleDraft>;
    workout: KindeCatalogDraftController<KindeWorkoutDraft>;
    historyWorkout: KindeCatalogDraftController<KindeHistoryWorkoutDraft>;
};
type DraftKind = keyof DraftControllers;
type DraftHandle = DraftControllers[DraftKind]['handle'];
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
    saveSupplementDraft: (draft: KindeSupplementDraft) => Promise<DraftSave>;
    saveSupplementIntakeDraft: (draft: KindeSupplementDraft, selection: SupplementIntakeSelection) => Promise<DraftSave>;
    openMealPortionDraft: () => Promise<KindeMealPortionDraft>;
    saveMealPortionDraft: (draft: KindeMealPortionDraft) => Promise<DraftSave>;
    removeMealPortionDraft: (draft: KindeMealPortionDraft) => Promise<DraftSave>;
    openCustomFoodDraft: () => Promise<KindeCustomFoodDraft>;
    saveCustomFoodDraft: (draft: KindeCustomFoodDraft) => Promise<DraftSave>;
    openProfileDraft: () => Promise<KindeProfileDraft>;
    saveProfileDraft: (draft: KindeProfileDraft) => Promise<DraftSave>;
    openPlanningDraft: () => Promise<KindePlanningDraft>;
    savePlanningDraft: (draft: KindePlanningDraft) => Promise<DraftSave>;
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
    /** The workout ended on this device, ready for its one delivery. */
    openWorkoutDraft: () => Promise<KindeWorkoutDraft>;
    saveWorkoutDraft: (draft: KindeWorkoutDraft) => Promise<DraftSave>;
    openHistoryWorkoutDraft: (id?: string) => Promise<KindeHistoryWorkoutDraft>;
    saveHistoryWorkoutDraft: (draft: KindeHistoryWorkoutDraft) => Promise<DraftSave>;
    /** Drops exactly the copy an editor could not read, at the request of its owner. */
    discardUnreadableDraft: (copy: UnreadableDeviceCopy) => Promise<void>;
    close: () => void;
};

/**
 * Public account realm. A Kinde identity alone cannot install a fitness owner
 * or authorize an account writer.
 *
 * Account editors need an online, trusted readiness check. A lost connection
 * suspends new edits; only the already durable journal and drafts survive.
 */
export async function openKindeOnlineFitnessRealm({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: Options): Promise<KindeCandidateFitnessRealm> {
    const principal = { ...expected };
    const owner = userOwner(principal.uid);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    let closed = false;
    let busy = false;
    let visible: KindeCandidateFitnessSnapshot | null = null;
    const drafts: Partial<DraftControllers> = {};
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
            if (current() && isKindeSessionDeadlineCurrent(sessionPermit)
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
    const closeDraft = (kind: DraftKind) => {
        drafts[kind]?.handle.close();
        delete drafts[kind];
    };
    const closeDrafts = () => { for (const kind of Object.keys(drafts) as DraftKind[]) closeDraft(kind); };

    type VerifiedAccess = Pick<Parameters<Parameters<typeof withKindeOnlineFitnessReadiness>[1]>[0],
        'owner' | 'access' | 'snapshot' | 'sessionWitness' | 'isCurrent'>;
    /** Runs inside the verified scope, while its session and vault are held. */
    const describeView = async (ready: VerifiedAccess) => {
        const permit = ready.access.sessionDeadline;
        const vault = readVaultControl(owner);
        if (!ready.isCurrent() || ready.owner !== owner || !permit || !isKindeSessionDeadlineCurrent(permit)
            || ready.access.recoveryGeneration === undefined || vault?.phase !== 'active') throw new KindeCandidateBoundaryError();
        return {
            snapshot: { owner, principal: { ...principal }, data: structuredClone(ready.snapshot.data) },
            permit, localReadiness: { vault, revision: ready.snapshot.revision,
                recoveryGeneration: ready.access.recoveryGeneration, sessionWitness: ready.sessionWitness },
        };
    };
    const connectedSince = (epoch: number) => !offline() && connectionEpoch === epoch;
    const installView = ({ snapshot, permit, localReadiness }: Awaited<ReturnType<typeof describeView>>, epoch: number) => {
        requireCurrent();
        if (!connectedSince(epoch) || !isKindeSessionDeadlineCurrent(permit)
            || !equal(readVaultControl(owner), localReadiness.vault)) throw new KindeCandidateBoundaryError();
        assertNoLocalPurge(owner);
        sessionPermit = permit;
        readiness = localReadiness;
        retainingForeground = false;
        connectionInterrupted = false;
        needsReconciliation = false;
        saveStatus = null;
        visible = snapshot;
        try {
            rememberKindeWorkoutGrant({ ...principal, recoveryGeneration: localReadiness.recoveryGeneration,
                sessionWitness: localReadiness.sessionWitness, deadline: permit, legalConsent: snapshot.data.legalConsent! });
        } catch { /* The open diary does not depend on it: only an offline restart does. */ }
        return structuredClone(snapshot);
    };

    const load = async (reuseVerifiedArchive = false): Promise<KindeCandidateFitnessSnapshot> => {
        requireCurrent();
        if (offline()) throw new KindeCandidateBoundaryError();
        const epoch = connectionEpoch;
        const result = await withKindeOnlineFitnessReadiness({
            ...request, stillCurrent: () => current() && connectedSince(epoch),
        }, describeView, true, reuseVerifiedArchive);
        if (result.kind !== 'ready') throw new KindeCandidateBoundaryError();
        return installView(result.value, epoch);
    };

    // Ordinary same-document foreground is not a new identity generation.
    // Keep only an already permitted, clean view while obtaining a new
    // complete comparison. The old deadline is never
    // extended until the primary, local ciphertext and cloud agree.
    const retainForeground = () => {
        if (busy || !visible || needsReconciliation || saveStatus || !readiness || !viewPermitted()) return false;
        retainingForeground = true;
        return true;
    };
    const revalidateForeground = (): Promise<boolean> => {
        if (foregroundCheck) return foregroundCheck;
        if (!retainForeground()) return Promise.resolve(false);
        const previous = readiness;
        const retainingCurrent = () => viewPermitted() && readiness === previous;
        const task = (async () => {
            try {
                if (!previous) return false;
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
                        || !equal(ready.snapshot.data, visible.data)) return null;
                    return permit;
                // The diary is downloaded again only when the live head has moved.
                }, false, true);
                if (verified.kind !== 'ready' || !verified.value || !retainingCurrent()) return false;
                sessionPermit = verified.value;
                retainingForeground = false;
                return true;
            } catch (error) {
                if (error instanceof KindeCandidateBoundaryError && error.status === 429) throw error;
                if (!retainingCurrent()) return false;
                throw error;
            } finally {
                if (retainingForeground) {
                    // A mismatch or failed proof cannot leave an editor or
                    // snapshot authorized while the observer changes view.
                    sessionPermit = null;
                    visible = null;
                    closeDrafts();
                }
            }
        })();
        foregroundCheck = task;
        const finished = () => { if (foregroundCheck === task) foregroundCheck = null; };
        void task.then(finished, finished);
        return task;
    };

    const draftCurrent = () => viewPermitted() && !needsReconciliation;
    const withVerifiedDraftView = async <T>(visit: (ready: {
        inspectDraftAttempt: (name: string, marker: OnlineDraftAttempt) => Promise<OnlineDraftOutcome>;
    }) => Promise<T>) => {
        const proof = readiness;
        const observed = visible;
        if (!proof || !draftCurrent() || !observed) throw new KindeCandidateBoundaryError();
        const result = await withKindeOnlineFitnessReadiness({ ...request, stillCurrent: draftCurrent }, async ready => {
            if (ready.sessionWitness !== proof.sessionWitness || ready.access.recoveryGeneration !== proof.recoveryGeneration) {
                throw new KindeCandidateBoundaryError();
            }
            if (ready.snapshot.revision !== proof.revision || !equal(ready.snapshot.data, observed.data)) {
                throw new OnlineDraftViewChanged();
            }
            return visit(ready);
        });
        if (result.kind !== 'ready' || !draftCurrent() || readiness !== proof) throw new KindeCandidateBoundaryError();
        return result.value;
    };
    const verifyDraftView = () => withVerifiedDraftView(async () => {});
    const resolveAttempt: KindeDraftScope['resolveAttempt'] = async (name, marker, freshlyLoaded) => {
        if (!freshlyLoaded) return withVerifiedDraftView(ready => ready.inspectDraftAttempt(name, marker));
        const proof = readiness;
        const observed = visible;
        if (!proof || !draftCurrent() || !observed) throw new KindeCandidateBoundaryError();
        // This path follows a complete trusted load, so only
        // read back the exact attempt in the owner vault.
        const grant = await unlockVaultForOwner(owner, () => draftCurrent() && readiness === proof);
        try {
            const result = await inspectOnlineDraftAttempt({ owner, fenceEpoch: principal.fenceEpoch,
                consentRevision: principal.healthConsentRevision, recoveryGeneration: proof.recoveryGeneration,
                sessionWitness: proof.sessionWitness }, name, marker, { revision: proof.revision, data: observed.data });
            if (!draftCurrent() || readiness !== proof || !grant.isCurrent()) throw new KindeCandidateBoundaryError();
            return result;
        } finally { grant.release(); }
    };
    const scope: KindeDraftScope = { owner, revision: principal.healthConsentRevision,
        permitted: draftCurrent, verifyDraftView, resolveAttempt };
    /** A copy already saved online is not an entry left halfway: pages must not offer to resume it. */
    let settledCopies: SettledCopies = {};
    const releaseSettledDrafts = async () => {
        for (const key of RESUMABLE_DRAFT_KEYS) {
            if (!hasStoredCatalogDraft({ owner }, key)) continue;
            try {
                const kept = await releaseSettledCatalogDraft(scope, key);
                if (kept !== null) settledCopies = { ...settledCopies, [key]: kept };
            }
            catch { /* The copy stays, and opening its editor explains the problem. */ }
        }
    };

    if (typeof window !== 'undefined') window.addEventListener('offline', interruptConnection);
    let releaseReloadGuard: () => void;
    try {
        await load();
        await releaseSettledDrafts();

        // Identity-only mode has no fitness realm. Once a realm
        // opens, its owner vault is independent of the guest Zustand session;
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
                    const proof = readiness;
                    if (!proof) throw new KindeCandidateBoundaryError();
                    await assertOnlineLocalArchiveDurable({ owner, fenceEpoch: principal.fenceEpoch,
                        consentRevision: principal.healthConsentRevision, recoveryGeneration: proof.recoveryGeneration,
                        sessionWitness: proof.sessionWitness });
                    if (readiness !== proof) throw new KindeCandidateBoundaryError();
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

    const submit = async (operation: DomainOperationBatch, beforeCommit?: KindeDraftWriteGuard, saved?: () => Promise<void>, shown?: UserData, writtenEarlier?: number) => {
        if (busy || !viewPermitted() || needsReconciliation) throw new KindeCandidateBoundaryError();
        busy = true;
        const writtenAt = writtenEarlier ?? (sessionPermit ? kindeServerNow(sessionPermit) : undefined);
        const legalConsent = visible?.data.legalConsent;
        // The previous plaintext snapshot becomes stale as soon as this
        // operation starts, including when the remote response is lost.
        visible = null;
        try {
            const vaultBeforeSubmit = readVaultControl(owner);
            const epoch = connectionEpoch;
            let result: MutationOutcome;
            const proof = readiness;
            if (!proof) throw new KindeCandidateBoundaryError();
            const delivered = await submitKindeOnlineDomainIntent({
                ...request, stillCurrent: permitted, expectedBase: proof, operation, shown, writtenAt, legalConsent,
                beforeCommit: (record, register) => permitted() && (!beforeCommit || beforeCommit(record, register)),
                confirmed: describeView,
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
            requirePermit();
            // A pending intent is durable but not confirmed. Preserve the
            // editor-only witness until exact cloud ACK (or explicit recovery).
            if (result.kind === 'local-pending') {
                needsReconciliation = true;
                saveStatus = vaultBeforeSubmit?.phase === 'active'
                    ? { kind: result.kind, vault: vaultBeforeSubmit } : null;
            } else {
                try {
                    // The receipt already installed this commit locally, and the
                    // same verified scope described it. Otherwise read again.
                    if (delivered.view && connectedSince(epoch)) installView(delivered.view, epoch);
                    else await load(true);
                    await saved?.();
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

    const openDraft = async <K extends DraftKind>(
        kind: K,
        create: (data: UserData, scope: KindeDraftScope) => Promise<DraftControllers[K]>,
    ): Promise<DraftControllers[K]['handle']> => {
        if (foregroundCheck && !await foregroundCheck) throw new KindeCandidateBoundaryError();
        if (busy || !visible || !viewPermitted()) throw new KindeCandidateBoundaryError();
        busy = true;
        try {
            let opened: DraftControllers[K];
            try {
                opened = await create(visible.data, scope);
            } catch (error) {
                if (!(error instanceof OnlineDraftViewChanged) || !draftCurrent()) throw error;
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
            drafts[kind] = opened;
            return opened.handle;
        } finally { busy = false; }
    };

    const requireDraft = <K extends DraftKind>(kind: K, handle: DraftHandle): DraftControllers[K] => {
        const controller = drafts[kind];
        if (!controller || controller.handle !== handle) throw new KindeCandidateBoundaryError();
        return controller;
    };

    const saveDraft = async (handle: DraftHandle, prepare?: KindeCatalogDraftController<DraftHandle>['prepare']): Promise<DraftSave> => {
        if (foregroundCheck && !await foregroundCheck) throw new KindeCandidateBoundaryError();
        const active = Object.values(drafts).find(draft => draft.handle === handle);
        if (busy || !visible || !viewPermitted() || !active) throw new KindeCandidateBoundaryError();
        // Validation and conflict checks must not close the editor: a rejected
        // prepare leaves the same handle writable so the person can correct it.
        const observed = visible.data;
        const { operation, beforeCommit, clearAfterCommit, sentCopy, verifyConfirmed, shown = observed, writtenAt } =
            (prepare ?? active.prepare)(observed);
        let draftCleared = false;
        try {
            const outcome = await submit(operation, beforeCommit, async () => {
                if (!clearAfterCommit) return;
                try {
                    if (!verifyConfirmed || !await verifyConfirmed()) return;
                    clearAfterCommit(); draftCleared = true;
                }
                catch { /* The business save is durable even if the exact draft cannot be cleared. */ }
            }, shown, writtenAt);
            // Acknowledged, or nothing to change: either way the diary already holds it.
            const kept = outcome.kind !== 'local-pending' && !draftCleared ? sentCopy?.() : undefined;
            if (kept?.raw) settledCopies = { ...settledCopies, [kept.key]: kept.raw };
            return { outcome, draftCleared };
        } finally { closeDrafts(); }
    };

    return {
        isCurrent: () => saveStatus?.kind !== 'cloud-acknowledged' && viewPermitted(),
        isOfflinePendingCurrent,
        isConfirmedRefreshCurrent,
        snapshot: () => viewPermitted() && visible && !needsReconciliation
            ? { ...structuredClone(visible), settledCopies } : null,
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
            try {
                const snapshot = await load();
                await releaseSettledDrafts();
                return snapshot;
            } finally { busy = false; }
        },
        submit: async (operation, verifyBasis) => {
            if (foregroundCheck && !await foregroundCheck) throw new KindeCandidateBoundaryError();
            if (!busy) closeDrafts();
            return submit(operation, verifyBasis ? record => !!record && verifyBasis(record.data) : undefined);
        },
        openSupplementDraft: () => openDraft('supplement', (data, scope) => {
            closeDraft('supplement');
            return openKindeCandidateSupplementDraft(scope, data);
        }),
        saveSupplementDraft: saveDraft,
        saveSupplementIntakeDraft: (draft, selection) => saveDraft(draft,
            data => requireDraft('supplement', draft).prepareIntake(data, selection)),
        openMealPortionDraft: () => openDraft('mealPortion', (data, scope) => {
            closeDraft('mealPortion');
            return openKindeCandidateMealPortionDraft(scope, data);
        }),
        saveMealPortionDraft: saveDraft,
        removeMealPortionDraft: draft => saveDraft(draft, data => requireDraft('mealPortion', draft).prepareRemoval(data)),
        openCustomFoodDraft: () => openDraft('customFood', (data, scope) => {
            closeDraft('customFood');
            return openKindeCandidateCustomFoodDraft(scope, data);
        }),
        saveCustomFoodDraft: saveDraft,
        openProfileDraft: () => openDraft('profile', (data, scope) => {
            closeDraft('profile');
            return openKindeCandidateProfileDraft(scope, data);
        }),
        saveProfileDraft: saveDraft,
        openPlanningDraft: () => openDraft('planning', (data, scope) => {
            closeDraft('planning');
            return openKindeCandidatePlanningDraft(scope, data);
        }),
        savePlanningDraft: saveDraft,
        openRoutineDraft: routineId => openDraft('routine', (data, scope) => {
            const routine = routineId === undefined ? undefined : data.routines?.find(item => item.id === routineId);
            if (routineId !== undefined && !routine) throw new KindeCandidateBoundaryError();
            closeDraft('routine');
            return openKindeCandidateRoutineDraft({ ...scope, routine, routines: data.routines ?? [] });
        }),
        openExerciseDraft: exerciseId => openDraft('exercise', (data, scope) => {
            const exercise = exerciseId === undefined ? undefined : data.library?.find(item => item.id === exerciseId && !item.isDefault);
            if (exerciseId !== undefined && !exercise) throw new KindeCandidateBoundaryError();
            closeDraft('exercise');
            return openKindeCandidateExerciseDraft({ ...scope, exercise, library: data.library ?? [] });
        }),
        openMeasurementDraft: date => openDraft('measurement', (data, scope) => {
            closeDraft('measurement');
            return openKindeCandidateMeasurementDraft({
                ...scope, date, dayAtDate: day => data.nutrition?.[day], profile: data.profile,
            });
        }),
        saveRoutineDraft: saveDraft,
        saveExerciseDraft: saveDraft,
        saveMeasurementDraft: saveDraft,
        openSleepDraft: date => openDraft('sleep', (data, scope) => {
            closeDraft('sleep');
            return openKindeCandidateSleepDraft({
                ...scope, date, dayAtDate: day => data.nutrition?.[day],
            });
        }),
        saveSleepDraft: saveDraft,
        openStepsDraft: date => openDraft('steps', (data, scope) => {
            closeDraft('steps');
            return openKindeCandidateStepsDraft({ ...scope, date, day: data.nutrition?.[date] });
        }),
        saveStepsDraft: saveDraft,
        openCardioDraft: (date, sessionId) => openDraft('cardio', (data, scope) => {
            closeDraft('cardio');
            return openKindeCandidateCardioDraft({ ...scope, date, sessionId, day: data.nutrition?.[date] });
        }),
        saveCardioDraft: saveDraft,
        openCycleDraft: cycleId => openDraft('cycle', (data, scope) => {
            closeDraft('cycle');
            return openKindeCandidateCycleDraft({ ...scope, cycleId, cycles: data.trainingCycles ?? [] });
        }),
        saveCycleDraft: saveDraft,
        openWorkoutDraft: () => openDraft('workout', (data, scope) => {
            closeDraft('workout');
            return openKindeCandidateWorkoutDraft({ ...scope, data });
        }),
        saveWorkoutDraft: saveDraft,
        openHistoryWorkoutDraft: workoutId => openDraft('historyWorkout', (data, scope) => {
            closeDraft('historyWorkout');
            return openKindeCandidateHistoryWorkoutDraft({ ...scope, workoutId, history: data.history });
        }),
        saveHistoryWorkoutDraft: saveDraft,
        discardUnreadableDraft: async ({ name, raw }) => {
            if (foregroundCheck && !await foregroundCheck) throw new KindeCandidateBoundaryError();
            if (busy || !draftCurrent()) throw new KindeCandidateBoundaryError();
            busy = true;
            try {
                const device = await openScopedDeviceRecord(owner, name, draftCurrent);
                try { device.remove(raw); }
                finally { await device.close(); }
            } finally { busy = false; }
        },
    };
}
