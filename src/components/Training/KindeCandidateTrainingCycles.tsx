import { useRef, useState } from 'react';
import { Copy, Pencil, Trash2 } from 'lucide-react';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import type { KindeCycleDraft } from '../../lib/auth/kindeCandidateCycleDraft';
import type { DomainOperation } from '../../lib/sync/domainOperations';
import { generateId } from '../../lib/utils/date';
import { useDialogStore } from '../../store/useDialogStore';
import type { TrainingCycle } from '../../types';
import { TrainingPlanningOverview } from './planning/TrainingPlanningOverview';
import type { ContextMenuItem } from '../UI/ContextMenu';
import { CycleEditor } from './planning/CycleEditor';
import './planning/planning-redesign.css';

export function KindeCandidateTrainingCycles({ realm, onOpenSession }: { realm: ReturnType<typeof useKindeCandidateFitnessLifecycle>; onOpenSession?: () => void }) {
    const pending = useRef(false);
    const [editor, setEditor] = useState<{ draft: KindeCycleDraft; isCurrent: () => boolean } | null>(null);
    const [opening, setOpening] = useState(false);
    const showConfirm = useDialogStore(state => state.showConfirm);
    const showAlert = useDialogStore(state => state.showAlert);
    if (realm.state.phase !== 'ready') return null;
    const { trainingCycles = [], routines = [], library = [], history = [], activeWorkout, activeCycleId = null } = realm.state.snapshot.data;

    const activeCycle = trainingCycles.find(cycle => cycle.id === activeCycleId) ?? null;
    const inactiveCycles = trainingCycles.filter(cycle => cycle.id !== activeCycleId);
    const open = async (id?: string) => {
        if (pending.current || editor) return;
        const witness = realm.captureEditWitness();
        if (!witness?.isCurrent()) return;
        pending.current = true;
        setOpening(true);
        try {
            const draft = await realm.openCycleDraft(id);
            if (!witness.isCurrent()) { draft.close(); return; }
            setEditor({ draft, isCurrent: witness.isCurrent });
            window.scrollTo({ top: 0, behavior: 'smooth' });
        } catch {
            if (witness.isCurrent()) await showAlert('Impossibile aprire il ciclo. Usa “Nuovo o riprendi ciclo” per verificare la bozza.');
        } finally {
            pending.current = false;
            setOpening(false);
        }
    };
    const close = () => {
        if (pending.current || !editor) return;
        editor.draft.close();
        setEditor(null);
    };
    const discard = async () => {
        if (pending.current || !editor?.isCurrent()) return;
        pending.current = true;
        try {
            if (!(await showConfirm('Eliminare la bozza del ciclo da questo dispositivo?')) || !editor.isCurrent()) return;
            editor.draft.discard();
            setEditor(null);
        } catch {
            if (editor.isCurrent()) await showAlert('Impossibile eliminare la bozza. Copia conservata.');
        } finally { pending.current = false; }
    };

    const run = async (prepare: () => DomainOperation, errorMessage: string, confirmation?: string) => {
        if (pending.current || editor) return;
        const witness = realm.captureEditWitness();
        if (!witness?.isCurrent()) return;
        pending.current = true;
        setOpening(true);
        try {
            if (confirmation && !(await showConfirm(confirmation))) return;
            if (!witness.isCurrent()) return;
            await realm.submit(prepare());
        } catch {
            if (witness.isCurrent()) await showAlert(errorMessage);
        } finally {
            pending.current = false;
            setOpening(false);
        }
    };

    const changeActiveCycle = (cycleId: string, deactivate: boolean) => {
        if (deactivate && cycleId !== activeCycleId) return;
        return run(() => ({ type: 'active-cycle.switch', id: deactivate ? null : cycleId,
            expectedActiveId: activeCycleId }),
        'Impossibile cambiare il ciclo attivo. Verifica l’archivio.',
        deactivate ? 'Disattivare il ciclo corrente?' : undefined);
    };
    const duplicate = (source: TrainingCycle) => run(
        () => ({ type: 'training-cycle.duplicate', source, id: generateId('cycle'), createdAt: Date.now() }),
        'Impossibile duplicare il ciclo. Verifica il ciclo e le schede collegate.',
    );
    const remove = (expected: TrainingCycle) => run(
        () => ({ type: 'training-cycle.remove', expected, expectedActiveId: activeCycleId }),
        'Impossibile eliminare il ciclo. Verifica l’archivio.',
        `Eliminare il ciclo “${expected.name}”?`,
    );

    if (editor) {
        const { cycle, values, submitted, stale } = editor.draft.initial;
        const status = submitted
            ? 'Salvataggio già tentato. Verifica l’archivio prima di eliminare la bozza.'
            : stale ? 'Il ciclo originale è cambiato o è stato eliminato. La bozza resta disponibile per la verifica.' : undefined;
        return <section className="planning-page" aria-label="Cicli di allenamento account">
            {editor.draft.hasRetainedInput && <p role="status">La bozza precedente resta nella copia di recupero.</p>}
            <CycleEditor initialCycle={cycle} routines={routines} library={library}
                hasRecordedSessions={cycle !== null && (history.some(session => session.cycleId === cycle.id) || activeWorkout?.cycleId === cycle.id)}
                onCancel={close} onDiscardDraft={() => { void discard(); }} draftStatus={status}
                draft={{
                    values,
                    canEdit: !status,
                    write: next => {
                        if (pending.current || !editor.isCurrent()) throw new Error('Sessione ciclo non verificabile.');
                        editor.draft.write(next);
                    },
                    save: async () => {
                        if (pending.current || !editor.isCurrent()) throw new Error('Sessione ciclo non verificabile.');
                        pending.current = true;
                        try {
                            const saved = await realm.saveCycleDraft(editor.draft);
                            if (saved.outcome.kind !== 'local-pending' && !saved.draftCleared && editor.isCurrent()) {
                                await showAlert('Ciclo salvato. Verifica la copia di recupero sul dispositivo.');
                            }
                            setEditor(null);
                        } finally { pending.current = false; }
                    },
                }} />
        </section>;
    }

    const activeMenuItems: ContextMenuItem[] = activeCycle ? [
        { id: 'edit-active-cycle', label: 'Modifica', icon: <Pencil size={16} />, disabled: opening, onClick: () => { void open(activeCycle.id); } },
        { id: 'duplicate-active-cycle', label: 'Duplica', icon: <Copy size={16} />, disabled: opening, onClick: () => { void duplicate(activeCycle); } },
        { id: 'delete-active-cycle', label: 'Elimina', icon: <Trash2 size={16} />, variant: 'danger', disabled: opening, onClick: () => { void remove(activeCycle); } },
    ] : [];

    return (
        <section className="planning-page" aria-label="Cicli di allenamento account">
            <header className="planning-page-header">
                <h1>Pianificazione</h1>
                <button type="button" className="planning-create-button" disabled={opening}
                    aria-label="Nuovo o riprendi ciclo" onClick={() => { void open(); }}>+ Crea / riprendi</button>
            </header>
            <TrainingPlanningOverview activeCycle={activeCycle} inactiveCycles={inactiveCycles}
                trainingCycles={trainingCycles} routines={routines} library={library} history={history}
                activeMenuItems={activeMenuItems} activeMutationPending={opening} onOpenSession={onOpenSession}
                onDeactivateActive={() => { if (activeCycle) void changeActiveCycle(activeCycle.id, true); }}
                handleSetActiveCycle={id => changeActiveCycle(id, false)}
                handleDeactivateCycle={id => changeActiveCycle(id, true)}
                handleEditCycle={cycle => open(cycle.id)} handleDuplicateCycle={duplicate} handleDeleteCycle={remove} />
        </section>
    );
}
