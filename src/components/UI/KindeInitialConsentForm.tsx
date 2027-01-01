import { useRef, useState } from 'react';
import { PrivacyPolicy } from '../../pages/PrivacyPolicy';
import { LazyTermsAndConditions } from './LazyTermsAndConditions';

export type KindeInitialConsentDecision = {
    confirmsOver18: boolean;
    acceptedTerms: boolean;
    acceptedHealthData: boolean;
};

/** One form for account sign-up and guest-to-account, with three
 * independent, unprefilled decisions. Guest approval is never inherited. */
export function KindeInitialConsentForm({
    busy, legalUpdate = false, onAccept,
}: {
    busy: boolean;
    /** The same screen again, for an account that accepted earlier texts. */
    legalUpdate?: boolean;
    onAccept: (decision: KindeInitialConsentDecision) => Promise<void>;
}) {
    const [over18, setOver18] = useState(false);
    const [terms, setTerms] = useState(false);
    const [health, setHealth] = useState(false);
    const privacyDetails = useRef<HTMLDetailsElement>(null);
    const termsDetails = useRef<HTMLDetailsElement>(null);
    const [termsOpen, setTermsOpen] = useState(false);

    return (
        <section aria-label={legalUpdate ? 'Nuovi testi legali' : 'Consenso iniziale'}>
            {legalUpdate ? <>
                <h2>Privacy e Termini sono cambiati</h2>
                <p>Leggi i nuovi testi e conferma per continuare. Il diario e tutti i tuoi dati restano come sono.</p>
            </> : <p>Per aprire il diario, leggi e conferma ciascuna di queste voci.</p>}
            <details className="auth-details" ref={privacyDetails}><summary className="disclosure-summary">Leggi l'informativa sulla privacy</summary><PrivacyPolicy onClose={() => { if (privacyDetails.current) privacyDetails.current.open = false; }} /></details>
            <details className="auth-details" ref={termsDetails} onToggle={event => setTermsOpen(event.currentTarget.open)}><summary className="disclosure-summary">Leggi i Termini e Condizioni</summary>{termsOpen && <LazyTermsAndConditions onClose={() => { if (termsDetails.current) termsDetails.current.open = false; setTermsOpen(false); }} />}</details>
            <label className="auth-registration-adult"><input type="checkbox" checked={over18} disabled={busy}
                onChange={event => setOver18(event.target.checked)} /> Confermo di avere almeno 18 anni.</label>
            <label className="auth-registration-adult"><input type="checkbox" checked={terms} disabled={busy}
                onChange={event => setTerms(event.target.checked)} /> Ho letto e accetto i Termini e Condizioni.</label>
            <label className="auth-registration-adult"><input type="checkbox" checked={health} disabled={busy}
                onChange={event => setHealth(event.target.checked)} /> Acconsento esplicitamente al trattamento dei dati sanitari per il servizio.</label>
            <button type="button" className="btn btn-primary" disabled={busy || !over18 || !terms || !health}
                onClick={() => { void onAccept({
                    confirmsOver18: over18, acceptedTerms: terms, acceptedHealthData: health,
                }); }}>Conferma consenso</button>
        </section>
    );
}
