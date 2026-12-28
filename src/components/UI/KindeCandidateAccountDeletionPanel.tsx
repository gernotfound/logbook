import { useEffect, useRef, useState } from 'react';
import { hasRememberedKindeDeletion, type KindeDeletionReceipt } from '../../lib/auth/kindeCandidateAccountDeletion';

const receiptMessage: Record<KindeDeletionReceipt['state'], string> = {
    'not-found': 'In questo browser non risulta nessuna richiesta. Se l’hai inviata da un altro dispositivo, controlla da lì.',
    recorded: 'Richiesta registrata. Non c’è ancora la conferma che l’eliminazione sia iniziata.',
    processing: 'L’eliminazione dell’account è in corso.',
    complete: 'L’account è stato eliminato.',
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
        <details className="auth-details">
            <summary className="disclosure-summary">{onStart ? 'Eliminazione dell’account' : 'Stato dell’eliminazione'}</summary>
            {onStart && <>
                <p>L’account e i dati del diario vengono eliminati e non potrai recuperarli. Prima ti chiederemo di accedere di nuovo.</p>
                <label className="auth-registration-adult">
                    <input type="checkbox" checked={confirmed} disabled={pending || sessionBusy}
                        onChange={event => setConfirmed(event.target.checked)} />
                    Confermo di voler eliminare definitivamente l’account e i dati del diario.
                </label>
                <button type="button" className="btn btn-danger" disabled={!confirmed || pending || sessionBusy}
                    onClick={() => { if (confirmed) void run(() => onStart(true)); }}>
                    Accedi di nuovo ed elimina l’account
                </button>
            </>}
            <button type="button" className="btn" disabled={pending || sessionBusy}
                onClick={() => { void run(async () => {
                    const value = await onVerify();
                    if (active.current) setStatus(value);
                }); }}>
                Controlla lo stato dell’eliminazione
            </button>
            {status && <p role="status">{receiptMessage[status.receipt.state]}
                {'receipt' in status.receipt && <> Riferimento: <code>{status.receipt.receipt}</code>.</>}
                {status.localPurgePerformed && <> I dati sono stati eliminati anche da questo dispositivo.</>}
            </p>}
            {failed && <p role="alert">Non è certo che la richiesta sia partita. Premi «Controlla lo stato dell’eliminazione» prima di riprovare.</p>}
        </details>
    );
}
