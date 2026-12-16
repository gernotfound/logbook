import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { KindeCandidateBoundaryError } from '../../lib/auth/kindeCandidateClient';
import { CloudReplicaTransportError } from '../../lib/sync/cloudReplicaTransport';
import { KindeDraftConflictError } from '../../lib/auth/kindeCandidateCatalogDraft';
import {
    openKindeCandidateFitnessRealm, openKindeOnlineFitnessRealm,
    type KindeCandidateFitnessRealm,
    type KindeCandidateFitnessSnapshot,
} from '../../lib/auth/kindeCandidateFitnessRealm';
import type { DomainOperationBatch } from '../../lib/sync/domainOperations';
import type { UserData } from '../../types';
import type { KindeSupplementDraft, SupplementIntakeSelection, SupplementRecoveryReview } from '../../lib/auth/kindeCandidateSupplementDraft';
import type { KindeMealPortionDraft, MealPortionRecoveryReview } from '../../lib/auth/kindeCandidateMealPortionDraft';
import type { KindeCustomFoodDraft, CustomFoodRecoveryReview } from '../../lib/auth/kindeCandidateCustomFoodDraft';
import type { KindeProfileDraft, ProfileRecoverySelection } from '../../lib/auth/kindeCandidateProfileDraft';
import type { KindePlanningDraft, PlanningRecoveryReview } from '../../lib/auth/kindeCandidatePlanningDraft';
import type { KindeRoutineDraft } from '../../lib/auth/kindeCandidateRoutineDraft';
import type { KindeExerciseDraft } from '../../lib/auth/kindeCandidateExerciseDraft';
import type { KindeMeasurementDraft, MeasurementRecoveryReview } from '../../lib/auth/kindeCandidateMeasurementDraft';
import type { KindeSleepDraft } from '../../lib/auth/kindeCandidateSleepDraft';
import type { KindeStepsDraft } from '../../lib/auth/kindeCandidateStepsDraft';
import type { KindeCardioDraft } from '../../lib/auth/kindeCandidateCardioDraft';
import type { KindeCycleDraft } from '../../lib/auth/kindeCandidateCycleDraft';
import type { KindeWorkoutClosure, KindeWorkoutDraft, KindeWorkoutOrigin } from '../../lib/auth/kindeCandidateWorkoutDraft';
import type { KindeHistoryWorkoutDraft } from '../../lib/auth/kindeCandidateHistoryWorkoutDraft';
import type { useKindeAccountSession } from './useKindeAccountSession';
import type { KindeArchiveContinuity } from '../../lib/sync/kindeArchiveContinuity';
import { accountFitnessProtocol } from '../../lib/auth/accountFitnessProtocol';
import { requiresKindeStorageRecheck } from '../../lib/auth/kindeBrowserLifecycle';

type Session = ReturnType<typeof useKindeAccountSession>;
type ObserverView = Session['view'];
type State =
    | { phase: 'closed' }
    | { phase: 'opening' | 'unavailable' | 'suspended' | 'recheck-required' | 'offline-pending' | 'refresh-required'; view: ObserverView }
    | { phase: 'ready'; view: ObserverView; snapshot: KindeCandidateFitnessSnapshot; hasPendingJournal: boolean };

const isOffline = () => navigator.onLine === false;
const CLOSED: State = { phase: 'closed' };

/** A discarded observation is not a failure of the replacement session. */
export class KindeCandidateFitnessInterruptedError extends KindeCandidateBoundaryError {}

/**
 * Bounded account realm lifecycle. The public diary may request open()
 * automatically after its entry gates; isolated callers request it explicitly.
 * A verified same-document foreground can keep its bounded view; a changed
 * generation, cookie, page cache or cross-tab invalidation still discards it.
 * The hook itself never starts
 * an operation from an effect or installs the guest/legacy identity reader.
 */
export function useKindeCandidateFitnessLifecycle({
    session, enabled = false, continuity,
}: { session: Session; enabled?: boolean; continuity?: KindeArchiveContinuity }) {
    const [state, setState] = useState<State>(CLOSED);
    const latestView = useRef(session.view);
    const mounted = useRef(false);
    const generation = useRef(0);
    const busy = useRef(false);
    const saving = useRef(false);
    const editEpoch = useRef(0);
    const realm = useRef<KindeCandidateFitnessRealm | null>(null);

    const discard = useCallback((passive: boolean) => {
        generation.current += 1;
        realm.current?.close();
        realm.current = null;
        setState(previous => passive && previous.phase !== 'closed'
            ? { phase: 'suspended', view: previous.view } : CLOSED);
    }, []);
    const suspend = useCallback(() => discard(false), [discard]);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            generation.current += 1;
            realm.current?.close();
            realm.current = null;
        };
    }, []);

    useEffect(() => {
        // Keep imperative generation/cookie callbacks synchronized with the
        // committed React view. Render itself never reads mutable refs.
        latestView.current = session.view;
        const token = ++generation.current;
        realm.current?.close();
        realm.current = null;
        // The old view is already hidden synchronously by the returned
        // immutable view identity; clear its retained plaintext after commit.
        queueMicrotask(() => {
            if (mounted.current && generation.current === token) {
                setState(previous => previous.phase !== 'closed'
                    && (!enabled || previous.view !== session.view) ? CLOSED : previous);
            }
        });
    }, [session.view, enabled]);

    const registerForegroundContinuity = session.registerForegroundContinuity;
    useEffect(() => {
        if (!enabled || !continuity || !registerForegroundContinuity) return;
        const view = session.view;
        return registerForegroundContinuity({
            view,
            retain: () => !busy.current && latestView.current === view
                && realm.current?.retainForeground() === true,
            verify: async () => {
                const active = realm.current;
                if (!active || latestView.current !== view) return false;
                try {
                    const retained = await active.revalidateForeground();
                    if (realm.current !== active || latestView.current !== view) return false;
                    if (!retained) discard(true);
                    return retained;
                } catch (error) {
                    if (realm.current !== active || latestView.current !== view) return false;
                    discard(true);
                    throw error;
                }
            },
        });
    }, [continuity, enabled, session.view, registerForegroundContinuity, discard]);

    useEffect(() => {
        const onSuspend = () => {
            if (realm.current || busy.current) discard(true);
        };
        const managedForeground = !!continuity && typeof registerForegroundContinuity === 'function';
        const retainOrdinaryForeground = () => managedForeground
            && !busy.current && realm.current?.retainForeground() === true;
        const onVisibility = () => {
            if (document.visibilityState === 'hidden') {
                if (!retainOrdinaryForeground()) onSuspend();
            } else if (managedForeground) checkRetainedView();
        };
        const onPageHide = (event: PageTransitionEvent) => {
            // Commit removal of the fitness UI before the document is frozen,
            // even if visibilitychange already queued a deferred suspend.
            if (enabled && event.persisted) flushSync(() => discard(true));
        };
        const onFreeze = () => {
            if (enabled && (realm.current || busy.current)) flushSync(() => discard(true));
        };
        const checkRetainedView = () => {
            if (isOffline()) { onOffline(); return; }
            const active = realm.current;
            if (!busy.current && active && !active.isCurrent()
                && !active.isOfflinePendingCurrent() && !active.isConfirmedRefreshCurrent()) suspend();
        };
        const onFocus = () => {
            if (isOffline()) onSuspend();
            else if (managedForeground) checkRetainedView();
            else onSuspend();
        };
        const onOffline = () => {
            const active = realm.current;
            // An in-flight save owns the durability proof until it settles.
            // It already hides editors, and its commit checks connectivity.
            if (saving.current) return;
            if (active && (active.isOfflinePendingCurrent() || active.isConfirmedRefreshCurrent())) return;
            if (active || busy.current) discard(true);
        };
        const onStorage = (event: StorageEvent) => {
            if (requiresKindeStorageRecheck(event)) onSuspend();
        };
        window.addEventListener('focus', onFocus);
        window.addEventListener('storage', onStorage);
        window.addEventListener('online', onSuspend);
        window.addEventListener('offline', onOffline);
        window.addEventListener('pagehide', onPageHide);
        document.addEventListener('freeze', onFreeze);
        document.addEventListener('resume', onSuspend);
        document.addEventListener('visibilitychange', onVisibility);
        // Deadlines and local vault fences can change without a browser event.
        const expiryCheck = enabled ? window.setInterval(checkRetainedView, 1000) : null;
        return () => {
            if (expiryCheck !== null) window.clearInterval(expiryCheck);
            window.removeEventListener('focus', onFocus);
            window.removeEventListener('storage', onStorage);
            window.removeEventListener('online', onSuspend);
            window.removeEventListener('offline', onOffline);
            window.removeEventListener('pagehide', onPageHide);
            document.removeEventListener('freeze', onFreeze);
            document.removeEventListener('resume', onSuspend);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [suspend, discard, enabled, continuity, registerForegroundContinuity]);

    const observeDeniedSession = (error: unknown) =>
        (error instanceof KindeCandidateBoundaryError || error instanceof CloudReplicaTransportError)
            && error.status === 401 ? session.recheckSessionDenial() : Promise.resolve(false);

    const open = async (): Promise<void> => {
        const view = session.view;
        if (isOffline()) throw new KindeCandidateFitnessInterruptedError();
        if (!enabled || !mounted.current || busy.current || realm.current
            || view.phase !== 'consent-confirmed' || view.principal.emailVerified !== true
            || view.principal.healthConsentRevision < 1) throw new KindeCandidateBoundaryError();
        const token = generation.current;
        const current = () => mounted.current && token === generation.current
            && latestView.current === view && enabled;
        busy.current = true;
        setState({ phase: 'opening', view });
        try {
            const openRealm = accountFitnessProtocol() === 4 ? openKindeOnlineFitnessRealm : openKindeCandidateFitnessRealm;
            const opened = await openRealm({
                expected: {
                    uid: view.principal.uid,
                    fenceEpoch: view.principal.fenceEpoch,
                    healthConsentRevision: view.principal.healthConsentRevision,
                },
                stillCurrent: current,
                ...(continuity ? { continuity } : {}),
            });
            if (!current() || !opened.isCurrent()) {
                opened.close();
                throw new KindeCandidateBoundaryError();
            }
            const snapshot = opened.snapshot();
            if (!snapshot) {
                opened.close();
                throw new KindeCandidateBoundaryError();
            }
            realm.current = opened;
            setState({ phase: 'ready', view, snapshot, hasPendingJournal: false });
        } catch (error) {
            if (current() && isOffline()) discard(true);
            if (!current() || await observeDeniedSession(error) || !current()) {
                throw new KindeCandidateFitnessInterruptedError();
            }
            setState({ phase: 'unavailable', view });
            throw error;
        } finally {
            busy.current = false;
        }
    };

    const recheck = async (): Promise<void> => {
        const active = realm.current;
        if (!enabled || busy.current || isOffline() || !active?.isCurrent()
            || state.phase !== 'recheck-required' || state.view !== session.view) {
            throw new KindeCandidateBoundaryError();
        }
        const view = state.view;
        busy.current = true;
        setState({ phase: 'opening', view });
        try {
            // The original encrypted journal is already durable. Re-enter the
            // trusted readiness/receipt path, never dispatch the user's intent
            // again: replaying it here would create a second semantic operation.
            await active.refresh();
            if (realm.current !== active || !active.isCurrent()
                || latestView.current !== view) throw new KindeCandidateBoundaryError();
            const snapshot = active.snapshot();
            if (!snapshot) throw new KindeCandidateBoundaryError();
            setState({ phase: 'ready', view, snapshot, hasPendingJournal: false });
        } catch (error) {
            if (realm.current !== active || latestView.current !== view) {
                throw new KindeCandidateFitnessInterruptedError();
            }
            active.close();
            realm.current = null;
            if (isOffline()) {
                setState({ phase: 'suspended', view });
                throw new KindeCandidateFitnessInterruptedError();
            }
            if (await observeDeniedSession(error) || latestView.current !== view) {
                throw new KindeCandidateFitnessInterruptedError();
            }
            setState({ phase: 'unavailable', view });
            throw error;
        } finally {
            busy.current = false;
        }
    };

    const runMutation = async <T extends { outcome: Awaited<ReturnType<KindeCandidateFitnessRealm['submit']>> }>(
        run: (active: KindeCandidateFitnessRealm) => Promise<T>,
    ): Promise<T> => {
        const active = realm.current;
        if (!enabled || busy.current || isOffline() || !active?.isCurrent()
            || state.phase !== 'ready' || state.view !== session.view) {
            throw new KindeCandidateBoundaryError();
        }
        const view = state.view;
        busy.current = true;
        setState({ phase: 'opening', view });
        saving.current = true;
        try {
            const result = await run(active);
            if (realm.current !== active || latestView.current !== view) throw new KindeCandidateBoundaryError();
            if (accountFitnessProtocol() === 4 && result.outcome.kind === 'local-pending') {
                // Receipt verification may reuse the same realm, but never the
                // editor permissions that preceded an unresolved intent.
                editEpoch.current += 1;
            }
            if (result.outcome.kind === 'cloud-acknowledged' && active.isConfirmedRefreshCurrent()) {
                setState({ phase: 'refresh-required', view });
                return result;
            }
            if (!active.isCurrent()) {
                if (result.outcome.kind !== 'local-pending' || !active.isOfflinePendingCurrent()) {
                    throw new KindeCandidateBoundaryError();
                }
                setState({ phase: 'offline-pending', view });
                return result;
            }
            const snapshot = result.outcome.kind === 'local-pending' ? null : active.snapshot();
            if (accountFitnessProtocol() === 4 && !snapshot && result.outcome.kind !== 'local-pending') editEpoch.current += 1;
            setState(snapshot
                ? { phase: 'ready', view, snapshot, hasPendingJournal: false }
                : { phase: 'recheck-required', view });
            return result;
        } catch (error) {
            if (accountFitnessProtocol() === 4 && error instanceof KindeDraftConflictError
                && realm.current === active && latestView.current === view && !isOffline() && active.isCurrent()) {
                const snapshot = active.snapshot();
                if (snapshot) {
                    // A pre-stage rejection has not invalidated the verified
                    // archive. Reopen editor leases, not the entire account.
                    editEpoch.current += 1;
                    setState({ phase: 'ready', view, snapshot, hasPendingJournal: false });
                    throw error;
                }
            }
            if (realm.current === active) {
                // Terminal failures must release this scope so a fresh
                // identity/consent bootstrap can be explicitly requested.
                active.close();
                realm.current = null;
                if (isOffline()) setState({ phase: 'suspended', view });
                else {
                    setState({ phase: 'unavailable', view });
                    await observeDeniedSession(error);
                }
            }
            throw error;
        } finally {
            saving.current = false;
            busy.current = false;
        }
    };

    const submit = async (operation: DomainOperationBatch, verifyBasis?: (data: Readonly<UserData>) => boolean) => {
        if (verifyBasis) {
            // Refuse an already-observable divergence before hiding the editor.
            // The realm repeats the guard at the atomic archive transaction.
            const snapshot = realm.current?.snapshot();
            if (!snapshot || !verifyBasis(snapshot.data)) throw new KindeCandidateBoundaryError();
        }
        return (await runMutation(async active => ({ outcome: verifyBasis
            ? await active.submit(operation, verifyBasis) : await active.submit(operation) }))).outcome;
    };

    const saveSupplementDraft = (draft: KindeSupplementDraft, selection?: SupplementRecoveryReview) => runMutation(active => active.saveSupplementDraft(draft, selection));
    const saveSupplementIntakeDraft = (draft: KindeSupplementDraft, selection: SupplementIntakeSelection) => runMutation(active => active.saveSupplementIntakeDraft(draft, selection));
    const saveMealPortionDraft = (draft: KindeMealPortionDraft, selection?: MealPortionRecoveryReview) => runMutation(active => active.saveMealPortionDraft(draft, selection));
    const removeMealPortionDraft = (draft: KindeMealPortionDraft) => runMutation(active => active.removeMealPortionDraft(draft));
    const saveCustomFoodDraft = (draft: KindeCustomFoodDraft, selection?: CustomFoodRecoveryReview) => runMutation(active => active.saveCustomFoodDraft(draft, selection));
    const saveProfileDraft = (draft: KindeProfileDraft, selection?: ProfileRecoverySelection) =>
        runMutation(active => active.saveProfileDraft(draft, selection));
    const savePlanningDraft = (draft: KindePlanningDraft, selection?: PlanningRecoveryReview) => runMutation(active => active.savePlanningDraft(draft, selection));
    const saveRoutineDraft = (draft: KindeRoutineDraft) => runMutation(active => active.saveRoutineDraft(draft));
    const saveExerciseDraft = (draft: KindeExerciseDraft) => runMutation(active => active.saveExerciseDraft(draft));
    const saveMeasurementDraft = (draft: KindeMeasurementDraft, selection?: MeasurementRecoveryReview) =>
        runMutation(active => active.saveMeasurementDraft(draft, selection));
    const saveSleepDraft = (draft: KindeSleepDraft) => runMutation(active => active.saveSleepDraft(draft));
    const saveStepsDraft = (draft: KindeStepsDraft) => runMutation(active => active.saveStepsDraft(draft));
    const saveCardioDraft = (draft: KindeCardioDraft) => runMutation(active => active.saveCardioDraft(draft));
    const saveCycleDraft = (draft: KindeCycleDraft) => runMutation(active => active.saveCycleDraft(draft));
    const saveWorkoutDraft = (draft: KindeWorkoutDraft) => runMutation(active => active.saveWorkoutDraft(draft));
    const closeWorkoutDraft = (draft: KindeWorkoutDraft, closure: KindeWorkoutClosure) =>
        runMutation(active => active.closeWorkoutDraft(draft, closure));
    const saveHistoryWorkoutDraft = (draft: KindeHistoryWorkoutDraft) => runMutation(active => active.saveHistoryWorkoutDraft(draft));

    const captureEditWitness = () => {
        const active = realm.current;
        if (!enabled || busy.current || isOffline() || state.phase !== 'ready' || state.view !== session.view
            || !active?.isCurrent()) return null;
        const view = state.view;
        const epoch = editEpoch.current;
        return {
            owner: state.snapshot.owner,
            isCurrent: () => !isOffline() && latestView.current === view && editEpoch.current === epoch
                && realm.current === active && active.isCurrent(),
        };
    };

    const openDraft = async <T extends { close: () => void }>(open: (active: KindeCandidateFitnessRealm) => Promise<T>) => {
        const active = realm.current;
        const witness = captureEditWitness();
        if (!active || !witness || busy.current) throw new KindeCandidateBoundaryError();
        busy.current = true;
        try {
            const opened = await open(active);
            if (!witness.isCurrent()) {
                opened.close();
                throw new KindeCandidateBoundaryError();
            }
            return opened;
        } finally { busy.current = false; }
    };

    return {
        // The immutable view identity suppresses stale plaintext on the very
        // render that changes identity, before passive effects can dispose.
        state: state.phase !== 'closed' && (!enabled || state.view !== session.view)
            ? CLOSED : state,
        open, submit, recheck, suspend, captureEditWitness,
        openSupplementDraft: () => openDraft(active => active.openSupplementDraft()),
        saveSupplementDraft, saveSupplementIntakeDraft,
        openMealPortionDraft: () => openDraft(active => active.openMealPortionDraft()),
        saveMealPortionDraft, removeMealPortionDraft,
        openCustomFoodDraft: () => openDraft(active => active.openCustomFoodDraft()),
        saveCustomFoodDraft,
        openProfileDraft: () => openDraft(active => active.openProfileDraft()),
        saveProfileDraft,
        openPlanningDraft: () => openDraft(active => active.openPlanningDraft()),
        savePlanningDraft,
        openRoutineDraft: (id?: string) => openDraft(active => active.openRoutineDraft(id)),
        openExerciseDraft: (id?: string) => openDraft(active => active.openExerciseDraft(id)),
        saveRoutineDraft, saveExerciseDraft, saveMeasurementDraft, saveSleepDraft,
        openMeasurementDraft: (date: string) => openDraft(active => active.openMeasurementDraft(date)),
        openSleepDraft: (date: string) => openDraft(active => active.openSleepDraft(date)),
        openStepsDraft: (date: string) => openDraft(active => active.openStepsDraft(date)),
        saveStepsDraft,
        openCardioDraft: (date: string, id: string | null) => openDraft(active => active.openCardioDraft(date, id)),
        saveCardioDraft,
        openCycleDraft: (id?: string) => openDraft(active => active.openCycleDraft(id)),
        saveCycleDraft,
        openWorkoutDraft: (origin?: KindeWorkoutOrigin, expectedRaw?: string) => openDraft(active => active.openWorkoutDraft(origin, expectedRaw)),
        saveWorkoutDraft, closeWorkoutDraft,
        openHistoryWorkoutDraft: (id?: string) => openDraft(active => active.openHistoryWorkoutDraft(id)),
        saveHistoryWorkoutDraft,
    };
}
