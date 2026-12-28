import { useRef, useState } from 'react';
import { Copy, Pencil, Plus, Trash2 } from 'lucide-react';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { useKindeSnapshotEditor } from '../../hooks/useKindeSnapshotEditor';
import type { KindeCycleDraft } from '../../lib/auth/kindeCandidateCycleDraft';
import type { DomainOperation } from '../../lib/sync/domainOperations';
import { generateId } from '../../lib/utils/date';
import { useDialogStore } from '../../store/useDialogStore';
import type { TrainingCycle } from '../../types';
import { TrainingPlanningOverview } from './planning/TrainingPlanningOverview';
import type { ContextMenuItem } from '../UI/ContextMenu';
import { CycleEditor } from './planning/CycleEditor';
import './planning/planning-redesign.css';
import { hasStoredCatalogDraft } from '../../lib/auth/kindeCandidateCatalogDraft';
import { leaveAccountEditor } from '../UI/leaveAccountEditor';
import { UnfinishedInput } from '../UI/UnfinishedInput';
import { removeUnreadableInput } from '../../hooks/removeUnreadableInput';

export function KindeCandidateTrainingCycles({ realm, onOpenSession }: { realm: ReturnType<typeof useKindeCandidateFitnessLifecycle>; onOpenSession?: () => void }) {
    const pending = useRef(false);
    const [editor, setEditor] = useKindeSnapshotEditor<{ draft: KindeCycleDraft; isCurrent: () => boolean }>(realm.state);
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
        } catch (reason) {
            if (await removeUnreadableInput(realm, reason, witness.isCurrent)) return;
            if (witness.isCurrent()) await showAlert('Non è stato possibile aprire il ciclo. Potresti averne già uno lasciato a metà: premi «Riprendi» o «Crea» per ritrovarlo.');
        } finally {
            pending.current = false;
            setOpening(false);
        }
    };
    const leave = (keep?: boolean) => {
        if (pending.current || !editor) return;
        leaveAccountEditor(editor, keep);
        setEditor(null);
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
        'Non è certo che il ciclo attivo sia cambiato. Controlla prima di riprovare.',
        deactivate ? 'Disattivare il ciclo corrente?' : undefined);
    };
    const duplicate = (source: TrainingCycle) => run(
        () => ({ type: 'training-cycle.duplicate', source, id: generateId('cycle'), createdAt: Date.now() }),
        'Non è certo che il ciclo sia stato duplicato. Controlla prima di riprovare.',
    );
    const remove = (expected: TrainingCycle) => run(
        () => ({ type: 'training-cycle.remove', expected, expectedActiveId: activeCycleId }),
        'L’eliminazione del ciclo non è confermata. Controlla prima di riprovare.',
        `Eliminare il ciclo “${expected.name}”?`,
    );

    if (editor) {
        const { cycle, values } = editor.draft.initial;
        return <section className="planning-page" aria-label="Cicli di allenamento account">
            <CycleEditor initialCycle={cycle} routines={routines} library={library}
                hasRecordedSessions={cycle !== null && (history.some(session => session.cycleId === cycle.id) || activeWorkout?.cycleId === cycle.id)}
                onCancel={leave}
                draft={{
                    values,
                    write: next => {
                        if (pending.current || !editor.isCurrent()) throw new Error('Sessione ciclo non verificabile.');
                        editor.draft.write(next);
                    },
                    save: async () => {
                        if (pending.current || !editor.isCurrent()) throw new Error('Sessione ciclo non verificabile.');
                        pending.current = true;
                        try {
                            await realm.saveCycleDraft(editor.draft);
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
                    aria-label="Crea ciclo" onClick={() => { void open(); }}><Plus size={16} aria-hidden="true" /> Crea</button>
            </header>
            {hasStoredCatalogDraft(realm.state.snapshot, 'draft_training_cycle')
                && <UnfinishedInput disabled={opening} onResume={() => { void open(); }}>Hai lasciato a metà un ciclo: non è ancora salvato.</UnfinishedInput>}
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
