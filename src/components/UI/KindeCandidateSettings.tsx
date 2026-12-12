import { useEffect, useState, type ReactNode } from 'react';
import { SettingsNavigation, type SettingsSection } from '../Settings/SettingsNavigation';
import { ApplicationSettingsTab } from '../Settings/ApplicationSettingsTab';
import { useAppearanceStore } from '../../store/useAppearanceStore';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { checkForAvailablePWAUpdate } from '../../lib/pwaUpdate';
import { useDialogStore } from '../../store/useDialogStore';
import { PrivacyPolicy } from '../../pages/PrivacyPolicy';
import { TermsAndConditions } from '../../pages/TermsAndConditions';
import '../SettingsView.css';

export interface KindeAccountManagementSections {
    account: ReactNode;
    privacy: ReactNode;
    data: ReactNode;
}

/** Device preferences are shared with guest, but no guest business state or writer is read here. */
export function KindeCandidateSettings({ management, dataExports, onBack, onCloseArchive, onLogout, busy }: {
    management: KindeAccountManagementSections;
    dataExports?: ReactNode;
    onBack: () => void;
    onCloseArchive?: () => void;
    onLogout: () => Promise<void>;
    busy: boolean;
}) {
    const appearance = useAppearanceStore(state => state.preference);
    const setAppearance = useAppearanceStore(state => state.setPreference);
    const [isOffline, setIsOffline] = useState(!navigator.onLine);
    const [activeSection, setActiveSection] = useState<SettingsSection | null>(null);
    const [appearanceNotSaved, setAppearanceNotSaved] = useState(false);
    const [updating, setUpdating] = useState(false);
    const [showPrivacy, setShowPrivacy] = useState(false);
    const [showTerms, setShowTerms] = useState(false);
    const { isInstallable, isIOSInstallable, promptInstall } = usePWAInstall();
    const showAlert = useDialogStore(state => state.showAlert);

    useEffect(() => {
        const update = () => setIsOffline(!navigator.onLine);
        window.addEventListener('online', update);
        window.addEventListener('offline', update);
        return () => {
            window.removeEventListener('online', update);
            window.removeEventListener('offline', update);
        };
    }, []);

    const checkUpdate = async () => {
        if (updating) return;
        setUpdating(true);
        try {
            const status = await checkForAvailablePWAUpdate();
            await showAlert(status === 'available'
                ? 'Aggiornamento disponibile. Segui il banner per installarlo in sicurezza.'
                : status === 'current'
                    ? 'TheLogBook è aggiornato.'
                    : 'Non è stato possibile verificare la versione pubblicata. Riprova online.');
        } catch {
            await showAlert('Non è stato possibile controllare gli aggiornamenti.');
        } finally { setUpdating(false); }
    };

    const back = () => {
        if (activeSection) setActiveSection(null);
        else onBack();
    };

    return (
        <div id="view-settings" className="view-section active settings-view" aria-label="Impostazioni account">
            <SettingsNavigation activeSection={activeSection} onSelect={setActiveSection} onBack={back}
                diaryOpen={!!onCloseArchive} disabled={busy} accountMode />
            {/* Keep account operations mounted while the realm closes or another settings section is selected. */}
            <div className="settings-detail-stack" style={{ display: activeSection === 'application' ? undefined : 'none' }}>
                <ApplicationSettingsTab appearance={appearance}
                    onAppearanceChange={preference => setAppearanceNotSaved(!setAppearance(preference))}
                    appearanceNotSaved={appearanceNotSaved} isInstallable={isInstallable}
                    isIOSInstallable={isIOSInstallable} onInstall={promptInstall}
                    isOffline={isOffline} isGuest={false}
                    checkingForUpdate={updating} onCheckUpdate={checkUpdate} />
            </div>
            <div className="settings-detail-stack" style={{ display: activeSection === 'account' ? undefined : 'none' }}>
                <section className="settings-detail-card" aria-label="Sessione account">
                    <h2>Sessione</h2>
                    {onCloseArchive && <button type="button" className="btn" disabled={busy} onClick={onCloseArchive}>
                        Chiudi archivio account
                    </button>}
                    <button type="button" className="btn" disabled={busy} onClick={() => { void onLogout(); }}>
                        Termina sessione TheLogBook
                    </button>
                </section>
                {management.account}
            </div>
            <div className="settings-detail-stack" style={{ display: activeSection === 'privacy' ? undefined : 'none' }}>
                <section className="settings-detail-card" aria-label="Documenti e privacy">
                    <h2>Privacy e condizioni</h2>
                    <button type="button" className="btn" onClick={() => setShowPrivacy(true)}>Informativa sulla privacy</button>
                    <button type="button" className="btn" onClick={() => setShowTerms(true)}>Termini e condizioni</button>
                </section>
                {management.privacy}
            </div>
            <div className="settings-detail-stack" style={{ display: activeSection === 'data' ? undefined : 'none' }}>
                <section className="settings-detail-card">
                    <h2>Backup completo</h2>
                    <p>Le opzioni di backup completo, quando disponibili, si trovano in Privacy.</p>
                    <button type="button" className="btn" disabled={busy} onClick={() => setActiveSection('privacy')}>Vai al backup</button>
                </section>
                {dataExports ? <div className="settings-detail-card">{dataExports}</div> : <p>Apri il diario per esportare i dati in CSV.</p>}
                {management.data}
            </div>
            {showPrivacy && <PrivacyPolicy onClose={() => setShowPrivacy(false)} />}
            {showTerms && <TermsAndConditions onClose={() => setShowTerms(false)} />}
        </div>
    );
}
