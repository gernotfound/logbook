import { useState } from 'react';
import { useGuestSettings } from '../../hooks/useGuestSettings';
import type { GuestHealthConsentStatus } from '../../lib/healthConsent';
import { PrivacyPolicy } from '../../pages/PrivacyPolicy';
import { LazyTermsAndConditions } from './LazyTermsAndConditions';
import { reloadSuspendedConsent } from '../../lib/sync/reloadSuspendedConsent';

export function GuestHealthConsentSuspended({ status }: { status: GuestHealthConsentStatus }) {
    const { handlePrepareBackup, preparedBackupUrl, releasePreparedBackup,
        handleDeleteAccount, handleLogout, exportingData } = useGuestSettings();
    const [error, setError] = useState<string | null>(null);
    const [privacy, setPrivacy] = useState(false);
    const [terms, setTerms] = useState(false);

    const reloadPage = async () => {
        if (exportingData) return;
        setError(null);
        try { await reloadSuspendedConsent(); }
        catch (cause) {
            console.error('Ricarica della pagina non riuscita:', cause);
            setError('La pagina non è stata ricaricata: le ultime modifiche potrebbero non essere salvate. Riprova.');
        }
    };

    return <main id="auth-overlay" role="main">
        <section className="auth-panel" aria-label="Accesso sospeso" style={{ maxWidth: 560, maxHeight: '90vh', overflowY: 'auto' }}>
            <h1>{status === 'error' ? 'Verifica del consenso non riuscita' : 'Il diario è chiuso'}</h1>
            <p>Stai usando TheLogBook senza account: i dati sono salvati solo su questo dispositivo.</p>
            {status === 'withdrawn' ? (
                <section aria-label="Cancellazione dei dati locali dopo la revoca">
                    <p>Hai revocato il consenso e il diario è chiuso. Puoi eliminare i dati salvati su questo dispositivo, anche senza rete.</p>
                    <button type="button" className="btn btn-danger" disabled={exportingData}
                        onClick={() => { void handleDeleteAccount(); }}>Elimina dati di questo dispositivo</button>
                </section>
            ) : <p role="alert">Non è possibile leggere il consenso salvato su questo dispositivo, quindi il diario resta chiuso. I dati non sono stati cancellati.</p>}
            <h2>Gestisci i tuoi dati e i tuoi diritti</h2>
            <p>Puoi farlo anche senza prestare un nuovo consenso.</p>
            <p>Chi apre il file del backup può leggere i tuoi dati: conservalo in un luogo protetto.</p>
            <div style={{ display: 'grid', gap: 12 }}>
                <button type="button" className="btn" onClick={() => setPrivacy(true)}>Leggi l’informativa privacy</button>
                <button type="button" className="btn" onClick={() => setTerms(true)}>Leggi i termini e condizioni</button>
                <button type="button" className="btn" onClick={() => { void handlePrepareBackup(); }}
                    disabled={exportingData}>{exportingData ? 'Preparazione…' : 'Prepara backup JSON'}</button>
                {preparedBackupUrl && <>
                    <p role="status">Backup pronto. Tocca il collegamento qui sotto per scaricare il file sul dispositivo.</p>
                    <a className="btn btn-primary" href={preparedBackupUrl} download="logbook_backup.json">Scarica backup JSON</a>
                    <button type="button" className="btn" onClick={releasePreparedBackup}>Elimina il download preparato</button>
                </>}
                <button type="button" className="btn" onClick={() => void handleLogout()}>Esci dalla modalità locale</button>
                <button type="button" className="btn" disabled={exportingData} onClick={() => void reloadPage()}>Ricarica pagina</button>
            </div>
            {error && <p role="alert">{error}</p>}
        </section>
        {privacy && <PrivacyPolicy onClose={() => setPrivacy(false)} />}
        {terms && <LazyTermsAndConditions onClose={() => setTerms(false)} />}
    </main>;
}
