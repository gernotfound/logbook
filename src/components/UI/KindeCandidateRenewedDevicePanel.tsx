import { useState } from 'react';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';

type Session = ReturnType<typeof useKindeAccountSession>;

export function KindeCandidateRenewedDevicePanel({ session }: { session: Session }) {
    const [confirmed, setConfirmed] = useState(false);
    const [failed, setFailed] = useState(false);
    return <section aria-label="Preparazione nuovo archivio">
        <h2>Prepara questo dispositivo</h2>
        <p>Il nuovo consenso è verificato. Per utilizzare il nuovo archivio occorre rimuovere eventuali dati sanitari, bozze e modifiche non sincronizzate della generazione precedente presenti su questo dispositivo. L’archivio cloud corrente non verrà cancellato.</p>
        <label className="auth-registration-adult"><input type="checkbox" checked={confirmed} disabled={session.busy}
            onChange={event => setConfirmed(event.target.checked)} /> Confermo la rimozione dei dati sanitari locali precedenti.</label>
        <button type="button" className="btn btn-primary" disabled={!confirmed || session.busy}
            onClick={() => {
                setFailed(false);
                setConfirmed(false);
                void session.prepareRenewedDevice(true).catch(() => setFailed(true));
            }}>Prepara nuovo archivio</button>
        {failed && <p role="alert">Preparazione non confermata. Nessun dato precedente viene adottato dal nuovo archivio. Verifica la sessione o riprova.</p>}
    </section>;
}
