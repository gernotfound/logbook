import { useEffect, useState } from 'react';
import { Music2, Pause, Play, RotateCcw, Square } from 'lucide-react';
import { formatTimerMs, stoppedWorkoutTimer, type WorkoutTimerSnapshot } from '../../lib/workoutTimerSnapshot';
import { ContextMenu } from '../UI/ContextMenu';
import WorkoutMetronome from './WorkoutMetronome';
import './metronome.css';
import { TIMER_UNAVAILABLE } from '../../lib/userMessage';

const TIMER_REPAINT_MS = 100;

const elapsedRestMs = (timer: WorkoutTimerSnapshot, now: number): number => (
    timer.accumulated + (timer.state === 'running' ? Math.max(0, now - timer.startTime) : 0)
);

/** Il tempo cambia dieci volte al secondo: resta qui dentro, così tasti, menu e metronomo non si ridisegnano. */
function RestTimeReadout({ snapshot: restTimer, isActive }: { snapshot: WorkoutTimerSnapshot; isActive: boolean }) {
    const [displayNow, setDisplayNow] = useState(() => Date.now());

    // The timeout chain is only a repaint trigger. Elapsed time always derives
    // from absolute timestamps, so mobile background throttling cannot make the
    // timer drift and no interval cadence becomes a second source of truth.
    useEffect(() => {
        if (restTimer.state !== 'running' || !isActive) return;

        let timeoutId: ReturnType<typeof setTimeout> | null = null;

        const repaint = () => {
            timeoutId = null;
            if (document.visibilityState !== 'visible') return;
            const now = Date.now();
            setDisplayNow(now);
            // Aim at the next tenth: a fixed delay would drift and skip digits.
            timeoutId = setTimeout(repaint, TIMER_REPAINT_MS - elapsedRestMs(restTimer, now) % TIMER_REPAINT_MS);
        };

        const handleVisibilityChange = () => {
            if (timeoutId) clearTimeout(timeoutId);
            repaint();
        };

        timeoutId = setTimeout(repaint, 0);
        document.addEventListener('visibilitychange', handleVisibilityChange);

        return () => {
            if (timeoutId) clearTimeout(timeoutId);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
        };
    }, [restTimer, isActive]);

    return (
        <output className="timer-display" aria-live="off" aria-label="Tempo di recupero">
            {formatTimerMs(elapsedRestMs(restTimer, displayNow))}
        </output>
    );
}

export function WorkoutTimerControls({
    snapshot: restTimer, isActive = true, timerUnreadable = false, timerConflict = false, onChange,
}: {
    snapshot: WorkoutTimerSnapshot;
    isActive?: boolean;
    timerUnreadable?: boolean;
    timerConflict?: boolean;
    onChange: (next: WorkoutTimerSnapshot) => boolean;
}) {
    const [metronomeOpen, setMetronomeOpen] = useState(false);

    const commitTimer = (next: WorkoutTimerSnapshot) => {
        if (!timerUnreadable) onChange(next);
    };

    const startRest = () => {
        if (restTimer.state === 'running') return;
        commitTimer({
            version: 1,
            state: 'running',
            startTime: Date.now(),
            accumulated: restTimer.accumulated,
        });
    };

    const pauseRest = () => {
        if (restTimer.state !== 'running') return;
        commitTimer({
            version: 1,
            state: 'paused',
            startTime: 0,
            accumulated: restTimer.accumulated + (Date.now() - restTimer.startTime),
        });
    };

    const resetRest = () => {
        commitTimer({
            version: 1,
            state: 'running',
            startTime: Date.now(),
            accumulated: 0,
        });
    };

    const stopRest = () => {
        commitTimer(stoppedWorkoutTimer());
    };

    return (
        <div className="workout-timer-shell">
            <div className="workout-timer" aria-label="Cronometro recupero">
                <div className="workout-timer-readout">
                    <RestTimeReadout snapshot={restTimer} isActive={isActive} />
                </div>
                {timerUnreadable && (
                    <p role="alert" className="text-muted">{TIMER_UNAVAILABLE}</p>
                )}
                {timerConflict && !timerUnreadable && (
                    <p role="status" className="text-muted">Timer aggiornato da un'altra scheda. Ripeti l'azione per modificarlo.</p>
                )}
                <div className="timer-controls">
                    {restTimer.state !== 'running' ? (
                        <button type="button" className="timer-btn play" onClick={startRest} disabled={timerUnreadable} aria-label="Avvia recupero" title="Avvia recupero">
                            <Play size={20} aria-hidden="true" />
                        </button>
                    ) : (
                        <button type="button" className="timer-btn pause" onClick={pauseRest} disabled={timerUnreadable} aria-label="Pausa recupero" title="Pausa recupero">
                            <Pause size={20} aria-hidden="true" />
                        </button>
                    )}
                    <button type="button" className="timer-btn reset" onClick={resetRest} disabled={timerUnreadable} aria-label="Riavvia recupero" title="Riavvia recupero">
                        <RotateCcw size={20} aria-hidden="true" />
                    </button>
                    <button type="button" className="timer-btn stop" onClick={stopRest} disabled={timerUnreadable} aria-label="Ferma recupero" title="Ferma recupero">
                        <Square size={20} aria-hidden="true" />
                    </button>
                    <ContextMenu
                        className="workout-timer-menu"
                        triggerClassName="workout-timer-menu-trigger"
                        ariaLabel="Opzioni timer"
                        align="right"
                        items={[{
                            id: 'metronome',
                            label: metronomeOpen ? 'Chiudi metronomo' : 'Metronomo',
                            icon: Music2,
                            onClick: () => setMetronomeOpen(open => !open),
                        }]}
                    />
                </div>
            </div>

            {metronomeOpen && <WorkoutMetronome />}
        </div>
    );
}
