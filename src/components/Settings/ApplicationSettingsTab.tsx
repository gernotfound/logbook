import { RefreshCw, Smartphone, WifiOff } from 'lucide-react';
import { StorageDiagnostics } from './StorageDiagnostics';

interface ApplicationSettingsTabProps {
    isInstallable: boolean;
    isIOSInstallable: boolean;
    onInstall: () => void;
    isOffline: boolean;
    isGuest: boolean;
    checkingForUpdate: boolean;
    onCheckUpdate: () => Promise<void>;
}

export function ApplicationSettingsTab({
    isInstallable, isIOSInstallable, onInstall, isOffline, isGuest,
    checkingForUpdate, onCheckUpdate,
}: ApplicationSettingsTabProps) {
    return (
        <section className="settings-detail-stack" aria-label="Aspetto e applicazione">
            {isInstallable && (
                <div className="settings-detail-card">
                    <h2><Smartphone size={20} aria-hidden="true" /> Installa TheLogBook</h2>
                    <p className="settings-help">Aggiungi TheLogBook al dispositivo per usarlo come un'app.</p>
                    <button type="button" className="btn btn-primary settings-full" onClick={onInstall}>Installa app sul telefono</button>
                </div>
            )}
            {isIOSInstallable && (
                <div className="settings-detail-card">
                    <h2><Smartphone size={20} aria-hidden="true" /> Installa su iPhone o iPad</h2>
                    <p className="settings-help settings-help-last">In Safari tocca Condividi e poi “Aggiungi alla schermata Home”.</p>
                </div>
            )}
            {isOffline && (
                <div className="settings-detail-card settings-offline-card" role="status">
                    <h2><WifiOff size={20} aria-hidden="true" /> Connessione assente</h2>
                    <p className="settings-help settings-help-last">{isGuest
                        ? 'Puoi continuare a usare TheLogBook: i dati restano sul dispositivo e non vengono sincronizzati con il cloud.'
                        : 'Le modifiche già salvate sul dispositivo restano protette. Alcune funzioni possono richiedere una connessione e una nuova verifica dell’account.'}</p>
                </div>
            )}

            <div className="settings-detail-list">
                <button type="button" className="settings-simple-row" onClick={onCheckUpdate} disabled={checkingForUpdate} aria-busy={checkingForUpdate}>
                    <span className="settings-row-copy"><strong>{checkingForUpdate ? 'Controllo aggiornamenti…' : 'Cerca aggiornamenti'}</strong><small>{checkingForUpdate ? 'Verifica della nuova versione in corso' : 'Controlla se è disponibile una nuova versione'}</small></span>
                    <RefreshCw size={20} aria-hidden="true" />
                </button>
            </div>
            <StorageDiagnostics />
            <p className="settings-version">Versione {__APP_VERSION__} · build {__BUILD_HASH__} · {new Intl.DateTimeFormat('it-IT', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(__BUILD_TIME__))}</p>
        </section>
    );
}
