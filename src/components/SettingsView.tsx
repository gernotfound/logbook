import { useEffect, useRef, useState } from 'react';
import { SettingsNavigation, type SettingsSection } from './Settings/SettingsNavigation';
import { useAppStore } from '../store/useAppStore';
import { useGuestSettings } from '../hooks/useGuestSettings';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { useAuth } from '../hooks/useAuth';
import { withdrawGuestHealthConsent } from '../lib/healthConsent';
import { captureSession, isCurrentSession } from '../lib/sync/session';
import { useDialogStore } from '../store/useDialogStore';
import { PrivacyPolicy } from '../pages/PrivacyPolicy';
import { LazyTermsAndConditions } from './UI/LazyTermsAndConditions';
import type { ExportSelection } from './ExportSelector';
import { AccountSettingsTab } from './Settings/AccountSettingsTab';
import { PrivacySettingsTab } from './Settings/PrivacySettingsTab';
import { ApplicationSettingsTab } from './Settings/ApplicationSettingsTab';
import { ExportSettingsTab } from './Settings/ExportSettingsTab';
import { checkForAvailablePWAUpdate } from '../lib/pwaUpdate';
import './SettingsView.css';

interface SettingsViewProps { onClose?: () => void; onGuestAccount?: () => void;
    initialSection?: SettingsSection | null; onSectionChange?: (section: SettingsSection | null) => void; }

const SettingsView = ({ onClose, onGuestAccount, initialSection = null, onSectionChange }: SettingsViewProps) => {
    const {
        handleExportCSV, handleExportShare, handleExportBackup, handleImportFile, importingData, exportingData,
        handleDeleteAccount
    } = useGuestSettings();
    const { isGuest, logout } = useAuth();
    const { isInstallable, isIOSInstallable, promptInstall } = usePWAInstall();
    const [isOffline, setIsOffline] = useState(!navigator.onLine);
    const [showPrivacy, setShowPrivacy] = useState(false);
    const [showTerms, setShowTerms] = useState(false);
    const [showWithdrawalOptions, setShowWithdrawalOptions] = useState(false);
    const [withdrawing, setWithdrawing] = useState(false);
    // Revocation writes a durable cross-session fence before the network request.
    const withdrawingRef = useRef(false);
    const [activeSection, setActiveSection] = useState<SettingsSection | null>(initialSection);
    // Reported with the tap itself, so a reload right after it finds the open page.
    const selectSection = (section: SettingsSection | null) => {
        setActiveSection(section);
        onSectionChange?.(section);
    };
    const [checkingForUpdate, setCheckingForUpdate] = useState(false);
    const [exportLibrary, setExportLibrary] = useState<ExportSelection>('all');
    const [exportRoutines, setExportRoutines] = useState<ExportSelection>('all');
    const [exportTrainingCycles, setExportTrainingCycles] = useState<ExportSelection>('all');
    const storeLibrary = useAppStore(state => state.userData?.library);
    const storeRoutines = useAppStore(state => state.userData?.routines);
    const storeCycles = useAppStore(state => state.userData?.trainingCycles);

    const handleCheckUpdate = async () => {
        if (checkingForUpdate) return;
        setCheckingForUpdate(true);
        try {
            const status = await checkForAvailablePWAUpdate();
            await useDialogStore.getState().showAlert(status === 'available'
                ? "C’è una nuova versione. Per installarla usa l’avviso in basso."
                : status === 'current'
                    ? "Controllo completato. TheLogBook è aggiornato."
                    : "Non è stato possibile controllare gli aggiornamenti. Riprova quando c’è la rete.");
        } catch {
            await useDialogStore.getState().showAlert("Non è stato possibile controllare gli aggiornamenti. Riprova.");
        } finally {
            setCheckingForUpdate(false);
        }
    };

    useEffect(() => {
        const handleOnline = () => setIsOffline(false);
        const handleOffline = () => setIsOffline(true);
        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    }, []);

    const handleWithdrawHealthConsent = async () => {
        if (withdrawingRef.current) return;
        if (!isGuest) return;
        withdrawingRef.current = true;
        setWithdrawing(true);
        let revoked = false;
        try {
            const session = captureSession();
            if (session.owner !== 'guest' || !isCurrentSession(session)) return;
            withdrawGuestHealthConsent();
            revoked = true;
            useAppStore.getState().cancelPendingSyncs();
            // The guest logout lifecycle owns the cross-tab purge fence.
            await logout({ mode: 'force', skipConfirm: true });
            setShowWithdrawalOptions(false);
        } catch {
            await useDialogStore.getState().showAlert(
                revoked
                    ? 'Il consenso è revocato, ma una parte dei dati è ancora su questo dispositivo. Premi «Elimina dati di questo dispositivo» nella schermata che si apre.'
                    : 'La revoca non è riuscita. Riapri TheLogBook e riprova.',
            );
        } finally {
            withdrawingRef.current = false;
            setWithdrawing(false);
        }
    };

    const handleBack = () => {
        if (activeSection) {
            selectSection(null);
            return;
        }
        if (onClose) {
            onClose();
            return;
        }
        window.dispatchEvent(new CustomEvent('app:navigate', { detail: 'home' }));
    };

    return (
        <div id="view-settings" className="view-section active settings-view">
            <SettingsNavigation activeSection={activeSection} onSelect={selectSection} onBack={handleBack} />

            {activeSection === 'account' && (
                <AccountSettingsTab onDeleteAccount={handleDeleteAccount} onGuestAccount={onGuestAccount} />
            )}

            {activeSection === 'privacy' && (
                <>
                    <PrivacySettingsTab isGuest={true} onOpenTerms={() => setShowTerms(true)} onOpenPrivacy={() => setShowPrivacy(true)} onWithdrawHealthConsent={() => setShowWithdrawalOptions(true)} />
                    {showWithdrawalOptions && (
                        <section className="settings-detail-card" aria-label="Conferma revoca del consenso">
                            <h2>Revoca del consenso e cancellazione dati</h2>
                            <p>Se revochi il consenso, il diario si chiude subito e viene eliminato da questo dispositivo. Non esiste una copia online: non potrai recuperarlo. Se l’eliminazione si interrompe, potrai completarla dalla schermata che si apre.</p>
                            <p>Se vuoi, puoi salvare una copia prima di revocare. Non è obbligatorio. Chi apre il file può leggere i tuoi dati sulla salute.</p>
                            <div className="settings-actions">
                                <button type="button" className="btn" disabled={withdrawing || exportingData} onClick={() => { if (!withdrawingRef.current) void handleExportBackup(); }}>
                                    {exportingData ? 'Preparazione backup…' : 'Esporta prima i miei dati'}
                                </button>
                                <button type="button" className="btn btn-danger" disabled={withdrawing || exportingData} onClick={() => { void handleWithdrawHealthConsent(); }}>
                                    {withdrawing ? 'Revoca in corso…' : 'Revoca il consenso e cancella i dati'}
                                </button>
                                <button type="button" className="btn" disabled={withdrawing} onClick={() => { if (!withdrawingRef.current) setShowWithdrawalOptions(false); }}>Annulla</button>
                            </div>
                        </section>
                    )}
                </>
            )}

            {activeSection === 'data' && (
                <ExportSettingsTab
                    library={storeLibrary} routines={storeRoutines} trainingCycles={storeCycles}
                    exportLibrary={exportLibrary} exportRoutines={exportRoutines} exportTrainingCycles={exportTrainingCycles}
                    onLibrarySelectionChange={setExportLibrary} onRoutinesSelectionChange={setExportRoutines} onTrainingCyclesSelectionChange={setExportTrainingCycles}
                    onExportShare={handleExportShare} onExportBackup={handleExportBackup} onExportCSV={handleExportCSV} onImportFile={handleImportFile}
                    importingData={importingData} exportingData={exportingData} isGuest={true}
                />
            )}

            {activeSection === 'application' && (
                <ApplicationSettingsTab
                    isInstallable={isInstallable}
                    isIOSInstallable={isIOSInstallable}
                    onInstall={promptInstall}
                    isOffline={isOffline}
                    isGuest={true}
                    checkingForUpdate={checkingForUpdate}
                    onCheckUpdate={handleCheckUpdate}
                />
            )}

            {showPrivacy && <PrivacyPolicy onClose={() => setShowPrivacy(false)} />}
            {showTerms && <LazyTermsAndConditions onClose={() => setShowTerms(false)} />}
        </div>
    );
};
export default SettingsView;
