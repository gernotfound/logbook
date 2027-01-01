import { isActiveConsentRevision, isTerminalConsentRevision } from '../../lib/auth/kindeConsentRevision';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
    captureKindeCandidatePresenceFence, KindeCandidateBoundaryError, readKindeCandidateAccess,
    observePinnedKindeFitnessAccess,
    revokeKindeCandidateSession, submitKindeHostedSignIn,
} from '../../lib/auth/kindeCandidateClient';
import { createKindeCandidateActivityReporter } from '../../lib/auth/kindeCandidateActivityReporter';
import { matchesKindeEndedSession } from '../../lib/auth/kindeEndedSessionHint';
import { forgetKindeWorkoutGrants, prepareSupersededWorkoutCleanup } from '../../lib/auth/kindeWorkoutGrant';
import { hasKindeSignOutRequest, observeKindeSignOutRequest } from '../../lib/auth/kindeSignOutRequest';
import { readKindeCandidateIdentity } from '../../lib/auth/kindeCandidateIdentity';
import { isKindeAccountLocalFitnessClear } from '../../lib/sync/kindeOwnerLocalFitnessFence';
import { userOwner } from '../../lib/sync/owner';
import { useDialogStore } from '../../store/useDialogStore';
import { requiresKindeStorageRecheck } from '../../lib/auth/kindeBrowserLifecycle';
import { acceptKindeCandidateInitialConsent, acceptKindeCandidateLegalUpdate } from '../../lib/auth/kindeCandidateConsent';
import {
    withKindeCandidateActionLock, type KindeSessionActionContext, type KindeSessionView as View,
} from './kindeSessionActionContext';
import { useKindeCandidatePortableSessionActions } from './kindeCandidatePortableSessionActions';
import { useKindeCandidateLifecycleSessionActions } from './kindeCandidateLifecycleSessionActions';

type Decision = Parameters<typeof acceptKindeCandidateInitialConsent>[0]['decision'];
type PresenceFence = ReturnType<typeof captureKindeCandidatePresenceFence>;

type ForegroundContinuity = { view: View; retain: () => boolean; verify: () => Promise<boolean> };

// Read only the local CSRF-cookie witness. Network refresh is triggered only
// on a change or a foreground event, including browsers without CookieStore.
const COOKIE_CHECK_MS = 1000;
// A hosted sign-in leaves this page. Until it does, every further press would
// start another attempt on the server. It reopens if the navigation never happens.
const SIGN_IN_REPEAT_MS = 5000;

type ConsentDecisionView = Extract<View, { principal: unknown }> & { phase: 'consent-required' | 'legal-update-required' | 'consent-suspended' };

/** The screens that wait for the person's own choice about the consent. */
const isConsentDecision = (view: View): view is ConsentDecisionView =>
    view.phase === 'consent-required' || view.phase === 'legal-update-required'
    || (view.phase === 'consent-suspended' && isTerminalConsentRevision(view.principal.healthConsentRevision));

const isSessionDenial = (error: unknown) =>
    error instanceof KindeCandidateBoundaryError && error.status === 401;

export function useKindeAccountSession({
    guestArchivePresent, identityOnly, candidatePreparationEnabled = false,
    candidateLifecycleEnabled = false, candidateActivityEnabled = false,
}: {
    guestArchivePresent: boolean; identityOnly: boolean;
    candidatePreparationEnabled?: boolean; candidateLifecycleEnabled?: boolean; candidateActivityEnabled?: boolean;
}) {
    const [view, setView] = useState<View>({
        phase: guestArchivePresent ? 'guest-blocked' : 'checking', generation: 0,
    });
    const [busy, setBusy] = useState(false);
    const askingToLeave = useRef(false);
    const signOutCopy = useRef<'removed' | 'still-here' | null>(null);
    const published = useRef(view);
    const mounted = useRef(false);
    const busyRef = useRef(false);
    const signInStartedAt = useRef<number | null>(null);
    const generation = useRef(0);
    const observed = useRef<PresenceFence | null>(null);
    const foregroundContinuity = useRef<ForegroundContinuity | null>(null);
    const registerForegroundContinuity = useCallback((observer: ForegroundContinuity) => {
        foregroundContinuity.current = observer;
        return () => { if (foregroundContinuity.current === observer) foregroundContinuity.current = null; };
    }, []);
    const flushBrowserRecheck = useRef<(() => void) | null>(null);
    const activity = useRef<{
        uid: string; epoch: number; csrf: string;
        report: ReturnType<typeof createKindeCandidateActivityReporter>;
    } | null>(null);
    const publish = useCallback((next: View) => {
        if (next.phase === 'signed-out' || next.phase === 'guest-blocked') {
            activity.current = null;
        }
        published.current = next;
        setView(next);
    }, []);

    const refresh = useCallback(async (foreground = false, verifiedDenial?: { fence: PresenceFence; superseded?: string }) => {
        // A foreground event during an unresolved read must not create another
        // pair of rate-limited session requests for the same cookie. A changed
        // cookie still invalidates the old read and starts a new generation.
        if (published.current.phase === 'checking' && observed.current?.stillCurrent()) return;
        const prior = published.current;
        const priorFence = observed.current;
        const deniedCsrf = verifiedDenial && verifiedDenial.fence === priorFence && verifiedDenial.fence.stillCurrent()
            ? verifiedDenial.fence.csrfToken : null;
        const continuity = foreground && !identityOnly && candidatePreparationEnabled && candidateLifecycleEnabled
            && prior.phase === 'consent-confirmed' && priorFence?.csrfToken && priorFence.stillCurrent()
            && isKindeAccountLocalFitnessClear(userOwner(prior.principal.uid), prior.principal.healthConsentRevision)
            ? { principal: prior.principal, csrfToken: priorFence.csrfToken } : null;
        const token = ++generation.current;
        observed.current = null;
        if (guestArchivePresent) {
            publish({ phase: 'guest-blocked', generation: token });
            return;
        }
        const current = () => mounted.current && generation.current === token;
        publish({ phase: 'checking', generation: token });
        try {
            let session = captureKindeCandidatePresenceFence({ stillCurrent: current });
            observed.current = session;
            // Before any answer about who is signed in, see settleKindeSignOut.
            const signOutRequest = hasKindeSignOutRequest() ? await observeKindeSignOutRequest() : null;
            if (!current()) return;
            const settleSignOut = async (signedInUid: string | null, preserveOnChange = true) => {
                if (!signOutRequest) return null;
                const { settleKindeSignOut } = await import('../../lib/auth/kindeSignOut');
                return settleKindeSignOut(signOutRequest, signedInUid, session.stillCurrent, preserveOnChange);
            };
            const publishSignedOut = async (sessionEnded: boolean, superseded?: string) => {
                const cleanup = superseded && session.csrfToken
                    ? await prepareSupersededWorkoutCleanup(session.csrfToken, superseded, session.stillCurrent).catch(() => null) : null;
                const settled = await settleSignOut(null, !superseded).catch(() => 'failed' as const);
                if (!session.stillCurrent()) return;
                const accountCopy = settled === 'removed' ? 'removed' : signOutCopy.current
                    ?? (settled === 'failed' || settled === 'kept' ? 'still-here' : null);
                signOutCopy.current = null;
                publish({ phase: 'signed-out', generation: token, sessionEnded,
                    ...(accountCopy && { accountCopy }) });
                // Publishing closes local editor leases. Wait for the workout
                // lock only after that transition, under the same denied cookie.
                if (cleanup) {
                    await cleanup().catch(() => {});
                    if (session.stillCurrent() && published.current.phase === 'signed-out') publish({ ...published.current });
                }
            };
            if (activity.current && activity.current.csrf !== session.csrfToken) activity.current = null;
            // Reuse a verified identity denial only for its original cookie.
            // A new cookie needs the ordinary observer, not the old denial.
            if (deniedCsrf !== null && session.csrfToken === deniedCsrf) {
                await publishSignedOut(true, verifiedDenial?.superseded);
                return;
            }
            if (continuity && !signOutRequest && session.csrfToken === continuity.csrfToken) {
                // Invalidate the previous React generation as before. The
                // previous principal is a comparison key, never an old grant.
                // A fresh trusted proof can classify ordinary foreground
                // continuity without two independent identity round trips.
                const clear = () => isKindeAccountLocalFitnessClear(userOwner(continuity.principal.uid),
                    continuity.principal.healthConsentRevision);
                let access;
                try {
                    access = await observePinnedKindeFitnessAccess({
                        expected: continuity.principal, stillCurrent: session.stillCurrent,
                    });
                } catch (error) {
                    // A concurrent local withdrawal needs the existing rights
                    // recovery path. Never retry a rate-limited observation.
                    if (clear() || (error instanceof KindeCandidateBoundaryError && error.status === 429)) throw error;
                }
                if (!current()) return;
                if (!session.stillCurrent()) throw new KindeCandidateBoundaryError();
                if (access?.kind === 'consent-confirmed' && clear()) {
                    publish({ phase: 'consent-confirmed', generation: token,
                        principal: { ...access.principal, emailVerified: true } });
                    return;
                }
            }
            const identity = await readKindeCandidateIdentity({ stillCurrent: current });
            if (!current()) return;
            // The first session read after OAuth plants CSRF. Recapture before
            // the rest of this observation, including leftover cookies from logout.
            session = captureKindeCandidatePresenceFence({ stillCurrent: current });
            observed.current = session;
            if (identity.kind === 'signed-out') {
                await publishSignedOut(session.csrfToken !== null, identity.superseded);
                return;
            }
            if (session.csrfToken === null) throw new KindeCandidateBoundaryError();
            const principal = identity.principal;
            signOutCopy.current = null;
            if (signOutRequest) {
                await settleSignOut(principal.uid);
                if (!current()) return;
                if (!session.stillCurrent()) throw new KindeCandidateBoundaryError();
            }
            if (activity.current && (activity.current.uid !== principal.uid || activity.current.epoch !== principal.fenceEpoch)) {
                activity.current = null;
            }
            if (identity.kind === 'email-unverified' || identityOnly) {
                publish({
                    phase: identity.kind === 'email-unverified' ? 'email-unverified' : 'identity-verified',
                    generation: token, principal,
                });
                return;
            }
            let access;
            try {
                access = await readKindeCandidateAccess({ stillCurrent: session.stillCurrent });
            } catch (error) {
                if (error instanceof KindeCandidateBoundaryError && error.status === 401) {
                    // A consent-route denial alone cannot distinguish revocation
                    // from a rights transition. Confirm identity once, under the
                    // same browser witness; never retry the denied operation.
                    const confirmed = await readKindeCandidateIdentity({ stillCurrent: session.stillCurrent });
                    if (!current()) return;
                    if (!session.stillCurrent()) throw new KindeCandidateBoundaryError();
                    if (confirmed.kind === 'signed-out') {
                        await publishSignedOut(true, confirmed.superseded);
                        return;
                    }
                }
                if (!candidatePreparationEnabled || !candidateLifecycleEnabled
                    || !isActiveConsentRevision(principal.healthConsentRevision)
                    || (error instanceof KindeCandidateBoundaryError && error.status === 429)) throw error;
                const { readKindeCandidateWithdrawalMarker } = await import('../../lib/auth/kindeCandidateWithdrawal');
                if (!session.stillCurrent() || readKindeCandidateWithdrawalMarker(principal.uid, principal.healthConsentRevision) !== 'pending') throw error;
                // Identity was verified, but a pending withdrawal can make
                // the consent read fail closed. Keep only recovery actions
                // reachable; do not publish a consent or fitness grant.
                publish({ phase: 'withdrawal-pending', generation: token, principal });
                return;
            }
            if (!current()) return;
            if (!session.stillCurrent()) throw new KindeCandidateBoundaryError();
            if (access.kind === 'signed-out') {
                const identity = await readKindeCandidateIdentity({ stillCurrent: session.stillCurrent });
                if (!session.stillCurrent()) return;
                if (identity.kind !== 'signed-out') throw new KindeCandidateBoundaryError();
                await publishSignedOut(true, identity.superseded);
                return;
            }
            if (access.principal.uid !== principal.uid
                || access.principal.fenceEpoch !== principal.fenceEpoch
                || access.principal.healthConsentRevision !== principal.healthConsentRevision) {
                throw new KindeCandidateBoundaryError();
            }
            publish({
                phase: access.kind === 'consent-required' ? 'consent-required'
                    : access.kind === 'consent-confirmed' ? 'consent-confirmed'
                        : access.kind === 'legal-update-required' ? 'legal-update-required' : 'consent-suspended',
                generation: token, principal,
            });
        } catch (error) {
            if (current()) {
                const observation = observed.current;
                // A previously confirmed logout can leave inert cookies.
                // The device hint permits only explicit guest entry when the
                // server cannot be observed, never account authorization.
                const ended = observation?.csrfToken && observation.stillCurrent()
                    ? await matchesKindeEndedSession(observation.csrfToken, observation.stillCurrent) : false;
                if (!current()) return;
                publish({ phase: 'unavailable', generation: token,
                    allowLocalGuest: observation?.stillCurrent() === true
                        && (observation.csrfToken === null || ended === true),
                    signOutUnconfirmed: hasKindeSignOutRequest(),
                    rateLimited: error instanceof KindeCandidateBoundaryError && error.status === 429 });
            }
        } finally {
            flushBrowserRecheck.current?.();
        }
    }, [guestArchivePresent, identityOnly, candidatePreparationEnabled, candidateLifecycleEnabled, publish]);

    useEffect(() => {
        mounted.current = true;
        const token = ++generation.current;
        queueMicrotask(() => {
            if (mounted.current && generation.current === token) void refresh();
        });
        return () => {
            activity.current = null;
            mounted.current = false;
            generation.current += 1;
            observed.current = null;
        };
    }, [refresh]);

    useEffect(() => {
        if (guestArchivePresent) return;
        let queued = false;
        let active = true;
        let pending: { generation: number; hard: boolean; foreground: number } | null = null;
        let quiet: { generation: number; foreground: number } | null = null;
        let foreground = 0;
        let hiddenTransition = document.visibilityState === 'hidden';
        let pairedNotification: 'focus' | 'visibility' | null = null;
        const canRefresh = () => active && mounted.current && !busyRef.current
            && document.visibilityState !== 'hidden';
        const eligible = () => {
            if (!pending || !canRefresh()) return false;
            const currentFence = observed.current?.stillCurrent() === true;
            // A newer observation already covers an earlier event.
            if (pending.generation !== generation.current && currentFence) {
                pending = null;
                return false;
            }
            // Rate limiting is a stop signal, not a queued retry.
            if (published.current.phase === 'unavailable' && published.current.rateLimited && currentFence) {
                pending = null;
                return false;
            }
            // Wait for connectivity rather than turn a valid, same-document
            // offline session into an unnecessary failed network observation.
            if (navigator.onLine === false && published.current.phase === 'consent-confirmed' && currentFence) return false;
            if (quiet?.generation === generation.current && currentFence && !pending.hard) {
                // A distinct return may occur after the first primary read.
                // Coalesce duplicate notifications, not a later transition.
                if (pending.foreground === quiet.foreground) pending = null;
                return false;
            }
            // A sign-in always issues a new cookie, so under this one the answer
            // stays signed out. Checking again would replace the entry while the
            // press that returned the focus is still in progress, and lose it.
            if (published.current.phase === 'signed-out' && currentFence && !pending.hard && !hasKindeSignOutRequest()) {
                pending = null;
                return false;
            }
            if (published.current.phase === 'checking' && currentFence) {
                // Storage may have changed after the current read began.
                // Foreground notifications alone are covered by that read.
                if (!pending.hard) pending = null;
                return false;
            }
            return true;
        };
        // Choices already made on this screen belong to the person and to this
        // session: check it again without replacing the screen. Any other answer
        // goes through the ordinary observer, which discards them.
        const verifyConsentDecision = async (prior: ConsentDecisionView, fence: PresenceFence) => {
            try {
                const { kind, ...answer } = await readKindeCandidateAccess({ stillCurrent: fence.stillCurrent });
                return published.current !== prior || (kind === prior.phase && 'principal' in answer
                    && answer.principal.uid === prior.principal.uid
                    && answer.principal.fenceEpoch === prior.principal.fenceEpoch
                    && answer.principal.healthConsentRevision === prior.principal.healthConsentRevision);
            } catch (error) {
                // An acceptance in progress settles this screen by itself.
                if (published.current !== prior || busyRef.current) return true;
                if (error instanceof KindeCandidateBoundaryError && error.status === 429) throw error;
                return false;
            }
        };
        const flush = () => {
            if (queued || !eligible()) return;
            queued = true;
            queueMicrotask(() => {
                queued = false;
                if (!eligible()) return;
                const { hard, foreground: observedForeground } = pending!;
                pending = null;
                const observer = foregroundContinuity.current;
                const prior = published.current;
                const fence = observed.current;
                // Retaining comes last: it must not run for a view that is discarded anyway.
                const verify = hard || hasKindeSignOutRequest() || !fence?.stillCurrent() ? null
                    : isConsentDecision(prior) ? () => verifyConsentDecision(prior, fence)
                        : prior.phase === 'consent-confirmed' && observer?.view === prior && observer.retain()
                            ? () => observer.verify() : null;
                if (!fence || !verify) {
                    void refresh(true);
                    return;
                }
                // The realm still owns the same bounded permit. Only a
                // completely fresh unchanged proof can keep this generation;
                // any stronger browser event supersedes this attempt.
                const attempt = { generation: generation.current, foreground: observedForeground };
                quiet = attempt;
                const current = () => active && mounted.current && generation.current === attempt.generation;
                const reopen = () => {
                    if (!current()) return;
                    if (canRefresh()) void refresh(true);
                    else pending = { generation: generation.current, hard: true, foreground };
                };
                void verify().then(retained => {
                    if (!current() || (retained && fence.stillCurrent())) return;
                    reopen();
                }, error => {
                    if (!current()) return;
                    if (!fence.stillCurrent() || isSessionDenial(error)) { reopen(); return; }
                    const token = ++generation.current;
                    observed.current = null;
                    try {
                        observed.current = captureKindeCandidatePresenceFence({
                            stillCurrent: () => mounted.current && generation.current === token,
                        });
                    } catch { /* No local witness can authorize a fallback. */ }
                    publish({ phase: 'unavailable', generation: token, allowLocalGuest: false,
                        rateLimited: error instanceof KindeCandidateBoundaryError && error.status === 429 });
                }).finally(() => {
                    if (quiet === attempt) quiet = null;
                    flush();
                });
            });
        };
        const enqueue = (hard: boolean) => {
            // An ordinary focus during a protected account action is already
            // covered by that action's trusted observation. Queue only a
            // stronger invalidation or a replaced cookie across the lock.
            if (busyRef.current && !hard && observed.current?.stillCurrent()) return;
            pending = { generation: generation.current, foreground,
                hard: hard || (pending?.generation === generation.current && pending.hard) };
            flush();
        };
        const scheduleRecheck = () => enqueue(false);
        const scheduleHardRecheck = () => enqueue(true);
        // Reconnection invalidates a fitness realm, not a signed-out guest
        // activation or another identity-only action with an unchanged cookie.
        const onOnline = () => enqueue(published.current.phase === 'consent-confirmed' && !identityOnly);
        const onStorage = (event: StorageEvent) => {
            if (requiresKindeStorageRecheck(event)) enqueue(true);
        };
        const timer = window.setInterval(() => {
            if (!canRefresh()) return;
            if (observed.current && !observed.current.stillCurrent()) enqueue(true);
            else flush();
        }, COOKIE_CHECK_MS);
        const onPageShow = (event: PageTransitionEvent) => {
            if (!event.persisted) return;
            signInStartedAt.current = null;
            enqueue(true);
        };
        // Browsers need not deliver focus and visibilitychange in the same
        // task. Pair the two notifications of one observed hidden transition,
        // not an arbitrary time window; a subsequent blur/hidden starts anew.
        const onVisibility = () => {
            if (document.visibilityState === 'hidden') {
                if (!hiddenTransition) foreground += 1;
                hiddenTransition = true;
                pairedNotification = null;
                return;
            }
            if (pairedNotification === 'visibility') {
                pairedNotification = null;
                hiddenTransition = false;
                flush();
                return;
            }
            if (hiddenTransition) {
                hiddenTransition = false;
                pairedNotification = 'focus';
            }
            scheduleRecheck();
        };
        const onFocus = () => {
            if (pairedNotification === 'focus' && document.visibilityState !== 'hidden') {
                pairedNotification = null;
                flush();
                return;
            }
            if (hiddenTransition || document.visibilityState === 'hidden') {
                hiddenTransition = false;
                pairedNotification = 'visibility';
            }
            scheduleRecheck();
        };
        const onBlur = () => {
            if (document.visibilityState !== 'hidden') {
                foreground += 1;
                pairedNotification = null;
            }
        };
        flushBrowserRecheck.current = flush;
        window.addEventListener('focus', onFocus);
        window.addEventListener('blur', onBlur);
        window.addEventListener('online', onOnline);
        document.addEventListener('resume', scheduleHardRecheck);
        window.addEventListener('storage', onStorage);
        window.addEventListener('pageshow', onPageShow);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            active = false;
            pending = null;
            if (flushBrowserRecheck.current === flush) flushBrowserRecheck.current = null;
            window.clearInterval(timer);
            window.removeEventListener('focus', onFocus);
            window.removeEventListener('blur', onBlur);
            window.removeEventListener('online', onOnline);
            document.removeEventListener('resume', scheduleHardRecheck);
            window.removeEventListener('storage', onStorage);
            window.removeEventListener('pageshow', onPageShow);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [guestArchivePresent, refresh, publish, identityOnly]);

    // Read the generation from the rendered view. An event queued by an old
    // button cannot bind itself to the observation refreshed in the meantime.
    const viewIsCurrent = () => mounted.current && !guestArchivePresent
        && generation.current === view.generation && published.current === view;
    // The UI calls this only for explicit foreground interactions. A refresh
    // invalidates the old callback, but retains the cooldown of the same session.
    const reportInteraction = async () => {
        const session = observed.current;
        if (!candidateActivityEnabled || identityOnly || !candidatePreparationEnabled || !viewIsCurrent()
            || !('principal' in view) || !session?.csrfToken || !session.stillCurrent()) return 'skipped';
        const { uid, fenceEpoch } = view.principal;
        try {
            if (!activity.current || activity.current.csrf !== session.csrfToken
                || activity.current.uid !== uid || activity.current.epoch !== fenceEpoch) {
                activity.current = { uid, epoch: fenceEpoch, csrf: session.csrfToken,
                    report: createKindeCandidateActivityReporter({ expectedCsrfToken: session.csrfToken }) };
            }
            const result = await activity.current.report(() => viewIsCurrent() && session.stillCurrent());
            if (result === 'denied') {
                await recheckSessionDenial();
                return 'unavailable';
            }
            return result;
        } catch {
            // A missing/changed cookie cannot attest account activity.
            return 'unavailable';
        }
    };
    // A data-route 401 may instead be a consent transition. Only an identity
    // denial under the same cookie may trigger the ordinary sign-in observer.
    const recheckSessionDenial = async () => {
        const session = observed.current;
        if (!('principal' in view) || !viewIsCurrent() || !session?.csrfToken || !session.stillCurrent()) return false;
        const current = () => viewIsCurrent() && session.stillCurrent();
        try {
            const identity = await readKindeCandidateIdentity({ stillCurrent: current });
            if (identity.kind !== 'signed-out' || !current()) return false;
            await refresh(false, { fence: session, superseded: identity.superseded });
            return !viewIsCurrent();
        } catch { return false; }
    };
    const canAct = () => viewIsCurrent() && !busyRef.current;
    const failAction = () => {
        if (viewIsCurrent()) publish({ phase: 'unavailable', generation: view.generation, allowLocalGuest: false,
            signOutUnconfirmed: hasKindeSignOutRequest() });
    };
    const runAction = async (action: () => Promise<void>): Promise<boolean> => {
        if (!canAct()) return false;
        // The lock precedes state publication; focus can arrive in this turn.
        busyRef.current = true;
        setBusy(true);
        try {
            await action();
            return viewIsCurrent();
        } catch (error) {
            if (!(isSessionDenial(error) && await recheckSessionDenial())) failAction();
            return false;
        } finally {
            busyRef.current = false;
            if (mounted.current) setBusy(false);
            flushBrowserRecheck.current?.();
        }
    };

    const signIn = (mode: 'login' | 'register' | 'other-account' = 'login', shortcut?: 'training' | 'nutrition') => {
        if (!canAct() || (view.phase !== 'signed-out' && !(identityOnly && view.phase === 'unavailable'))) return;
        if (signInStartedAt.current !== null && performance.now() - signInStartedAt.current < SIGN_IN_REPEAT_MS) return;
        try {
            if (view.phase === 'signed-out' && !observed.current?.stillCurrent()) {
                throw new KindeCandidateBoundaryError();
            }
            if (shortcut === undefined) submitKindeHostedSignIn(document, viewIsCurrent, mode);
            else submitKindeHostedSignIn(document, viewIsCurrent, mode, shortcut);
            signInStartedAt.current = performance.now();
        } catch { failAction(); }
    };

    const enterGuest = async (activate: (stillCurrent: () => boolean) => Promise<void>) => {
        if (view.phase !== 'signed-out' && !(view.phase === 'unavailable' && view.allowLocalGuest)) return;
        await runAction(async () => {
            const session = observed.current;
            if (!session) throw new KindeCandidateBoundaryError();
            const stillCurrent = () => viewIsCurrent() && session.stillCurrent();
            if (!stillCurrent()) throw new KindeCandidateBoundaryError();
            await activate(stillCurrent);
            if (viewIsCurrent() && !stillCurrent()) throw new KindeCandidateBoundaryError();
        });
    };

    const acceptConsent = async (decision: Decision) => {
        if (identityOnly || !('principal' in view)) return;
        const renewed = candidatePreparationEnabled && candidateLifecycleEnabled && view.phase === 'consent-suspended'
            && isTerminalConsentRevision(view.principal.healthConsentRevision);
        const legalUpdate = candidatePreparationEnabled && candidateLifecycleEnabled && view.phase === 'legal-update-required';
        if (view.phase !== 'consent-required' && !renewed && !legalUpdate) return;
        if (!decision.confirmsOver18 || !decision.acceptedTerms || !decision.acceptedHealthData) return;
        const { principal } = view;
        await runAction(async () => {
            const session = observed.current;
            if (!session?.stillCurrent()) throw new KindeCandidateBoundaryError();
            if (renewed) {
                const { acceptKindeCandidateRenewedConsent } = await import('../../lib/auth/kindeCandidateConsent');
                // A failed response may follow a committed epoch change.
                // Always refresh identity; never replay the acceptance.
                try {
                    await acceptKindeCandidateRenewedConsent({ expectedOwner: principal, decision,
                        stillCurrent: () => viewIsCurrent() && session.stillCurrent() });
                } finally {
                    if (viewIsCurrent()) await refresh();
                }
                return;
            }
            if (legalUpdate) {
                // A withdrawal already started on this device wins over the new texts.
                const { readKindeCandidateWithdrawalMarker } = await import('../../lib/auth/kindeCandidateWithdrawal');
                if (readKindeCandidateWithdrawalMarker(principal.uid, principal.healthConsentRevision) !== 'none') {
                    throw new KindeCandidateBoundaryError();
                }
            }
            const accept = legalUpdate ? acceptKindeCandidateLegalUpdate : acceptKindeCandidateInitialConsent;
            const accepted = await accept({
                expectedOwner: principal, decision,
                stillCurrent: () => viewIsCurrent() && session.stillCurrent(),
            });
            if (!viewIsCurrent()) return;
            if (!session.stillCurrent()) throw new KindeCandidateBoundaryError();
            publish({
                phase: 'consent-confirmed', generation: view.generation,
                principal: { ...principal, ...accepted.principal },
            });
        });
    };

    const runCandidate = async <T,>(action: () => Promise<T>, options?: { publishBusy?: boolean }): Promise<T> => {
        try {
            return await withKindeCandidateActionLock({ busyRef, mounted, setBusy }, async () => {
                try { return await action(); }
                catch (error) {
                    if (isSessionDenial(error)) await recheckSessionDenial();
                    throw error;
                }
            }, options);
        } finally {
            flushBrowserRecheck.current?.();
        }
    };
    const candidateContext: KindeSessionActionContext = {
        view, identityOnly, candidatePreparationEnabled, candidateLifecycleEnabled,
        canAct, viewIsCurrent, getObserved: () => observed.current, runCandidate, refresh,
    };
    const prepareRenewedDevice = async (confirmsRemoval: boolean) => {
        if (identityOnly || !candidatePreparationEnabled || !candidateLifecycleEnabled
            || !canAct() || view.phase !== 'consent-confirmed'
            || view.principal.healthConsentRevision <= 1) throw new KindeCandidateBoundaryError();
        const session = observed.current;
        if (!session?.stillCurrent()) throw new KindeCandidateBoundaryError();
        return runCandidate(async () => {
            const { prepareKindeCandidateRenewedDevice } = await import('../../lib/auth/kindeCandidateRenewedDevice');
            await prepareKindeCandidateRenewedDevice({ confirmsRemoval, expected: view.principal,
                stillCurrent: () => viewIsCurrent() && session.stillCurrent() });
            if (!viewIsCurrent() || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
            await refresh();
        });
    };
    const portableActions = useKindeCandidatePortableSessionActions(candidateContext);
    const lifecycleActions = useKindeCandidateLifecycleSessionActions(candidateContext);

    const logout = async () => {
        if (!('principal' in view) || !canAct() || askingToLeave.current) return;
        const { uid } = view.principal;
        askingToLeave.current = true;
        let choice: import('./confirmKindeSignOut').KindeSignOutChoice;
        try {
            const { confirmKindeSignOut } = await import('./confirmKindeSignOut');
            choice = await confirmKindeSignOut(uid, viewIsCurrent);
        } catch {
            failAction();
            return;
        } finally { askingToLeave.current = false; }
        if (!choice) return;
        if (!canAct()) {
            // Coming back to the app verified the session again meanwhile.
            if (mounted.current && 'principal' in published.current) {
                await useDialogStore.getState().showAlert('La sessione è stata verificata di nuovo. Per uscire premi ancora «Esci».');
            }
            return;
        }
        const completed = await runAction(async () => {
            const session = observed.current;
            if (!session?.csrfToken || !session.stillCurrent()) throw new KindeCandidateBoundaryError();
            const expectedCsrfToken = session.csrfToken;
            // Even if the answer is lost, leaving also ends the offline workout permission.
            forgetKindeWorkoutGrants();
            const revoke = () => revokeKindeCandidateSession({ stillCurrent: viewIsCurrent, expectedCsrfToken });
            if (choice === 'keep') { await revoke(); return; }
            const { signOutAndRemoveAccountCopy } = await import('../../lib/auth/kindeSignOut');
            signOutCopy.current = await signOutAndRemoveAccountCopy({
                uid, copyProof: choice.copyProof, revoke, stillCurrent: () => viewIsCurrent() && session.stillCurrent(),
            }) ? 'removed' : 'still-here';
        });
        if (completed && viewIsCurrent()) await refresh();
    };

    return {
        view, busy, registerForegroundContinuity, reportInteraction, signIn, enterGuest, acceptConsent, logout, prepareRenewedDevice, recheckSessionDenial,
        ...portableActions, ...lifecycleActions,
        retry: async () => { if (canAct()) await refresh(); },
    };
}
