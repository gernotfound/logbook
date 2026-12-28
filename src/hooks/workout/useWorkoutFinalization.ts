import { useCallback, useRef } from 'react';
import { mergeActivePains } from '../../lib/calc/workoutSession';
import { draftRegistry } from '../../lib/utils/draftRegistry';
import { resetGlobalWorkoutTimer } from '../../lib/workoutTimerStorage';
import { readWorkoutRecoveryDraftImage, writeWorkoutRecoveryDraft } from '../../lib/sync/workoutRecoveryDraft';
import { captureSession, isCurrentSession } from '../../lib/sync/session';
import { isWorkoutClockAnomalyError, resetWorkoutClockGuard } from '../../lib/workoutClockGuard';
import { applyWorkoutCompletionDraft, prepareCompletedWorkout, type WorkoutCompletionDraft } from '../../lib/workoutSessionPreparation';
import type { WorkoutSession } from '../../types';
import { useAppStore } from '../../store/useAppStore';
import { useDialogStore } from '../../store/useDialogStore';

type FinalizationDependencies = {
    setLocalWorkout: ReturnType<typeof useAppStore.getState>['setLocalWorkout'];
    dispatchDomainOperation: ReturnType<typeof useAppStore.getState>['dispatchDomainOperation'];
    showAlert: ReturnType<typeof useDialogStore.getState>['showAlert'];
    showConfirm: ReturnType<typeof useDialogStore.getState>['showConfirm'];
};

const STILL_OPEN = 'L’allenamento è ancora aperto: le ultime modifiche non sono salvate sul dispositivo. Libera spazio e riprova.';

// Durable workout closure must precede cleanup of device snapshots, timers and drafts.
// Preserve the existing session identity guards and fail-closed recovery paths.
export function useWorkoutFinalization({
    setLocalWorkout, dispatchDomainOperation, showAlert, showConfirm,
}: FinalizationDependencies) {
    const endingRef = useRef(false);

    const endWorkout = useCallback(async (
        confirmEnd = true,
        requestedEndTime?: number,
        completionDraft?: WorkoutCompletionDraft,
    ): Promise<WorkoutSession | null> => {
        if (endingRef.current) return null;
        endingRef.current = true;
        try {
        const expectedId = useAppStore.getState().localWorkout?.id;
        if (!expectedId) return null;
        let session: ReturnType<typeof captureSession>;
        try {
            session = captureSession();
        } catch {
            useAppStore.setState({
                localPersistenceBlocked: true, syncHealth: 'failed', syncPresentation: 'normal',
                saveError: 'L’allenamento è ancora aperto: non è stato possibile terminarlo. Riapri TheLogBook e riprova.',
            });
            return null;
        }
        if (confirmEnd && !(await showConfirm("Terminare l'allenamento?"))) return null;
        // An earlier completion must not act on a new session.
        if (!isCurrentSession(session)) return null;
        try {
            draftRegistry.flushAll({ strict: true });
        } catch {
            if (!isCurrentSession(session)) return null;
            useAppStore.setState({
                localPersistenceBlocked: true,
                syncHealth: 'failed',
                syncPresentation: 'normal',
                saveError: STILL_OPEN,
            });
            if (isCurrentSession(session)) {
                await showAlert(STILL_OPEN);
            }
            return null;
        }
        const currentWorkout = useAppStore.getState().localWorkout;
        if (!isCurrentSession(session) || !currentWorkout || currentWorkout.id !== expectedId) return null;

        const endTime = requestedEndTime ?? new Date().getTime();
        const workoutForCompletion = completionDraft
            ? applyWorkoutCompletionDraft(currentWorkout, completionDraft)
            : currentWorkout;
        const { finishedWorkout, sessionPains } = prepareCompletedWorkout(workoutForCompletion, endTime);

        try {
            const currentData = useAppStore.getState().userData;
            if (!currentData) throw new Error('Dati utente non caricati');
            const finalActivePains = mergeActivePains(
                currentData.activePains || [],
                sessionPains
            );
            const result = await dispatchDomainOperation({
                type: 'workout.complete',
                workout: finishedWorkout,
                expectedActiveWorkoutId: expectedId,
                activePains: finalActivePains,
            });
            if (!result.ok && result.status !== 'local-pending') return null;
            if (!isCurrentSession(session)
                || useAppStore.getState().localWorkout?.id !== expectedId) return null;
            // IndexedDB already contains the completed workout. If device cleanup
            // fails, startup reconciles the stale snapshot against durable history.
            try {
                setLocalWorkout(null);
            } catch (error) {
                console.error('Workout completato ma cleanup device-local non riuscito:', error);
                // The authoritative closure is durable in IndexedDB. Keep the
                // failure barrier and retire only the in-memory obsolete workout.
                useAppStore.setState({ localWorkout: null });
                await showAlert('L’allenamento è salvato nello storico. Se risulta ancora in corso, riapri TheLogBook.');
                return finishedWorkout;
            }
            if (!resetGlobalWorkoutTimer()) {
                useAppStore.setState({ localPersistenceBlocked: true, syncHealth: 'failed',
                    saveError: 'Allenamento salvato. Il timer potrebbe segnare un tempo sbagliato: riapri TheLogBook.' });
            }
            resetWorkoutClockGuard(expectedId);
            return useAppStore.getState().userData?.history?.find(item => item.id === expectedId) ?? finishedWorkout;
        } catch (error) {
            if (isCurrentSession(session)) {
                await showAlert(
                    isWorkoutClockAnomalyError(error)
                        ? 'L’orologio del dispositivo è cambiato durante l’allenamento. Correggi data e ora, riapri TheLogBook e poi termina la sessione.'
                        : 'Non è certo che l’allenamento sia stato salvato. Guarda se è nello storico prima di riprovare.',
                );
            }
            return null;
        }
        } finally {
            endingRef.current = false;
        }
    }, [showConfirm, dispatchDomainOperation, setLocalWorkout, showAlert]);

    const deleteWorkout = useCallback(async (): Promise<boolean> => {
        const deletedWorkoutId = useAppStore.getState().localWorkout?.id;
        let expectedSession: ReturnType<typeof captureSession> | null = null;
        try {
            if (!deletedWorkoutId) return false;
            expectedSession = captureSession();
            if (!(await showConfirm("Sei sicuro di voler eliminare questa sessione in corso? Non verrà salvata."))) return false;
            if (!isCurrentSession(expectedSession) || useAppStore.getState().localWorkout?.id !== deletedWorkoutId) return false;
            const finalDraftName = 'draft:post-session:' + deletedWorkoutId;
            const observedFinalDraft = readWorkoutRecoveryDraftImage(finalDraftName, expectedSession.owner).raw;
            const result = await dispatchDomainOperation({ type: 'active-workout.set', workout: null, deletedWorkoutId: String(deletedWorkoutId) });
            if (!result.ok && result.status !== 'local-pending') return false;
            if (!isCurrentSession(expectedSession) || useAppStore.getState().localWorkout?.id !== deletedWorkoutId) return false;
            try {
                setLocalWorkout(null);
            } catch (error) {
                console.error('Workout eliminato ma cleanup device-local non riuscito:', error);
                useAppStore.setState({ localWorkout: null });
                await showAlert('L’allenamento è stato eliminato. Se risulta ancora in corso, riapri TheLogBook.');
                return true;
            }
            // This draft belongs exclusively to the deleted session, not a new
            // workout. Failed best-effort cleanup must not undo a durable deletion.
            try {
                writeWorkoutRecoveryDraft(finalDraftName, expectedSession.owner, null, observedFinalDraft);
            } catch (error) {
                console.warn('Impossibile pulire la bozza finale di una sessione eliminata:', error);
                useAppStore.getState().setSaveError('Allenamento eliminato. Su questo dispositivo è rimasta una copia della valutazione finale.');
            }
            if (!resetGlobalWorkoutTimer()) {
                useAppStore.setState({ localPersistenceBlocked: true, syncHealth: 'failed',
                    saveError: 'Allenamento eliminato. Il timer potrebbe segnare un tempo sbagliato: riapri TheLogBook.' });
            }
            if (deletedWorkoutId) resetWorkoutClockGuard(String(deletedWorkoutId));
            return true;
        } catch (error) {
            console.error('Eliminazione sessione non completata:', error);
            if (!expectedSession || isCurrentSession(expectedSession)) {
                await showAlert('Non è certo che l’allenamento sia stato eliminato. Riapri TheLogBook e controlla.');
            }
            return false;
        }
    }, [showConfirm, dispatchDomainOperation, setLocalWorkout, showAlert]);

    return { endWorkout, deleteWorkout };
}
