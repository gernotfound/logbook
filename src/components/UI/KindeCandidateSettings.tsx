import { useState, type ReactNode } from 'react';
import { useAppearanceStore, type ThemePreference } from '../../store/useAppearanceStore';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { checkForWaitingServiceWorker } from '../../lib/pwaUpdate';
import { useDialogStore } from '../../store/useDialogStore';
import { PrivacyPolicy } from '../../pages/PrivacyPolicy';
import { TermsAndConditions } from '../../pages/TermsAndConditions';
import '../SettingsView.css';

const THEMES: readonly { id: ThemePreference; label: string }[] = [
    { id: 'system', label: 'Sistema' }, { id: 'light', label: 'Chiaro' }, { id: 'dark', label: 'Scuro' },
];

/** Device preferences are shared with guest, but no guest business state or writer is read here. */
export function KindeCandidateSettings({ management, dataExports, onBack, onCloseArchive, onLogout, busy }: {
    management: ReactNode;
    dataExports?: ReactNode;
    onBack: () => void;
    onCloseArchive?: () => void;
    onLogout: () => Promise<void>;
    busy: boolean;
}) {
    const appearance = useAppearanceStore(state => state.preference);
    const setAppearance = useAppearanceStore(state => state.setPreference);
    const [appearanceNotSaved, setAppearanceNotSaved] = useState(false);
    const [updating, setUpdating] = useState(false);
    const [showPrivacy, setShowPrivacy] = useState(false);
    const [showTerms, setShowTerms] = useState(false);
    const { isInstallable, isIOSInstallable, promptInstall } = usePWAInstall();
    const showAlert = useDialogStore(state => state.showAlert);

    const checkUpdate = async () => {
        if (updating) return;
        setUpdating(true);
        try {
            if (!('serviceWorker' in navigator)) {
                await showAlert('Il browser non supporta il controllo aggiornamenti.');
                return;
            }
            const registration = await navigator.serviceWorker.getRegistration();
            if (!registration) {
                await showAlert('Nessun Service Worker registrato su questo dispositivo.');
                return;
            }
            if (await checkForWaitingServiceWorker(registration)) {
                // The existing application update barrier decides when reload is safe.
                window.dispatchEvent(new Event('logbook:pwa-update-waiting'));
                await showAlert('Aggiornamento disponibile. Segui il banner per installarlo in sicurezza.');
            } else {
                await showAlert('TheLogBook è aggiornato.');
            }
        } catch {
            await showAlert('Non è stato possibile controllare gli aggiornamenti.');
        } finally { setUpdating(false); }
    };

    return (
        <div id="view-settings" className="view-section active settings-view" aria-label="Impostazioni account">
            <header className="settings-header">
                <button type="button" className="btn" onClick={onBack}>
                    {onCloseArchive ? 'Torna alla Home' : 'Torna alla gestione account'}
                </button>
                <div className="settings-header-copy"><h1>Impostazioni</h1></div>
            </header>
            <div className="settings-detail-stack">
                <section className="settings-detail-card" aria-label="Aspetto e applicazione">
                    <h2>Tema dell’app</h2>
                    <fieldset className="appearance-options" aria-label="Tema dell'app">
                        {THEMES.map(option => <label key={option.id}
                            className={'appearance-option ' + (appearance === option.id ? 'is-selected' : '')}>
                            <input type="radio" name="kinde-appearance" value={option.id} checked={appearance === option.id}
                                onChange={() => setAppearanceNotSaved(!setAppearance(option.id))} />
                            {option.label}
                        </label>)}
                    </fieldset>
                    {appearanceNotSaved && <p role="status">Il tema è attivo, ma non è stato salvato sul dispositivo.</p>}
                    {isInstallable && <button type="button" className="btn" onClick={() => { void promptInstall(); }}>
                        Installa TheLogBook
                    </button>}
                    {isIOSInstallable && <p>Su iPhone o iPad: Safari → Condividi → Aggiungi alla schermata Home.</p>}
                    <button type="button" className="btn" disabled={updating} onClick={() => { void checkUpdate(); }}>
                        {updating ? 'Controllo aggiornamenti…' : 'Cerca aggiornamenti'}
                    </button>
                </section>
                <section className="settings-detail-card" aria-label="Documenti e privacy">
                    <h2>Privacy e condizioni</h2>
                    <button type="button" className="btn" onClick={() => setShowPrivacy(true)}>Informativa sulla privacy</button>
                    <button type="button" className="btn" onClick={() => setShowTerms(true)}>Termini e condizioni</button>
                </section>
                <section className="settings-detail-card" aria-label="Gestione account e dati">
                    <h2>Account, consenso e dati</h2>
                    {management}
                </section>
                {dataExports && <div className="settings-detail-card">{dataExports}</div>}
                <section className="settings-detail-card" aria-label="Sessione account">
                    {onCloseArchive && <button type="button" className="btn" onClick={onCloseArchive}>
                        Chiudi archivio account
                    </button>}
                    <button type="button" className="btn" disabled={busy} onClick={() => { void onLogout(); }}>
                        Termina sessione TheLogBook
                    </button>
                </section>
            </div>
            {showPrivacy && <PrivacyPolicy onClose={() => setShowPrivacy(false)} />}
            {showTerms && <TermsAndConditions onClose={() => setShowTerms(false)} />}
        </div>
    );
}
