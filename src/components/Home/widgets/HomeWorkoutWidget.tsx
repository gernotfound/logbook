import React from 'react';
import { Play, CheckCircle2, Dumbbell } from 'lucide-react';
import type { WorkoutSession } from '../../../types';
import { countLabel } from '../../../lib/utils/displayText';

interface HomeWorkoutWidgetProps {
    isRestDay?: boolean;
    todaysWorkout?: WorkoutSession | null;
    /** Only what the card shows of the session in progress. */
    activeWorkout?: { routineName?: string; exercises: { length: number } } | null;
    onNavigate: (view: string) => void;
}

const HomeWorkoutWidget: React.FC<HomeWorkoutWidgetProps> = ({
    isRestDay = false,
    todaysWorkout, activeWorkout,
    onNavigate
}) => {
    const inProgress = !!activeWorkout;
    const completed = !isRestDay && !!todaysWorkout && !inProgress;
    return (
        <section className="home-workout">
            <div className="home-section-heading">
                <h2>Allenamento</h2>
                {completed ? <CheckCircle2 className="home-success" size={24} aria-hidden="true" /> : <Dumbbell size={24} aria-hidden="true" />}
            </div>
            <div>
                <h3>{inProgress ? activeWorkout.routineName || 'Allenamento libero' : completed ? 'Allenamento completato' : 'Pronto ad allenarti?'}</h3>
                <p className="text-sm home-muted">{inProgress ? `Sessione in corso · ${countLabel(activeWorkout.exercises.length, 'esercizio', 'esercizi')}` : completed ? `${todaysWorkout.routineName || 'Sessione'} · ${countLabel(todaysWorkout.exercises.length, 'esercizio', 'esercizi')}` : 'Nessun allenamento registrato oggi.'}</p>
            </div>
            <button
                className={completed ? 'btn btn-secondary' : 'btn btn-primary'}
                type="button"
                onClick={() => onNavigate(completed ? 'training-history' : 'training')}
                aria-label={inProgress ? 'Riprendi allenamento' : completed ? 'Vai allo storico degli allenamenti' : 'Inizia allenamento di oggi'}
            >
                <Play size={20} aria-hidden="true" />{inProgress ? 'Riprendi allenamento' : completed ? 'Vai allo storico' : 'Inizia allenamento'}
            </button>
        </section>
    );
};

export default HomeWorkoutWidget;
