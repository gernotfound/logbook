import React, { useId, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { useAuth } from '../../hooks/useAuth';
import { LEGAL_VERSIONS } from '../../lib/legalVersions';
import { PrivacyPolicy } from '../../pages/PrivacyPolicy';
import { TermsAndConditions } from '../../pages/TermsAndConditions';
import { useGuestSettings } from '../../hooks/useGuestSettings';
import { useScrollLock } from '../../hooks/useScrollLock';
import { useDialogStore } from '../../store/useDialogStore';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';

export const ConsentOverlay: React.FC = () => {
    useScrollLock();
    const { isGuest } = useAuth();
    const { handleExportBackup, handleDeleteAccount, exportingData } = useGuestSettings();
    const submitLegalConsent = useAppStore(state => state.submitLegalConsent);
    const [confirmedAdult, setConfirmedAdult] = useState(false);
    const [acceptedTerms, setAcceptedTerms] = useState(false);
    const [acceptedHealth, setAcceptedHealth] = useState(false);
    const [showPrivacy, setShowPrivacy] = useState(false);
    const [showTerms, setShowTerms] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    // React's disabled state can render after a second acceptance handler has entered.
    const savingRef = useRef(false);
    const globalDialogOpen = useDialogStore(state => state.isOpen);
    const titleId = useId();
    const dialogRef = useRef<HTMLDivElement>(null);
    const firstCheckboxRef = useRef<HTMLInputElement>(null);
    useModalFocusTrap({
        containerRef: dialogRef,
        initialFocusRef: firstCheckboxRef,
        active: !showPrivacy && !showTerms && !globalDialogOpen,
    });

    const handleAccept = async () => {
        if (!confirmedAdult || !acceptedTerms || !acceptedHealth || savingRef.current) return;
        savingRef.current = true;
        setIsSaving(true);
        try {
            await submitLegalConsent({
                hasAcceptedTerms: true,
                hasAcceptedHealthData: true,
                acceptedAt: new Date().toISOString(),
                privacyVersion: LEGAL_VERSIONS.privacy,
                termsVersion: LEGAL_VERSIONS.terms
            });
            // App.tsx smonta l'overlay perché legalConsent è stato valorizzato.
        } catch {
            savingRef.current = false;
            setIsSaving(false);
            void useDialogStore.getState().showAlert(
                'Errore durante il salvataggio del consenso. Controlla la connessione e riprova.'
            );
        }
    };

    return (
        <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="ui-consent-overlay-1" style={{ position: "fixed", top: 0, left: 0, right: 0, bottom: 0, zIndex: 99999, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "1rem", overflowY: "auto" }}>
            <div className="ui-consent-overlay-2" style={{ maxWidth: "37.5rem", width: "100%", marginTop: "auto", marginBottom: "auto", padding: "1.5rem", display: "flex", flexDirection: "column", gap: "1.25rem" }}>
                <h2 id={titleId} className="ui-consent-overlay-3" style={{ margin: 0 }}>
                    Aggiornamento Termini e Privacy
                </h2>
                <p className="ui-consent-overlay-4" style={{ margin: 0, lineHeight: "1.5" }}>
                    Prima di continuare, leggi i documenti e conferma separatamente la maggiore età, l'accettazione dei Termini e il consenso per i dati relativi alla salute.
                </p>

                <div style={{ display: "flex", flexDirection: "column", gap: "0.9375rem" }}>
                    <label style={{ display: "flex", alignItems: "flex-start", gap: "0.75rem", cursor: "pointer" }}>
                        <input
                            ref={firstCheckboxRef}
                            type="checkbox"
                            checked={confirmedAdult}
                            onChange={(e) => setConfirmedAdult(e.target.checked)}
                            style={{ width: "1.25rem", height: "1.25rem", accentColor: "var(--primary-color)", marginTop: "0.125rem", flexShrink: 0 }}
                        />
                        <span style={{ lineHeight: "1.4" }}>Confermo di avere almeno 18 anni.</span>
                    </label>
                    <label style={{ display: "flex", alignItems: "flex-start", gap: "0.75rem", cursor: "pointer" }}>
                        <input
                            type="checkbox"
                            checked={acceptedTerms}
                            onChange={(e) => setAcceptedTerms(e.target.checked)}
                            style={{ width: "1.25rem", height: "1.25rem", accentColor: "var(--primary-color)", marginTop: "0.125rem", flexShrink: 0 }}
                        />
                        <span className="ui-consent-overlay-5" style={{ lineHeight: "1.4" }}>
                            Ho letto l'<button className="btn-link ui-consent-overlay-7" style={{ padding: 0, textDecoration: "underline", cursor: "pointer" }} onClick={(e) => { e.preventDefault(); setShowPrivacy(true); }}>Informativa sulla Privacy</button> e accetto i <button className="btn-link ui-consent-overlay-6" style={{ padding: 0, textDecoration: "underline", cursor: "pointer" }} onClick={(e) => { e.preventDefault(); setShowTerms(true); }}>Termini e Condizioni</button>.
                        </span>
                    </label>

                    {/* Consenso esplicito per i dati salute */}
                    <label className="ui-consent-overlay-8" style={{ display: "flex", alignItems: "flex-start", gap: "0.75rem", cursor: "pointer", padding: "1rem" }}>
                        <input
                            type="checkbox"
                            checked={acceptedHealth}
                            onChange={(e) => setAcceptedHealth(e.target.checked)}
                            style={{ width: "1.25rem", height: "1.25rem", accentColor: "var(--primary-color)", marginTop: "0.125rem", flexShrink: 0 }}
                        />
                        <span className="ui-consent-overlay-9" style={{ lineHeight: "1.4" }}>
                            <strong>Consenso esplicito dati salute (Art. 9 GDPR):</strong> Acconsento esplicitamente al trattamento dei miei dati relativi alla salute, inclusi quelli che possono emergere da allenamenti, alimentazione, misurazioni e annotazioni, per le funzioni del diario descritte nell'Informativa sulla Privacy. Il consenso è necessario per usare le funzioni fitness. Puoi revocarlo in qualsiasi momento da Impostazioni → Privacy: la revoca sospende il diario e avvia la cancellazione dei dati fitness locali in modalità ospite. Per gli account la cancellazione cloud è avviata quando la revoca viene comunicata al server; l'identità di accesso non viene eliminata dalla sola revoca. L'esportazione prima della revoca è facoltativa.
                        </span>
                    </label>
                </div>

                <button
                    className="btn btn-primary ui-consent-overlay-10"
                    disabled={!confirmedAdult || !acceptedTerms || !acceptedHealth || isSaving}
                    onClick={handleAccept}
                    style={{ padding: "0.875rem", marginTop: "0.625rem" }}
                >
                    {isSaving ? 'Salvataggio...' : 'Accetta e continua'}
                </button>

                <div className="ui-consent-overlay-11" style={{ marginTop: "1.25rem", paddingTop: "1.25rem" }}>
                    <p className="ui-consent-overlay-12" style={{ margin: "0 0 0.75rem 0" }}>
                        Se non desideri accettare, puoi comunque esercitare i tuoi diritti sui dati:
                    </p>
                    <p className="ui-consent-overlay-12" style={{ margin: "0 0 0.75rem 0" }}>Il file JSON esportato non è cifrato e, se il cloud non è disponibile, può contenere soltanto i dati locali. Conservalo in un luogo protetto.</p>
                    <div style={{ display: "flex", flexDirection: "column", gap: "0.625rem" }}>
                        <button
                            className="btn ui-consent-overlay-13"
                            onClick={() => void handleExportBackup()}
                            disabled={exportingData}
                        >
                            <span aria-hidden="true">📥</span> {exportingData ? 'Preparazione backup…' : (isGuest ? 'Backup JSON dei dati locali' : 'Backup JSON dei tuoi dati')}
                        </button>
                        <button className="btn ui-consent-overlay-14"  onClick={handleDeleteAccount}>
                            <Trash2 size={16} aria-hidden="true" /> {isGuest ? 'Elimina dati locali' : 'Elimina account permanentemente'}
                        </button>
                    </div>
                </div>

            </div>

            {showPrivacy && <PrivacyPolicy onClose={() => setShowPrivacy(false)} />}
            {showTerms && <TermsAndConditions onClose={() => setShowTerms(false)} />}
        </div>
    );
};
