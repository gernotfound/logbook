import { useId, useRef, useState, type FormEvent } from 'react';
import { Save } from 'lucide-react';
import { ActivityStepsSection } from './activity/ActivityStepsSection';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { useKindeSnapshotEditor } from '../../hooks/useKindeSnapshotEditor';
import type { ActivitySteps } from '../../lib/activity';
import type { KindeStepsDraft } from '../../lib/auth/kindeCandidateStepsDraft';
import { useDialogStore } from '../../store/useDialogStore';
import type { ActivityEditorAccess } from './KindeCandidateActivity';
import { DRAFT_NOT_ONLINE, DRAFT_NOT_DELETED } from '../../lib/userMessage';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type Editor = { draft: KindeStepsDraft; isCurrent: () => boolean };

export function KindeCandidateSteps({ realm, date, access, saved }: {
    realm: Realm;
    date: string;
    access: ActivityEditorAccess;
    saved: ActivitySteps;
}) {
    const id = useId();
    const [editor, setEditor] = useKindeSnapshotEditor<Editor>(realm.state);
    const [steps, setSteps] = useState('');
    const [working, setWorking] = useState(false);
    const [blocked, setBlocked] = useState(false);
    const busy = useRef(false);
    const showAlert = useDialogStore(state => state.showAlert);
    const showConfirm = useDialogStore(state => state.showConfirm);
    const run = async (action: () => Promise<void>) => {
        if (busy.current) return;
        busy.current = true;
        setWorking(true);
        try { await action(); }
        finally { busy.current = false; setWorking(false); }
    };
    const open = () => run(async () => {
        const witness = realm.captureEditWitness();
        if (!witness?.isCurrent() || !access.claim()) return;
        let opened = false;
        try {
            const draft = await realm.openStepsDraft(date);
            if (!witness.isCurrent()) { draft.close(); return; }
            setSteps(draft.initial.steps);
            setBlocked(false);
            setEditor({ draft, isCurrent: witness.isCurrent });
            opened = true;
        } catch {
            if (witness.isCurrent()) await showAlert('Non è stato possibile aprire i passi. Riprova.');
        } finally {
            if (!opened) access.release();
        }
    });
    const edit = (value: string) => {
        if (!editor?.isCurrent() || busy.current || blocked) return;
        try { editor.draft.write(value); setSteps(value); }
        catch { setBlocked(true); }
    };
    const close = () => {
        if (busy.current || !editor) return;
        editor.draft.close();
        setEditor(null);
        access.release();
    };
    const discard = () => run(async () => {
        if (!editor?.isCurrent()) return;
        try {
            if (!(await showConfirm('Eliminare la bozza dei passi da questo dispositivo?')) || !editor.isCurrent()) return;
            editor.draft.discard();
            setEditor(null);
            access.release();
        } catch {
            if (editor.isCurrent()) await showAlert(DRAFT_NOT_DELETED);
        }
    });
    const save = (event: FormEvent) => {
        event.preventDefault();
        void run(async () => {
            if (!editor?.isCurrent() || blocked) return;
            const count = Number(steps);
            if (!steps.trim() || !Number.isSafeInteger(count) || count < 0) {
                await showAlert('Inserisci un numero intero di passi uguale o maggiore di zero.');
                return;
            }
            try {
                await realm.saveStepsDraft(editor.draft);
                setEditor(null);
                access.release();
            } catch {
                setBlocked(true);
                if (editor.isCurrent()) await showAlert(DRAFT_NOT_ONLINE);
            }
        });
    };
    const remove = () => run(async () => {
        const witness = realm.captureEditWitness();
        if (!witness?.isCurrent() || saved.steps === undefined || !access.claim()) return;
        try {
            if (!(await showConfirm('Rimuovere i passi registrati per questo giorno?')) || !witness.isCurrent()) return;
            await realm.submit({ type: 'activity-steps.clear', date, expected: saved });
        } catch {
            if (witness.isCurrent()) await showAlert('Non è certo che i passi siano stati rimossi. Controlla e riprova.');
        } finally {
            access.release();
        }
    });

    return (
        <ActivityStepsSection savedSteps={saved.steps} label="Passi account">
            {saved.steps === undefined && <p className="text-muted">Nessun dato per questo giorno.</p>}
            {editor ? (
                <form onSubmit={save} aria-label="Bozza passi account" aria-busy={working}>
                    <div className="activity-steps-form">
                        <label htmlFor={id + '-steps'}>Numero di passi</label>
                        <input id={id + '-steps'} type="number" inputMode="numeric" min="0" step="1"
                            placeholder="Es. 9842" required value={steps} disabled={working || blocked} onChange={event => edit(event.target.value)} />
                        <button type="submit" className="btn btn-primary activity-action" disabled={working || blocked}><Save size={18} aria-hidden="true" /> Salva passi</button>
                    </div>
                    {blocked && <p role="alert">L’ultima modifica non è stata salvata. È rimasta la bozza di prima: chiudi e riapri il giorno per riprovare.</p>}
                    <div className="data-action-row">
                        <button type="button" className="btn" disabled={working} onClick={close}>Chiudi e conserva bozza</button>
                        <button type="button" className="btn btn-danger" disabled={working}
                            onClick={() => { void discard(); }}>Elimina bozza</button>
                    </div>
                </form>
            ) : (
                <div className="data-action-row">
                    <button type="button" className="btn btn-primary" disabled={working || access.disabled}
                        onClick={() => { void open(); }}>{saved.steps === undefined ? 'Inserisci passi' : 'Modifica passi'}</button>
                    {saved.steps !== undefined && <button type="button" className="btn" disabled={working || access.disabled}
                        onClick={() => { void remove(); }}>Rimuovi passi registrati</button>}
                </div>
            )}
        </ActivityStepsSection>
    );
}
