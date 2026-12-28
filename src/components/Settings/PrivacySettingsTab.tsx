import { ChevronRight, FileText, ShieldCheck } from 'lucide-react';

interface PrivacySettingsTabProps {
    onOpenTerms: () => void;
    onOpenPrivacy: () => void;
    onWithdrawHealthConsent?: () => void;
    isGuest: boolean;
}

export function PrivacySettingsTab({ onOpenTerms, onOpenPrivacy, onWithdrawHealthConsent, isGuest }: PrivacySettingsTabProps) {
    return (
        <section className="settings-detail-stack" aria-label="Privacy">
            <div className="settings-detail-list">
                <button type="button" className="settings-simple-row" onClick={onOpenPrivacy}>
                    <span className="settings-row-icon"><ShieldCheck size={20} aria-hidden="true" /></span>
                    <span className="settings-row-copy"><strong>Informativa sulla privacy</strong></span>
                    <ChevronRight size={20} aria-hidden="true" />
                </button>
                <button type="button" className="settings-simple-row" onClick={onOpenTerms}>
                    <span className="settings-row-icon"><FileText size={20} aria-hidden="true" /></span>
                    <span className="settings-row-copy"><strong>Termini e condizioni</strong></span>
                    <ChevronRight size={20} aria-hidden="true" />
                </button>
                {onWithdrawHealthConsent && <button type="button" className="settings-simple-row" onClick={onWithdrawHealthConsent}><span className="settings-row-copy"><strong>Revoca il consenso per i dati salute</strong><small>{isGuest
                    ? 'Il diario viene eliminato da questo dispositivo. Prima puoi salvarne una copia.'
                    : 'Il diario e i tuoi dati online vengono eliminati. L’account resta. Prima puoi salvarne una copia.'}</small></span><ChevronRight size={20} aria-hidden="true" /></button>}
            </div>
        </section>
    );
}
