import { useEffect, useRef, useState } from 'react';
import { useDialogStore } from '../../store/useDialogStore';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';

type Session = Pick<ReturnType<typeof useKindeAccountSession>, 'busy' | 'recoverOnlineChanges'>;
type Choose = Parameters<Session['recoverOnlineChanges']>[0];
type Preview = Parameters<Choose>[0];
type Selection = Awaited<ReturnType<Choose>>;
type Outcome = Awaited<ReturnType<Session['recoverOnlineChanges']>>['kind'];
type Source = Preview['sources'][number];

const compatible = (source: Source) => source.units.filter(unit => unit.status !== 'conflict');
const recovery = (source: Source) => ({
    sourceId: source.sourceId,
    choices: compatible(source).map(unit => ({ unitId: unit.id, decision: 'recover' as const })),
});

/** A single action recovers only compatible data; conflicts stay encrypted
 * without requiring the person to choose or to abandon the original value. */
export function KindeOnlineRecoveryPanel({ session }: { session: Session }) {
    const [phase, setPhase] = useState<'idle' | 'working' | 'choosing' | 'error' | 'empty' | 'retained' | Outcome>('idle');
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
        let nothingToRecover: 'empty' | 'retained' | null = null;
        running.current = true;
        setPhase('working');
        setPreview(null);
        void session.recoverOnlineChanges(async next => {
            if (!current()) return null;
            const unresolved = next.sources.filter(source => source.units.length > 0);
            const sources = unresolved.filter(source => compatible(source).length > 0);
            if (!sources.length) {
                nothingToRecover = unresolved.length ? 'retained' : 'empty';
                return null;
            }
            // Exact equivalence needs no choice and performs no server write.
            const equivalent = sources.find(source => compatible(source).every(unit => unit.status === 'already-current'));
            if (equivalent) return recovery(equivalent);
            return new Promise<Selection>(resolve => {
                resolver.current = resolve;
                setPreview({ sources });
                setSourceIndex(0);
                setPhase('choosing');
            });
        }, current).then(result => {
            if (current()) setPhase(nothingToRecover ?? result.kind);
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
        if (!source || !resolver.current || confirming.current) return;
        const resolve = resolver.current;
        const selection = recovery(source);
        if (!selection.choices.length) return;
        confirming.current = true;
        setConfirmingChoice(true);
        try {
            const accepted = await useDialogStore.getState().showConfirm(
                'Recuperare le sole modifiche compatibili? I dati in conflitto non verranno sovrascritti e le copie locali restano conservate.',
                'Conferma recupero');
            if (resolver.current !== resolve || !mounted.current || !accepted) return;
            resolver.current = null;
            setPreview(null);
            setPhase('working');
            resolve(selection);
        } finally {
            confirming.current = false;
            if (mounted.current) setConfirmingChoice(false);
        }
    };
    return <section aria-label="Recupera modifiche interrotte">
        <h2>Recupera modifiche interrotte</h2>
        <p>Verifica le bozze rimaste sul dispositivo. I dati online in conflitto non vengono sovrascritti.</p>
        {!preview && <button type="button" className="btn" disabled={session.busy || phase === 'working'} onClick={inspect}>
            {phase === 'working' ? 'Verifica in corso…' : 'Verifica modifiche da recuperare'}
        </button>}
        {source && phase === 'choosing' && <>
            {(preview?.sources.length ?? 0) > 1 && <label>Salvataggio da recuperare
                <select value={sourceIndex} disabled={confirmingChoice} onChange={event => setSourceIndex(Number(event.target.value))}>
                    {preview?.sources.map((item, index) => <option key={item.sourceId} value={index}>
                        Salvataggio {index + 1} ({compatible(item).length} modifiche recuperabili)
                    </option>)}
                </select>
            </label>}
            <p role="status">Modifiche compatibili: {compatible(source).length}.
                {source.units.some(unit => unit.status === 'conflict') && ' Le modifiche in conflitto restano sul dispositivo.'}</p>
            <button type="button" className="btn btn-primary" disabled={confirmingChoice} onClick={() => { void apply(); }}>Recupera modifiche compatibili</button>
            <button type="button" className="btn" disabled={confirmingChoice} onClick={() => { cancelPreview(); setPreview(null); setPhase('working'); }}>Annulla</button>
        </>}
        {phase === 'empty' && <p role="status">Non ci sono salvataggi interrotti da esaminare.</p>}
        {phase === 'retained' && <p role="status">Nessuna modifica compatibile. Le bozze restano sul dispositivo e i dati online non cambiano.</p>}
        {phase === 'cancelled' && <p role="status">Recupero annullato. Le modifiche restano conservate.</p>}
        {phase === 'cloud-acknowledged' && <p role="status">Recupero confermato dal server.</p>}
        {phase === 'resolved-without-cloud-write' && <p role="status">Le modifiche erano già presenti. Nessun nuovo salvataggio sul server era necessario.</p>}
        {phase === 'local-pending' && <p role="status">Recupero salvato sul dispositivo. La conferma del server è ancora in attesa.</p>}
        {phase === 'error' && <p role="alert">Recupero non confermato. Riapri la verifica prima di riprovare. Le copie originali restano conservate.</p>}
    </section>;
}
