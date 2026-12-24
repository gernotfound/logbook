import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { useDialogStore } from '../../store/useDialogStore';
import { OnlineDocumentCapacityError } from '../../lib/sync/cloudDocumentCipher';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';

type Session = Pick<ReturnType<typeof useKindeAccountSession>, 'busy' | 'importCandidateShare'>;
type Outcome = Awaited<ReturnType<Session['importCandidateShare']>>['kind'];
type Phase = 'idle' | 'working' | 'error' | 'document-too-large' | Outcome;
const MAX_SHARE_FILE_BYTES = 64 * 1024 * 1024;

/**
 * Adds shared exercises, routines and cycles to the account. The file is read
 * in this browser; the import boundary refuses diary backups and rechecks
 * session, consent and server revision before writing. A response lost after
 * the submission must never be reported as a certain failure.
 */
export function KindeCandidateShareImportPanel({ session }: { session: Session }) {
    const inputId = useId();
    const [file, setFile] = useState<File | null>(null);
    const [phase, setPhase] = useState<Phase>('idle');
    const selected = useRef<File | null>(null);
    const running = useRef(false);
    const mounted = useRef(false);
    const generation = useRef(0);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            generation.current += 1;
            selected.current = null;
        };
    }, []);

    const choose = (event: ChangeEvent<HTMLInputElement>) => {
        if (running.current) return;
        const next = event.target.files?.[0] ?? null;
        generation.current += 1;
        selected.current = next;
        setFile(next);
        setPhase('idle');
    };

    const importShare = () => {
        const input = selected.current;
        if (!input || file !== input || running.current || session.busy) return;
        const token = ++generation.current;
        const current = () => mounted.current && generation.current === token
            && selected.current === input;
        const assertCurrent = () => {
            if (!current()) throw new Error('Selezione del file non più attuale.');
        };
        running.current = true;
        setPhase('working');
        void (async () => {
            if (input.size === 0 || input.size > MAX_SHARE_FILE_BYTES) throw new Error('Dimensione del file non valida.');
            const share = JSON.parse(await input.text()) as unknown;
            assertCurrent();
            return session.importCandidateShare(share, async summary => {
                assertCurrent();
                return useDialogStore.getState().showConfirm(summary, 'Anteprima importazione');
            }, current);
        })().then(result => {
            if (current()) setPhase(result.kind);
        }).catch(error => {
            if (current()) setPhase(error instanceof OnlineDocumentCapacityError ? 'document-too-large' : 'error');
        }).finally(() => { running.current = false; });
    };

    const blocked = phase === 'working' || session.busy;
    return (
        <section aria-label="Importa file di condivisione">
            <h2>Importa esercizi e schede</h2>
            <p>Seleziona un file di condivisione. Aggiunge esercizi, schede e pianificazioni mancanti:
                quelli che hai già restano invariati. Le copie del diario non possono essere importate.</p>
            <label htmlFor={inputId}>File di condivisione JSON</label>
            <input id={inputId} type="file" accept=".json,application/json"
                disabled={blocked} onChange={choose} />
            <button type="button" className="btn btn-primary"
                disabled={blocked || !file} onClick={importShare}>
                {phase === 'working' ? 'Verifica in corso…' : 'Avvia importazione'}
            </button>
            {phase === 'cancelled' && <p role="status">Importazione annullata: nessun dato modificato.</p>}
            {phase === 'cloud-acknowledged' && <p role="status">Importazione completata e salvata online.</p>}
            {phase === 'already-current' && <p role="status">Hai già tutti gli elementi del file: nessuna modifica necessaria.</p>}
            {phase === 'local-pending' && <p role="status">Non ancora salvato. L’importazione verrà completata quando la connessione è di nuovo disponibile: non serve ripeterla.</p>}
            {phase === 'document-too-large' && (
                <p role="alert">I dati risultanti superano la dimensione consentita. I dati dell’account sono conservati.</p>
            )}
            {phase === 'error' && (
                <p role="alert">Importazione non confermata. Controlla che sia un file di condivisione valido
                    e verifica i dati prima di riprovare.</p>
            )}
        </section>
    );
}
