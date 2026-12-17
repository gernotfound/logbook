import equal from 'fast-deep-equal';
import { useEffect, useRef, useState } from 'react';
import { useDialogStore } from '../../store/useDialogStore';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import type { RecoveryUnit } from '../../lib/sync/onlineSelectiveRecovery';
import { BusinessValue } from './RecoveryBusinessValue';
import { dateLabel, fieldLabel } from './recoveryValueLabels';

type Session = Pick<ReturnType<typeof useKindeAccountSession>, 'busy' | 'recoverOnlineChanges'>;
type Choose = Parameters<Session['recoverOnlineChanges']>[0];
type Preview = Parameters<Choose>[0];
type Selection = Awaited<ReturnType<Choose>>;
type Outcome = Awaited<ReturnType<Session['recoverOnlineChanges']>>['kind'];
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
            }
        });
    };
    const source = preview?.sources[sourceIndex];
    const apply = async () => {
        if (!source?.units.length || !resolver.current || confirming.current) return;
        const resolve = resolver.current;
        // A divergent target has no proof that an interrupted operation is
        // newer. Retain the current value and resolve against the exact
        // preview; the prior encrypted intent remains recovery evidence.
        const decisions = source.units.map(unit => ({
            unitId: unit.id,
            decision: unit.status === 'conflict' ? 'keep-current' : 'recover',
        }));
        confirming.current = true;
        setConfirmingChoice(true);
        try {
            const accepted = await useDialogStore.getState().showConfirm(
                'Confermi il recupero delle modifiche compatibili? Per i dati in conflitto viene mantenuto il valore attuale. Le copie originali restano conservate.',
                'Conferma recupero');
            if (resolver.current !== resolve || !mounted.current || !accepted) return;
            resolver.current = null;
            setPreview(null);
            setPhase('working');
            resolve({ sourceId: source.sourceId, choices: decisions });
        } finally {
            confirming.current = false;
            if (mounted.current) setConfirmingChoice(false);
        }
    };
    return <section aria-label="Recupera modifiche interrotte">
        <h2>Recupera modifiche interrotte</h2>
        <p>L’app verifica quali modifiche interrotte può recuperare. Per i dati in conflitto mantiene il valore attuale e conserva una copia del tentativo.</p>
        {!preview && <button type="button" className="btn" disabled={session.busy || phase === 'working'} onClick={inspect}>
            {phase === 'working' ? 'Verifica in corso…' : 'Verifica modifiche da recuperare'}
        </button>}
        {source && phase === 'choosing' && <>
            <label>Salvataggio da verificare
                <select value={sourceIndex} disabled={confirmingChoice} onChange={event => {
                    setSourceIndex(Number(event.target.value));
                }}>
                    {preview?.sources.map((item, index) => <option key={item.sourceId} value={index}>
                        Salvataggio {index + 1} ({item.units.length} modifiche)
                    </option>)}
                </select>
            </label>
            {source.units.map(unit => <fieldset key={unit.id}>
                <legend>{groupLabel(unit)}</legend>
                <p>{unit.status === 'conflict' ? 'Viene mantenuto il valore attuale. La modifica interrotta resta conservata.'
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
            </fieldset>)}
            <button type="button" className="btn btn-primary" disabled={confirmingChoice} onClick={() => { void apply(); }}>Conferma esito del recupero</button>
            <button type="button" className="btn" disabled={confirmingChoice} onClick={() => { cancelPreview(); setPreview(null); setPhase('working'); }}>Annulla</button>
        </>}
        {phase === 'empty' && <p role="status">Non ci sono salvataggi interrotti da esaminare.</p>}
        {phase === 'cancelled' && <p role="status">Scelta annullata. Le modifiche restano conservate.</p>}
        {phase === 'cloud-acknowledged' && <p role="status">Recupero confermato dal server.</p>}
        {phase === 'resolved-without-cloud-write' && <p role="status">Verifica completata. Nessun nuovo salvataggio sul server era necessario.</p>}
        {phase === 'local-pending' && <p role="status">Recupero salvato sul dispositivo. La conferma del server è ancora in attesa.</p>}
        {phase === 'error' && <p role="alert">Recupero non confermato. Riapri la verifica prima di riprovare. Le copie originali restano conservate.</p>}
    </section>;
}
