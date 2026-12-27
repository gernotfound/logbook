import { useCallback, useEffect, useRef, useState } from 'react';
import { useWorkoutSession } from '../../hooks/useWorkoutSession';
import { TrainingSessionSetup } from './TrainingSessionSetup';
import { ActiveWorkoutSession } from './ActiveWorkoutSession';
import PreSessionCheckIn from './PreSessionCheckIn';
import WorkoutReportModal from './WorkoutReportModal';
import PostSessionReview from './session/PostSessionReview';
import type { WorkoutSession } from '../../types';
import { draftRegistry } from '../../lib/utils/draftRegistry';
import { captureSession, isCurrentSession } from '../../lib/sync/session';
import { readWorkoutRecoveryDraftImage, writeWorkoutRecoveryDraft } from '../../lib/sync/workoutRecoveryDraft';
import { requiredUpdateRecoveryRegistry } from '../../lib/sync/requiredUpdateRecovery';
import type { WorkoutCompletionDraft } from '../../lib/workoutSessionPreparation';
import { createPostSessionDraft, parsePostSessionRecovery, type PostSessionDraft } from './session/postSessionDraft';
import { useAppStore } from '../../store/useAppStore';

interface TrainingSessionProps {
    onNavigateToHistory?: () => void;
    onNavigateToPlanning?: () => void;
    isActive?: boolean;
}

function blockPostSessionPersistence(error: unknown): void {
    console.error('Persistenza valutazione finale non disponibile:', error);
    useAppStore.setState({
        localPersistenceBlocked: true,
        syncHealth: 'failed',
        syncPresentation: 'normal',
        saveError: 'Valutazione finale non salvata sul dispositivo. Riapri TheLogBook prima di terminare la sessione.',
    });
}

const TrainingSession = ({ onNavigateToHistory, onNavigateToPlanning, isActive = true }: TrainingSessionProps) => {
    const {
        activeWorkout, history, library, confirmWorkoutStart, deleteWorkout, endWorkout,
    } = useWorkoutSession();
    const [reportWorkout, setReportWorkout] = useState<WorkoutSession | null>(null);
    const localPersistenceBlocked = useAppStore(state => state.localPersistenceBlocked);
    const [startPending, setStartPending] = useState(false);
    const confirmStartWithGate = useCallback(async (...args: Parameters<typeof confirmWorkoutStart>) => {
        setStartPending(true);
        try {
            return await confirmWorkoutStart(...args);
        } finally {
            setStartPending(false);
        }
    }, [confirmWorkoutStart]);
    const [pendingEndTime, setPendingEndTime] = useState<number | null>(null);
    const pendingEndTimeRef = useRef<number | null>(null);
    const [postSessionDraft, setPostSessionDraft] = useState<PostSessionDraft | null>(null);
    const postSessionDraftRef = useRef<PostSessionDraft | null>(null);
    const postSessionSessionRef = useRef(captureSession());
    const postSessionRawRef = useRef<string | null | undefined>(undefined);
    const postSessionRecoveryName = activeWorkout?.id ? `draft:post-session:${activeWorkout.id}` : null;
    const wasStartedRef = useRef(Boolean(activeWorkout?.globalStartTime));
    const isPostSession = pendingEndTime !== null && postSessionDraft?.workoutId === String(activeWorkout?.id ?? '');

    const persistPostSessionSnapshot = useCallback((draft = postSessionDraftRef.current, endTime = pendingEndTimeRef.current) => {
        if (!draft || !postSessionRecoveryName) return;
        if (draft.workoutId !== String(activeWorkout?.id ?? '')) throw new Error('Bozza finale riferita a un altro allenamento.');
        const session = postSessionSessionRef.current;
        if (!isCurrentSession(session)) throw new Error('Sessione cambiata prima del salvataggio della valutazione finale.');
        try {
            if (postSessionRawRef.current === undefined) throw new Error('Bozza finale non ancora verificata.');
            postSessionRawRef.current = writeWorkoutRecoveryDraft(
                postSessionRecoveryName,
                session.owner,
                { pendingEndTime: endTime, draft },
                postSessionRawRef.current,
            );
        } catch (error) {
            blockPostSessionPersistence(error);
            throw error;
        }
    }, [postSessionRecoveryName, activeWorkout?.id]);

    const clearPostSessionRecovery = useCallback((savedRaw: string | null, savedSession: ReturnType<typeof captureSession>) => {
        if (!postSessionRecoveryName) return;
        try {
            if (!isCurrentSession(savedSession)) throw new Error('Sessione cambiata prima della pulizia della valutazione finale.');
            writeWorkoutRecoveryDraft(
                postSessionRecoveryName, savedSession.owner, null,
                savedRaw,
            );
            // Completion can unmount this editor before cleanup; do not mutate a newer editor's baseline.
            if (postSessionRawRef.current === savedRaw) postSessionRawRef.current = null;
        } catch (error) {
            console.warn('Workout salvato, ma la copia di recupero finale non è stata rimossa:', error);
            useAppStore.getState().setSaveError('Workout salvato; impossibile rimuovere una copia di recupero locale obsoleta.');
        }
    }, [postSessionRecoveryName]);

    useEffect(() => {
        const workoutId = String(activeWorkout?.id ?? '');
        postSessionRawRef.current = undefined;
        postSessionDraftRef.current = null;
        pendingEndTimeRef.current = null;
        let recovered: { pendingEndTime: number | null; draft: PostSessionDraft | null } = {
            pendingEndTime: null,
            draft: null,
        };
        if (workoutId && !activeWorkout?.isEditingHistory && postSessionRecoveryName) {
            const session = captureSession();
            postSessionSessionRef.current = session;
            try {
                const image = readWorkoutRecoveryDraftImage(postSessionRecoveryName, session.owner);
                recovered = parsePostSessionRecovery(image.value, workoutId) ?? recovered;
                postSessionRawRef.current = image.raw;
            } catch (error) {
                blockPostSessionPersistence(error);
                return;
            }
        }
        // A previously displayed workout is not evidence of a current device draft.
        postSessionDraftRef.current = recovered.draft;
        setPostSessionDraft(recovered.draft);
        pendingEndTimeRef.current = recovered.pendingEndTime;
        setPendingEndTime(recovered.pendingEndTime);
    }, [activeWorkout?.id, activeWorkout?.isEditingHistory, postSessionRecoveryName]);

    // Every edit is already on the device when it is shown. Writing again here
    // would replace what another tab wrote since: only prove it is readable.
    const verifyPostSessionSnapshot = useCallback(() => {
        if (!postSessionDraftRef.current || !postSessionRecoveryName) return;
        const session = postSessionSessionRef.current;
        if (!isCurrentSession(session)) throw new Error('Sessione cambiata prima della verifica della valutazione finale.');
        readWorkoutRecoveryDraftImage(postSessionRecoveryName, session.owner);
    }, [postSessionRecoveryName]);

    useEffect(() => {
        draftRegistry.register(verifyPostSessionSnapshot);
        const unregisterRecovery = requiredUpdateRecoveryRegistry.register(verifyPostSessionSnapshot);
        return () => {
            unregisterRecovery();
            draftRegistry.unregister(verifyPostSessionSnapshot);
        };
    }, [verifyPostSessionSnapshot]);

    const updatePostSessionDraft = useCallback((patch: Partial<WorkoutCompletionDraft>) => {
        const current = postSessionDraftRef.current;
        if (!current) return;
        const next = { ...current, ...patch };
        try {
            persistPostSessionSnapshot(next, pendingEndTimeRef.current);
        } catch {
            // Keep the visible/ref draft aligned with the durable previous snapshot.
            return;
        }
        postSessionDraftRef.current = next;
        setPostSessionDraft(next);
    }, [persistPostSessionSnapshot]);

    const togglePostSessionPain = useCallback((muscleId: string) => {
        const current = postSessionDraftRef.current;
        if (!current || !muscleId) return;
        const pains = current.pains.includes(muscleId)
            ? current.pains.filter(id => id !== muscleId)
            : [...current.pains, muscleId];
        updatePostSessionDraft({ pains });
    }, [updatePostSessionDraft]);

    const handleRequestEnd = useCallback(() => {
        if (!activeWorkout || activeWorkout.isEditingHistory) return;
        const workoutId = String(activeWorkout.id ?? '');
        let current = postSessionDraftRef.current;
        if (!current || current.workoutId !== workoutId) {
            current = createPostSessionDraft(activeWorkout);
        }
        const endTime = Date.now();
        try {
            persistPostSessionSnapshot(current, endTime);
        } catch {
            return;
        }
        postSessionDraftRef.current = current;
        setPostSessionDraft(current);
        pendingEndTimeRef.current = endTime;
        setPendingEndTime(endTime);
    }, [activeWorkout, persistPostSessionSnapshot]);

    useEffect(() => {
        const isStarted = Boolean(activeWorkout?.globalStartTime);
        if (!wasStartedRef.current && isStarted) {
            window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
        }
        wasStartedRef.current = isStarted;
    }, [activeWorkout?.globalStartTime]);
    useEffect(() => {
        if (pendingEndTime !== null) window.scrollTo({ top: 0, behavior: 'instant' });
    }, [pendingEndTime]);
    const handleCloseReport = useCallback(() => {
        setReportWorkout(null);
        window.dispatchEvent(new CustomEvent('app:navigate', { detail: 'home' }));
    }, []);
    // A failed IndexedDB commit can leave the device snapshot optimistically
    // started. Keep all workout controls inaccessible until cold-boot recovery.
    if (localPersistenceBlocked && activeWorkout && !activeWorkout.isEditingHistory && !startPending) {
        return <section role="alert" className="pre-session-checkin">
            <h2>Persistenza dell’allenamento non confermata</h2>
            <p>Le modifiche sono bloccate per proteggere i dati. Riapri TheLogBook per verificare la sessione.</p>
        </section>;
    }

    // Il report appartiene al contenitore della sessione: deve sopravvivere alla
    // cancellazione del workout locale che segue un salvataggio riuscito.
    if (isPostSession && pendingEndTime !== null && activeWorkout && !activeWorkout.isEditingHistory) {
        const finish = async () => {
            try {
                draftRegistry.flushAll({ strict: true });
            } catch (error) {
                blockPostSessionPersistence(error);
                return;
            }
            const draft = postSessionDraftRef.current;
            if (!draft || draft.workoutId !== String(activeWorkout.id ?? '')) return;
            const completionDraft: WorkoutCompletionDraft = {
                mood: draft.mood,
                pump: draft.pump,
                fatigue: draft.fatigue,
                water: draft.water,
                pains: [...draft.pains],
            };
            const savedRaw = postSessionRawRef.current;
            if (savedRaw === undefined) {
                blockPostSessionPersistence(new Error('Bozza finale non ancora verificata.'));
                return;
            }
            const savedSession = postSessionSessionRef.current;
            const finished = await endWorkout(false, pendingEndTime, completionDraft);
            if (finished) {
                clearPostSessionRecovery(savedRaw, savedSession);
                postSessionDraftRef.current = null;
                setPostSessionDraft(null);
                pendingEndTimeRef.current = null;
                setPendingEndTime(null);
                setReportWorkout(finished);
            }
        };
        return (
            <PostSessionReview
                workout={activeWorkout}
                endTime={pendingEndTime}
                draft={postSessionDraft}
                onDraftChange={updatePostSessionDraft}
                onTogglePain={togglePostSessionPain}
                onFinish={finish}
                onReturn={() => {
                    try {
                        persistPostSessionSnapshot(postSessionDraftRef.current, null);
                    } catch {
                        return;
                    }
                    pendingEndTimeRef.current = null;
                    setPendingEndTime(null);
                }}
            />
        );
    }

    // The device snapshot becomes optimistic before the outcome of the save
    // is known. Do not expose completion controls until the start is verified.
    if (startPending) {
        return <section role="status" aria-live="polite" className="pre-session-checkin">
            <h2>Avvio dell’allenamento</h2>
            <p>Verifica del salvataggio sul dispositivo in corso…</p>
        </section>;
    }

    if (reportWorkout) {
        if (!isActive) return null;
        return (
            <WorkoutReportModal
                workout={reportWorkout}
                history={history}
                library={library}
                fromEndWorkout
                onClose={handleCloseReport}
            />
        );
    }

    if (activeWorkout && !activeWorkout.isEditingHistory && !activeWorkout.globalStartTime) {
        return (
            <PreSessionCheckIn
                key={String(activeWorkout.id ?? '')}
                workoutId={String(activeWorkout.id ?? '')}
                routineName={activeWorkout.routineName}
                date={activeWorkout.date}
                onStart={confirmStartWithGate}
                onCancel={deleteWorkout}
            />
        );
    }

    if (!activeWorkout) {
        return <TrainingSessionSetup onNavigateToPlanning={onNavigateToPlanning} />;
    }

    return (
        <ActiveWorkoutSession
            isActive={isActive}
            key={String(activeWorkout.id ?? '')}
            onNavigateToHistory={onNavigateToHistory}
            onRequestEnd={handleRequestEnd}
        />
    );
};

export default TrainingSession;
