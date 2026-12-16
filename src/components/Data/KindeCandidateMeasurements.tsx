import { useRef, useState } from 'react';
import { Plus, Pencil, Ruler } from 'lucide-react';
import { AccountDataDateNavigation } from './AccountDataDateNavigation';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import type { KindeMeasurementDraft, KindeMeasurementValues } from '../../lib/auth/kindeCandidateMeasurementDraft';
import { useLocalToday } from '../../hooks/useLocalToday';
import { hasMeasurementData } from '../../lib/nutrition/measurementPresence';
import { useDialogStore } from '../../store/useDialogStore';
import type { UserProfile } from '../../types';
import DataMeasurements from './DataMeasurements';
import { KindeCandidateMeasurementHistory } from './KindeCandidateMeasurementHistory';
import { KindeDeviceDraftRecovery } from '../UI/KindeDeviceDraftRecovery';
import './data.css';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type ActiveEditor = { draft: KindeMeasurementDraft; isCurrent: () => boolean; fromHistory: boolean };

function MeasurementDraftEditor({ editor, profile, realm, onClose, onOpenBiometry }: {
    editor: ActiveEditor;
    profile: UserProfile;
    realm: Realm;
    onClose: () => void;
    onOpenBiometry?: () => void;
}) {
    const { draft, isCurrent } = editor;
    const { date, hasExisting, submitted } = draft.initial;
    const [values, setValues] = useState<KindeMeasurementValues>(draft.initial.values);
    const latest = useRef(values);
    const busy = useRef(false);
    const blocked = useRef(false);
    const [blockedUi, setBlockedUi] = useState(false);
    const [failed, setFailed] = useState(false);
    const [working, setWorking] = useState(false);
    const showConfirm = useDialogStore(state => state.showConfirm);
    const showAlert = useDialogStore(state => state.showAlert);

    const update = (patch: Partial<KindeMeasurementValues>) => {
        if (busy.current || blocked.current || submitted || !isCurrent()) return;
        const next = { ...latest.current, ...patch };
        try {
            // Each keystroke gets an authenticated device record before it can
            // appear as a saved draft. Never display an unpersisted success.
            draft.write(next);
            latest.current = next;
            setValues(next);
        } catch {
            blocked.current = true;
            setBlockedUi(true);
            setFailed(true);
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
            if (!(await showConfirm('Eliminare la bozza di misurazione da questo dispositivo?'))
                || !isCurrent()) return;
            draft.discard();
            onClose();
        } catch {
            if (isCurrent()) setFailed(true);
        } finally {
            busy.current = false;
            setWorking(false);
        }
    };
    const save = async (event?: { preventDefault(): void }, calculateBf = false) => {
        event?.preventDefault();
        if (busy.current || blocked.current || submitted || !isCurrent()) return false;
        // The controlled BF toggle is persisted with the other form fields.
        if (latest.current.calculateBf !== calculateBf) return false;
        busy.current = true;
        setWorking(true);
        try {
            const saved = await realm.saveMeasurementDraft(draft);
            if (saved.outcome.kind !== 'local-pending' && !saved.draftCleared && isCurrent()) {
                await showAlert('Misurazione salvata, ma la copia di recupero richiede una verifica.');
            }
            onClose();
            return true;
        } catch {
            if (isCurrent()) await showAlert('Impossibile salvare la misurazione. La bozza cifrata è conservata.');
            return false;
        } finally {
            busy.current = false;
            setWorking(false);
        }
    };

    return (
        <section aria-label="Bozza misurazione account">
            <p>Bozza del {date}. Chiudendo l’editor, i dati già inseriti restano cifrati sul dispositivo.</p>
            {submitted && (
                <p role="status">Un salvataggio è già stato tentato. Verifica l’archivio prima di eliminare questa bozza.</p>
            )}
            <div className="data-action-row">
                <button type="button" className="btn" disabled={working} onClick={close}>Chiudi e conserva bozza</button>
                <button type="button" className="btn btn-danger" disabled={working}
                    onClick={() => { void discard(); }}>Elimina bozza</button>
            </div>
            {draft.canReviewRecovery && !blockedUi && !working &&
                <KindeDeviceDraftRecovery scope={draft} label="misurazione" inspect={draft.reviewRecovery}
                    current={() => !busy.current && !blocked.current && isCurrent()}
                    apply={async review => {
                        busy.current = true;
                        try {
                            const saved = await realm.saveMeasurementDraft(draft, review);
                            if (saved.outcome.kind !== 'local-pending' && !saved.draftCleared && isCurrent()) {
                                await showAlert('Misurazione verificata, ma la copia locale richiede un controllo.');
                            }
                            onClose();
                        } finally { busy.current = false; }
                    }} />}
            {!submitted && !blockedUi && (
                <DataMeasurements
                    profile={profile}
                    targetDateStr={date}
                    hasExistingData={hasExisting}
                    editingDate={editor.fromHistory ? date : null}
                    measureTime={values.measureTime} setMeasureTime={measureTime => update({ measureTime })}
                    weight={values.weight} setWeight={weight => update({ weight })}
                    waist={values.waist} setWaist={waist => update({ waist })}
                    neck={values.neck} setNeck={neck => update({ neck })}
                    hip={values.hip} setHip={hip => update({ hip })}
                    chest={values.chest} setChest={chest => update({ chest })}
                    shoulders={values.shoulders} setShoulders={shoulders => update({ shoulders })}
                    biceps={values.biceps} setBiceps={biceps => update({ biceps })}
                    thighs={values.thighs} setThighs={thighs => update({ thighs })}
                    calves={values.calves} setCalves={calves => update({ calves })}
                    calculateBfChoice={values.calculateBf}
                    onCalculateBfChoiceChange={calculateBf => update({ calculateBf })}
                    handleCancelEdit={() => { void discard(); }}
                    calculateAndSave={save}
                    onOpenBiometry={onOpenBiometry}
                />
            )}
            {working && <p role="status">Verifica del salvataggio…</p>}
            {failed && <p role="alert">La bozza non è stata confermata. Chiudi e riapri l’archivio per verificare la copia cifrata.</p>}
        </section>
    );
}

export function KindeCandidateMeasurementTabs({ realm, dataId, activeTab, isActive = true, onSelectMeasurements, onSelectHistory, onSelectSleepDate, onOpenBiometry }: {
    realm: Realm;
    dataId: string;
    activeTab: string;
    isActive?: boolean;
    onSelectMeasurements: () => void;
    onSelectHistory: () => void;
    onSelectSleepDate: (date: string) => void;
    onOpenBiometry?: () => void;
}) {
    const today = useLocalToday();
    const [chosenDate, setChosenDate] = useState<string | null>(null);
    const [editor, setEditor] = useState<ActiveEditor | null>(null);
    const opening = useRef(false);
    const [isOpening, setIsOpening] = useState(false);
    const showAlert = useDialogStore(state => state.showAlert);
    const ready = realm.state.phase === 'ready' ? realm.state : null;
    if (!ready) return null;
    const date = chosenDate ?? today;
    const hasData = hasMeasurementData(ready.snapshot.data.nutrition?.[date]);
    const open = async (requestedDate: string, fromHistory = false) => {
        if (opening.current || editor || !requestedDate || requestedDate > today) return;
        const witness = realm.captureEditWitness();
        if (!witness?.isCurrent()) return;
        opening.current = true;
        setIsOpening(true);
        try {
            const draft = await realm.openMeasurementDraft(requestedDate);
            if (!witness.isCurrent()) { draft.close(); return; }
            setEditor({ draft, isCurrent: witness.isCurrent, fromHistory: fromHistory && draft.initial.date === requestedDate });
        } catch {
            if (witness.isCurrent()) await showAlert('Impossibile aprire la misurazione. Una bozza precedente o il suo archivio potrebbe richiedere verifica.');
        } finally {
            opening.current = false;
            setIsOpening(false);
        }
    };

    const editFromHistory = (requestedDate: string) => {
        if (!realm.captureEditWitness()?.isCurrent()) return;
        setChosenDate(requestedDate);
        onSelectSleepDate(requestedDate);
        onSelectMeasurements();
        // Keep the existing editor and its original date, including an open
        // request or a recovered draft for another day.
        void open(requestedDate, true);
    };

    return (<>
        <div className="data-sub-view active" id={`${dataId}-panel-measurements`} role="tabpanel" aria-labelledby={`${dataId}-tab-measurements`}
            style={{ display: activeTab === 'measurements' ? 'block' : 'none' }}>
            <section className="data-page-grid" aria-label="Misurazioni corporee account">
                <AccountDataDateNavigation date={editor?.draft.initial.date ?? date} today={today}
                    inputLabel="Data della misurazione" disabled={isOpening || !!editor}
                    onChange={value => { if (!opening.current && !editor) setChosenDate(value === today ? null : value); }} />
                {editor ? (
                    <>
                        {editor.draft.initial.date !== date && (
                            <p role="status">È aperta la bozza del {editor.draft.initial.date}, non del {date}.
                                Chiudila o completa il salvataggio prima di modificare un’altra data.</p>
                        )}
                        <MeasurementDraftEditor key={editor.draft.initial.date} editor={editor}
                            profile={ready.snapshot.data.profile ?? {}} realm={realm}
                            onClose={() => {
                                setEditor(null);
                                // A recovered draft for a different date must not inherit the history intent.
                                if (editor.fromHistory && editor.draft.initial.date === date) onSelectHistory();
                            }} onOpenBiometry={onOpenBiometry} />
                    </>
                ) : (
                    <div className="section-divider data-panel">
                        <div className="data-panel-head">
                            <div>
                                <h2 className="data-panel-title">{hasData ? <Pencil size={20} aria-hidden="true" /> : <Plus size={20} aria-hidden="true" />}
                                    {hasData ? 'Modifica misurazione' : 'Nuova misurazione'}</h2>
                                <p>Registra peso, massa grassa e circonferenze corporee.</p>
                            </div>
                            <span className="data-icon-tile" aria-hidden="true"><Ruler size={20} /></span>
                        </div>
                        <button type="button" className="btn btn-primary" disabled={isOpening}
                            onClick={() => { void open(date); }}>
                            {hasData ? 'Modifica o riprendi misurazione' : 'Inserisci o riprendi misurazione'}
                        </button>
                    </div>
                )}
            </section>
        </div>
        <div className="data-sub-view active" id={`${dataId}-panel-history`} role="tabpanel" aria-labelledby={`${dataId}-tab-history`}
            style={{ display: activeTab === 'history' ? 'block' : 'none' }}>
            <KindeCandidateMeasurementHistory realm={realm} onSelectEdit={editFromHistory}
                isActive={isActive && activeTab === 'history'} />
        </div>
    </>);
}
