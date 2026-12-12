import { useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, CircleUserRound, DatabaseBackup, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { useAppearanceStore, type ThemePreference } from '../../store/useAppearanceStore';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { checkForAvailablePWAUpdate } from '../../lib/pwaUpdate';
import { useDialogStore } from '../../store/useDialogStore';
import { PrivacyPolicy } from '../../pages/PrivacyPolicy';
import { TermsAndConditions } from '../../pages/TermsAndConditions';
import '../SettingsView.css';

const THEMES: readonly { id: ThemePreference; label: string }[] = [
    { id: 'system', label: 'Sistema' }, { id: 'light', label: 'Chiaro' }, { id: 'dark', label: 'Scuro' },
];

type SettingsSection = 'account' | 'privacy' | 'data' | 'application';

const SECTIONS = [
    { id: 'account', title: 'Account e accesso', description: 'Sessione e dispositivi', icon: CircleUserRound },
    { id: 'privacy', title: 'Privacy', description: 'Consensi e documenti', icon: ShieldCheck },
    { id: 'data', title: 'Dati e backup', description: 'Esportazione e ripristino', icon: DatabaseBackup },
    { id: 'application', title: 'Aspetto e applicazione', description: 'Tema e aggiornamenti', icon: SlidersHorizontal },
] as const;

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
    const [activeSection, setActiveSection] = useState<SettingsSection | null>(null);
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
    const title = SECTIONS.find(section => section.id === activeSection)?.title ?? 'Impostazioni';

    return (
        <div id="view-settings" className="view-section active settings-view" aria-label="Impostazioni account">
            <header className="settings-header">
                <button type="button" className="settings-back-button" disabled={busy} onClick={back}
                    aria-label={activeSection ? 'Torna alle impostazioni' : onCloseArchive ? 'Torna alla Home' : 'Torna alla gestione account'}>
                    <ChevronLeft size={24} aria-hidden="true" />
                </button>
                <div className="settings-header-copy">
                    <p className="settings-eyebrow">{activeSection ? 'Impostazioni' : onCloseArchive ? 'Home' : 'Account'}</p>
                    <h1>{title}</h1>
                </div>
            </header>
            {!activeSection && <section className="settings-menu" aria-label="Sezioni delle impostazioni">
                {SECTIONS.map(({ id, title, description, icon: Icon }) => (
                    <button key={id} type="button" className="settings-menu-row" disabled={busy} onClick={() => setActiveSection(id)}>
                        <span className="settings-row-icon"><Icon size={22} aria-hidden="true" /></span>
                        <span className="settings-row-copy"><strong>{title}</strong><small>{description}</small></span>
                        <ChevronRight size={20} aria-hidden="true" />
                    </button>
                ))}
            </section>}
            {/* Keep account operations mounted while the realm closes or another settings section is selected. */}
            <div className="settings-detail-stack" style={{ display: activeSection === 'application' ? undefined : 'none' }}>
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
