import { useReducer, useRef } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { useKindeSnapshotEditor } from '../../hooks/useKindeSnapshotEditor';
import { useDialogStore } from '../../store/useDialogStore';
import { UnfinishedInput } from '../UI/UnfinishedInput';
import { TrainingHistoryView } from './history/TrainingHistoryView';
import { WorkoutReportView } from './report/WorkoutReportView';
import { hasStoredCatalogDraft, KindeDraftDiscarded } from '../../lib/auth/kindeCandidateCatalogDraft';
import type { KindeHistoryWorkoutDraft } from '../../lib/auth/kindeCandidateHistoryWorkoutDraft';
import { KindeHistoryWorkoutEditor } from './KindeHistoryWorkoutEditor';
import './training.css';
import { removeUnreadableInput } from '../../hooks/removeUnreadableInput';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;

/** Only the ready owner-scoped snapshot may supply reports or deletion intents; never the guest writer. */
export function KindeCandidateTrainingHistory({ realm, isActive = true }: { realm: Realm; isActive?: boolean }) {
    const operationInFlight = useRef(false);
    const [editor, setEditor] = useKindeSnapshotEditor<{ draft: KindeHistoryWorkoutDraft; isCurrent: () => boolean }>(realm.state);
    const [, repaint] = useReducer((count: number) => count + 1, 0);
    const showConfirm = useDialogStore(state => state.showConfirm);
    const showAlert = useDialogStore(state => state.showAlert);
    if (realm.state.phase !== 'ready') return null;
    const { history = [], library = [], nutrition } = realm.state.snapshot.data;

    const openEditor = async (id?: string) => {
        if (operationInFlight.current || editor) return;
        const witness = realm.captureEditWitness();
        if (!witness?.isCurrent()) return;
        operationInFlight.current = true;
        let draft: KindeHistoryWorkoutDraft | undefined;
        try {
            draft = await realm.openHistoryWorkoutDraft(id);
            if (!witness.isCurrent()) { draft.close(); return; }
            setEditor({ draft, isCurrent: witness.isCurrent });
        } catch (reason) {
            draft?.close();
            // With the copy gone, the invitation to resume goes too.
            if (reason instanceof KindeDraftDiscarded || await removeUnreadableInput(realm, reason, witness.isCurrent)) repaint();
            else if (witness.isCurrent()) await showAlert('Non è stato possibile aprire l’allenamento. Potresti averne già uno in modifica: se vedi «Riprendi», premilo.');
        } finally { operationInFlight.current = false; }
    };

    const remove = async (id: string) => {
        if (operationInFlight.current || !history.some(workout => workout.id === id)) return;
        const witness = realm.captureEditWitness();
        if (!witness?.isCurrent()) return;
        operationInFlight.current = true;
        try {
            const confirmed = await showConfirm('Eliminare definitivamente questo allenamento dallo storico?');
            // The dialog may resolve after logout, consent revocation or a different owner takes over.
            if (!confirmed || !witness.isCurrent()) return;
            await realm.submit({ type: 'history.delete', id });
            // Pending D1 receipts are owned by the realm; do not replay or claim cloud success here.
        } catch {
            if (witness.isCurrent()) await showAlert('L’eliminazione dell’allenamento non è confermata. Controlla prima di riprovare.');
        } finally {
            operationInFlight.current = false;
        }
    };

    if (editor?.isCurrent()) return <KindeHistoryWorkoutEditor
        key={editor.draft.initial.workout.id} draft={editor.draft} isCurrent={editor.isCurrent}
        realm={realm} onClose={() => setEditor(null)} />;

    return (<>
        {hasStoredCatalogDraft(realm.state.snapshot, 'draft:history-workout')
            && <UnfinishedInput onResume={() => { void openEditor(); }}>Hai lasciato a metà la modifica di un allenamento: non è ancora salvata.</UnfinishedInput>}
        <TrainingHistoryView
            history={history}
            isActive={isActive}
            onEditWorkout={workout => { if (workout.id) void openEditor(workout.id); }}
            onDeleteWorkout={remove}
            renderReport={(workout, onClose) => (
                <WorkoutReportView
                    workout={workout}
                    history={history}
                    library={library}
                    nutrition={nutrition}
                    onClose={onClose}
                />
            )}
        />
    </>);
}
