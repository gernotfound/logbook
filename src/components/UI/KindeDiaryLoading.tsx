import { useSyncExternalStore } from 'react';

function subscribeConnectivity(notify: () => void) {
    window.addEventListener('online', notify);
    window.addEventListener('offline', notify);
    return () => {
        window.removeEventListener('online', notify);
        window.removeEventListener('offline', notify);
    };
}
const readConnectivity = () => navigator.onLine;

/** Presentation only: an ordinary re-entry does not expose a retained realm. */
export default function KindeDiaryLoading() {
    const online = useSyncExternalStore(subscribeConnectivity, readConnectivity, () => true);
    return <div className="kinde-diary-loading" role="status" aria-label="Caricamento del diario" aria-live="polite" aria-busy={online}>
        {online && <span className="kinde-diary-loading__spinner" aria-hidden="true" />}
        <span>{online ? 'Caricamento del diario…' : 'In attesa della connessione…'}</span>
    </div>;
}
