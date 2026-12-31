import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { useOnline } from '../../hooks/useOnline';
import { useWakeLock } from '../../hooks/useWakeLock';
import { useKindeLocalWorkout } from '../../hooks/workout/useKindeLocalWorkout';
import { useWorkoutSetMutations } from '../../hooks/workout/useWorkoutSetMutations';
import { KindeDraftDiscarded } from '../../lib/auth/kindeCandidateCatalogDraft';
import { KindeWorkoutDraftConflict, type KindeWorkoutEdit, type StoredWorkout } from '../../lib/auth/kindeCandidateWorkoutDraft';
import {
    adoptAccountWorkout, finishKindeWorkout, hasStoredKindeWorkout, prepareKindeWorkout, readKindeLocalDiary, startKindeWorkout,
    type KindeWorkoutOrigin,
} from '../../lib/auth/kindeLocalWorkout';
import { forgetKindeWorkoutGrants, type KindeWorkoutGrant } from '../../lib/auth/kindeWorkoutGrant';
import { routineFromWorkout } from '../../lib/calc/routineFromWorkout';
import { generateId } from '../../lib/utils/date';
import { isWorkoutClockAnomalyError, resetWorkoutClockGuard } from '../../lib/workoutClockGuard';
import { useDialogStore } from '../../store/useDialogStore';
import type { UserData, WorkoutSession } from '../../types';
import BottomNav from '../UI/BottomNav';
import { DurableWorkoutEditScope } from '../UI/bufferedWorkoutScope';
import { KindeCandidateJournalStatus } from '../UI/KindeCandidateJournalStatus';
import { WorkoutReadinessForm } from './PreSessionCheckIn';
import { WorkoutSessionEditor } from './WorkoutSessionEditor';
import { TrainingSessionSetupView } from './TrainingSessionSetupView';
import { WorkoutTimerControls } from './WorkoutTimerControls';
import PostSessionReview from './session/PostSessionReview';
import { WorkoutReportView } from './report/WorkoutReportView';
import './training.css';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
/** The place the diary keeps for the session. Without it, or while the diary
 * is being verified again, the session shows by itself. */
export type KindeWorkoutHost = {
    /** Present only while the diary is open. */
    slot: HTMLElement | null;
    visible: boolean;
    /** The diary did not open and waits for the person. */
    blocked: boolean;
    /** Why it did not open, unless the person closed it or is using the settings. */
    failure: false | 'rate-limited' | 'archive';
    state: Realm['state'];
    realm: () => Realm;
    toPlanning: () => void;
    toHome: () => void;
};
export type KindeWorkoutStatus = {
    /** A workout is being prepared or carried out on this device. */
    running: { routineName?: string; exercises: { length: number } } | null;
    /** The session takes the screen, in place of the diary. */
    standalone: boolean;
};

const CLOCK_CHANGED = 'L’orologio del dispositivo è cambiato. Correggi l’ora e riapri TheLogBook prima di terminare.';
const WORKOUT_NOT_STARTED = 'L’allenamento non è iniziato. Controlla se ne hai già uno aperto, poi riprova.';
const DELIVERY_RETRY_MS = 250;
const LIMITED_WAIT_MS = 60_000;
const REOPEN_DELAYS_MS = [DELIVERY_RETRY_MS, 5_000, 15_000, 30_000, 60_000];
const noData = {} as UserData;
const ignore = () => {};

/**
 * The account workout from start to finish. It reads and writes only this
 * device, so it survives a lost network and a closed app; the diary receives
 * the finished workout in one save, now or when the network returns.
 */
export function KindeWorkoutSession({ phase, host, startOnWorkout = true, busy = false, rateLimited = false, onRetry, onStatus }: {
    phase: ReturnType<typeof useKindeAccountSession>['view']['phase'];
    host: KindeWorkoutHost | null;
    startOnWorkout?: boolean;
    busy?: boolean;
    /** The access check was refused because of too many requests in a short time. */
    rateLimited?: boolean;
    onRetry: () => void;
    onStatus: (status: KindeWorkoutStatus) => void;
}) {
    const { state: local, inTurn, open, close, begin, read, write, finish, drop } = useKindeLocalWorkout();
    const online = useOnline();
    const showConfirm = useDialogStore(store => store.showConfirm);
    const showAlert = useDialogStore(store => store.showAlert);
    const [error, setError] = useState<string | null>(null);
    const [completedReport, setReport] = useState<{ workout: WorkoutSession; grant: KindeWorkoutGrant } | null>(null);
    const [deliveryFailed, setDeliveryFailed] = useState<false | 'conflict' | 'failed'>(false);
    const [deliveryRetry, setDeliveryRetry] = useState(0);
    const delivering = useRef(false);
    const deliveredId = useRef<string | undefined>(undefined);
    const inFlight = useRef(false);
    const persistenceBlocked = useRef(false);

    // The server answered that this session has no fitness access.
    const refused = phase !== 'checking' && phase !== 'unavailable' && phase !== 'consent-confirmed';
    const snapshot = !refused && host?.state.phase === 'ready' ? host.state.snapshot : null;
    const ready = snapshot !== null;
    const disconnected = !online || phase === 'unavailable';

    const [known, setKnown] = useState<{ owner: string; data: UserData } | null>(null);
    if (snapshot && known?.data !== snapshot.data) setKnown({ owner: snapshot.owner, data: snapshot.data });
    if (refused && known) setKnown(null);
    const localGrant = 'grant' in local ? local.grant : null;
    const grant = localGrant?.isCurrent() && (!snapshot || snapshot.owner === localGrant.owner) ? localGrant : null;
    const data = snapshot?.data ?? (known && known.owner === grant?.owner ? known.data : null);
    const reportGrant = completedReport?.grant;
    // The report remains visible during a recheck only under the grant that finished it.
    const report = !refused && completedReport && reportGrant?.isCurrent()
        && (!snapshot || snapshot.owner === reportGrant.owner)
        && (!grant || (grant.owner === reportGrant.owner && grant.sessionWitness === reportGrant.sessionWitness))
        ? completedReport.workout : null;
    if (completedReport && !report) setReport(null);

    useEffect(() => {
        if (refused) {
            forgetKindeWorkoutGrants();
            void close();
        } else void open();
    }, [refused, ready, snapshot?.owner, disconnected, open, close]);

    // Restarted without a verified diary: exercises, routines and history come from the encrypted copy.
    const needsLocalDiary = !data && grant !== null && !ready && (local.kind === 'open' || disconnected);
    useEffect(() => {
        if (!needsLocalDiary || !grant) return;
        let active = true;
        void readKindeLocalDiary(grant).then(found => {
            if (active && found) setKnown({ owner: grant.owner, data: found });
        }, ignore);
        return () => { active = false; };
    }, [needsLocalDiary, grant]);

    const accountWorkout = local.kind === 'empty' ? data?.activeWorkout : undefined;
    useEffect(() => {
        if (!accountWorkout || !grant || accountWorkout.id === deliveredId.current) return;
        void begin(grant, adoptAccountWorkout(accountWorkout)).catch(() => {
            setError('Non è stato possibile riaprire l’allenamento qui. È ancora salvato nel tuo account: riapri TheLogBook.');
        });
    }, [accountWorkout, grant, begin]);

    const finished = local.kind === 'finished' && grant ? local.stored : null;
    useEffect(() => {
        if (!finished || !grant || !ready || !host || deliveryFailed || delivering.current) return;
        const realm = host.realm();
        const witness = realm.captureEditWitness();
        if (witness?.owner !== grant.owner || !witness.isCurrent()) {
            // Another editor is opening its own copy.
            const timer = window.setTimeout(() => setDeliveryRetry(value => value + 1), DELIVERY_RETRY_MS);
            return () => window.clearTimeout(timer);
        }
        delivering.current = true;
        void inTurn(async () => {
            try {
                if (!grant.isCurrent() || !witness.isCurrent()) return;
                const draft = await realm.openWorkoutDraft();
                if (!grant.isCurrent() || !witness.isCurrent()) {
                    draft.close();
                    return;
                }
                await realm.saveWorkoutDraft(draft);
                deliveredId.current = finished.workout.id;
            } catch (reason) {
                if (reason instanceof KindeDraftDiscarded) deliveredId.current = finished.workout.id;
                else setDeliveryFailed(reason instanceof KindeWorkoutDraftConflict ? 'conflict' : 'failed');
            } finally {
                delivering.current = false;
            }
        }).then(open, ignore);
    }, [finished, grant, ready, host, deliveryFailed, deliveryRetry, inTurn, open]);

    const running = local.kind === 'open' && grant ? local.stored : null;
    // From the start to the save or the deletion, whichever page is on screen.
    useWakeLock(Boolean(running?.workout.globalStartTime));
    // Follow the diary while it is open; keep its last answer while it is verified again.
    const [wanted, setWanted] = useState(startOnWorkout);
    if (ready && host && wanted !== host.visible) setWanted(host.visible);
    const [phaseSeen, setPhaseSeen] = useState(phase);
    if (phaseSeen !== phase) {
        setPhaseSeen(phase);
        if (deliveryFailed) setDeliveryFailed(false);
    }
    const available = !refused && grant !== null;
    const standalone = available && !ready && (disconnected || ((running !== null || report !== null) && wanted));
    const shown = standalone || (ready && host?.visible === true);

    // The device says it is connected, but the diary did not answer and nothing
    // else will ask again: without this the finished workout waits for the person.
    const stalled = finished !== null && !deliveryFailed && online
        && (phase === 'unavailable' || (host?.blocked === true && (standalone || host.failure !== false)));
    const limited = rateLimited || host?.failure === 'rate-limited';
    const [reopenAttempt, setReopenAttempt] = useState(0);
    if (reopenAttempt !== 0 && (ready || !finished)) setReopenAttempt(0);
    const reopen = useRef(onRetry);
    useEffect(() => { reopen.current = onRetry; });
    useEffect(() => {
        if (!stalled) return;
        // Too many requests: wait out the whole minute before asking again.
        const delay = limited ? LIMITED_WAIT_MS : REOPEN_DELAYS_MS[Math.min(reopenAttempt, REOPEN_DELAYS_MS.length - 1)];
        const timer = window.setTimeout(() => {
            setReopenAttempt(value => value + 1);
            // Coming back to the app already verifies the access again.
            if (document.visibilityState !== 'hidden') reopen.current();
        }, delay);
        return () => window.clearTimeout(timer);
    }, [stalled, limited, reopenAttempt]);

    const routineName = running?.workout.routineName;
    const exerciseCount = running?.workout.exercises.length ?? null;
    const summary = useMemo(() => exerciseCount === null ? null
        : { routineName, exercises: { length: exerciseCount } }, [routineName, exerciseCount]);
    useLayoutEffect(() => { onStatus({ running: summary, standalone }); }, [onStatus, summary, standalone]);

    // One element moves between the diary and its own page: open panels, the
    // field being edited and the timers do not restart when the network drops.
    const [page, setPage] = useState<HTMLElement | null>(null);
    const [surface] = useState(() => document.createElement('div'));
    const place = (ready && host?.slot) || page;
    useLayoutEffect(() => {
        if (!place || surface.parentElement === place) return;
        const focused = surface.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
        place.append(surface);
        focused?.focus({ preventScroll: true });
    }, [place, surface]);

    const capture = useCallback(() => {
        const id = read()?.workout.id;
        return id === undefined ? null : () => read()?.workout.id === id;
    }, [read]);
    const change = useCallback((updater: (stored: StoredWorkout) => StoredWorkout) => {
        try {
            const changed = write(updater);
            if (changed) {
                persistenceBlocked.current = false;
                setError(null);
            }
            return changed;
        } catch {
            persistenceBlocked.current = true;
            setError('L’ultima modifica non è stata salvata e potrebbe andare persa. Quelle precedenti sono salvate su questo dispositivo.');
            return false;
        }
    }, [write]);
    const edit = (patch: (stored: StoredWorkout) => Partial<KindeWorkoutEdit>) => change(stored => ({ ...stored, ...patch(stored) }));
    const mutateWorkout = useCallback((updater: (workout: WorkoutSession | null) => WorkoutSession | null) => {
        change(stored => {
            const workout = updater(stored.workout);
            return workout && workout !== stored.workout ? { ...stored, workout } : stored;
        });
    }, [change]);
    const scope = useMemo(() => ({ read: () => read()?.workout ?? null, capture }), [read, capture]);
    const sets = useWorkoutSetMutations({ setLocalWorkout: mutateWorkout, showConfirm, scope });
    const reportClockAnomaly = useCallback(() => {
        setError(CLOCK_CHANGED);
    }, []);

    const run = async (action: () => Promise<void>, message: string) => {
        if (inFlight.current) return;
        inFlight.current = true;
        setError(null);
        try { await action(); }
        catch (reason) { setError(isWorkoutClockAnomalyError(reason) ? CLOCK_CHANGED : message); }
        finally { inFlight.current = false; }
    };
    const prepare = (origin: KindeWorkoutOrigin, message: string) => run(async () => {
        if (!grant) throw new Error('Sessione non disponibile.');
        await begin(grant, prepareKindeWorkout(data ?? noData, origin));
    }, message);
    const start = async (withReadiness: boolean) => {
        if (!persistenceBlocked.current) change(stored => startKindeWorkout(stored, withReadiness ? stored.readiness : null, Date.now()));
    };
    const deleteWorkout = async () => {
        const current = capture();
        let deleted = false;
        if (current) await run(async () => {
            if (!(await showConfirm('Eliminare questa seduta?')) || !current()) return;
            const id = read()?.workout.id;
            // Only a workout the account already holds has something to remove online.
            await finish(read()?.online ? (stored, { serverNow }) => ({ ...stored, closure: { kind: 'delete', writtenAt: serverNow() } }) : null);
            resetWorkoutClockGuard(id);
            deleted = true;
        }, 'L’allenamento non è stato eliminato: è ancora su questo dispositivo. Riprova.');
        return deleted;
    };
    const complete = (endedAt: number) => run(async () => {
        if (persistenceBlocked.current) throw new Error('La bozza sul dispositivo deve essere verificata prima della fine.');
        const completed = await finish((current, { serverNow }) => finishKindeWorkout(current, endedAt, serverNow()));
        setReport(completed && { workout: completed.stored.workout, grant: completed.grant });
        // The report keeps the screen while the diary is verified again.
        setWanted(true);
        resetWorkoutClockGuard(completed?.stored.workout.id);
    }, 'L’allenamento è ancora aperto: non è stato possibile terminarlo. È salvato su questo dispositivo: riprova.');
    const giveUp = () => run(async () => {
        if (grant && await showConfirm('Eliminare dal dispositivo l’allenamento non salvato online? Non si potrà recuperare.')) {
            setDeliveryFailed(false);
            await drop(grant);
        }
    }, 'L’allenamento è ancora su questo dispositivo: non è stato possibile eliminarlo. Riprova.');
    const retry = () => {
        setDeliveryFailed(false);
        if (host?.state.phase === 'recheck-required') void host.realm().recheck().catch(ignore);
        else if (!ready) onRetry();
    };
    // A workout under way does not need the network until its end: the bar stays
    // in place and the missing diary is mentioned only to who asks for it. Who
    // was on another page still reads why the workout took the screen.
    const undisturbed = running !== null && wanted;
    const limitedAt = useRef(0);
    useEffect(() => { if (limited) limitedAt.current = performance.now(); }, [limited]);
    const leaveWorkout = (tab: string) => {
        if (tab === 'training') { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
        if (!disconnected && host?.blocked) { setWanted(false); return; }
        // Nothing else asks again after too many requests: once the minute has passed, this does.
        const waiting = limited && performance.now() - limitedAt.current < LIMITED_WAIT_MS;
        if (online && phase === 'unavailable' && !waiting && !busy) onRetry();
        void showAlert((!online ? 'Senza rete puoi usare soltanto l’allenamento. Le altre pagine tornano con la connessione.'
            : waiting ? 'Troppe verifiche in poco tempo: attendi circa un minuto, poi riprova ad aprire le altre pagine.'
                : 'Il diario online non è ancora collegato: riprova tra qualche secondo.')
            + ' L’allenamento resta su questo dispositivo.');
    };
    const saveReportAsRoutine = async (name: string) => {
        const realm = host?.realm();
        const witness = realm?.captureEditWitness();
        if (!realm || !report || !reportGrant?.isCurrent() || witness?.owner !== reportGrant.owner || !witness.isCurrent()) {
            throw new Error('Archivio non disponibile.');
        }
        await realm.submit({ type: 'routine.create', routine: routineFromWorkout(report, generateId('r'), name) });
    };

    const pendingDelivery = finished && <div className="workout-save-status">
        <p role="status">{deliveryFailed === 'conflict'
            ? 'Nello storico c’è una versione diversa di questo allenamento. Questa copia resta sul dispositivo.'
            : finished.closure?.kind === 'delete'
                ? `Allenamento eliminato da questo dispositivo, non ancora dall’account. L’eliminazione parte da sola ${online ? 'appena il diario online risponde' : 'quando torna la rete'}.`
            : deliveryFailed
                ? 'Allenamento non ancora salvato online: l’invio non è riuscito. È conservato su questo dispositivo.'
                : ready || (online && (!stalled || (reopenAttempt === 0 && !limited))) ? 'Salvataggio dell’allenamento in corso…'
                    : online ? 'Allenamento finito, non ancora salvato online: il diario online non risponde. È conservato su questo dispositivo: riproviamo da soli, oppure puoi riprovare ora.'
                    : 'Allenamento finito, non ancora salvato online. È conservato su questo dispositivo e parte da solo quando torna la rete.'}</p>
        {(deliveryFailed || !ready) && <button type="button" className="btn btn-primary" disabled={busy} onClick={retry}>Riprova</button>}
        {deliveryFailed && <button type="button" className="btn btn-danger" onClick={() => { void giveUp(); }}>Elimina</button>}
    </div>;

    const workout = running?.workout;
    const review = running?.review;
    const endedAt = review?.endedAt;
    // Each step starts from its top. Coming back to the same step keeps the place.
    const step = workout && `${workout.id}:${!workout.globalStartTime ? 'check-in' : endedAt ? 'review' : 'session'}`;
    const shownStep = useRef<string | undefined>(undefined);
    useLayoutEffect(() => {
        if (!step || !shown || shownStep.current === step) return;
        shownStep.current = step;
        window.scrollTo({ top: 0, behavior: 'instant' });
    }, [step, shown]);
    const changeReview = (patch: Partial<NonNullable<KindeWorkoutEdit['review']>['values']>) =>
        edit(stored => stored.review ? { review: { ...stored.review, values: { ...stored.review.values, ...patch } } } : {});
    const startReview = () => {
        if (persistenceBlocked.current) return;
        edit(stored => ({ review: { endedAt: Date.now(), values: stored.review?.values ?? {
            mood: String(stored.workout.moodRating ?? ''), pump: String(stored.workout.pumpRating ?? ''),
            fatigue: String(stored.workout.fatigueRating ?? ''), water: String(stored.workout.waterLiters ?? ''),
            pains: stored.workout.pains ?? [],
        } } }));
    };
    const notes = running?.notes;
    const library = useMemo(() => (data?.library ?? []).map(exercise =>
        notes && Object.hasOwn(notes, exercise.id) ? { ...exercise, notes: notes[exercise.id].value } : exercise), [data, notes]);
    const history = data?.history ?? [];

    const setup = local.kind === 'busy' ? <>
        <p role="alert">L’allenamento è aperto in un’altra scheda del browser. Chiudila, poi riprova.</p>
        <button type="button" className="btn" onClick={() => { void open(); }}>Riprova</button>
    </> : local.kind === 'unreadable' ? <>
        <p role="alert">L’allenamento salvato su questo dispositivo non si può leggere. Riapri TheLogBook.</p>
        <button type="button" className="btn btn-danger" onClick={() => { void giveUp(); }}>Elimina la copia</button>
    </> : local.kind === 'empty' ? data
        ? <TrainingSessionSetupView
            activeCycle={data.trainingCycles?.find(cycle => cycle.id === data.activeCycleId)}
            routines={data.routines ?? []} history={history}
            onNavigateToPlanning={ready ? host?.toPlanning : undefined}
            startWorkout={(routineId, cycle) => prepare({ kind: 'routine', routineId, cycleId: cycle?.cycleId },
                WORKOUT_NOT_STARTED)}
            startFreeWorkout={() => prepare({ kind: 'free' }, WORKOUT_NOT_STARTED)} />
        : <p role="status">Schede non disponibili su questo dispositivo: apri il diario una volta con la rete.</p>
        : finished ? pendingDelivery : <p role="status">Apertura dell’allenamento in corso…</p>;

    const content = (ready || standalone) && <section className="training-sub-view active" aria-label="Allenamento account">
        {error && <p role="alert">{error}</p>}
        {report ? shown && <WorkoutReportView
            workout={report} history={history} library={library} nutrition={data?.nutrition} fromEndWorkout
            saveStatus={pendingDelivery}
            onSaveAsRoutine={ready && !finished ? saveReportAsRoutine : undefined}
            onClose={() => {
                setReport(null);
                host?.toHome();
            }} />
            : !running || !workout ? setup
                : <DurableWorkoutEditScope.Provider value={capture}>
                    {!workout.globalStartTime ? <WorkoutReadinessForm
                        routineName={workout.routineName} sleepHours={data?.nutrition?.[workout.date ?? '']?.sleepHours}
                        activePains={data?.activePains ?? []} values={running.readiness} starting={false} cancelling={false}
                        setMetric={(key, value) => {
                            edit(({ readiness }) => ({ readiness: { ...readiness, [key]: readiness[key] === value ? undefined : value } }));
                        }} start={start} cancel={async () => { await deleteWorkout(); }} />
                        : review && endedAt ? <PostSessionReview workout={workout} endTime={endedAt} draft={review.values}
                            onDraftChange={changeReview} onTogglePain={id => changeReview({ pains: review.values.pains.includes(id)
                                ? review.values.pains.filter(item => item !== id) : [...review.values.pains, id] })}
                            onFinish={() => complete(endedAt)}
                            onReturn={() => edit(() => ({ review: { ...review, endedAt: null } }))} />
                            : <WorkoutSessionEditor
                                session={{ ...sets, activeWorkout: workout, library, history, deleteWorkout,
                                    // Part of the one save at the end, like everything else written here.
                                    updateSetupNote: async (id, value) => {
                                        const exercise = data?.library?.find(item => item.id === id);
                                        if (!exercise) return;
                                        change(stored => ({ ...stored, notes: { ...stored.notes,
                                            [id]: { base: stored.notes[id]?.base ?? exercise.notes ?? '', value } } }));
                                    } }}
                                isCurrentTarget={(id, index, exerciseId) => {
                                    const latest = read()?.workout;
                                    return Boolean(exerciseId && latest?.id === id && latest.exercises[index]?.id === exerciseId);
                                }} isActive={shown} onRequestEnd={startReview}
                                restTimer={<WorkoutTimerControls key={workout.id} snapshot={running.timer}
                                    onChange={timer => edit(() => ({ timer }))} />}
                                onClockAnomaly={reportClockAnomaly} />}
                </DurableWorkoutEditScope.Provider>}
    </section>;

    return <>
        {(phase === 'signed-out' || (!refused && disconnected && local.kind === 'closed')) && hasStoredKindeWorkout()
            && <p role="status">C’è un allenamento non ancora salvato online su questo dispositivo: accedi per continuare.</p>}
        <section id={standalone ? 'app-container' : undefined} className={standalone ? 'kinde-candidate-app' : undefined}
            aria-label="Sessione di allenamento" hidden={!standalone}>
            <div className="view-section active">
                {standalone && <div className="workout-save-status">
                    {host?.state.phase === 'offline-pending' && <KindeCandidateJournalStatus state={host.state} onRetry={ignore} />}
                    {disconnected && !finished && !undisturbed && <>
                        <p role="status">{online ? 'Il diario online non risponde.' : 'Senza rete.'} L’allenamento funziona
                            lo stesso e resta su questo dispositivo; il resto del diario torna con la connessione.</p>
                        {online && <button type="button" className="btn" disabled={busy} onClick={onRetry}>Riprova</button>}
                    </>}
                    {!disconnected && host?.blocked && !undisturbed && <>
                        <p role="status">Il diario non si è riaperto. L’allenamento resta su questo dispositivo.</p>
                        <button type="button" className="btn" onClick={() => setWanted(false)}>Vai al diario</button>
                    </>}
                </div>}
                <div ref={setPage} />
            </div>
            {standalone && undisturbed && <BottomNav activeTab="training" setActiveTab={leaveWorkout} />}
        </section>
        {createPortal(content, surface)}
    </>;
}
