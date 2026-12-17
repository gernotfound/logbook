import { useEffect, useRef, useState } from 'react';
import equal from 'fast-deep-equal';
import { useDialogStore } from '../../store/useDialogStore';
import { BusinessValue } from './RecoveryBusinessValue';

type Review = {
    original: unknown; proposed: unknown; current: unknown; result: unknown; retained?: unknown;
    status: 'available' | 'already-current' | 'conflict' | 'invalid';
};
const recoverable = (review: Review) => review.status === 'available' || review.status === 'already-current';

/** Presentation only: the owning draft controller derives and revalidates
 * the exact preview, including its non-displayed context, in the CAS. */
export function KindeDeviceDraftRecovery<T extends Review>({ scope, label, inspect, current, apply }: {
    scope: object; label: string; inspect: () => T; current: () => boolean;
    apply: (review: T) => Promise<unknown>;
}) {
    const [opened, setOpened] = useState<{ scope: object; review: T } | null>(null);
    const [busy, setBusy] = useState(false);
    const epoch = useRef(0);
    const mounted = useRef(false);
    const applying = useRef(false);
    const showConfirm = useDialogStore(state => state.showConfirm);
    const showAlert = useDialogStore(state => state.showAlert);
    useEffect(() => {
        mounted.current = true;
        const invalidateLease = () => { epoch.current++; };
        const invalidate = () => { invalidateLease(); setOpened(null); };
        window.addEventListener('offline', invalidate);
        window.addEventListener('pagehide', invalidate);
        document.addEventListener('freeze', invalidate);
        return () => {
            mounted.current = false;
            invalidateLease();
            window.removeEventListener('offline', invalidate);
            window.removeEventListener('pagehide', invalidate);
            document.removeEventListener('freeze', invalidate);
        };
    }, [scope]);
    const review = opened?.scope === scope ? opened.review : null;
    const compare = () => {
        if (!mounted.current || !current() || applying.current) return;
        try { setOpened({ scope, review: inspect() }); }
        catch { if (current()) void showAlert('Impossibile verificare la bozza. Copia conservata.'); }
    };
    const confirm = async () => {
        if (!mounted.current || !review || !recoverable(review) || applying.current || !current()) return;
        const observed = epoch.current;
        applying.current = true;
        setBusy(true);
        try {
            if (!await showConfirm(review.retained !== undefined
                ? 'Recuperare soltanto le modifiche senza conflitti? Le altre rimarranno sul dispositivo.'
                : review.status === 'already-current'
                    ? 'Il dato attuale contiene già la modifica. Confermare la riconciliazione della bozza locale?'
                    : 'Recuperare la modifica senza sovrascrivere i dati correnti in conflitto?', 'Conferma recupero')
                || !mounted.current || observed !== epoch.current || !current()) return;
            // A changed device form should be refused before entering the
            // realm's mutation lifecycle; the CAS still repeats the check.
            if (!equal(review, inspect())) {
                void showAlert('La bozza o i dati sono cambiati. Ripeti il confronto.');
                return;
            }
            await apply(review);
        } catch {
            if (mounted.current && observed === epoch.current && current()) void showAlert('Recupero non confermato. La bozza resta conservata.');
        } finally {
            applying.current = false;
            if (mounted.current) {
                setBusy(false);
                setOpened(null);
            }
        }
    };
    return review ? <section aria-label={'Confronto bozza ' + label}>
        <h3>Confronto delle modifiche</h3>
        <dl>
            <dt>Prima della modifica</dt><dd><BusinessValue value={review.original} /></dd>
            <dt>Bozza locale</dt><dd><BusinessValue value={review.proposed} /></dd>
            <dt>Dato attuale</dt><dd><BusinessValue value={review.current} /></dd>
            {review.retained !== undefined && <>
                <dt>Modifiche in conflitto conservate sul dispositivo</dt><dd><BusinessValue value={review.retained} /></dd>
            </>}
            {recoverable(review) && <>
                <dt>Risultato dopo la conferma</dt><dd><BusinessValue value={review.result} /></dd>
            </>}
        </dl>
        <p role="status">{review.status === 'conflict' ? 'Modifiche in conflitto: la bozza resta conservata, senza sovrascrivere i dati attuali.'
            : review.status === 'invalid' ? 'La bozza non contiene una modifica valida da recuperare. Copia conservata.'
                : review.status === 'already-current' ? 'La modifica è già presente nei dati attuali.' : 'La modifica può essere recuperata senza sovrascrivere altri dati.'}</p>
        <button type="button" className="btn" disabled={busy || !recoverable(review)} onClick={() => { void confirm(); }}>
            {review.status === 'already-current' ? 'Riconcilia bozza' : 'Recupera modifica'}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => setOpened(null)}>Annulla</button>
    </section> : <button type="button" className="btn" disabled={busy} onClick={compare}>Confronta bozza {label} con i dati attuali</button>;
}
