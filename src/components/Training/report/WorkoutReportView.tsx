import React, { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { X, Clock, Layers } from 'lucide-react';
import { computeWorkoutReport } from '../../../lib/calc/workoutReport';
import { formatItalianDate, getLocalDateString } from '../../../lib/utils/date';
import { formatDuration } from '../../../lib/utils/duration';
import { WorkoutReportContent } from './WorkoutReportContent';
import { WorkoutRoutineTrend } from './WorkoutRoutineTrend';
import './workout-report.css';
import type { WorkoutSession, Exercise, UserData } from '../../../types';
import { useDialogStore } from '../../../store/useDialogStore';
import { countLabel } from '../../../lib/utils/displayText';
import { saveUnconfirmed } from '../../../lib/userMessage';

interface WorkoutReportViewProps {
    workout: WorkoutSession;
    history: WorkoutSession[];
    library: Exercise[];
    onClose: () => void;
    fromEndWorkout?: boolean;
    nutrition?: UserData['nutrition'];
    onSaveAsRoutine?: (name: string) => Promise<void>;
    /** Whether the finished workout is already safe outside this device. */
    saveStatus?: ReactNode;
}

export const WorkoutReportView: React.FC<WorkoutReportViewProps> = ({
    workout, history, library, onClose, fromEndWorkout, nutrition, onSaveAsRoutine, saveStatus,
}) => {
    const titleId = useId();
    const closeButtonRef = useRef<HTMLButtonElement>(null);
    // React's loading state is not an immediate cross-event exclusion guard.
    const routineSaveInFlightRef = useRef(false);
    const dialogRef = useRef<HTMLDivElement>(null);
    const onCloseRef = useRef(onClose);
    const showAlert = useDialogStore(state => state.showAlert);

    const isFreeWorkoutJustEnded = fromEndWorkout && !workout.routineId;
    const hasExercises = (workout.exercises && workout.exercises.length > 0);
    const canSaveAsRoutine = Boolean(onSaveAsRoutine) && isFreeWorkoutJustEnded && hasExercises;

    const [viewedSessionId, setViewedSessionId] = useState<string>();
    const [isSavingAsRoutine, setIsSavingAsRoutine] = useState(false);
    const [newRoutineName, setNewRoutineName] = useState(`Allenamento libero - ${getLocalDateString()}`);
    const [isSavingRoutineLoading, setIsSavingRoutineLoading] = useState(false);

    useEffect(() => {
        onCloseRef.current = onClose;
    }, [onClose]);

    useEffect(() => {
        const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        closeButtonRef.current?.focus();

        const handleKeyDown = (event: KeyboardEvent) => {
            // GlobalDialog is a portal above this page and manages its own focus.
            if (document.querySelector('[role="alertdialog"][aria-modal="true"]')) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                onCloseRef.current();
            }
            if (event.key === 'Tab') {
                const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(
                    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'
                ) ?? []).filter(element => {
                    const collapsed = element.closest('details:not([open])');
                    return !collapsed || collapsed.querySelector(':scope > summary') === element;
                });
                if (!focusable?.length) return;
                const first = focusable[0];
                const last = focusable[focusable.length - 1];
                if (event.shiftKey && (document.activeElement === first || !dialogRef.current?.contains(document.activeElement))) {
                    event.preventDefault();
                    last.focus();
                } else if (!event.shiftKey && (document.activeElement === last || !dialogRef.current?.contains(document.activeElement))) {
                    event.preventDefault();
                    first.focus();
                }
            }
        };

        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('keydown', handleKeyDown);
            if (previouslyFocused?.isConnected) {
                previouslyFocused.focus();
            } else {
                requestAnimationFrame(() => {
                    document.querySelector<HTMLElement>('.bottom-nav [aria-current="page"]')?.focus();
                });
            }
        };
    }, []);

    const handleSaveAsRoutine = async () => {
        if (!onSaveAsRoutine || routineSaveInFlightRef.current) return;
        if (!newRoutineName.trim()) {
            void showAlert("Inserisci un nome per la scheda.");
            return;
        }
        
        routineSaveInFlightRef.current = true;
        setIsSavingRoutineLoading(true);

        try {
            await onSaveAsRoutine(newRoutineName.trim());
            
            setIsSavingAsRoutine(false);
        } catch {
            // The durable boundary already accepts verified local-pending results.
            // An error message cannot turn a rejected/unsafe save into confirmation.
            void showAlert(saveUnconfirmed('della scheda'));
        } finally {
            routineSaveInFlightRef.current = false;
            setIsSavingRoutineLoading(false);
        }
    };

    const libraryMap = useMemo(() => new Map(library.map(exercise => [exercise.id, exercise])), [library]);
    const report = useMemo(() =>
        computeWorkoutReport(workout, history, libraryMap, undefined, { nutrition }),
    [workout, history, libraryMap, nutrition]);
    const points = report.routineVolume;
    const viewedIndex = viewedSessionId === undefined ? -1 : points?.findIndex(point => point.id === viewedSessionId) ?? -1;
    const viewedWorkout = viewedIndex >= 0 ? history.find(session => session.id === viewedSessionId) : undefined;
    const viewedReport = useMemo(() => viewedWorkout
        ? computeWorkoutReport(viewedWorkout, history, libraryMap, undefined, { nutrition })
        : report, [viewedWorkout, history, libraryMap, nutrition, report]);
    const selected = viewedWorkout ? viewedIndex : (points?.length ?? 1) - 1;
    const displayedWorkout = viewedWorkout ?? workout;

    return (
        <div ref={dialogRef} className="workout-report" role="dialog" aria-modal="true" aria-labelledby={titleId}>
            <div className="workout-report-page">
                <header className="workout-report-header">
                    <div className="workout-report-identity">
                        <span className="workout-report-status">{viewedWorkout ? 'Report allenamento' : 'Allenamento completato'}</span>
                        <h1 id={titleId}>{viewedReport.workoutName}</h1>
                        <p className="workout-report-muted">{formatItalianDate(viewedReport.date)}</p>
                        <div className="workout-report-meta workout-report-muted">
                            <span><Clock size={12} aria-hidden="true" />{formatDuration(viewedReport.durationSeconds)}</span>
                            <span><Layers size={12} aria-hidden="true" />{countLabel(displayedWorkout.exercises.length, 'esercizio', 'esercizi')}</span>
                        </div>
                    </div>
                    <button ref={closeButtonRef} className="btn workout-report-x" type="button" onClick={onClose} aria-label="Chiudi">
                        <X size={24} aria-hidden="true" />
                    </button>
                </header>

                {saveStatus && <div className="workout-report-save-status">
                    {viewedWorkout && <p className="workout-report-muted">Allenamento appena concluso</p>}
                    {saveStatus}
                </div>}

                <WorkoutReportContent workout={displayedWorkout} report={viewedReport} titleId={titleId}
                    routineTrend={points && <WorkoutRoutineTrend points={points} selected={selected} titleId={`${titleId}-volume`}
                        onSelect={index => setViewedSessionId(index === points.length - 1 ? undefined : points[index].id)} />} />

                {/* Footer */}
                <footer className="workout-report-footer">
                    {canSaveAsRoutine && !isSavingAsRoutine && (
                        <button className="btn btn-secondary" style={{ width: '100%', margin: 0, padding: '16px', fontSize: 'var(--font-size-control)', fontWeight: 'bold' }} onClick={() => setIsSavingAsRoutine(true)}>
                            Salva come scheda
                        </button>
                    )}
                    
                    {isSavingAsRoutine && (
                        <div style={{
                            background: 'var(--surface-light)',
                            padding: '16px',
                            borderRadius: 'var(--radius-card)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '12px'
                        }}>
                            <label htmlFor="new-routine-name" style={{ fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)' }}>Nome nuova scheda</label>
                            <input
                                id="new-routine-name"
                                type="text" 
                                className="form-control"
                                value={newRoutineName}
                                onChange={e => setNewRoutineName(e.target.value)}
                                style={{ fontSize: '16px' }}
                                disabled={isSavingRoutineLoading}
                            />
                            <div style={{ display: 'flex', gap: '10px' }}>
                                <button className="btn btn-secondary" style={{ flex: 1, margin: 0 }} onClick={() => setIsSavingAsRoutine(false)} disabled={isSavingRoutineLoading}>
                                    Annulla
                                </button>
                                <button className="btn btn-primary" style={{ flex: 1, margin: 0 }} onClick={handleSaveAsRoutine} disabled={isSavingRoutineLoading}>
                                    {isSavingRoutineLoading ? 'Salvataggio...' : 'Salva'}
                                </button>
                            </div>
                        </div>
                    )}
                    <button className="btn btn-primary workout-report-close" type="button" onClick={onClose}>
                        {fromEndWorkout ? 'Chiudi e torna alla Home' : 'Chiudi report'}
                    </button>
                </footer>
            </div>
        </div>
    );
};

