import { useState, useMemo, useCallback, type ReactNode } from 'react';
import { CheckCircle2, Trash2, Save, Search } from 'lucide-react';
import type { useWorkoutSession } from '../../hooks/useWorkoutSession';
import { useWakeLock } from '../../hooks/useWakeLock';
import { parseManualDuration } from '../../lib/utils/duration';
import SessionHeader from './SessionHeader';
import SessionExerciseAccordion from './session/SessionExerciseAccordion';
import SessionRatings from './session/SessionRatings';
import { GlobalTimer } from './session/GlobalTimer';
import { BufferedWorkoutScope } from '../UI/bufferedWorkoutScope';
import { ExerciseSearchDropdown } from './ExerciseSearchDropdown';
import type { SessionExerciseSet } from '../../types';

const EMPTY_HISTORY_ARRAY: Array<{ date: string; sets: SessionExerciseSet[]; note: string }> = [];

const remapIndexAfterMove = (index: number | null, fromIndex: number, toIndex: number): number | null => {
    if (index === null || fromIndex === toIndex) return index;
    if (index === fromIndex) return toIndex;
    if (fromIndex < toIndex && index > fromIndex && index <= toIndex) return index - 1;
    if (fromIndex > toIndex && index >= toIndex && index < fromIndex) return index + 1;
    return index;
};

export interface ActiveWorkoutSessionProps {
    isActive?: boolean;
    onNavigateToHistory?: () => void;
    onRequestEnd?: () => void;
}

type WorkoutSessionEditorProps = ActiveWorkoutSessionProps & {
    session: Pick<ReturnType<typeof useWorkoutSession>,
        | 'activeWorkout' | 'library' | 'history' | 'deleteWorkout'
        | 'addExtraExercise' | 'reorderExercises' | 'removeActiveExercise' | 'addSet' | 'removeSet'
        | 'removeLastSet' | 'updateSet' | 'addSpecialSet' | 'updateSpecialSet' | 'removeSpecialSet'
        | 'updateSetTarget' | 'updateSetupNote' | 'updateSessionNote' | 'updateTechnicalStandard'>;
    historyEditor?: Pick<ReturnType<typeof useWorkoutSession>,
        | 'historySaving' | 'saveHistoryEdit' | 'cancelHistoryEdit'
        | 'mood' | 'setMood' | 'pump' | 'setPump' | 'fatigue' | 'setFatigue' | 'water' | 'setWater'
        | 'manualDuration' | 'setManualDuration' | 'pains' | 'setPains' | 'togglePain'>;
    isCurrentTarget: (workoutId: string, index: number, exerciseId: string | undefined) => boolean;
    onClockAnomaly?: () => void;
    restTimer?: ReactNode;
};

export function WorkoutSessionEditor({
    session, historyEditor, isCurrentTarget, onClockAnomaly, restTimer, onNavigateToHistory, onRequestEnd, isActive = true,
}: WorkoutSessionEditorProps) {
    const {
        activeWorkout, library, history,
        deleteWorkout,
        addExtraExercise, reorderExercises, removeActiveExercise,
        addSet, removeSet, removeLastSet, updateSet,
        addSpecialSet, updateSpecialSet, removeSpecialSet, updateSetTarget,
        updateSetupNote, updateSessionNote, updateTechnicalStandard
    } = session;
    const editing = activeWorkout?.isEditingHistory ? historyEditor : undefined;

    useWakeLock(isActive && !activeWorkout?.isEditingHistory);

    const [openHistoryExIndex, setOpenHistoryExIndex] = useState<number | null>(null);
    const [openSetupExIndex, setOpenSetupExIndex] = useState<number | null>(null);
    const [openSpecialMenuId, setOpenSpecialMenuId] = useState<string | null>(null);
    const [currentExerciseIndex, setCurrentExerciseIndex] = useState(0);

    const totalExercises = activeWorkout?.exercises?.length ?? 0;
    const safeCurrentExerciseIndex = totalExercises === 0
        ? 0
        : Math.min(currentExerciseIndex, totalExercises - 1);

    const handleMoveToPosition = useCallback((fromIndex: number, toIndex: number) => {
        reorderExercises(fromIndex, toIndex);
        setOpenHistoryExIndex(prev => remapIndexAfterMove(prev, fromIndex, toIndex));
        setOpenSetupExIndex(prev => remapIndexAfterMove(prev, fromIndex, toIndex));
        setCurrentExerciseIndex(prev => remapIndexAfterMove(prev, fromIndex, toIndex) ?? 0);
    }, [reorderExercises]);

    const handleRemoveExercise = useCallback((exIndex: number) => {
        void removeActiveExercise(exIndex, (removedIndex) => {
            if (openHistoryExIndex === removedIndex) setOpenHistoryExIndex(null);
            else if (openHistoryExIndex !== null && openHistoryExIndex > removedIndex) {
                setOpenHistoryExIndex(openHistoryExIndex - 1);
            }
            if (openSetupExIndex === removedIndex) setOpenSetupExIndex(null);
            else if (openSetupExIndex !== null && openSetupExIndex > removedIndex) {
                setOpenSetupExIndex(openSetupExIndex - 1);
            }
            setCurrentExerciseIndex(current => current > removedIndex ? current - 1 : current);
        });
    }, [removeActiveExercise, openHistoryExIndex, openSetupExIndex]);

    const handleToggleHistory = useCallback((exIndex: number) => {
        setOpenHistoryExIndex(prev => (prev === exIndex ? null : exIndex));
    }, []);

    const handleToggleSetup = useCallback((exIndex: number) => {
        setOpenSetupExIndex(prev => (prev === exIndex ? null : exIndex));
    }, []);

    const handleUpdateSetupNote = useCallback((exId: string, note: string) => {
        return updateSetupNote(exId, note).catch(error => {
            console.error('Salvataggio nota esercizio non completato:', error);
            return false;
        });
    }, [updateSetupNote]);

    const handleUpdateSessionNote = useCallback((exIndex: number, note: string) => {
        updateSessionNote(exIndex, note);
    }, [updateSessionNote]);

    const handleUpdateTechnicalStandard = useCallback((exIndex: number, value: string) => {
        updateTechnicalStandard(exIndex, value);
    }, [updateTechnicalStandard]);

    const handleAddSet = useCallback((exIndex: number) => {
        addSet(exIndex);
    }, [addSet]);

    const handleRemoveSet = useCallback((exIndex: number, sIndex: number, setId: string,
        exerciseId?: string, workoutId?: string | null, expectedSet?: SessionExerciseSet) => {
        removeSet(exIndex, sIndex, setId, exerciseId, workoutId, expectedSet);
    }, [removeSet]);

    const handleRemoveLastSet = useCallback((exIndex: number) => {
        void removeLastSet(exIndex);
    }, [removeLastSet]);

    const handleUpdateSet = useCallback((exIndex: number, setId: string, field: string, val: unknown) => {
        updateSet(exIndex, setId, field, val);
    }, [updateSet]);

    const handleAddSpecialSet = useCallback((exIndex: number, type: string, setId: string) => {
        addSpecialSet(exIndex, setId, type, () => setOpenSpecialMenuId(null));
    }, [addSpecialSet]);

    const handleUpdateSpecialSet = useCallback((exIndex: number, setId: string, type: 'segments', segmentId: string, field: string, val: unknown) => {
        updateSpecialSet(exIndex, setId, type, segmentId, field, val);
    }, [updateSpecialSet]);

    const handleRemoveSpecialSet = useCallback((exIndex: number, setId: string, type: 'segments', segmentId: string) => {
        removeSpecialSet(exIndex, setId, type, segmentId);
    }, [removeSpecialSet]);

    const handleUpdateSetTarget = useCallback((exIndex: number, setId: string, reps: number | undefined) => {
        updateSetTarget(exIndex, setId, reps);
    }, [updateSetTarget]);

    const handleToggleSpecialMenu = useCallback((setId: string) => {
        setOpenSpecialMenuId(prev => (prev === setId ? null : setId));
    }, []);

    const exerciseHistoryMap = useMemo(() => {
        const map = new Map<string, Array<{ date: string; sets: SessionExerciseSet[]; note: string }>>();
        if (!history || history.length === 0) return map;

        for (const workout of history) {
            if (!workout.exercises) continue;
            for (const exercise of workout.exercises) {
                if (!exercise.exId) continue;
                if (!map.has(exercise.exId)) map.set(exercise.exId, []);
                const list = map.get(exercise.exId)!;
                if (list.length < 2) {
                    list.push({
                        date: workout.date || '',
                        sets: exercise.sets || [],
                        note: exercise.sessionNote,
                    });
                }
            }
        }
        return map;
    }, [history]);

    const libraryMap = useMemo(() => new Map(library.map(item => [item.id, item])), [library]);

    if (!activeWorkout) return null;

    const handleSaveHistory = async () => {
        const ok = await editing?.saveHistoryEdit();
        if (ok && onNavigateToHistory) onNavigateToHistory();
    };

    const handleCancelHistory = async () => {
        const ok = await editing?.cancelHistoryEdit();
        if (ok && onNavigateToHistory) onNavigateToHistory();
    };

    const handleAddExtraExercise = (exerciseId: string) => {
        addExtraExercise(exerciseId);
        setCurrentExerciseIndex(activeWorkout.exercises.length);
    };

    return (
        <BufferedWorkoutScope.Provider key={String(activeWorkout.id)} value={String(activeWorkout.id)}>
            <div className="training-sub-view active workout-session">
            <SessionHeader
                restTimer={restTimer}
                isEditingHistory={activeWorkout.isEditingHistory}
                routineName={activeWorkout.routineName}
                date={activeWorkout.date}
                onCancelHistory={handleCancelHistory}
                historySaving={editing?.historySaving}
                currentExerciseIndex={safeCurrentExerciseIndex}
                totalExercises={totalExercises}
            />

            <div className="session-exercise-list">
                {totalExercises === 0 ? (
                    <div className="session-empty-state">
                        Nessun esercizio presente in questa sessione.
                    </div>
                ) : (
                    activeWorkout.exercises.map((exItem, exIndex: number) => {
                        const libDef = libraryMap.get(exItem.exId);
                        const pastWorkouts = exerciseHistoryMap.get(exItem.exId) || EMPTY_HISTORY_ARRAY;
                        const applyToOriginalExercise = <Result,>(index: number, action: () => Result) =>
                            isCurrentTarget(String(activeWorkout.id), index, exItem.id) ? action() : undefined;

                        return (
                            <SessionExerciseAccordion
                                key={exItem.id || `${exItem.exId}_${exIndex}`}
                                exItem={exItem}
                                exIndex={exIndex}
                                totalExercises={totalExercises}
                                libDef={libDef}
                                pastWorkouts={pastWorkouts}
                                isHistoryOpen={openHistoryExIndex === exIndex}
                                isSetupOpen={openSetupExIndex === exIndex}
                                openSpecialMenuId={openSpecialMenuId}
                                onMoveToPosition={(index, target) => applyToOriginalExercise(index, () => handleMoveToPosition(index, target))}
                                onToggleHistory={index => applyToOriginalExercise(index, () => handleToggleHistory(index))}
                                onToggleSetup={index => applyToOriginalExercise(index, () => handleToggleSetup(index))}
                                onRemoveExercise={index => applyToOriginalExercise(index, () => handleRemoveExercise(index))}
                                onUpdateSetupNote={(exId, note) => applyToOriginalExercise(exIndex, () => handleUpdateSetupNote(exId, note))}
                                onUpdateSessionNote={(index, note) => applyToOriginalExercise(index, () => handleUpdateSessionNote(index, note))}
                                onUpdateTechnicalStandard={(index, note) => applyToOriginalExercise(index, () => handleUpdateTechnicalStandard(index, note))}
                                onAddSet={index => applyToOriginalExercise(index, () => handleAddSet(index))}
                                onRemoveSet={(index, setIndex, setId, exerciseId, workoutId, expectedSet) => applyToOriginalExercise(index,
                                    () => handleRemoveSet(index, setIndex, setId, exerciseId, workoutId, expectedSet))}
                                onRemoveLastSet={index => applyToOriginalExercise(index, () => handleRemoveLastSet(index))}
                                onUpdateSet={(index, setId, field, value) => applyToOriginalExercise(index,
                                    () => handleUpdateSet(index, setId, field, value))}
                                onAddSpecialSet={(index, type, setId) => applyToOriginalExercise(index,
                                    () => handleAddSpecialSet(index, type, setId))}
                                onUpdateSpecialSet={(index, setId, type, segmentId, field, value) => applyToOriginalExercise(index,
                                    () => handleUpdateSpecialSet(index, setId, type, segmentId, field, value))}
                                onRemoveSpecialSet={(index, setId, type, segmentId) => applyToOriginalExercise(index,
                                    () => handleRemoveSpecialSet(index, setId, type, segmentId))}
                                onUpdateSetTarget={(index, setId, reps) => applyToOriginalExercise(index,
                                    () => handleUpdateSetTarget(index, setId, reps))}
                                onToggleSpecialMenu={setId => applyToOriginalExercise(exIndex, () => handleToggleSpecialMenu(setId))}
                                isCurrent={safeCurrentExerciseIndex === exIndex}
                                initiallyExpanded={Boolean(activeWorkout.isEditingHistory)}
                                onActivate={index => applyToOriginalExercise(index, () => setCurrentExerciseIndex(index))}
                            />
                        );
                    })
                )}
            </div>

            <section className="session-extra-exercise" aria-labelledby="session-extra-exercise-title">
                <div className="session-extra-exercise-heading">
                    <Search size={20} aria-hidden="true" />
                    <div>
                        <h2 id="session-extra-exercise-title">Aggiungi esercizio</h2>
                        <p>Cerca nel catalogo e aggiungilo alla sessione corrente.</p>
                    </div>
                </div>
                <ExerciseSearchDropdown
                    library={library}
                    onSelectExercise={handleAddExtraExercise}
                    placeholder="Cerca esercizio per nome..."
                />
            </section>

            {editing && (
                <SessionRatings
                    water={editing.water}
                    setWater={editing.setWater}
                    mood={editing.mood}
                    setMood={editing.setMood}
                    pump={editing.pump}
                    setPump={editing.setPump}
                    fatigue={editing.fatigue}
                    setFatigue={editing.setFatigue}
                    pains={editing.pains}
                    onTogglePain={editing.togglePain}
                    onSetPains={editing.setPains}
                />
            )}

            {editing ? (
                <div className="session-manual-duration">
                    <label htmlFor="workout-manual-duration">Durata della sessione</label>
                    <input
                        id="workout-manual-duration"
                        type="text"
                        value={editing.manualDuration}
                        onChange={event => editing.setManualDuration(event.target.value)}
                        onBlur={() => {
                            const normalized = parseManualDuration(editing.manualDuration);
                            if (normalized !== null) editing.setManualDuration(normalized);
                        }}
                        onFocus={event => event.target.select()}
                        placeholder="00:00:00"
                    />
                </div>
            ) : (
                <GlobalTimer workoutId={String(activeWorkout.id ?? '')} startTime={activeWorkout.globalStartTime}
                    isActive={isActive} onClockAnomaly={onClockAnomaly} />
            )}

            {editing ? (
                <div className="session-edit-actions">
                    <button className="btn btn-primary" disabled={editing.historySaving} onClick={handleSaveHistory}>
                        <Save size={20} aria-hidden="true" /> Salva modifiche
                    </button>
                    <button className="btn btn-danger" disabled={editing.historySaving} onClick={handleCancelHistory}>
                        Annulla modifica
                    </button>
                </div>
            ) : (
                <div className="session-finish-row">
                    <button className="btn btn-danger" onClick={() => void deleteWorkout()}>
                        <Trash2 size={20} aria-hidden="true" /> Elimina
                    </button>
                    <button className="btn btn-success" onClick={onRequestEnd}>
                        <CheckCircle2 size={20} aria-hidden="true" /> Termina allenamento
                    </button>
                </div>
            )}
            </div>
        </BufferedWorkoutScope.Provider>
    );
}
