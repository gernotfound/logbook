import type { StateCreator } from 'zustand';
import equal from 'fast-deep-equal';
import { DomainParsers, UserDataSchema } from '../../lib/schema';
import type { UserData } from '../../types';
import type { AppState } from '../useAppStore';

import { updateStorageMarker } from '../../lib/storageIntegrity';
import { commitLocal, initializeLocal, readLocal, StaleLocalRevisionError } from '../../lib/sync/localRepository';
import { persistWorkoutSnapshot } from '../../lib/sync/workoutDeviceSnapshot';
import { captureSession, isCurrentSession } from '../../lib/sync/session';
import { markTabSnapshotClean, markTabSnapshotDirty } from '../../lib/sync/tabSnapshotCausality';
import { isUpdateRequiredError } from '../../lib/schemaEvolution';
import { assertGuestTransferDeviceWriteAllowed } from '../../lib/sync/guestKindeTransferMutationFence';

export interface DataSlice {
    userData: UserData | null;
    dataOwner: string | null;
    setUserData: (data: UserData | null | ((prev: UserData | null) => UserData | null)) => void;
}

export const parseInitialUserData = (data: unknown): UserData | null => {
    try {
        if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
        return UserDataSchema.parse(data) as UserData;
    } catch (err) {
        console.warn('[BOOT] Errore parsing Zod:', err);
        return null;
    }
};

// Snapshot boundaries from the same browser session must commit in invocation order.
// IndexedDB serializes individual transactions, not the async catalog/read/commit
// sequence preceding them. A failed earlier snapshot rejects its queued intents,
// but cannot poison a newly authenticated session, even with the same UID.
const inFlightSnapshotCommits = new Map<string, Promise<UserData | null>>();

export const saveUserDataToCache = async (data: UserData | null, base?: UserData, expectedRevision?: number): Promise<UserData | null> => {
        const session = captureSession();
        const sessionKey = JSON.stringify(session);
        const prior = inFlightSnapshotCommits.get(sessionKey);
        const persist = async (): Promise<UserData | null> => {
        const guard = () => isCurrentSession(session);
        if (!guard()) throw new Error('Sessione non più autorizzata a salvare dati locali.');
        if (data) {
            const current = await readLocal(session.owner);
            if (!guard()) throw new Error('Sessione cambiata prima del salvataggio locale.');
            if (expectedRevision !== undefined && current?.revision !== expectedRevision) {
                throw new StaleLocalRevisionError(expectedRevision, current?.revision ?? null);
            }
            if (!current) {
                if (expectedRevision !== undefined) throw new StaleLocalRevisionError(expectedRevision, null);
                // A genuine mutation has an observed base and needs a journal
                // even when this is the first envelope for the account.
                if (base) await commitLocal(session.owner, data, base, guard);
                else await initializeLocal(session.owner, data, undefined, guard);
            } else if (base && !equal(UserDataSchema.parse(current.data), UserDataSchema.parse(data))) {
                // An unbased bootstrap is only a seed, never deletion intent.
                await commitLocal(session.owner, data, base, guard, expectedRevision);
            }
            if (!guard()) throw new Error('Sessione cambiata durante il salvataggio locale.');
            const envelope = await readLocal(session.owner);
            if (!envelope) throw new Error('Copia locale non disponibile dopo il salvataggio.');
            if (guard()) updateStorageMarker(Date.now(), undefined, session.owner);
            return envelope.data;
        }
        if (!guard()) throw new Error('Sessione cambiata prima della rimozione locale.');
        // Cache callers cannot prove a lifecycle purge, even if vault metadata
        // was lost while its mirrored control or ciphertext is still recoverable.
        throw new Error('Archivio cifrato: utilizza il percorso verificato di cancellazione locale.');
        };
        // Start the first writer immediately; later writes await its full
        // read/commit/readback, not merely the IndexedDB update callback.
        const operation = prior ? prior.then(persist) : persist();
        inFlightSnapshotCommits.set(sessionKey, operation);
        void operation.then(
            () => { if (inFlightSnapshotCommits.get(sessionKey) === operation) inFlightSnapshotCommits.delete(sessionKey); },
            () => { if (inFlightSnapshotCommits.get(sessionKey) === operation) inFlightSnapshotCommits.delete(sessionKey); },
        );
        return operation;
};

function alignActiveWorkout(
    incoming: UserData['activeWorkout'],
    localWorkout: AppState['localWorkout'],
): { persisted: UserData['activeWorkout']; local: AppState['localWorkout'] } {
    const parsedIncoming = DomainParsers.parseActiveWorkout(incoming) ?? null;
    // Persisted business state and the device draft are separate authorities.
    // Bulk hydration may preserve only the same live session (device keystrokes can
    // be newer than IndexedDB) or a deliberately isolated history edit.
    if (localWorkout) return { persisted: parsedIncoming, local: localWorkout };
    return { persisted: parsedIncoming, local: parsedIncoming };
}

export const createDataSlice: StateCreator<AppState, [], [], DataSlice> = (set, get) => ({
    userData: null,
    dataOwner: null,

    setUserData: (dataOrUpdater) => {
        const state = get();
        // A failed asynchronous snapshot save may have left Zustand ahead of
        // IndexedDB. Never accept a second optimistic edit until recovery.
        if (state.localPersistenceBlocked || state.compatibilityStatus === 'update-required') return;

        const rawNextData = typeof dataOrUpdater === 'function'
            ? (dataOrUpdater as (prev: UserData | null) => UserData | null)(state.userData)
            : dataOrUpdater;

        if (!rawNextData) {
            // Resetting the view must not erase a durable journal.
            set({ userData: null, dataOwner: null, localWorkout: state.localWorkout });
            return;
        }

        const session = captureSession();
        try {
            // Reject a queued editor update before advancing the in-memory
            // snapshot. An IndexedDB handoff marker also fences the commit.
            assertGuestTransferDeviceWriteAllowed(session.owner);
        } catch (error) {
            set({ localPersistenceBlocked: true, syncHealth: 'failed',
                saveError: error instanceof Error ? error.message : 'Trasferimento ospite in corso.' });
            return;
        }
        if (state.userData !== null && state.dataOwner !== session.owner) {
            set({ localPersistenceBlocked: true, syncHealth: 'failed',
                saveError: 'Dati in memoria non attribuiti alla sessione corrente. Riapri TheLogBook.' });
            return;
        }
        if (!isCurrentSession(session)) {
            set({ localPersistenceBlocked: true, syncHealth: 'failed', saveError: 'Sessione locale non più attiva. Riapri TheLogBook per continuare.' });
            return;
        }
        const aligned = alignActiveWorkout(rawNextData.activeWorkout, state.localWorkout);
        if (aligned.local !== state.localWorkout) {
            try {
                persistWorkoutSnapshot(aligned.local, session.owner);
            } catch (error) {
                console.error('Allineamento device-critical del workout fallito:', error);
                set({
                    localPersistenceBlocked: true,
                    syncHealth: 'failed',
                    syncPresentation: 'normal',
                    saveError: 'Impossibile salvare l’allenamento sul dispositivo. I dati in memoria non vengono avanzati per evitare perdita o sovrascritture.',
                });
                return;
            }
        }

        const nextData = UserDataSchema.parse({
            ...rawNextData,
            activeWorkout: aligned.persisted,
        }) as unknown as UserData;
        if (state.userData) markTabSnapshotDirty(session, state.userData);
        set({ userData: nextData, dataOwner: session.owner, localWorkout: aligned.local });

        void saveUserDataToCache(nextData, state.userData ?? undefined)
            .then(durable => {
                if (!durable || !isCurrentSession(session)) return;
                const current = get();
                // Only the exact state instance installed by this setUserData call may
                // reconcile the async durable result. A later direct/store update can be
                // structurally equal while representing a newer lifecycle decision.
                if (current.userData !== nextData) return;
                const reconciled = alignActiveWorkout(durable.activeWorkout, current.localWorkout);
                const alignedData = UserDataSchema.parse({
                    ...durable,
                    activeWorkout: reconciled.persisted,
                }) as unknown as UserData;
                set({ userData: alignedData, dataOwner: session.owner, localWorkout: reconciled.local });
                markTabSnapshotClean(session, alignedData);
            })
            .catch(error => {
                if (!isCurrentSession(session)) return;
                if (isUpdateRequiredError(error)) get().setUpdateRequired(error);
                else set({
                    // The optimistic snapshot may be ahead of IndexedDB. Until
                    // recovery re-establishes a durable base, more edits or a
                    // destructive logout could silently discard its intent.
                    localPersistenceBlocked: true,
                    saveError: 'Impossibile salvare i dati su questo dispositivo. Riapri TheLogBook prima di continuare.',
                    syncHealth: 'failed',
                    syncPresentation: 'normal',
                });
            });
    },
});
