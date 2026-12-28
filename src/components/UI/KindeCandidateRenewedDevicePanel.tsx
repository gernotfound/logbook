import { useState } from 'react';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';

type Session = ReturnType<typeof useKindeAccountSession>;

export function KindeCandidateRenewedDevicePanel({ session }: { session: Session }) {
    const [confirmed, setConfirmed] = useState(false);
    const [failed, setFailed] = useState(false);
    return <section aria-label="Preparazione del nuovo diario">
        <h2>Prepara questo dispositivo</h2>
        <p>Su questo dispositivo possono esserci ancora dati e bozze di prima della revoca. Per aprire il nuovo diario devono essere eliminati e non si potranno recuperare. Il nuovo diario online non viene toccato.</p>
        <label className="auth-registration-adult"><input type="checkbox" checked={confirmed} disabled={session.busy}
            onChange={event => setConfirmed(event.target.checked)} /> Confermo di voler eliminare da questo dispositivo i dati di prima della revoca.</label>
        <button type="button" className="btn btn-primary" disabled={!confirmed || session.busy}
            onClick={() => {
                setFailed(false);
                setConfirmed(false);
                void session.prepareRenewedDevice(true).catch(() => setFailed(true));
            }}>Elimina i dati di prima e continua</button>
        {failed && <p role="alert">Operazione non confermata. I dati di prima non entreranno nel nuovo diario. Riprova.</p>}
    </section>;
}
