/** Presentation only: an ordinary re-entry does not expose a retained realm. */
export default function KindeDiaryLoading() {
    return <div className="kinde-diary-loading" role="status" aria-label="Caricamento del diario" aria-live="polite" aria-busy="true">
        <span className="kinde-diary-loading__spinner" aria-hidden="true" />
        <span>Caricamento del diario…</span>
    </div>;
}
