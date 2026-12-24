/** Account workout session kept on this device from start to finish (PO 2026-12-24).
 * Nothing here needs the network: the account realm delivers the finished
 * workout once, see kindeCandidateWorkoutDraft. */
import type { UserData, WorkoutReadiness, WorkoutSession } from '../../types';
import { getCachedCatalog } from '../catalog/catalogService';
import {
    applyWorkoutCompletionDraft, buildFreeWorkout, buildRoutineWorkout, prepareCompletedWorkout,
} from '../workoutSessionPreparation';
import { stoppedWorkoutTimer } from '../workoutTimerSnapshot';
import { getLocalDateString } from '../utils/date';
import { draftRegistry } from '../utils/draftRegistry';
import { readBrowserValueStrict } from '../sync/browserStorage';
import { protectedDeviceKey } from '../sync/deviceStorageKeys';
import { onlineBusiness } from '../sync/onlineSessionBusiness';
import { parseArchive } from '../sync/onlineSessionLocal';
import { requiredUpdateRecoveryRegistry } from '../sync/requiredUpdateRecovery';
import { openScopedDeviceRecord } from '../sync/scopedDeviceRecord';
import { LocalCiphertextError } from '../sync/secureArchiveCipher';
import { readArchiveRecordApart } from '../sync/secureArchiveRepository';
import { decodeWorkoutRecoveryDraft, encodeAccountWorkoutRecoveryDraft } from '../sync/workoutRecoveryDraftRecord';
import { parseStoredWorkout, WORKOUT_SLOT, type StoredWorkout } from './kindeCandidateWorkoutDraft';
import { deviceKeys, type KindeWorkoutGrant } from './kindeWorkoutGrant';

export type KindeWorkoutOrigin = { kind: 'free' } | { kind: 'routine'; routineId: string; cycleId?: string };

/** The copy exists but cannot be read: only its owner may decide to drop it. */
export class KindeLocalWorkoutUnreadableError extends Error {
    constructor() { super('Copia della seduta non leggibile.'); }
}

/** Exclusive use of the workout slot of this device, across tabs. */
export async function openKindeLocalWorkout(grant: KindeWorkoutGrant) {
    const { owner, healthConsentRevision } = grant;
    const device = await openScopedDeviceRecord(owner, WORKOUT_SLOT, grant.isCurrent);
    let raw = readBrowserValueStrict(protectedDeviceKey(WORKOUT_SLOT, owner));
    const read = (): StoredWorkout | null => {
        let image: ReturnType<typeof device.read>;
        try { image = device.read(); }
        catch (error) { throw error instanceof LocalCiphertextError ? new KindeLocalWorkoutUnreadableError() : error; }
        if (image.raw !== raw) throw new Error('Bozza cambiata: copia più recente conservata.');
        if (image.plaintext === null) return null;
        try {
            const decoded = decodeWorkoutRecoveryDraft(image.plaintext, WORKOUT_SLOT, owner);
            if (decoded.revision !== healthConsentRevision) throw new Error('Bozza di un consenso precedente.');
            return parseStoredWorkout(decoded.value);
        } catch { throw new KindeLocalWorkoutUnreadableError(); }
    };
    // Prove before an update or a reload that the copy on the device is the one on screen.
    const verify = () => { read(); };
    draftRegistry.register(verify);
    const unregister = requiredUpdateRecoveryRegistry.register(verify);
    return {
        read,
        write: (next: StoredWorkout) => {
            const value = parseStoredWorkout(next);
            raw = device.replace(raw, encodeAccountWorkoutRecoveryDraft(WORKOUT_SLOT, owner, healthConsentRevision, value));
            return value;
        },
        discard: () => {
            device.remove();
            raw = null;
        },
        close: () => {
            draftRegistry.unregister(verify);
            unregister();
            return device.close();
        },
    };
}
export type KindeLocalWorkout = Awaited<ReturnType<typeof openKindeLocalWorkout>>;

/** A workout is on this device for someone who has to sign in again. */
export function hasStoredKindeWorkout(): boolean {
    return deviceKeys().some(key => /^logbook:v2:user:k_[A-Za-z0-9_-]{43}:sealed:/.test(key)
        && key.endsWith(':' + WORKOUT_SLOT));
}

/** Library, routines and history as of the last verified opening, read only. */
export async function readKindeLocalDiary(grant: KindeWorkoutGrant): Promise<UserData | null> {
    const raw = await readArchiveRecordApart(grant.owner, grant.isCurrent);
    if (raw === undefined) return null;
    const archive = parseArchive(raw, grant.owner);
    if (archive.sessionWitness !== grant.sessionWitness || archive.fenceEpoch !== grant.fenceEpoch
        || archive.consentRevision !== grant.healthConsentRevision
        || archive.recoveryGeneration !== grant.recoveryGeneration) return null;
    const data = onlineBusiness(archive, grant.legalConsent, await getCachedCatalog());
    return grant.isCurrent() ? data : null;
}

const fresh = (workout: WorkoutSession, online: boolean): StoredWorkout => parseStoredWorkout({
    version: 2, workout, online, readiness: {}, review: null, timer: stoppedWorkoutTimer(), notes: {}, closure: null, submitted: false,
});

export function prepareKindeWorkout(data: UserData, origin: KindeWorkoutOrigin): StoredWorkout {
    if (origin.kind === 'free') return fresh(buildFreeWorkout(), false);
    const routine = data.routines?.find(item => item.id === origin.routineId);
    if (!routine) throw new Error('Scheda non disponibile.');
    const cycle = origin.cycleId !== undefined && origin.cycleId === data.activeCycleId
        ? data.trainingCycles?.find(item => item.id === origin.cycleId && item.routines.some(entry => entry.routineId === routine.id))
        : undefined;
    if (origin.cycleId !== undefined && !cycle) throw new Error('Rotazione del ciclo cambiata.');
    return fresh(buildRoutineWorkout(data, routine, cycle && { cycleId: cycle.id, cycleName: cycle.name }), false);
}

/** A workout transferred from guest mode is already the active one of the account. */
export const adoptAccountWorkout = (workout: WorkoutSession) => fresh(workout, true);

export function startKindeWorkout(stored: StoredWorkout, readiness: Omit<WorkoutReadiness, 'capturedAt'> | null, startedAt: number): StoredWorkout {
    return { ...stored, timer: stoppedWorkoutTimer(), workout: {
        ...stored.workout, date: getLocalDateString(startedAt), globalStartTime: startedAt,
        ...(readiness && Object.values(readiness).some(value => value !== undefined)
            ? { readiness: { capturedAt: startedAt, ...readiness } } : {}),
    } };
}

/** The finished workout is settled now, with the clock that measured it; the
 * delivery can come much later and must not measure it again. */
export function finishKindeWorkout(stored: StoredWorkout, endedAt: number, writtenAt: number): StoredWorkout {
    const { workout, review } = stored;
    if (!Number.isSafeInteger(endedAt) || !workout.globalStartTime || endedAt < workout.globalStartTime) {
        throw new Error('Non è possibile salvare la durata della seduta.');
    }
    const { finishedWorkout } = prepareCompletedWorkout(
        review ? applyWorkoutCompletionDraft(workout, review.values) : workout, endedAt);
    return { ...stored, workout: JSON.parse(JSON.stringify(finishedWorkout)) as WorkoutSession,
        closure: { kind: 'complete', writtenAt } };
}
