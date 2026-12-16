import { useEffect, useRef, useState } from 'react';
import equal from 'fast-deep-equal';
import { useDialogStore } from '../../store/useDialogStore';

type Review = {
    retained?: unknown;
    status: 'available' | 'already-current' | 'conflict' | 'invalid';
};

/** The owning controller computes and revalidates the full preview in the CAS.
 * The person never has to compare values or choose which fields to keep. */
export function KindeDeviceDraftRecovery<T extends Review>({ scope, label, inspect, current, apply }: {
    scope: object; label: string; inspect: () => T; current: () => boolean;
    apply: (review: T) => Promise<unknown>;
}) {
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<{ scope: object; text: string } | null>(null);
    const epoch = useRef(0);
    const mounted = useRef(false);
    const applying = useRef(false);
    const showConfirm = useDialogStore(state => state.showConfirm);
    const showAlert = useDialogStore(state => state.showAlert);
    useEffect(() => {
        mounted.current = true;
        const invalidateLease = () => { epoch.current++; };
        const interrupt = () => { invalidateLease(); setNotice(null); };
        window.addEventListener('offline', interrupt);
        window.addEventListener('pagehide', interrupt);
        document.addEventListener('freeze', interrupt);
        return () => {
            mounted.current = false;
            invalidateLease();
            window.removeEventListener('offline', interrupt);
            window.removeEventListener('pagehide', interrupt);
            document.removeEventListener('freeze', interrupt);
        };
    }, [scope]);

    const recover = async () => {
        if (!mounted.current || !current() || applying.current) return;
        const observed = epoch.current;
        const isCurrent = () => mounted.current && observed === epoch.current && current();
        applying.current = true;
        setBusy(true);
        setNotice(null);
        try {
            const review = inspect();
            if (review.status === 'conflict' || review.status === 'invalid') {
                setNotice({ scope, text: review.status === 'conflict'
                    ? 'I dati online sono rimasti invariati. La bozza resta su questo dispositivo.'
                    : 'Non ci sono modifiche valide da recuperare. La bozza resta su questo dispositivo.' });
                return;
            }
            // The controller reconciles exact equivalence without a network
            // write. Only a genuinely new compatible change needs consent.
            if (review.status === 'available' && !await showConfirm(review.retained !== undefined
                ? 'Recuperare le modifiche compatibili? Le altre rimarranno sul dispositivo.'
                : 'Recuperare la modifica compatibile?', 'Conferma recupero')) return;
            if (!isCurrent()) return;
            if (!equal(review, inspect())) {
                void showAlert('La bozza o i dati sono cambiati. Riprova il recupero.');
                return;
            }
            await apply(review);
        } catch {
            if (isCurrent()) void showAlert('Recupero non confermato. La bozza resta conservata.');
        } finally {
            applying.current = false;
            if (mounted.current) setBusy(false);
        }
    };
    return <>
        <button type="button" className="btn" disabled={busy} onClick={() => { void recover(); }}>Recupera bozza {label}</button>
        {notice?.scope === scope && <p role="status">{notice.text}</p>}
    </>;
}
