import { useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { useKindeSnapshotEditor } from '../../hooks/useKindeSnapshotEditor';
import { buildExerciseDuplicateOperation } from '../../lib/exerciseDuplicateIntent';
import { exerciseRoutineReferences } from '../../lib/exerciseRoutineReferences';
import type { KindeExerciseDraft } from '../../lib/auth/kindeCandidateExerciseDraft';
import { generateId } from '../../lib/utils/date';
import { useDialogStore } from '../../store/useDialogStore';
import type { Exercise, WorkoutRoutine } from '../../types';
import { hasStoredCatalogDraft } from '../../lib/auth/kindeCandidateCatalogDraft';
import { UnfinishedInput } from '../UI/UnfinishedInput';
import { ExerciseArchive } from './exercises/ExerciseArchive';
import { KindeExerciseEditor } from './exercises/KindeExerciseEditor';
import './training.css';
import { removeUnreadableInput } from '../../hooks/removeUnreadableInput';

const EMPTY_LIBRARY: readonly Exercise[] = [];
const EMPTY_ROUTINES: readonly WorkoutRoutine[] = [];

export function KindeCandidateExercises({ realm }: { realm: ReturnType<typeof useKindeCandidateFitnessLifecycle> }) {
    const [source, setSource] = useState<'personal' | 'catalog'>('personal');
    const [selectedExId, setSelectedExId] = useState<string | null>(null);
    const [editing, setEditing] = useKindeSnapshotEditor<{ draft: KindeExerciseDraft; isCurrent: () => boolean }>(realm.state);
    const [opening, setOpening] = useState(false);
    const openingRef = useRef(false);
    const showAlert = useDialogStore(state => state.showAlert);
    const showConfirm = useDialogStore(state => state.showConfirm);
    const snapshot = realm.state.phase === 'ready' ? realm.state.snapshot : null;
    const data = snapshot?.data;
    const library = data?.library ?? EMPTY_LIBRARY;
    const personalExercises = useMemo(() => library.filter(exercise => !exercise.isDefault), [library]);
    const catalogExercises = useMemo(() => library.filter(exercise => exercise.isDefault), [library]);
    if (!snapshot || !data) return null;
    const routines = data.routines ?? EMPTY_ROUTINES;
    const hasCatalog = catalogExercises.length > 0;
    const showCatalog = hasCatalog && source === 'catalog';

    const openEditor = async (id?: string) => {
        if (openingRef.current) return;
        const witness = realm.captureEditWitness();
        if (!witness?.isCurrent()) return;
        openingRef.current = true;
        setOpening(true);
        try {
            const draft = await realm.openExerciseDraft(id);
            if (!witness.isCurrent()) { draft.close(); return; }
            setEditing({ draft, isCurrent: witness.isCurrent });
        } catch (reason) {
            if (await removeUnreadableInput(realm, reason, witness.isCurrent)) return;
            if (witness.isCurrent()) await showAlert(id === undefined
                ? 'Non è stato possibile aprire l’esercizio. Se avevi scritto qualcosa, è ancora su questo dispositivo: riprova.'
                : 'Non è stato possibile aprire l’esercizio. Potresti averne già uno lasciato a metà: premi «Riprendi» o «Crea» per ritrovarlo.');
        } finally {
            openingRef.current = false;
            setOpening(false);
        }
    };

    const duplicate = async (exercise: Exercise) => {
        if (openingRef.current) return;
        const witness = realm.captureEditWitness();
        if (!witness?.isCurrent()) return;
        try {
            await realm.submit(buildExerciseDuplicateOperation(exercise, library, generateId('ex')));
        } catch {
            if (witness.isCurrent()) await showAlert('Non è certo che l’esercizio sia stato duplicato. Controlla prima di riprovare.');
        }
    };

    const remove = async (id: string) => {
        if (openingRef.current) return;
        const witness = realm.captureEditWitness();
        if (!witness?.isCurrent()) return;
        const expectedRoutineIds = exerciseRoutineReferences(routines, id);
        const count = expectedRoutineIds.length;
        const message = count === 0 ? 'Eliminare questo esercizio dall’archivio personale?'
            : count === 1 ? 'Eliminare questo esercizio dall’archivio e dalla scheda che lo usa?'
                : `Eliminare questo esercizio dall’archivio e dalle ${count} schede che lo usano?`;
        if (!(await showConfirm(message)) || !witness.isCurrent()) return;
        try { await realm.submit({ type: 'exercise.delete', id, expectedRoutineIds }); }
        catch { if (witness.isCurrent()) await showAlert('L’eliminazione dell’esercizio non è confermata. Controlla prima di riprovare.'); }
    };

    return (
        <section className="training-sub-view active exercise-library"
            aria-label={showCatalog ? 'Catalogo esercizi account' : 'Esercizi personali account'}>
            <header className="exercise-library-header">
                <h2>Esercizi</h2>
                {!editing && <button type="button" className="btn btn-primary exercise-create-button"
                    disabled={opening} aria-label="Crea esercizio" onClick={() => { void openEditor(); }}>
                    <Plus size={18} aria-hidden="true" /> Crea
                </button>}
            </header>
            {!editing && hasCatalog && <div className="auth-mode-switch" role="group" aria-label="Fonte esercizi account">
                <button type="button" aria-pressed={!showCatalog}
                    onClick={() => { setSource('personal'); setSelectedExId(null); }}>Personali ({personalExercises.length})</button>
                <button type="button" aria-pressed={showCatalog}
                    onClick={() => { setSource('catalog'); setSelectedExId(null); }}>Catalogo ({catalogExercises.length})</button>
            </div>}
            {!editing && hasStoredCatalogDraft(snapshot, 'draft_exercise')
                && <UnfinishedInput disabled={opening} onResume={() => { void openEditor(); }}>Hai lasciato a metà un esercizio: non è ancora salvato.</UnfinishedInput>}
            {editing ? <KindeExerciseEditor
                draft={editing.draft}
                library={library}
                isCurrent={editing.isCurrent}
                onClose={() => { editing.draft.close(); setEditing(null); }}
                onSave={async () => { await realm.saveExerciseDraft(editing.draft); }}
            /> : <ExerciseArchive
                library={showCatalog ? catalogExercises : personalExercises}
                routines={routines}
                heading={showCatalog ? 'Catalogo esercizi' : hasCatalog ? 'Esercizi personali' : 'La tua libreria'}
                selectedExId={selectedExId}
                onSelectedExIdChange={setSelectedExId}
                onDuplicate={duplicate}
                onEditItem={!showCatalog ? exercise => { void openEditor(exercise.id); } : undefined}
                onDelete={!showCatalog ? remove : undefined}
            />}
        </section>
    );
}
