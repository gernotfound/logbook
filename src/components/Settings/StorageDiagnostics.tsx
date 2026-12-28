import { useSyncExternalStore } from 'react';
import { HardDrive } from 'lucide-react';
import { getStorageDiagnosticData, subscribeStorageDiagnosticData } from '../../lib/storageStatus';

export function StorageDiagnostics() {
    const storageDiag = useSyncExternalStore(subscribeStorageDiagnosticData, getStorageDiagnosticData);
    return (
        <div className="settings-detail-card">
            <h2><HardDrive size={20} aria-hidden="true" /> Memoria del dispositivo</h2>
            <p className="settings-help">Indica se il browser può cancellare da solo i dati di TheLogBook.</p>
            {!storageDiag ? <span className="settings-meta">Caricamento...</span> : !storageDiag.supported ? (
                <span className="settings-meta settings-danger">Questo browser non dice se i dati sono protetti.</span>
            ) : (
                <dl className="settings-details">
                    <div><dt>Stato</dt><dd className={storageDiag.persistent ? 'settings-success' : 'settings-warning'}>{storageDiag.persistent ? 'Protetta: il browser non cancella i dati per fare spazio' : 'Non protetta: se manca spazio, il browser può cancellare i dati'}</dd></div>
                    {storageDiag.usage !== undefined && storageDiag.quota !== undefined && <div><dt>Utilizzo</dt><dd>{(storageDiag.usage / 1024 / 1024).toFixed(2)} MB / {(storageDiag.quota / 1024 / 1024).toFixed(2)} MB</dd></div>}
                </dl>
            )}
        </div>
    );
}
