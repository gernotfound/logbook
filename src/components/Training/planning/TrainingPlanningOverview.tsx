import type { Exercise, TrainingCycle, WorkoutRoutine, WorkoutSession } from '../../../types';
import type { ContextMenuItem } from '../../UI/ContextMenu';
import { ActiveCycleCard } from './ActiveCycleCard';
import { CycleCard } from './CycleCard';

interface Props {
    activeCycle: TrainingCycle | null;
    inactiveCycles: TrainingCycle[];
    trainingCycles: TrainingCycle[];
    routines: WorkoutRoutine[];
    library: Exercise[];
    history: WorkoutSession[];
    activeMenuItems: ContextMenuItem[];
    activeMutationPending: boolean;
    onOpenSession?: () => void;
    onDeactivateActive: () => void;
    handleSetActiveCycle: (id: string) => void | Promise<void>;
    handleDeactivateCycle: (id: string) => void | Promise<void>;
    handleEditCycle: (cycle: TrainingCycle) => void | Promise<void>;
    handleDuplicateCycle: (cycle: TrainingCycle) => void | Promise<void>;
    handleDeleteCycle: (cycle: TrainingCycle) => void | Promise<void>;
}

export function TrainingPlanningOverview({
    activeCycle, inactiveCycles, trainingCycles, routines, library, history,
    activeMenuItems, activeMutationPending, onOpenSession, onDeactivateActive,
    handleSetActiveCycle, handleDeactivateCycle, handleEditCycle, handleDuplicateCycle, handleDeleteCycle,
}: Props) {
    return <>
            {activeCycle ? (
                <ActiveCycleCard
                    key={`active-cycle:${activeCycle.id}`}
                    activeCycle={activeCycle}
                    routines={routines}
                    library={library}
                    history={history}
                    activeMenuItems={activeMenuItems}
                    activeMutationPending={activeMutationPending}
                    onOpenSession={onOpenSession}
                    onDeactivate={onDeactivateActive}
                />
            ) : (
                <div className="planning-empty-state">
                    <strong>Nessun ciclo attivo</strong>
                    <span>Crea un nuovo ciclo oppure impostane uno salvato come attivo.</span>
                </div>
            )}

            <section className="planning-cycle-archive" aria-labelledby="planning-cycle-archive-title">
                <header className="planning-section-head">
                    <h2 id="planning-cycle-archive-title">I tuoi cicli</h2>
                    <span>{trainingCycles.length} {trainingCycles.length === 1 ? 'ciclo' : 'cicli'}</span>
                </header>

                {inactiveCycles.length === 0 ? (
                    <div className="planning-empty-inline">Nessun altro ciclo salvato.</div>
                ) : (
                    <div className="planning-cycle-list">
                        {inactiveCycles.map(cycle => (
                            <CycleCard
                                key={cycle.id}
                                cycle={cycle}
                                isActive={false}
                                routines={routines}
                                onSetActive={handleSetActiveCycle}
                                onDeactivate={handleDeactivateCycle}
                                onEdit={handleEditCycle}
                                onDuplicate={handleDuplicateCycle}
                                onDelete={handleDeleteCycle}
                            />
                        ))}
                    </div>
                )}
            </section>
    </>;
}
