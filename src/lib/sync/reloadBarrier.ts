import equal from 'fast-deep-equal';
import { flushSync } from 'react-dom';
import { useAppStore } from '../../store/useAppStore';
import { draftRegistry } from '../utils/draftRegistry';
import { commitLocal, readLocal } from './localRepository';
import { captureSession, isActiveGuestSession, isCurrentSession } from './session';
import { authenticatedIdentitySource } from './authenticatedIdentitySource';
import { currentHealthConsentStatus, getGuestHealthConsentStatus } from '../healthConsent';
import { readBrowserValueStrict } from './browserStorage';
import { persistOwnerBoundWorkoutSnapshot } from './deviceCriticalState';
import { readDeviceValueStrict } from './deviceStorage';
import { readWorkoutDeviceIntent, unwrapWorkoutDeviceSnapshot } from './workoutDeviceIntent';
import { equivalentWorkoutSnapshot } from './workoutSnapshotEquality';
import type { WorkoutSession } from '../../types';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { markTabSnapshotClean, readTabSnapshotState } from './tabSnapshotCausality';
import { assertNoOpenKindeCandidateRealmForSynchronousReload, isKindeCandidateReloadCurrent,
    verifyKindeCandidateReload } from './kindeCandidateReloadFence';

function isUnauthenticatedReloadSession(session: ReturnType<typeof captureSession>): boolean {
    try {
        const state = useAppStore.getState();
        // The login screen has no active guest generation. No in-memory business
        // state can be attributed to it, so a reload leaves stored archives intact.
        if (authenticatedIdentitySource.readUid() !== null || readBrowserValueStrict('logbook_is_guest') === 'true'
            || isActiveGuestSession() || state.userData != null || state.localWorkout != null
            || state.dataOwner != null || state.syncing || state.localPersistenceBlocked) return false;
        return equal(captureSession(), session);
    } catch {
        return false;
    }
}

export function isReloadSessionCurrent(session: ReturnType<typeof captureSession> & { kindeReloadEpoch?: number }): boolean {
    const { kindeReloadEpoch, ...identitySession } = session;
    // The Kinde reload generation is a document-local guard, not a legacy
    // SessionSnapshot field. Keep the existing identity comparison exact.
    return isKindeCandidateReloadCurrent(kindeReloadEpoch)
        && (isUnauthenticatedReloadSession(identitySession) || isCurrentSession(identitySession));
}

export function prepareForRequiredUpdateReload() {
    assertNoOpenKindeCandidateRealmForSynchronousReload();
    const session = captureSession();
    const state = useAppStore.getState();
    if (state.localPersistenceBlocked) {
        throw new Error('Persistenza locale bloccata: ricaricamento sospeso per proteggere le modifiche non salvate.');
    }
    persistOwnerBoundWorkoutSnapshot(session, state.dataOwner, state.localWorkout);
    if (!isCurrentSession(session)) throw new Error('Sessione cambiata. Ripeti l’aggiornamento.');
    return session;
}

export class UnverifiedTabSnapshotError extends Error {
    constructor() {
        super('Impossibile verificare in sicurezza la provenienza delle modifiche locali. Riapri TheLogBook e riprova.');
        this.name = 'UnverifiedTabSnapshotError';
    }
}

type ReloadOptions = { discardUnverifiedInMemoryData?: boolean };

function isConsentSuspended(owner: string): boolean {
    const status = owner === 'guest'
        ? getGuestHealthConsentStatus()
        : currentHealthConsentStatus(owner.slice(5));
    // A generic verification error or first-consent screen is NOT proof that
    // the person deliberately withdrew consent.
    return status === 'withdrawn' || status === 'pending'
        || status === 'reaccepting' || status === 'recovery-required'
        || status === 'erasure-required' || status === 'stale-request';
}

export async function prepareForReload(options: ReloadOptions = {}): Promise<ReturnType<typeof captureSession> & { kindeReloadEpoch?: number }> {
    const session = captureSession();
    flushSync(() => draftRegistry.flushAll({ strict: true }));
    // Kinde fitness owns a separate encrypted journal and does not install a
    // legacy identity reader. Prove its vault before the unauthenticated fast path.
    const kindeReloadEpoch = await verifyKindeCandidateReload();
    const reloadSession = { ...session, kindeReloadEpoch };
    if (useAppStore.getState().localPersistenceBlocked) {
        throw new Error('Persistenza locale bloccata: le ultime bozze non sono state salvate. Riapri TheLogBook senza eliminare i dati.');
    }
    if (isUnauthenticatedReloadSession(session)) {
        if (!isReloadSessionCurrent(reloadSession)) throw new Error('Sessione cambiata. Ripeti l’aggiornamento.');
        return reloadSession;
    }
    try { await useAppStore.getState().flushPendingSyncs(); }
    catch { /* Remote rejection is compatible with reload only if the local copy is verified below. */ }
    if (!isCurrentSession(session)) throw new Error('Sessione cambiata. Ripeti l’aggiornamento.');
    if (useAppStore.getState().localPersistenceBlocked) throw new Error('Persistenza locale bloccata: aggiornamento sospeso.');
    let envelope = await readLocal(session.owner);
    if (!isCurrentSession(session)) throw new Error('Sessione cambiata. Ripeti l’aggiornamento.');
    let state = useAppStore.getState();
    if (state.userData && envelope && !equal(UserDataSchema.parse(envelope.data), UserDataSchema.parse(state.userData))) {
        const tabSnapshot = readTabSnapshotState(session);
        if (!tabSnapshot && !(options.discardUnverifiedInMemoryData === true
            && state.dataOwner === session.owner && isConsentSuspended(session.owner))) {
            throw new UnverifiedTabSnapshotError();
        }

        // The owner explicitly accepted discarding unverified RAM state from
        // the SUSPENDED consent screen. Do not project it into a journal or
        // touch the durable envelope. A missing envelope is still fatal below.
        if (tabSnapshot?.dirty) {
            // Replay only the changes made by this tab since its last known durable base.
            // commitLocal applies that causal delta over the latest shared IndexedDB envelope,
            // preserving entities written by another tab in the meantime.
            await commitLocal(session.owner, state.userData, tabSnapshot.base, () => isCurrentSession(session));
            if (!isCurrentSession(session)) throw new Error('Sessione cambiata. Ripeti l’aggiornamento.');
            envelope = await readLocal(session.owner);
            if (!envelope) throw new Error('Le ultime modifiche non sono ancora salvate sul dispositivo. Riprova tra poco.');
        }

        // A clean tab that differs from IndexedDB is stale: it has no local intent to replay.
        // Align memory to the durable shared envelope instead of manufacturing deletions.
        const aligned = UserDataSchema.parse(envelope.data) as unknown as UserData;
        useAppStore.setState({ userData: aligned });
        markTabSnapshotClean(session, aligned);
        state = useAppStore.getState();
    }
    if (state.userData && (!envelope || !equal(UserDataSchema.parse(envelope.data), UserDataSchema.parse(state.userData)))) {
        throw new Error('Le ultime modifiche non sono ancora salvate sul dispositivo. Riprova tra poco.');
    }
    if (state.userData && envelope) markTabSnapshotClean(session, state.userData);
    if (useAppStore.getState().localPersistenceBlocked) throw new Error('Persistenza locale bloccata: aggiornamento sospeso.');
    if (isConsentSuspended(session.owner)) {
        // A withdrawn consent does not authorize writing device-critical data.
        // Authenticate the existing copies, but NEVER replace them with the
        // possibly stale suspended-screen RAM snapshot (especially null).
        const stored = readDeviceValueStrict('workout', session.owner);
        const intent = session.owner.startsWith('user:')
            ? readWorkoutDeviceIntent(session.owner)
            : null;
        // This read is diagnostic during suspension, not an authorization to
        // replay the saved snapshot into the newly accepted consent epoch.
        const durableWorkout: WorkoutSession | null = intent?.workout
            ?? (stored === null ? null
                : unwrapWorkoutDeviceSnapshot(JSON.parse(stored) as unknown, session.owner).workout as WorkoutSession);
        if (state.localWorkout && !equivalentWorkoutSnapshot(state.localWorkout, durableWorkout)
            && options.discardUnverifiedInMemoryData !== true) {
            throw new UnverifiedTabSnapshotError();
        }
    } else {
        persistOwnerBoundWorkoutSnapshot(session, state.dataOwner, state.localWorkout);
    }
    if (!isCurrentSession(session)) throw new Error('Sessione cambiata. Ripeti l’operazione.');
    if (!isReloadSessionCurrent(reloadSession)) throw new Error('Sessione cambiata. Ripeti l’aggiornamento.');
    return reloadSession;
}
