import equal from 'fast-deep-equal';
import { useRef, useState } from 'react';
import { Plus, Pencil, Ruler } from 'lucide-react';
import { AccountDataDateNavigation } from './AccountDataDateNavigation';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { useKindeSnapshotEditor } from '../../hooks/useKindeSnapshotEditor';
import { hasStoredCatalogDraft } from '../../lib/auth/kindeCandidateCatalogDraft';
import type { KindeMeasurementDraft, KindeMeasurementValues } from '../../lib/auth/kindeCandidateMeasurementDraft';
import { useLocalToday } from '../../hooks/useLocalToday';
import { hasMeasurementData } from '../../lib/nutrition/measurementPresence';
import { bodyMeasurementMessage, prepareBodyMeasurements } from '../../lib/nutrition/measurementInput';
import { prepareBodyFat } from '../../lib/nutrition/bodyFatInput';
import { useDialogStore } from '../../store/useDialogStore';
import { formatItalianDate } from '../../lib/utils/date';
import type { UserProfile } from '../../types';
import DataMeasurements from './DataMeasurements';
import { MeasurementValues } from './MeasurementValues';
import { KindeCandidateMeasurementHistory } from './KindeCandidateMeasurementHistory';
import './data.css';
import { leaveAccountEditor } from '../UI/leaveAccountEditor';
import { DRAFT_NOT_ONLINE, INPUT_NOT_STORED } from '../../lib/userMessage';
import { removeUnreadableInput } from '../../hooks/removeUnreadableInput';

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
    const { date, hasExisting } = draft.initial;
    const [values, setValues] = useState<KindeMeasurementValues>(draft.initial.values);
    const latest = useRef(values);
    const busy = useRef(false);
    const blocked = useRef(false);
    const [blockedUi, setBlockedUi] = useState(false);
    const showAlert = useDialogStore(state => state.showAlert);

    const update = (patch: Partial<KindeMeasurementValues>) => {
        if (busy.current || blocked.current || !isCurrent()) return;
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
        }
    };
    const leave = (keep = false) => {
        if (busy.current) return;
        leaveAccountEditor(editor, keep);
        onClose();
    };
    const save = async (event?: { preventDefault(): void }, calculateBf = false) => {
        event?.preventDefault();
        if (busy.current || blocked.current || !isCurrent()) return false;
        // The controlled BF toggle is persisted with the other form fields.
        if (latest.current.calculateBf !== calculateBf) return false;
        const prepared = prepareBodyMeasurements(latest.current);
        if (!prepared.ok) {
            await showAlert(bodyMeasurementMessage(prepared.reason));
            return false;
        }
        const bodyFat = prepareBodyFat({ calculateBf, manualBf: latest.current.bf, measures: prepared.values, profile });
        if (!bodyFat.ok) {
            await showAlert(bodyFat.message);
            return false;
        }
        busy.current = true;
        try {
            await realm.saveMeasurementDraft(draft);
            onClose();
            return true;
        } catch {
            if (isCurrent()) await showAlert(DRAFT_NOT_ONLINE);
            return false;
        } finally {
            busy.current = false;
        }
    };

    return (
        <section aria-label="Modulo misurazione account">
            {!blockedUi && (
                <DataMeasurements
                    profile={profile}
                    targetDateStr={date}
                    hasExistingData={hasExisting}
                    editingDate={editor.fromHistory ? date : null}
                    measureTime={values.measureTime} setMeasureTime={measureTime => update({ measureTime })}
                    weight={values.weight} setWeight={weight => update({ weight })}
                    bf={values.bf} setBf={bf => update({ bf })}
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
                    hasChanges={!equal(values, draft.initial.saved)}
                    cancellable handleCancelEdit={() => leave()}
                    calculateAndSave={save}
                    onOpenBiometry={onOpenBiometry}
                />
            )}
            {blockedUi && <>
                <p role="alert">{INPUT_NOT_STORED}</p>
                <div className="data-action-row">
                    <button type="button" className="btn" onClick={() => leave(true)}>Chiudi</button>
                </div>
            </>}
        </section>
    );
}

export function KindeCandidateMeasurementTabs({ realm, dataId, activeTab, isActive = true, chosenDate, onChooseDate, onSelectMeasurements, onSelectHistory, onSelectSleepDate, onOpenBiometry }: {
    realm: Realm;
    dataId: string;
    activeTab: string;
    isActive?: boolean;
    /** Kept by the diary: this view is unmounted while a save is being confirmed. */
    chosenDate: string | null;
    onChooseDate: (date: string | null) => void;
    onSelectMeasurements: () => void;
    onSelectHistory: () => void;
    onSelectSleepDate: (date: string) => void;
    onOpenBiometry?: () => void;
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
    const recorded = day && hasMeasurementData(day) ? day : null;
    const hasDraft = !editor && hasStoredCatalogDraft(ready.snapshot, 'draft_measurement');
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
        } catch (reason) {
            if (await removeUnreadableInput(realm, reason, witness.isCurrent)) return;
            if (witness.isCurrent()) await showAlert('Non è stato possibile aprire la misurazione. Potrebbe essere già aperta in un’altra scheda. Riapri TheLogBook e riprova.');
        } finally {
            opening.current = false;
            setIsOpening(false);
        }
    };

    const editFromHistory = (requestedDate: string) => {
        if (!realm.captureEditWitness()?.isCurrent()) return;
        onChooseDate(requestedDate);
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
                    onChange={value => { if (!opening.current && !editor) onChooseDate(value === today ? null : value); }} />
                {editor ? (
                    <>
                        {editor.draft.initial.date !== date && (
                            <p role="status">Avevi lasciato a metà la misurazione del {formatItalianDate(editor.draft.initial.date)}. Salvala o annullala per passare al {formatItalianDate(date)}.</p>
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
                                <h2 className="data-panel-title">{!recorded && <Plus size={20} aria-hidden="true" />}
                                    {recorded ? 'Misurazione' : 'Nuova misurazione'}</h2>
                                {recorded
                                    ? recorded.measurementTime && <p>Rilevata alle {recorded.measurementTime}</p>
                                    : <p>Registra peso, massa grassa e circonferenze corporee.</p>}
                            </div>
                            <span className="data-icon-tile" aria-hidden="true"><Ruler size={20} /></span>
                        </div>
                        {recorded && <div className="data-detail-grid"><MeasurementValues day={recorded} /></div>}
                        {hasDraft && <p className="data-unsaved-note">Hai lasciato a metà una misurazione: non è ancora salvata.</p>}
                        <div className="data-action-row">
                            <button type="button" className="btn btn-primary" disabled={isOpening}
                                onClick={() => { void open(date); }}>
                                {(recorded || hasDraft) && <Pencil size={16} aria-hidden="true" />}
                                {hasDraft ? 'Riprendi' : recorded ? 'Modifica' : 'Inserisci misurazione'}
                            </button>
                        </div>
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
