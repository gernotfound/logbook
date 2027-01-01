import { useEffect, useState, type ReactNode } from 'react';
import { SettingsNavigation, type SettingsSection } from '../Settings/SettingsNavigation';
import { ApplicationSettingsTab } from '../Settings/ApplicationSettingsTab';
import { PrivacySettingsTab } from '../Settings/PrivacySettingsTab';
import { CircleUserRound, LogOut, Trash2 } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { checkForAvailablePWAUpdate } from '../../lib/pwaUpdate';
import { useDialogStore } from '../../store/useDialogStore';
import { PrivacyPolicy } from '../../pages/PrivacyPolicy';
import { LazyTermsAndConditions } from './LazyTermsAndConditions';
import '../SettingsView.css';

export interface KindeAccountManagementSections {
    account: ReactNode;
    accountDeletion?: ReactNode;
    privacy: ReactNode;
    data: ReactNode;
}

/** Device preferences are shared with guest, but no guest business state or writer is read here. */
export function KindeCandidateSettings({ management, dataExports, shareExport, onBack, onLogout, busy, diaryOpen = false, initialSection = null, onSectionChange }: {
    management: KindeAccountManagementSections;
    dataExports?: ReactNode;
    shareExport?: ReactNode;
    /** Whether going back leads to the diary Home rather than to the account entry. */
    diaryOpen?: boolean;
    initialSection?: SettingsSection | null;
    onSectionChange?: (section: SettingsSection | null) => void;
    onBack: () => void;
    onLogout: () => Promise<void>;
    busy: boolean;
}) {
    const [isOffline, setIsOffline] = useState(!navigator.onLine);
    const [activeSection, setActiveSection] = useState<SettingsSection | null>(initialSection);
    // Reported with the tap itself, so a reload right after it finds the open page.
    const selectSection = (section: SettingsSection | null) => {
        setActiveSection(section);
        onSectionChange?.(section);
    };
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
                ? 'C’è una nuova versione. Per installarla usa l’avviso in basso.'
                : status === 'current'
                    ? 'TheLogBook è aggiornato.'
                    : 'Non è stato possibile controllare gli aggiornamenti. Riprova quando c’è la rete.');
        } catch {
            await showAlert('Non è stato possibile controllare gli aggiornamenti. Riprova.');
        } finally { setUpdating(false); }
    };

    const back = () => {
        if (busy || updating) return;
        if (activeSection) selectSection(null);
        else onBack();
    };

    return (
        <div id="view-settings" className="view-section active settings-view" aria-label="Impostazioni account">
            <SettingsNavigation activeSection={activeSection} onSelect={section => { if (!busy && !updating) selectSection(section); }} onBack={back}
                diaryOpen={diaryOpen} disabled={busy || updating} />
            {/* Preserve the selected operation during realm suspension, but
                release prepared files and recovery previews when leaving its section. */}
            {activeSection === 'application' && <div className="settings-detail-stack">
                <ApplicationSettingsTab isInstallable={isInstallable}
                    isIOSInstallable={isIOSInstallable} onInstall={promptInstall}
                    isOffline={isOffline} isGuest={false}
                    checkingForUpdate={updating} onCheckUpdate={checkUpdate} />
            </div>}
            {activeSection === 'account' && <section className="settings-detail-stack" aria-label="Account e accesso">
                <section className="settings-detail-card" aria-label="Sessione account">
                    <h2><CircleUserRound size={20} aria-hidden="true" /> Il tuo account</h2>
                    <p className="settings-help">Hai effettuato l’accesso a TheLogBook. La password è gestita dal servizio di accesso: TheLogBook non la vede.</p>
                    <div className="settings-actions">
                        <button type="button" className="btn" disabled={busy} onClick={() => { void onLogout(); }}>
                            <LogOut size={18} aria-hidden="true" /> Esci
                        </button>
                    </div>
                    <p className="settings-help">Quando esci, i dati dell’account vengono eliminati da questo dispositivo. Quelli salvati online restano nel tuo account.</p>
                </section>
                {management.account && <div className="settings-detail-card">{management.account}</div>}
                {management.accountDeletion && <section className="settings-detail-card settings-danger-card" aria-label="Zona pericolosa">
                    <h2><Trash2 size={20} aria-hidden="true" /> Zona pericolosa</h2>
                    <p className="settings-help">Gestisci la cancellazione permanente dell’account e dei dati associati, oppure controlla una richiesta già inviata.</p>
                    {management.accountDeletion}
                </section>}
            </section>}
            {activeSection === 'privacy' && <div className="settings-detail-stack">
                <PrivacySettingsTab isGuest={false} onOpenPrivacy={() => setShowPrivacy(true)}
                    onOpenTerms={() => setShowTerms(true)} />
                {management.privacy}
            </div>}
            {activeSection === 'data' && <div className="settings-detail-stack">
                {shareExport && <div className="settings-detail-card">{shareExport}</div>}
                {management.data}
                {dataExports ? <div className="settings-detail-card">{dataExports}</div> : <div className="settings-detail-card">
                    <h2>Esportazione CSV</h2><p className="settings-help">Apri il diario per esportare i dati in CSV.</p>
                </div>}
            </div>}
            {showPrivacy && <PrivacyPolicy onClose={() => setShowPrivacy(false)} />}
            {showTerms && <LazyTermsAndConditions onClose={() => setShowTerms(false)} />}
        </div>
    );
}
