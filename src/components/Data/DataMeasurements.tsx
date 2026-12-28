import { useState } from 'react';
import { Pencil, Plus, Ruler, Save, Trash2, X } from 'lucide-react';
import { getLocalDateString, shiftDateString } from '../../lib/utils/date';
import type { BodyFatProvenance, UserProfile } from '../../types';
import { useConfirmedClose } from '../../hooks/useConfirmedClose';
import DataDateNavigator from './DataDateNavigator';
import { AdditionalMeasurements, BodyFatMeasurements, MeasurementField } from './DataMeasurementFields';

interface DataMeasurementsProps {
    profile: Pick<UserProfile, 'gender'> & { height?: string | number };
    selectedDate?: string;
    setSelectedDate?: (d: string) => void;
    targetDateStr?: string;
    editingDate?: string | null;
    hasExistingData?: boolean;
    bfProvenance?: BodyFatProvenance;
    calculateBfChoice?: boolean;
    onCalculateBfChoiceChange?: (enabled: boolean) => void;
    measureTime: string;
    setMeasureTime: (val: string) => void;
    weight: string;
    setWeight: (val: string) => void;
    bf: string;
    setBf: (val: string) => void;
    waist: string;
    setWaist: (val: string) => void;
    neck: string;
    setNeck: (val: string) => void;
    hip: string;
    setHip: (val: string) => void;
    chest: string;
    setChest: (val: string) => void;
    shoulders: string;
    setShoulders: (val: string) => void;
    biceps: string;
    setBiceps: (val: string) => void;
    thighs: string;
    setThighs: (val: string) => void;
    calves: string;
    setCalves: (val: string) => void;
    /** The form was opened on request and can always be left without saving. */
    cancellable?: boolean;
    /** Something was typed that is not saved yet. */
    hasChanges: boolean;
    handleCancelEdit: () => void;
    onDeleteMeasurement?: (date: string) => void | Promise<void>;
    calculateAndSave: (e?: { preventDefault(): void }, calculateBf?: boolean) => Promise<unknown>;
    onOpenBiometry?: () => void;
}

const DataMeasurements: React.FC<DataMeasurementsProps> = ({
    profile,
    selectedDate,
    setSelectedDate,
    targetDateStr,
    editingDate,
    hasExistingData,
    bfProvenance,
    calculateBfChoice, onCalculateBfChoiceChange,
    measureTime, setMeasureTime,
    weight, setWeight,
    bf, setBf,
    waist, setWaist,
    neck, setNeck,
    hip, setHip,
    chest, setChest,
    shoulders, setShoulders,
    biceps, setBiceps,
    thighs, setThighs,
    calves, setCalves,
    cancellable = false,
    hasChanges,
    handleCancelEdit,
    onDeleteMeasurement,
    calculateAndSave,
    onOpenBiometry,
}) => {
    const activeDateStr = targetDateStr || selectedDate || editingDate || getLocalDateString();
    const todayStr = getLocalDateString();
    const isEditing = Boolean(editingDate || hasExistingData);
    // The choice between typed and estimated follows the saved provenance for the selected day.
    const selectionKey = `${activeDateStr}:${bfProvenance?.method ?? 'none'}`;
    // Text in the manual field of an estimated day is an unsaved choice to type the value.
    const savedCalculation = bfProvenance?.method === 'us_navy' && bf === '';
    const [selection, setSelection] = useState(() => ({ key: selectionKey, enabled: savedCalculation }));
    const calculateBf = onCalculateBfChoiceChange
        ? (calculateBfChoice ?? savedCalculation)
        : selection.key === selectionKey ? selection.enabled : savedCalculation;

    const cancelEdit = useConfirmedClose(handleCancelEdit, () => hasChanges
        || (!onCalculateBfChoiceChange && calculateBf !== savedCalculation));

    const handlePrevDay = () => setSelectedDate?.(shiftDateString(activeDateStr, -1));
    const handleNextDay = () => {
        if (activeDateStr !== todayStr) setSelectedDate?.(shiftDateString(activeDateStr, 1));
    };

    return (
        <div className="data-page-grid">
            {setSelectedDate && (
                <DataDateNavigator
                    date={activeDateStr}
                    today={todayStr}
                    onPrevious={handlePrevDay}
                    onNext={handleNextDay}
                    onToday={() => setSelectedDate(todayStr)}
                    disabled={Boolean(editingDate)}
                />
            )}

            <section
                id="measurement-form-card"
                className={`section-divider data-panel${isEditing ? ' data-panel-editing' : ''}`}
                aria-labelledby="measurement-form-title"
            >
                <div className="data-panel-head">
                    <div>
                        <h2 id="measurement-form-title" className="data-panel-title">
                            {isEditing ? <Pencil size={20} aria-hidden="true" /> : <Plus size={20} aria-hidden="true" />}
                            {isEditing ? 'Modifica misurazione' : 'Nuova misurazione'}
                        </h2>
                        <p>Registra peso, massa grassa e circonferenze corporee.</p>
                    </div>
                    <span className="data-icon-tile" aria-hidden="true"><Ruler size={20} /></span>
                </div>

                <h3 className="data-section-label">Dati principali</h3>
                <div className="data-form-grid">
                    <label className="data-field data-field-full" style={{ minWidth: 0 }}>
                        Orario rilevazione
                        <span className="data-clearable-input">
                            <input
                                id="measure-time"
                                type="time"
                                value={measureTime}
                                onChange={event => setMeasureTime(event.target.value)}
                            />
                            {measureTime && (
                                <button type="button" onClick={() => setMeasureTime('')} aria-label="Cancella orario">
                                    <X size={18} aria-hidden="true" />
                                </button>
                            )}
                        </span>
                    </label>
                    <MeasurementField
                        id="measure-weight"
                        label="Peso"
                        value={weight}
                        unit="kg"
                        onChange={setWeight}
                        full
                    />
                </div>


                <BodyFatMeasurements
                    profile={profile}
                    calculateBf={calculateBf}
                    onCalculateBfChange={enabled => {
                        if (onCalculateBfChoiceChange) onCalculateBfChoiceChange(enabled);
                        else setSelection({ key: selectionKey, enabled });
                    }}
                    bf={bf}
                    setBf={value => {
                        // Typing here is a choice: emptying the field must not bring the estimate back.
                        if (!onCalculateBfChoiceChange) setSelection({ key: selectionKey, enabled: false });
                        setBf(value);
                    }}
                    waist={waist} setWaist={setWaist}
                    neck={neck} setNeck={setNeck}
                    hip={hip} setHip={setHip}
                    onOpenBiometry={onOpenBiometry}
                />

                <AdditionalMeasurements
                    chest={chest} setChest={setChest}
                    shoulders={shoulders} setShoulders={setShoulders}
                    biceps={biceps} setBiceps={setBiceps}
                    thighs={thighs} setThighs={setThighs}
                    calves={calves} setCalves={setCalves}
                />

                <div className="data-action-row">
                    {editingDate || cancellable ? (
                        <button type="button" className="btn" onClick={() => { void cancelEdit(); }}>
                            Annulla
                        </button>
                    ) : hasExistingData && onDeleteMeasurement ? (
                        <button type="button" className="btn btn-danger" onClick={() => void onDeleteMeasurement(activeDateStr)}>
                            <Trash2 size={16} aria-hidden="true" /> Elimina
                        </button>
                    ) : null}
                    <button
                        type="button"
                        className="btn btn-primary"
                        onClick={event => void calculateAndSave(event, calculateBf)}
                    >
                        <Save size={16} aria-hidden="true" />
                        {isEditing ? 'Salva modifiche' : 'Salva misurazione'}
                    </button>
                </div>
            </section>
        </div>
    );
};

export default DataMeasurements;
