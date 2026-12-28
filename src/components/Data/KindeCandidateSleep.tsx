import { useRef, useState } from 'react';
import { Moon, Pencil } from 'lucide-react';
import { AccountDataDateNavigation } from './AccountDataDateNavigation';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { useKindeSnapshotEditor } from '../../hooks/useKindeSnapshotEditor';
import { hasStoredCatalogDraft } from '../../lib/auth/kindeCandidateCatalogDraft';
import type { KindeSleepDraft } from '../../lib/auth/kindeCandidateSleepDraft';
import { useLocalToday } from '../../hooks/useLocalToday';
import { useDialogStore } from '../../store/useDialogStore';
import { formatItalianDate, formatSleepTime } from '../../lib/utils/date';
import type { SleepDraftValues } from '../../lib/sleepForm';
import DataSleep from './DataSleep';
import './data.css';
import { DRAFT_NOT_ONLINE, DRAFT_NOT_DELETED } from '../../lib/userMessage';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type ActiveEditor = { draft: KindeSleepDraft; isCurrent: () => boolean };
const SLEEP_FIELDS = [
    ['sleepHours', 'Sonno totale'], ['sleepDeep', 'Sonno profondo'], ['sleepLight', 'Sonno leggero'],
    ['sleepRem', 'Sonno REM'], ['sleepAwake', 'Tempo sveglio'],
] as const;

function SleepDraftEditor({ editor, realm, onClose }: {
    editor: ActiveEditor;
    realm: Realm;
    onClose: () => void;
}) {
    const { draft, isCurrent } = editor;
    const { date, hasExisting } = draft.initial;
    const [values, setValues] = useState<SleepDraftValues>(draft.initial.values);
    const latest = useRef(values);
    const busy = useRef(false);
    const blocked = useRef(false);
    const [blockedUi, setBlockedUi] = useState(false);
    const [working, setWorking] = useState(false);
    const showConfirm = useDialogStore(state => state.showConfirm);
    const showAlert = useDialogStore(state => state.showAlert);

    const update = (field: 'sleepHours' | 'sleepDeep' | 'sleepLight' | 'sleepRem' | 'sleepAwake', value: string) => {
        if (busy.current || blocked.current || !isCurrent()) return;
        const next: SleepDraftValues = { ...latest.current, [field]: value };
        try {
            draft.write(next);
            latest.current = next;
            setValues(next);
        } catch {
            blocked.current = true;
            setBlockedUi(true);
        }
    };
    const close = () => {
        if (busy.current) return;
        draft.close();
        onClose();
    };
    const discard = async () => {
        if (busy.current || !isCurrent()) return;
        busy.current = true;
        setWorking(true);
        try {
            if (!(await showConfirm('Eliminare la bozza del sonno da questo dispositivo?'))
                || !isCurrent()) return;
            draft.discard();
            onClose();
        } catch {
            if (isCurrent()) await showAlert(DRAFT_NOT_DELETED);
        } finally {
            busy.current = false;
            setWorking(false);
        }
    };
    const save = async (event?: { preventDefault(): void }) => {
        event?.preventDefault();
        if (busy.current || blocked.current || !isCurrent()) return false;
        busy.current = true;
        setWorking(true);
        try {
            await realm.saveSleepDraft(draft);
            onClose();
            return true;
        } catch {
            if (isCurrent()) await showAlert(DRAFT_NOT_ONLINE);
            return false;
        } finally {
            busy.current = false;
            setWorking(false);
        }
    };

    return (
        <section aria-label="Bozza sonno account">
            <p>Bozza del {formatItalianDate(date)}. Quello che hai scritto resta solo su questo dispositivo finché non lo salvi.</p>
            <div className="data-action-row">
                <button type="button" className="btn" disabled={working} onClick={close}>Chiudi e conserva bozza</button>
                <button type="button" className="btn btn-danger" disabled={working}
                    onClick={() => { void discard(); }}>Elimina bozza</button>
            </div>
            {!blockedUi && (
                <DataSleep
                    selectedDate={date}
                    sleepHook={{
                        editingDate: hasExisting ? date : null,
                        setEditingDate: () => {},
                        cancelEdit: () => { close(); return true; },
                        saveSleep: save,
                        sleepHours: values.sleepHours, setSleepHours: value => update('sleepHours', value),
                        sleepDeep: values.sleepDeep, setSleepDeep: value => update('sleepDeep', value),
                        sleepLight: values.sleepLight, setSleepLight: value => update('sleepLight', value),
                        sleepRem: values.sleepRem, setSleepRem: value => update('sleepRem', value),
                        sleepAwake: values.sleepAwake, setSleepAwake: value => update('sleepAwake', value),
                    }}
                />
            )}
            {blockedUi && (
                <p role="alert">L’ultima modifica non è stata salvata. È rimasta la bozza di prima: chiudi e riapri il sonno per riprovare.</p>
            )}
        </section>
    );
}

export function KindeCandidateSleep({ realm, chosenDate, onChooseDate }: {
    realm: Realm;
    chosenDate: string | null;
    onChooseDate: (date: string | null) => void;
}) {
    const today = useLocalToday();
    const [editor, setEditor] = useKindeSnapshotEditor<ActiveEditor>(realm.state);
    const opening = useRef(false);
    const [isOpening, setIsOpening] = useState(false);
    const showAlert = useDialogStore(state => state.showAlert);
    const ready = realm.state.phase === 'ready' ? realm.state : null;
    if (!ready) return null;
    const date = chosenDate ?? today;
    const day = ready.snapshot.data.nutrition?.[date];
    const hasExisting = SLEEP_FIELDS.some(([field]) => day?.[field] !== undefined
        && day?.[field] !== null && day?.[field] !== '');
    const hasDraft = !editor && hasStoredCatalogDraft(ready.snapshot.owner, 'draft_sleep');
    const open = async () => {
        if (opening.current || editor || !date || date > today) return;
        const witness = realm.captureEditWitness();
        if (!witness?.isCurrent()) return;
        opening.current = true;
        setIsOpening(true);
        try {
            const draft = await realm.openSleepDraft(date);
            if (!witness.isCurrent()) { draft.close(); return; }
            setEditor({ draft, isCurrent: witness.isCurrent });
        } catch {
            if (witness.isCurrent()) {
                await showAlert('Non è stato possibile aprire il sonno. Potresti avere già una bozza aperta in un’altra scheda. Riapri TheLogBook e riprova.');
            }
        } finally {
            opening.current = false;
            setIsOpening(false);
        }
    };

    return (
        <section className="data-page-grid" aria-label="Sonno account">
            <AccountDataDateNavigation date={editor?.draft.initial.date ?? date} today={today}
                inputLabel="Data della notte" disabled={isOpening || !!editor}
                onChange={value => { if (!opening.current && !editor) onChooseDate(value === today ? null : value); }} />
            {editor ? (
                <>
                    {editor.draft.initial.date !== date && (
                        <p role="status">È aperta la bozza del {formatItalianDate(editor.draft.initial.date)}, non del {formatItalianDate(date)}.
                            Chiudila o completa il salvataggio prima di modificare un’altra data.</p>
                    )}
                    <SleepDraftEditor key={editor.draft.initial.date} editor={editor} realm={realm}
                        onClose={() => setEditor(null)} />
                </>
            ) : (
                <div className="section-divider data-panel">
                    <div className="data-panel-head">
                        <div>
                            <h2 className="data-panel-title">{hasExisting ? 'Sonno' : 'Dati sonno'}</h2>
                            {!hasExisting && <p>Registra durata totale e fasi della notte.</p>}
                        </div>
                        <span className="data-icon-tile" aria-hidden="true"><Moon size={20} /></span>
                    </div>
                    {hasExisting && <div className="data-detail-grid">
                        {SLEEP_FIELDS.map(([field, label]) => {
                            const time = formatSleepTime(day?.[field]);
                            return time && <div key={field}><strong>{time}</strong><span>{label}</span></div>;
                        })}
                    </div>}
                    {hasDraft && <p>Hai una bozza non ancora salvata.</p>}
                    <div className="data-action-row">
                        <button type="button" className="btn btn-primary" disabled={isOpening}
                            onClick={() => { void open(); }}>
                            {(hasExisting || hasDraft) && <Pencil size={16} aria-hidden="true" />}
                            {hasDraft ? 'Riprendi bozza' : hasExisting ? 'Modifica' : 'Inserisci sonno'}
                        </button>
                    </div>
                </div>
            )}
        </section>
    );
}
