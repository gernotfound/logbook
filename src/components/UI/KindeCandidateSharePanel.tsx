import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Archive, Share2 } from 'lucide-react';
import { ExportSelector, type ExportSelection, type ExportSelectorItem } from '../ExportSelector';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import type { KindeCandidateFitnessSnapshot } from '../../lib/auth/kindeCandidateFitnessRealm';
import { createKindeCandidatePreparedJson, type KindeCandidatePreparedJson } from '../../lib/auth/kindeCandidatePreparedJson';
import { ACCOUNT_FITNESS_PROTOCOL } from '../../lib/auth/accountFitnessProtocol';
import { createShareBackup } from '../../lib/backup';
import { buildShareExportData } from '../../lib/shareExport';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type Prepared = { snapshot: KindeCandidateFitnessSnapshot; file: KindeCandidatePreparedJson };
const EMPTY_ITEMS: ExportSelectorItem[] = [];
const toOptions = (selection: ExportSelection) => selection === 'all' ? true : selection === 'none' ? false : selection;
const hasSelection = (items: ExportSelectorItem[], selection: ExportSelection) =>
    selection === 'all' ? items.length > 0 : Array.isArray(selection) && items.some(item => selection.includes(item.id));

export function KindeCandidateSharePanel({ realm, busy }: { realm: Realm; busy: boolean }) {
    const snapshot = realm.state.phase === 'ready' ? realm.state.snapshot : null;
    const library = snapshot?.data.library ?? EMPTY_ITEMS;
    const routines = snapshot?.data.routines ?? EMPTY_ITEMS;
    const cycles = snapshot?.data.trainingCycles ?? EMPTY_ITEMS;
    const [librarySelection, setLibrarySelection] = useState<ExportSelection>('all');
    const [routineSelection, setRoutineSelection] = useState<ExportSelection>('all');
    const [cycleSelection, setCycleSelection] = useState<ExportSelection>('all');
    const [prepared, setPrepared] = useState<Prepared | null>(null);
    const [failed, setFailed] = useState(false);
    const fileRef = useRef<Prepared | null>(null);
    const discard = () => {
        fileRef.current?.file.dispose();
        fileRef.current = null;
        setPrepared(null);
    };
    useEffect(() => () => {
        fileRef.current?.file.dispose();
        fileRef.current = null;
    }, []);
    useEffect(() => {
        if (fileRef.current && (busy || fileRef.current.snapshot !== snapshot)) {
            fileRef.current.file.dispose();
            fileRef.current = null;
            setPrepared(null);
        }
    }, [snapshot, busy]);

    const canPrepare = hasSelection(library, librarySelection) || hasSelection(routines, routineSelection)
        || hasSelection(cycles, cycleSelection);
    const prepare = () => {
        if (busy || !snapshot || !canPrepare) return;
        discard();
        setFailed(false);
        try {
            const witness = realm.captureEditWitness();
            if (!witness?.isCurrent() || witness.owner !== snapshot.owner) throw new Error('Sessione cambiata.');
            const data = buildShareExportData(snapshot.data, {
                exportLibrary: toOptions(librarySelection),
                exportRoutines: toOptions(routineSelection),
                exportTrainingCycles: toOptions(cycleSelection),
            });
            const file = createKindeCandidatePreparedJson({
                filename: 'logbook_condivisione.json',
                json: JSON.stringify(createShareBackup(data, ACCOUNT_FITNESS_PROTOCOL), null, 2),
            }, witness.isCurrent);
            const next = { snapshot, file };
            fileRef.current = next;
            setPrepared(next);
        } catch { setFailed(true); }
    };

    const download = (event: MouseEvent<HTMLAnchorElement>) => {
        let allowed = false;
        try {
            const witness = realm.captureEditWitness();
            allowed = !!prepared && fileRef.current === prepared && prepared.snapshot === snapshot
                && !busy && prepared.file.isCurrent() && !!witness?.isCurrent()
                && witness.owner === prepared.snapshot.owner;
        } catch { /* An invalid owner witness cannot authorize a download. */ }
        if (!allowed) {
            event.preventDefault();
            discard();
            setFailed(true);
        }
    };
    const select = (setter: (value: ExportSelection) => void) => (value: ExportSelection) => {
        discard();
        setFailed(false);
        setter(value);
    };

    if (!snapshot) return null;
    return (
        <section aria-label="Condividi con altri atleti">
            <h2><Share2 size={20} aria-hidden="true" /> Condividi con altri atleti</h2>
            <p className="settings-help">Scegli quali Esercizi, Schede e Pianificazioni includere nel file da condividere.
                Le dipendenze necessarie sono incluse automaticamente; lo storico personale e i dati nutrizionali non vengono esportati.</p>
            <ExportSelector title="Esercizi (Libreria)" items={library} selection={librarySelection} onChange={select(setLibrarySelection)} />
            <ExportSelector title="Schede (Routines)" items={routines} selection={routineSelection} onChange={select(setRoutineSelection)} />
            <ExportSelector title="Pianificazioni (Cicli)" items={cycles} selection={cycleSelection} onChange={select(setCycleSelection)} />
            <p className="settings-help settings-warning">Il file non è cifrato. Controlla nomi, note e contenuti prima di condividerlo.</p>
            <div className="settings-actions">
                <button type="button" className="btn" disabled={busy || !canPrepare} onClick={prepare}>
                    <Archive size={18} aria-hidden="true" /> Prepara JSON da condividere
                </button>
            </div>
            {prepared?.snapshot === snapshot && !busy && (
                <div className="settings-actions">
                    <p role="status">File pronto. Avvia il download per salvarlo sul dispositivo.</p>
                    <a className="btn btn-primary" href={prepared.file.url} download={prepared.file.filename}
                        onClick={download}>Scarica JSON da condividere</a>
                    <button type="button" className="btn" onClick={discard}>Scarta il file temporaneo</button>
                </div>
            )}
            {failed && <p role="alert">Esportazione non disponibile o sessione cambiata. Nessun dato è stato modificato.</p>}
        </section>
    );
}
