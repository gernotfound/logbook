import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import type { KindeCandidateFitnessSnapshot } from '../../lib/auth/kindeCandidateFitnessRealm';
import { buildCsvFiles } from '../../lib/csvExport';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type PreparedCsv = {
    snapshot: KindeCandidateFitnessSnapshot;
    isCurrent: () => boolean;
    files: { filename: string; url: string }[];
};

function revokeFiles(prepared: PreparedCsv | null) {
    prepared?.files.forEach(file => URL.revokeObjectURL(file.url));
}

/** Analytics are exported only from the current owner-scoped, verified realm. */
export function KindeCandidateCsvPanel({ realm, busy }: { realm: Realm; busy: boolean }) {
    const snapshot = realm.state.phase === 'ready' ? realm.state.snapshot : null;
    const [prepared, setPrepared] = useState<PreparedCsv | null>(null);
    const [status, setStatus] = useState<'idle' | 'empty' | 'error'>('idle');
    const currentFile = useRef<PreparedCsv | null>(null);

    const discard = () => {
        revokeFiles(currentFile.current);
        currentFile.current = null;
        setPrepared(null);
    };

    useEffect(() => () => {
        revokeFiles(currentFile.current);
        currentFile.current = null;
    }, []);

    useEffect(() => {
        if (currentFile.current && currentFile.current.snapshot !== snapshot) {
            revokeFiles(currentFile.current);
            currentFile.current = null;
            setPrepared(null);
        }
    }, [snapshot]);

    const prepare = () => {
        if (busy || !snapshot) return;
        discard();
        setStatus('idle');
        const files: PreparedCsv['files'] = [];
        try {
            const witness = realm.captureEditWitness();
            if (!witness?.isCurrent() || witness.owner !== snapshot.owner) {
                throw new Error('Sessione cambiata.');
            }
            const outputs = buildCsvFiles(snapshot.data.history ?? [], snapshot.data.nutrition ?? {},
                snapshot.data.library ?? []);
            if (!outputs.length) {
                setStatus('empty');
                return;
            }
            if (!witness.isCurrent()) throw new Error('Sessione cambiata.');
            for (const [filename, content] of outputs) {
                files.push({ filename, url: URL.createObjectURL(new Blob(['\uFEFF', content], {
                    type: 'text/csv;charset=utf-8',
                })) });
            }
            if (!witness.isCurrent()) throw new Error('Sessione cambiata.');
            const next = { snapshot, files, isCurrent: witness.isCurrent };
            currentFile.current = next;
            setPrepared(next);
        } catch {
            files.forEach(file => URL.revokeObjectURL(file.url));
            setStatus('error');
        }
    };

    const download = (event: MouseEvent<HTMLAnchorElement>) => {
        let allowed = false;
        try {
            const witness = realm.captureEditWitness();
            allowed = !!prepared && currentFile.current === prepared && prepared.snapshot === snapshot
                && !busy && prepared.isCurrent() && !!witness?.isCurrent()
                && witness.owner === prepared.snapshot.owner;
        } catch { /* An unreadable session fence cannot authorize a plaintext download. */ }
        if (!allowed) {
            event.preventDefault();
            discard();
            setStatus('error');
        }
        // Clicking a link is not proof the operating system saved its file.
    };

    const available = prepared?.snapshot === snapshot ? prepared : null;
    return (
        <section aria-label="Esportazione CSV account">
            <h2>Esportazione CSV</h2>
            <p>I file tabellari contengono soltanto i dati dello snapshot account verificato
                e attualmente aperto su questo dispositivo. Non sostituiscono il backup JSON
                completo, né includono necessariamente bozze o modifiche non riconciliate.</p>
            <p>I file non sono cifrati e possono contenere dati sanitari: conservali in modo protetto.</p>
            <button type="button" className="btn" disabled={busy || !snapshot} onClick={prepare}>
                Prepara file CSV
            </button>
            {status === 'empty' && <p role="status">Non ci sono allenamenti o misurazioni da esportare in CSV.</p>}
            {status === 'error' && <p role="alert">Esportazione non disponibile o sessione cambiata. Nessun dato è stato modificato.</p>}
            {available && !busy && <div>
                <p role="status">File pronti. Scarica ciascun CSV tramite il suo collegamento;
                    il browser non può confermare che sia stato salvato.</p>
                <ul>
                    {available.files.map(file => <li key={file.filename}>
                        <a className="btn" href={file.url} download={file.filename} onClick={download}>
                            Scarica {file.filename}
                        </a>
                    </li>)}
                </ul>
                <button type="button" className="btn" onClick={() => { discard(); setStatus('idle'); }}>
                    Scarta file CSV temporanei
                </button>
            </div>}
        </section>
    );
}
