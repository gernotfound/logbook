import equal from 'fast-deep-equal';
import { useEffect, useRef, useState } from 'react';
import { useDialogStore } from '../../store/useDialogStore';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import type { RecoveryUnit } from '../../lib/sync/onlineSelectiveRecovery';

type Session = Pick<ReturnType<typeof useKindeAccountSession>, 'busy' | 'recoverOnlineChanges'>;
type Choose = Parameters<Session['recoverOnlineChanges']>[0];
type Preview = Parameters<Choose>[0];
type Selection = Awaited<ReturnType<Choose>>;
type Decision = 'recover' | 'keep-current';
type Outcome = Awaited<ReturnType<Session['recoverOnlineChanges']>>['kind'];
const labels: Record<string, string> = {
    profile: 'Profilo', catalog: 'Schede, esercizi e catalogo personale', history: 'Allenamento nello storico',
    'workout-lifecycle': 'Sessione di allenamento', 'nutrition-planning': 'Pianificazione alimentare',
    'nutrition-day': 'Diario del giorno', meals: 'Pasti', measurements: 'Misurazioni', sleep: 'Sonno',
    steps: 'Passi', cardio: 'Attività cardio', supplements: 'Integratori', 'day-type': 'Tipo di giornata',
    height: 'Altezza', weight: 'Peso', bf: 'Massa grassa', waist: 'Vita', hip: 'Fianchi', neck: 'Collo',
    shoulders: 'Spalle', chest: 'Torace', biceps: 'Bicipiti', thighs: 'Cosce', calves: 'Polpacci',
    sleepHours: 'Ore di sonno', sleepDeep: 'Sonno profondo', sleepLight: 'Sonno leggero', sleepRem: 'Sonno REM',
    name: 'Nome', routineName: 'Scheda', date: 'Data', exercises: 'Esercizi', sets: 'Serie',
    activeWorkout: 'Allenamento attivo', activePains: 'Fastidi', library: 'Esercizi personali', routines: 'Schede',
    trainingCycles: 'Cicli', customFoods: 'Alimenti personali', supplementsIntake: 'Integratori assunti',
    nutritionPlanning: 'Piano alimentare', nutritionPlanningOrigin: 'Origine del piano',
    kcal: 'Calorie', pro: 'Proteine', carbs: 'Carboidrati', fat: 'Grassi', notes: 'Note', id: 'Identificativo',
};
const fieldLabel = (key: string) => Object.hasOwn(labels, key) ? labels[key] : key.replace(/([a-z])([A-Z])/g, '$1 $2');
const dateLabel = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split('-').reverse().join('/') : value;
function BusinessValue({ value }: { value: unknown }) {
    if (value === null || value === undefined) return <>Nessun valore</>;
    if (typeof value === 'boolean') return <>{value ? 'Sì' : 'No'}</>;
    if (Array.isArray(value)) return value.length ? <ol>{value.map((item, index) =>
        <li key={index}><BusinessValue value={item} /></li>)}</ol> : <>Nessun elemento</>;
    if (typeof value === 'object') {
        const fields = Object.entries(value);
        return fields.length ? <dl>{fields.map(([name, item]) => <div key={name}>
            <dt>{fieldLabel(name)}</dt><dd><BusinessValue value={item} /></dd>
        </div>)}</dl> : <>Nessun valore</>;
    }
    return <>{dateLabel(String(value))}</>;
}
function EvidenceValue({ value }: { value: RecoveryUnit['parts'][number]['current'] }) {
    return value.present ? <BusinessValue value={value.value} /> : <>Non presente</>;
}
function groupLabel(unit: RecoveryUnit) {
    const date = unit.parts.find(part => part.path.startsWith('nutrition_months/'))?.fields[0];
    return fieldLabel(unit.category) + (date ? ' — ' + dateLabel(date) : '');
}
function partLabel(part: RecoveryUnit['parts'][number]) {
    if (part.path.startsWith('history_months/')) return 'Allenamento';
    if (part.path.startsWith('nutrition_months/') && part.fields.length === 1) return 'Diario';
    return fieldLabel(part.fields[part.fields.length - 1]);
}

/** One foreground selection, tied to the action's exact preview and mounted
 * owner. Leaving, disconnecting or changing session abandons the decision,
 * not the original encrypted intent. No grants are held during selection. */
export function KindeOnlineRecoveryPanel({ session }: { session: Session }) {
    const [phase, setPhase] = useState<'idle' | 'working' | 'choosing' | 'error' | 'empty' | Outcome>('idle');
    const [preview, setPreview] = useState<Preview | null>(null);
    const [sourceIndex, setSourceIndex] = useState(0);
    const [choices, setChoices] = useState<Record<string, Decision>>({});
    const mounted = useRef(false);
    const generation = useRef(0);
    const running = useRef(false);
    const resolver = useRef<((value: Selection) => void) | null>(null);
    const confirming = useRef(false);
    const [confirmingChoice, setConfirmingChoice] = useState(false);
    const cancelPreview = () => {
        resolver.current?.(null);
        resolver.current = null;
    };
    useEffect(() => {
        mounted.current = true;
        const invalidateSelection = () => {
            generation.current++;
            cancelPreview();
        };
        const interrupt = () => {
            invalidateSelection();
            setPreview(null);
            setChoices({});
            if (running.current) setPhase('error');
        };
        window.addEventListener('offline', interrupt);
        window.addEventListener('pagehide', interrupt);
        document.addEventListener('freeze', interrupt);
        return () => {
            mounted.current = false;
            invalidateSelection();
            window.removeEventListener('offline', interrupt);
            window.removeEventListener('pagehide', interrupt);
            document.removeEventListener('freeze', interrupt);
        };
    }, []);

    const inspect = () => {
        if (running.current || session.busy) return;
        const token = ++generation.current;
        const current = () => mounted.current && token === generation.current;
        let empty = false;
        running.current = true;
        setPhase('working');
        setPreview(null);
        setChoices({});
        setSourceIndex(0);
        void session.recoverOnlineChanges(async next => {
            if (!current()) return null;
            const sources = next.sources.filter(source => source.units.length > 0);
            if (!sources.length) { empty = true; return null; }
            return new Promise<Selection>(resolve => {
                resolver.current = resolve;
                setPreview({ sources });
                setPhase('choosing');
            });
        }, current).then(result => {
            if (current()) setPhase(empty ? 'empty' : result.kind);
        }).catch(() => {
            if (current()) setPhase('error');
        }).finally(() => {
            running.current = false;
            if (current()) {
                resolver.current = null;
                setPreview(null);
                setChoices({});
            }
        });
    };
    const source = preview?.sources[sourceIndex];
    const apply = async () => {
        if (!source || !resolver.current || !Object.keys(choices).length || confirming.current) return;
        const resolve = resolver.current;
        const selected = source.units.flatMap(unit => Object.hasOwn(choices, unit.id)
            ? [{ unitId: unit.id, decision: choices[unit.id] }] : []);
        if (!selected.length) return;
        confirming.current = true;
        setConfirmingChoice(true);
        try {
            const accepted = await useDialogStore.getState().showConfirm(
                'Applica le sole scelte selezionate? Le altre modifiche rimangono da esaminare. Le copie originali restano conservate.',
                'Conferma recupero');
            if (resolver.current !== resolve || !mounted.current || !accepted) return;
            resolver.current = null;
            setPreview(null);
            setChoices({});
            setPhase('working');
            resolve({ sourceId: source.sourceId, choices: selected });
        } finally {
            confirming.current = false;
            if (mounted.current) setConfirmingChoice(false);
        }
    };
    return <section aria-label="Recupera modifiche interrotte">
        <h2>Recupera modifiche interrotte</h2>
        <p>Controlla le modifiche rimaste sul dispositivo e confrontale con i dati attuali. Non viene ripetuto automaticamente un vecchio salvataggio.</p>
        {!preview && <button type="button" className="btn" disabled={session.busy || phase === 'working'} onClick={inspect}>
            {phase === 'working' ? 'Verifica in corso…' : 'Verifica modifiche da recuperare'}
        </button>}
        {source && phase === 'choosing' && <>
            <label>Salvataggio da verificare
                <select value={sourceIndex} disabled={confirmingChoice} onChange={event => {
                    setSourceIndex(Number(event.target.value)); setChoices({});
                }}>
                    {preview?.sources.map((item, index) => <option key={item.sourceId} value={index}>
                        Salvataggio {index + 1} ({item.units.length} modifiche)
                    </option>)}
                </select>
            </label>
            {source.units.map(unit => <fieldset key={unit.id}>
                <legend>{groupLabel(unit)}</legend>
                <p>{unit.status === 'conflict' ? 'I dati sono cambiati dopo il tentativo. Non verranno sovrascritti.'
                    : unit.status === 'already-current' ? 'Il dato attuale corrisponde già alla modifica.'
                        : 'La modifica può essere recuperata senza sovrascrivere cambiamenti successivi.'}</p>
                {unit.parts.filter(part => !equal(part.original, part.proposed) || !equal(part.current, part.proposed)).map((part, index) =>
                    <details key={index} open={unit.parts.length === 1}>
                        <summary className="disclosure-summary">{partLabel(part)}</summary>
                        <dl>
                            <dt>Dato attuale</dt><dd><EvidenceValue value={part.current} /></dd>
                            <dt>Modifica interrotta</dt><dd><EvidenceValue value={part.proposed} /></dd>
                            <dt>Prima del salvataggio</dt><dd><EvidenceValue value={part.original} /></dd>
                        </dl>
                    </details>)}
                <label>Scelta
                    <select aria-label={'Scelta: ' + groupLabel(unit)} value={choices[unit.id] ?? ''} disabled={confirmingChoice} onChange={event => {
                        const decision = event.target.value;
                        setChoices(previous => {
                            const next = { ...previous };
                            if (decision === 'recover' || decision === 'keep-current') next[unit.id] = decision;
                            else delete next[unit.id];
                            return next;
                        });
                    }}>
                        <option value="">Decidi dopo</option>
                        <option value="recover" disabled={unit.status === 'conflict'}>Recupera modifica</option>
                        <option value="keep-current">Mantieni dato attuale</option>
                    </select>
                </label>
            </fieldset>)}
            <button type="button" className="btn btn-primary" disabled={confirmingChoice || !Object.keys(choices).length} onClick={() => { void apply(); }}>Applica scelte</button>
            <button type="button" className="btn" disabled={confirmingChoice} onClick={() => { cancelPreview(); setPreview(null); setChoices({}); setPhase('working'); }}>Annulla</button>
        </>}
        {phase === 'empty' && <p role="status">Non ci sono salvataggi interrotti da esaminare.</p>}
        {phase === 'cancelled' && <p role="status">Scelta annullata. Le modifiche restano conservate.</p>}
        {phase === 'cloud-acknowledged' && <p role="status">Recupero confermato dal server.</p>}
        {phase === 'resolved-without-cloud-write' && <p role="status">Scelte registrate. Nessun nuovo salvataggio sul server era necessario.</p>}
        {phase === 'local-pending' && <p role="status">Recupero salvato sul dispositivo. La conferma del server è ancora in attesa.</p>}
        {phase === 'error' && <p role="alert">Recupero non confermato. Riapri la verifica prima di riprovare. Le copie originali restano conservate.</p>}
    </section>;
}
