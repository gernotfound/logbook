import { Moon, Pencil, Save, X } from 'lucide-react';

import { getLocalDateString, shiftDateString } from '../../lib/utils/date';
import { useConfirmedClose } from '../../hooks/useConfirmedClose';
import DataDateNavigator from './DataDateNavigator';
import type { useSleepMeasurements } from '../../hooks/useSleepMeasurements';

interface DataSleepProps {
    // The view consumes only this subset; navigation belongs to DataView.
    sleepHook: Pick<ReturnType<typeof useSleepMeasurements>,
        | 'editingDate' | 'setEditingDate' | 'hasChanges' | 'cancelEdit' | 'saveSleep'
        | 'sleepHours' | 'setSleepHours'
        | 'sleepDeep' | 'setSleepDeep'
        | 'sleepLight' | 'setSleepLight'
        | 'sleepRem' | 'setSleepRem'
        | 'sleepAwake' | 'setSleepAwake'
    >;
    selectedDate?: string;
    setSelectedDate?: (d: string) => void;
    todayDateStr?: string;
    /** The form was opened on request and can always be left without saving. */
    cancellable?: boolean;
}

interface SleepFieldProps {
    id: string;
    label: string;
    value: string;
    onChange: (value: string) => void;
}

function SleepField({ id, label, value, onChange }: SleepFieldProps) {
    return (
        <div style={{ minWidth: 0 }}>
            <label className="data-field" htmlFor={id}>
                {label}
                <span className="data-clearable-input">
                    <input
                        id={id}
                        type="time"
                        value={value}
                        onChange={event => onChange(event.target.value)}
                        onFocus={event => event.target.select()}
                    />
                    {value && (
                        <button type="button" onClick={() => onChange('')} aria-label={`Cancella ${label.toLowerCase()}`}>
                            <X size={16} aria-hidden="true" />
                        </button>
                    )}
                </span>
            </label>
        </div>
    );
}

const DataSleep: React.FC<DataSleepProps> = ({ sleepHook, selectedDate, setSelectedDate, todayDateStr, cancellable = false }) => {
    const today = todayDateStr || getLocalDateString();
    const isEditing = Boolean(sleepHook.editingDate);
    const activeDateStr = selectedDate || sleepHook.editingDate || today;

    const cancelEdit = useConfirmedClose(() => { sleepHook.cancelEdit(); }, () => sleepHook.hasChanges);

    return (
        <div className="data-page-grid">
            {setSelectedDate && (
                <DataDateNavigator
                    date={activeDateStr}
                    today={today}
                    onPrevious={() => setSelectedDate(shiftDateString(activeDateStr, -1))}
                    onNext={() => {
                        if (activeDateStr !== today) setSelectedDate(shiftDateString(activeDateStr, 1));
                    }}
                    onToday={() => setSelectedDate(today)}
                    disabled={isEditing}
                />
            )}

            <section
                id="sleep-form-card"
                className={`section-divider data-panel${isEditing ? ' data-panel-editing' : ''}`}
                aria-labelledby="sleep-panel-title"
            >
                <div className="data-panel-head">
                    <div>
                        <h2 id="sleep-panel-title" className="data-panel-title">
                            {isEditing && <Pencil size={20} aria-hidden="true" />}
                            {isEditing ? 'Modifica sonno' : 'Dati sonno'}
                        </h2>
                        <p>Registra durata totale e fasi della notte.</p>
                    </div>
                    <span className="data-icon-tile" aria-hidden="true"><Moon size={20} /></span>
                </div>

                <div className="data-form-grid">
                    <label className="data-field data-field-full" style={{ minWidth: 0 }} htmlFor="sleep-hours">
                        Ore di sonno totali
                        <span className="data-clearable-input">
                            <input
                                id="sleep-hours"
                                type="time"
                                value={sleepHook.sleepHours}
                                onChange={event => sleepHook.setSleepHours(event.target.value)}
                                onFocus={event => event.target.select()}
                            />
                            {sleepHook.sleepHours && (
                                <button type="button" onClick={() => sleepHook.setSleepHours('')} aria-label="Cancella ore sonno">
                                    <X size={18} aria-hidden="true" />
                                </button>
                            )}
                        </span>
                    </label>
                </div>

                <details className="data-disclosure">
                    <summary className="disclosure-summary data-disclosure-summary">
                        <span className="data-icon-tile" aria-hidden="true"><Moon size={20} /></span>
                        <span className="data-disclosure-copy">
                            <strong>Dettagli fasi</strong>
                            <small>Profondo, leggero, REM e tempo sveglio · opzionali</small>
                        </span>
                    </summary>
                    <div className="data-disclosure-body">
                        <div className="input-row data-form-grid">
                            <SleepField id="sleep-deep" label="Sonno profondo" value={sleepHook.sleepDeep} onChange={sleepHook.setSleepDeep} />
                            <SleepField id="sleep-light" label="Sonno leggero" value={sleepHook.sleepLight} onChange={sleepHook.setSleepLight} />
                            <SleepField id="sleep-rem" label="Sonno REM" value={sleepHook.sleepRem} onChange={sleepHook.setSleepRem} />
                            <SleepField id="sleep-awake" label="Tempo sveglio" value={sleepHook.sleepAwake} onChange={sleepHook.setSleepAwake} />
                        </div>
                    </div>
                </details>

                <div className="data-action-row">
                    {(isEditing || cancellable) && (
                        <button type="button" className="btn" onClick={() => { void cancelEdit(); }}>
                            Annulla
                        </button>
                    )}
                    <button type="button" className="btn btn-primary" onClick={sleepHook.saveSleep}>
                        <Save size={16} aria-hidden="true" />
                        {isEditing ? 'Salva modifiche' : 'Salva sonno'}
                    </button>
                </div>
            </section>
        </div>
    );
};

export default DataSleep;
