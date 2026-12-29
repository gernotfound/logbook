import React from 'react';
import { Pencil, Save, Plus } from 'lucide-react';
import MuscleModel from '../MuscleModel';
import { RoutineExerciseItem } from './RoutineExerciseItem';
import { ExerciseSearchDropdown } from '../ExerciseSearchDropdown';
import { useConfirmedClose } from '../../../hooks/useConfirmedClose';
import { routineDraftChanged } from '../../../lib/routineSaveIntent';
import type { ExerciseLibraryItem, ProgressionContract, RoutineExercise, SetTechnique, WorkoutRoutine } from '../../../types';

interface RoutineEditorProps {
    routineName: string;
    setRoutineName: (name: string) => void;
    editingRoutineId: string | null;
    routineExercises: RoutineExercise[];
    /** What is saved for the routine being edited: closing asks only if the form differs. */
    savedRoutine?: WorkoutRoutine;
    library: ExerciseLibraryItem[];
    libraryById?: ReadonlyMap<string, ExerciseLibraryItem>;
    editMuscles: string[];
    editSecMuscles: string[];
    onAddExercise: (exId: string) => void;
    onMoveExercise: (index: number, direction: number) => void;
    onRemoveExercise: (index: number, expected?: RoutineExercise) => void;
    onUpdateSetsCount: (index: number, value: string) => void;
    onUpdateReps: (index: number, field: 'minReps' | 'maxReps', value: string) => void;
    onUpdateSetPlan: (exerciseIndex: number, setIndex: number, tech: SetTechnique) => void;
    onUpdateSetPlanField: (exerciseIndex: number, setIndex: number, field: 'restSeconds' | 'segmentCount' | 'targetReps', value: string) => void;
    onUpdateExerciseMetadata: (exerciseIndex: number, field: 'technicalStandard' | keyof ProgressionContract, value: string) => void;
    onSave: () => void;
    onCancel: () => void;
    /** Leaving keeps what was typed, so the button must not promise to cancel it. */
    keepsInput?: boolean;
    includeExerciseNameInRemovalConfirmation?: boolean;
    isSaving?: boolean;
}

export const RoutineEditor: React.FC<RoutineEditorProps> = ({
    routineName,
    setRoutineName,
    editingRoutineId,
    routineExercises,
    savedRoutine,
    library,
    libraryById,
    editMuscles,
    editSecMuscles,
    onAddExercise,
    onMoveExercise,
    onRemoveExercise,
    onUpdateSetsCount,
    onUpdateReps,
    onUpdateSetPlan,
    onUpdateSetPlanField,
    onUpdateExerciseMetadata,
    onSave,
    onCancel,
    keepsInput = false,
    includeExerciseNameInRemovalConfirmation,
    isSaving
}) => {
    const exerciseSearchId = React.useId();
    const close = useConfirmedClose(onCancel, () => !keepsInput && routineDraftChanged(routineName, routineExercises, savedRoutine));
    const indexedLibrary = React.useMemo(
        () => libraryById ?? new Map(library.map(item => [item.id, item] as const)),
        [libraryById, library],
    );
    return (
        <div>
            <div className="routine-editor-head">
                <h2 className="routine-editor-title">{editingRoutineId ? <><Pencil size={20} aria-hidden="true" /> Modifica scheda</> : <><Plus size={20} aria-hidden="true" /> Crea scheda</>}</h2>
                <button
                    type="button"
                    className="btn routine-editor-close"
                    onClick={() => { void close(); }}
                    disabled={isSaving}
                >
                    Chiudi
                </button>
            </div>

            <div className="routine-editor-field">
                <label htmlFor="routine-name">Nome scheda</label>
                <input
                    id="routine-name"
                    className="routine-name-input"
                    type="text"
                    placeholder="Nome scheda"
                    value={routineName}
                    onChange={event => setRoutineName(event.target.value)}
                    onFocus={event => event.target.select()}
                />
            </div>

            <div className="routine-editor-field">
                <label htmlFor={exerciseSearchId}>Aggiungi esercizio</label>
                <div className="routine-editor-search">
                    <ExerciseSearchDropdown
                        inputId={exerciseSearchId}
                        library={library}
                        onSelectExercise={onAddExercise}
                        placeholder="Cerca esercizi da aggiungere"
                    />
                </div>
            </div>

            <div className="routine-editor-section-head">
                <h3>Esercizi nella scheda</h3>
                <span>{routineExercises.length}</span>
                <span className="routine-editor-count-assistive" aria-hidden="true">
                    Esercizi nella scheda ({routineExercises.length})
                </span>
            </div>

            <div className="routine-editor-muscle-map">
                <MuscleModel
                    selectedMuscles={Array.from(new Set(editMuscles)) as string[]}
                    secondaryMuscles={Array.from(new Set(editSecMuscles)) as string[]}
                    hideLegendVisually
                />
            </div>

            <div className="routine-editor-list">
                {routineExercises.length === 0 ? (
                    <div className="routine-empty-state">Nessun esercizio presente.</div>
                ) : (
                    routineExercises.map((exercise, index) => {
                        const libraryItem = indexedLibrary.get(exercise.exId);
                        return (
                            <RoutineExerciseItem
                                key={index}
                                exercise={exercise}
                                index={index}
                                totalExercises={routineExercises.length}
                                libDef={libraryItem}
                                includeExerciseNameInRemovalConfirmation={includeExerciseNameInRemovalConfirmation}
                                onMove={onMoveExercise}
                                onRemove={onRemoveExercise}
                                onUpdateSetsCount={onUpdateSetsCount}
                                onUpdateReps={onUpdateReps}
                                onUpdateSetPlan={onUpdateSetPlan}
                                onUpdateSetPlanField={onUpdateSetPlanField}
                                onUpdateExerciseMetadata={onUpdateExerciseMetadata}
                            />
                        );
                    })
                )}
            </div>

            <div className="routine-editor-actions">
                <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => { void close(); }}
                    disabled={isSaving}
                >
                    {keepsInput ? 'Chiudi' : 'Annulla'}
                </button>
                <button
                    type="button"
                    className="btn btn-primary"
                    onClick={onSave}
                    disabled={isSaving}
                >
                    {isSaving ? 'Salvataggio...' : (editingRoutineId ? <><Save size={16} aria-hidden="true" /> Salva modifiche</> : 'Salva')}
                </button>
            </div>
        </div>
    );
};
