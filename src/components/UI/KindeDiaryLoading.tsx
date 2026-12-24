import { useOnline } from '../../hooks/useOnline';
import BrandLoadingScreen from './BrandLoadingScreen';

/** Presentation only: an ordinary re-entry does not expose a retained realm. */
export default function KindeDiaryLoading() {
    const online = useOnline();
    if (online) return <div className="kinde-diary-loading">
        <BrandLoadingScreen label="Caricamento del diario" />
    </div>;
    return <div className="kinde-diary-loading" role="status" aria-label="In attesa della connessione" aria-live="polite">
        In attesa della connessione…
    </div>;
}
