import { useId } from 'react';
import { Ruler, UserRound } from 'lucide-react';
import { calculateBodyFatByMethod } from '../../lib/calc/bodyFat';
import { parseHeightCm } from '../../lib/nutrition/measurementInput';
import type { UserProfile } from '../../types';

interface MeasurementFieldProps {
    id: string;
    label: string;
    value: string;
    unit?: string;
    onChange: (value: string) => void;
    full?: boolean;
}

export function MeasurementField({
    id,
    label,
    value,
    unit = 'cm',
    onChange,
    full = false,
}: MeasurementFieldProps) {
    return (
        <label className={`data-field${full ? ' data-field-full' : ''}`} style={{ minWidth: 0 }}>
            {label}
            <span className="data-input-with-unit" style={{ minWidth: 0 }}>
                <input
                    id={id}
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.1"
                    value={value}
                    placeholder="—"
                    onChange={event => onChange(event.target.value)}
                    onFocus={event => event.target.select()}
                />
                <span className="data-input-unit">{unit}</span>
            </span>
        </label>
    );
}

interface BodyFatMeasurementsProps {
    profile: Pick<UserProfile, 'gender'> & { height?: string | number };
    calculateBf: boolean;
    onCalculateBfChange: (enabled: boolean) => void;
    bf: string;
    setBf: (value: string) => void;
    waist: string;
    setWaist: (value: string) => void;
    neck: string;
    setNeck: (value: string) => void;
    hip: string;
    setHip: (value: string) => void;
    onOpenBiometry?: () => void;
}

export function BodyFatMeasurements({
    profile, calculateBf, onCalculateBfChange,
    bf, setBf, waist, setWaist, neck, setNeck, hip, setHip, onOpenBiometry,
}: BodyFatMeasurementsProps) {
    const methodName = useId();
    const isFemale = profile?.gender === 'F';
    const profileHeight = parseHeightCm(profile?.height);
    const profileComplete = Boolean(
        (profile?.gender === 'M' || profile?.gender === 'F')
        && profileHeight !== null
    );
    const estimate = (() => {
        if (!profileComplete) {
            return {
                value: 'Profilo incompleto',
                detail: 'Completa altezza e sesso nella pagina Biometria.',
            };
        }
        if (!waist || !neck || (isFemale && !hip)) {
            return {
                value: 'Inserisci le misure richieste',
                detail: isFemale ? 'Servono vita, collo e fianchi.' : 'Servono vita e collo.',
            };
        }
        const value = calculateBodyFatByMethod(isFemale ? 'navy_female' : 'navy_male', {
            gender: profile.gender,
            height: profile.height,
            waist,
            neck,
            hip: hip || undefined,
        });
        return value === null
            ? { value: 'Controlla le misure', detail: 'I valori non permettono una stima attendibile.' }
            : { value: `${value.toLocaleString('it-IT', { maximumFractionDigits: 1 })}%`, detail: 'Metodo US Navy · valore indicativo.' };
    })();
    return (
        <>
            <fieldset className="data-bf-method">
                <legend>Massa grassa (facoltativa)</legend>
                <div className="data-method-switch">
                    {([
                        [false, 'Inserisci a mano', 'Per esempio il valore della bilancia'],
                        [true, 'Calcola dalle misure', 'Stima US Navy con circonferenze e dati biometrici'],
                    ] as const).map(([calculated, title, detail]) => (
                        <label key={title} className={'data-method-option' + (calculateBf === calculated ? ' selected' : '')}>
                            <input type="radio" name={methodName} checked={calculateBf === calculated}
                                onChange={() => onCalculateBfChange(calculated)} />
                            <span className="data-method-dot" aria-hidden="true" />
                            <span>
                                <strong>{title}</strong>
                                <small>{detail}</small>
                            </span>
                        </label>
                    ))}
                </div>
            </fieldset>

            <div className="data-calculation-flow">
                {calculateBf && (
                    <div className="data-calculation-profile">
                        <span>
                            <small>Profilo usato per il calcolo</small>
                            <strong>
                                {profile?.gender === 'F' ? 'Donna' : profile?.gender === 'M' ? 'Uomo' : 'Sesso non specificato'}
                                {' · '}
                                {profileHeight !== null ? `${profile.height} cm` : 'altezza mancante'}
                            </strong>
                        </span>
                        {onOpenBiometry && (
                            <button type="button" className="btn" onClick={onOpenBiometry}>
                                <UserRound size={16} aria-hidden="true" /> Controlla profilo
                            </button>
                        )}
                    </div>
                )}
                <div className="data-form-grid">
                    {!calculateBf && <MeasurementField id="measure-bf" label="Percentuale di massa grassa" value={bf} unit="%" onChange={setBf} full />}
                    <MeasurementField id="measure-waist" label="Vita" value={waist} onChange={setWaist} />
                    <MeasurementField id="measure-neck" label="Collo" value={neck} onChange={setNeck} />
                    {isFemale && <MeasurementField id="measure-hip" label="Fianchi" value={hip} onChange={setHip} full />}
                </div>
                {calculateBf && (
                    <output className="data-calculation-preview" aria-live="polite">
                        <span>BF stimata</span>
                        <strong>{estimate.value}</strong>
                        <small>{estimate.detail}</small>
                    </output>
                )}
            </div>
        </>
    );
}

interface AdditionalMeasurementsProps {
    chest: string;
    setChest: (value: string) => void;
    shoulders: string;
    setShoulders: (value: string) => void;
    biceps: string;
    setBiceps: (value: string) => void;
    thighs: string;
    setThighs: (value: string) => void;
    calves: string;
    setCalves: (value: string) => void;
}

export function AdditionalMeasurements({
    chest, setChest,
    shoulders, setShoulders,
    biceps, setBiceps,
    thighs, setThighs,
    calves, setCalves,
}: AdditionalMeasurementsProps) {
    const otherFields = [
        { id: 'measure-chest', label: 'Torace', value: chest, setValue: setChest },
        { id: 'measure-shoulders', label: 'Spalle', value: shoulders, setValue: setShoulders },
        { id: 'measure-biceps', label: 'Braccia', value: biceps, setValue: setBiceps },
        { id: 'measure-thighs', label: 'Cosce', value: thighs, setValue: setThighs },
        { id: 'measure-calves', label: 'Polpacci', value: calves, setValue: setCalves },
    ];
    return (
        <details className="data-disclosure">
            <summary className="disclosure-summary data-disclosure-summary">
                <span className="data-icon-tile" aria-hidden="true"><Ruler size={20} /></span>
                <span className="data-disclosure-copy">
                    <strong>Altre misurazioni</strong>
                    <small>{otherFields.length} campi opzionali · le misure usate nel calcolo non vengono duplicate</small>
                </span>
            </summary>
            <div className="data-disclosure-body">
                <div className="data-form-grid">
                    {otherFields.map(field => (
                        <MeasurementField
                            key={field.id}
                            id={field.id}
                            label={field.label}
                            value={field.value}
                            onChange={field.setValue}
                        />
                    ))}
                </div>
            </div>
        </details>
    );
}
