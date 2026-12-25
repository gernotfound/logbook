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
        catch (cause) { setError(cause instanceof Error ? cause.message : 'Impossibile ricaricare in sicurezza.'); }
    };

    return <main id="auth-overlay" role="main">
        <section className="auth-panel" aria-label="Accesso sospeso" style={{ maxWidth: 560, maxHeight: '90vh', overflowY: 'auto' }}>
            <h1>{status === 'error' ? 'Verifica del consenso non riuscita' : 'Accesso a TheLogBook sospeso'}</h1>
            <p>Modalità locale: i dati sono salvati solo su questo dispositivo. Non è necessario contattare il server per la revoca.</p>
            {status === 'withdrawn' ? (
                <section aria-label="Cancellazione dei dati locali dopo la revoca">
                    <p>Allenamenti, nutrizione e diario sono sospesi. Puoi eliminare i dati ospite salvati su questo dispositivo. Non è necessaria una connessione.</p>
                    <button type="button" className="btn" disabled={exportingData}
                        onClick={() => { void handleDeleteAccount(); }}>Elimina dati di questo dispositivo</button>
                </section>
            ) : <p role="alert">Il consenso locale non è verificabile. L’accesso fitness resta sospeso e i dati non vengono riattivati.</p>}
            <h2>Gestisci i tuoi dati e i tuoi diritti</h2>
            <p>Puoi farlo anche senza prestare un nuovo consenso.</p>
            <p>Il backup JSON esportato non è cifrato. Conservalo in un luogo protetto.</p>
            <div style={{ display: 'grid', gap: 12 }}>
                <button type="button" className="btn" onClick={() => setPrivacy(true)}>Leggi l’informativa privacy</button>
                <button type="button" className="btn" onClick={() => setTerms(true)}>Leggi i termini e condizioni</button>
                <button type="button" className="btn" onClick={() => { void handlePrepareBackup().catch(cause => setError(cause instanceof Error ? cause.message : 'Backup non riuscito.')); }}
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
