import { useRef, useState } from 'react';
import { PrivacyPolicy } from '../../pages/PrivacyPolicy';
import { TermsAndConditions } from '../../pages/TermsAndConditions';

export type KindeInitialConsentDecision = {
    confirmsOver18: boolean;
    acceptedTerms: boolean;
    acceptedHealthData: boolean;
};

/** One form for candidate account sign-up and guest-to-account, with three
 * independent, unprefilled decisions. Guest approval is never inherited. */
export function KindeInitialConsentForm({
    busy, onAccept,
}: {
    busy: boolean;
    onAccept: (decision: KindeInitialConsentDecision) => Promise<void>;
}) {
    const [over18, setOver18] = useState(false);
    const [terms, setTerms] = useState(false);
    const [health, setHealth] = useState(false);
    const privacyDetails = useRef<HTMLDetailsElement>(null);
    const termsDetails = useRef<HTMLDetailsElement>(null);

    return (
        <section aria-label="Consenso iniziale">
            <p>Prima di utilizzare le funzioni fitness, conferma separatamente i seguenti requisiti.</p>
            <label><input type="checkbox" checked={over18} disabled={busy}
                onChange={event => setOver18(event.target.checked)} /> Confermo di avere almeno 18 anni.</label>
            <label><input type="checkbox" checked={terms} disabled={busy}
                onChange={event => setTerms(event.target.checked)} /> Ho letto e accetto i Termini e Condizioni.</label>
            <label><input type="checkbox" checked={health} disabled={busy}
                onChange={event => setHealth(event.target.checked)} /> Acconsento esplicitamente al trattamento dei miei dati relativi alla salute, inclusi quelli che possono emergere da allenamenti, alimentazione, misurazioni e annotazioni, per le funzioni del diario descritte nell'informativa sulla privacy.</label>
            <p>Il consenso è necessario per utilizzare le funzioni fitness. Puoi revocarlo in qualsiasi momento da Impostazioni → Privacy: la revoca sospende il diario e, quando comunicata al server, avvia la cancellazione dei dati fitness e delle chiavi cloud, senza eliminare l'account. Puoi esportare i dati prima della revoca, se lo desideri; non è obbligatorio per revocare il consenso.</p>
            <details ref={privacyDetails}><summary className="disclosure-summary">Leggi l'informativa sulla privacy</summary><PrivacyPolicy onClose={() => { if (privacyDetails.current) privacyDetails.current.open = false; }} /></details>
            <details ref={termsDetails}><summary className="disclosure-summary">Leggi i Termini e Condizioni</summary><TermsAndConditions onClose={() => { if (termsDetails.current) termsDetails.current.open = false; }} /></details>
            <button type="button" className="btn btn-primary" disabled={busy || !over18 || !terms || !health}
                onClick={() => { void onAccept({
                    confirmsOver18: over18, acceptedTerms: terms, acceptedHealthData: health,
                }); }}>Conferma consenso</button>
        </section>
    );
}
