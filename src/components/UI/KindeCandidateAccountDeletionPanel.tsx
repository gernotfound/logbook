import { useEffect, useRef, useState } from 'react';
import { hasRememberedKindeDeletion, type KindeDeletionReceipt } from '../../lib/auth/kindeCandidateAccountDeletion';

const receiptMessage: Record<KindeDeletionReceipt['state'], string> = {
    'not-found': 'Ricevuta non disponibile in questo browser. Lo stato della richiesta non è confermato.',
    recorded: 'Richiesta registrata. La presa in carico deve ancora essere confermata.',
    processing: 'La cancellazione dell’account è in corso.',
    complete: 'La cancellazione dell’account è stata confermata dal server.',
};

export function KindeCandidateAccountDeletionPanel({ sessionBusy, onStart, onVerify }: {
    sessionBusy: boolean; onStart?: (confirmed: boolean) => Promise<void>;
    onVerify: () => Promise<{ receipt: KindeDeletionReceipt; localPurgePerformed: boolean }>;
}) {
    // Read once: the final receipt stays visible after it clears the marker.
    const [requestedHere] = useState(hasRememberedKindeDeletion);
    const [confirmed, setConfirmed] = useState(false);
    const [pending, setPending] = useState(false);
    const [status, setStatus] = useState<Awaited<ReturnType<typeof onVerify>> | null>(null);
    const [failed, setFailed] = useState(false);
    const active = useRef(true);
    const running = useRef(false);
    useEffect(() => {
        active.current = true;
        return () => { active.current = false; };
    }, []);

    const run = async (action: () => Promise<void>) => {
        if (running.current || sessionBusy) return;
        running.current = true;
        setPending(true);
        setFailed(false);
        setStatus(null);
        try { await action(); }
        catch { if (active.current) setFailed(true); }
        finally {
            running.current = false;
            if (active.current) setPending(false);
        }
    };

    // Without an account here, only someone who asked for a deletion needs this.
    if (!onStart && !requestedHere) return null;

    return (
        <details>
            <summary className="disclosure-summary">{onStart ? 'Cancellazione account' : 'Stato della cancellazione'}</summary>
            {onStart && <>
                <p>La cancellazione riguarda i dati e l’accesso al tuo account. Per inviare la richiesta dovrai confermare nuovamente la tua identità.</p>
                <label className="auth-registration-adult">
                    <input type="checkbox" checked={confirmed} disabled={pending || sessionBusy}
                        onChange={event => setConfirmed(event.target.checked)} />
                    Confermo di voler cancellare l’account TheLogBook.
                </label>
                <button type="button" className="btn btn-danger" disabled={!confirmed || pending || sessionBusy}
                    onClick={() => { if (confirmed) void run(() => onStart(true)); }}>
                    Conferma la tua identità per cancellare l’account
                </button>
            </>}
            <button type="button" className="btn" disabled={pending || sessionBusy}
                onClick={() => { void run(async () => {
                    const value = await onVerify();
                    if (active.current) setStatus(value);
                }); }}>
                Verifica la ricevuta di cancellazione
            </button>
            {status && <p role="status">{receiptMessage[status.receipt.state]}
                {'receipt' in status.receipt && <> Riferimento: <code>{status.receipt.receipt}</code>.</>}
                {status.localPurgePerformed && <> La copia locale di questo account è stata rimossa.</>}
            </p>}
            {failed && <p role="alert">Non è stato possibile verificare l’operazione. Puoi controllare la ricevuta prima di riprovare.</p>}
        </details>
    );
}
