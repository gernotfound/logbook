import { useSyncExternalStore } from 'react';
import BrandLoadingScreen from './BrandLoadingScreen';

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
    if (online) return <div className="kinde-diary-loading">
        <BrandLoadingScreen label="Caricamento del diario" />
    </div>;
    return <div className="kinde-diary-loading" role="status" aria-label="In attesa della connessione" aria-live="polite">
        In attesa della connessione…
    </div>;
}
