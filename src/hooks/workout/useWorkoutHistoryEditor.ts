import { useCallback, useState } from 'react';
import { readDeviceValueStrict, writeDeviceValue } from '../../lib/sync/deviceStorage';
import { captureSession, isCurrentSession } from '../../lib/sync/session';
import type { WorkoutSession } from '../../types';
import { useAppStore } from '../../store/useAppStore';
import { useDialogStore } from '../../store/useDialogStore';
import { assertHistoryEditorContext, claimHistorySave, HISTORY_EDITOR_CONTEXT, isHistorySavePending, releaseHistorySave, restoreSessionAfterHistoryEdit } from './historyEditorContext';
import { prepareHistoricalWorkoutForEditing, prepareHistoricalWorkoutForSave } from '../../lib/workoutSessionPreparation';
import { parseManualDuration } from '../../lib/utils/date';

type EditorDependencies = {
    setLocalWorkout: ReturnType<typeof useAppStore.getState>['setLocalWorkout'];
    dispatchDomainOperation: ReturnType<typeof useAppStore.getState>['dispatchDomainOperation'];
    showAlert: ReturnType<typeof useDialogStore.getState>['showAlert'];
    showConfirm: ReturnType<typeof useDialogStore.getState>['showConfirm'];
};

// Keep the owner-scoped save guard and suspended device session in one
// lifecycle boundary, even when multiple UI surfaces mount this hook.
export function useWorkoutHistoryEditor({
    setLocalWorkout, dispatchDomainOperation, showAlert, showConfirm,
}: EditorDependencies) {
    const [historySaving, setHistorySaving] = useState(false);

    const startEditHistoricalWorkout = useCallback(async (workout: WorkoutSession) => {
        const state = useAppStore.getState();
        const currentLocal = state.localWorkout;
        const session = captureSession();
        if (isHistorySavePending(session.owner)) return false;
        if (currentLocal?.isEditingHistory) {
            await showAlert('Stai già modificando un allenamento dello storico. Finisci prima quello.');
            return false;
        }
        const suspended = currentLocal ?? state.userData?.activeWorkout ?? null;
        if (suspended) {
            const ok = await showConfirm("Hai già una sessione in corso. Vuoi modificare lo storico mantenendo la sessione attiva? Potrai riprenderla quando esci dall'editor.");
            if (!ok) return false;
        }
        const latest = useAppStore.getState();
        if (!isCurrentSession(session) || latest.localWorkout !== currentLocal
            || latest.userData?.activeWorkout !== state.userData?.activeWorkout
            || isHistorySavePending(session.owner)) return false;
        const selectedHistory = state.userData?.history?.find(item => item.id === workout.id);
        if (!selectedHistory || latest.userData?.history?.find(item => item.id === workout.id) !== selectedHistory) return false;

        // The UI can pass an outdated snapshot before confirmation begins.
        // Only the history record verified against the current store is editable.
        const editingWorkout = prepareHistoricalWorkoutForEditing(selectedHistory);
        try {
            // Preserve the device's authoritative session (including unsynced sets)
            // before replacing the visible snapshot with a history editor.
            const previousContext = readDeviceValueStrict(HISTORY_EDITOR_CONTEXT, session.owner);
            // A previous editor's suspended workout remains recovery evidence,
            // even when its owner is still valid.
            assertHistoryEditorContext(previousContext);
            if (previousContext !== null) {
                throw new Error('Contesto di un precedente editor ancora presente: copia preservata.');
            }
            const nextContext = JSON.stringify({
                version: 1,
                editorId: editingWorkout.id,
                suspended,
            });
            if (readDeviceValueStrict(HISTORY_EDITOR_CONTEXT, session.owner) !== previousContext) {
                throw new Error('Contesto editor modificato da un’altra scheda: copia preservata.');
            }
            writeDeviceValue(HISTORY_EDITOR_CONTEXT, nextContext, session.owner);
            try {
                setLocalWorkout(editingWorkout);
            } catch (error) {
                // Context and device workout are separate Web Storage keys.
                // Roll back only our own context; do not discard a newer tab's copy.
                if (isCurrentSession(session)
                    && readDeviceValueStrict(HISTORY_EDITOR_CONTEXT, session.owner) === nextContext) {
                    writeDeviceValue(HISTORY_EDITOR_CONTEXT, previousContext, session.owner);
                }
                throw error;
            }
            // The live timer belongs to the suspended session, not to the editor.
            return true;
        } catch (error) {
            if (isCurrentSession(session)) await showAlert('Non è stato possibile aprire l’allenamento. Lo storico non è cambiato. Riapri TheLogBook e riprova.');
            console.error('Apertura editor storico non durevole:', error);
            return false;
        }
    }, [showConfirm, showAlert, setLocalWorkout]);

    const saveHistoryEdit = useCallback(async () => {
        const session = captureSession();
        if (!claimHistorySave(session.owner)) return false;
        setHistorySaving(true);
        try {
            const editor = useAppStore.getState().localWorkout;
            if (!editor?.isEditingHistory) return false;
            const targetId = editor.originalHistoryId || editor.id;
            if (!targetId) return false;
            const duration = parseManualDuration(editor.manualDurationStr || editor.globalDurationStr || '00:00:00');
            if (duration === null) {
                await showAlert('Durata non valida. Usa HH:MM:SS, MM:SS oppure il numero di minuti.');
                return false;
            }
            const snapshot = JSON.stringify(editor);
            const updatedWorkout = prepareHistoricalWorkoutForSave(
                editor, targetId,
                {
                    mood: editor.moodRating == null ? '' : String(editor.moodRating),
                    pump: editor.pumpRating == null ? '' : String(editor.pumpRating),
                    fatigue: editor.fatigueRating == null ? '' : String(editor.fatigueRating),
                },
                editor.waterLiters == null ? '' : String(editor.waterLiters),
                duration,
            );
            if (!isCurrentSession(session) || !useAppStore.getState().userData) return false;
            const result = await dispatchDomainOperation({ type: 'history.upsert', workout: updatedWorkout });
            if (!result.ok && result.status !== 'local-pending') {
                if (isCurrentSession(session)) await showAlert('Modifiche non salvate. Riprova prima di chiudere.');
                return false;
            }
            if (!isCurrentSession(session)) return false;
            const latest = useAppStore.getState().localWorkout;
            if (!latest?.isEditingHistory || latest.id !== editor.id) return false;
            if (JSON.stringify(latest) !== snapshot) {
                await showAlert('L’allenamento è stato salvato senza le ultime modifiche. Salva di nuovo per tenerle.');
                return false;
            }
            await restoreSessionAfterHistoryEdit(String(editor.id));
            return true;
        } catch (error) {
            console.error('Salvataggio editor storico non completato:', error);
            if (isCurrentSession(session)) {
                await showAlert('Non è certo che le modifiche siano state salvate. Sono ancora aperte: riprova.');
            }
            return false;
        } finally {
            releaseHistorySave(session.owner);
            setHistorySaving(false);
        }
    }, [dispatchDomainOperation, showAlert]);

    const cancelHistoryEdit = useCallback(async () => {
        const session = captureSession();
        if (isHistorySavePending(session.owner)) return false;
        const editor = useAppStore.getState().localWorkout;
        if (!editor?.isEditingHistory) return false;
        if (!(await showConfirm("Annullare le modifiche a questo allenamento?"))) return false;
        if (!isCurrentSession(session) || isHistorySavePending(session.owner)
            || useAppStore.getState().localWorkout !== editor) return false;
        try {
            await restoreSessionAfterHistoryEdit(String(editor.id));
            return true;
        } catch (error) {
            console.error('Ripristino sessione sospesa fallito:', error);
            if (isCurrentSession(session)) await showAlert('Non è stato possibile tornare all’allenamento in corso. Le modifiche sono ancora aperte. Riapri TheLogBook e riprova.');
            return false;
        }
    }, [showConfirm, showAlert]);

    return { historySaving, startEditHistoricalWorkout, saveHistoryEdit, cancelHistoryEdit };
}
