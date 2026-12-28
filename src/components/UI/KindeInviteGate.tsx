import { useId, useRef, useState, type FormEvent } from 'react';
import { submitInviteCode, type InviteRefusal, type InviteResult } from '../../lib/auth/inviteAccess';

const REFUSAL: Record<InviteRefusal, string> = {
    richiesto: 'Il codice non è più valido su questo dispositivo. Inseriscilo di nuovo.',
    'non-associato': 'Con queste credenziali non esiste ancora un account TheLogBook. Per crearlo inserisci un codice invito non ancora usato, poi riprova. Se hai già un account, accedi con le credenziali con cui lo hai creato.',
};
const FAILURE: Record<Exclude<InviteResult, 'accepted'>, string> = {
    rejected: 'Codice non valido. Controlla di averlo scritto correttamente.',
    'rate-limited': 'Troppi tentativi. Attendi circa un minuto, poi riprova.',
    unavailable: 'Impossibile verificare il codice. Controlla la connessione e riprova.',
};

export function KindeInviteGate({ refusal, onAccepted }: {
    refusal: InviteRefusal | null;
    onAccepted: () => void;
}) {
    const inputId = useId();
    const messageId = useId();
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState(refusal ? REFUSAL[refusal] : null);
    // Repeated presses in one turn all see the same rendered state: the ref does not.
    const checking = useRef(false);
    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (checking.current || !code.trim()) return;
        checking.current = true;
        setBusy(true);
        setMessage(null);
        const result = await submitInviteCode(code.trim());
        checking.current = false;
        setBusy(false);
        if (result === 'accepted') onAccepted();
        else setMessage(FAILURE[result]);
    };
    return (
        <>
            <p className="auth-entry-intro">Per creare un account serve il tuo codice invito personale. Dopo la registrazione non ti verrà più chiesto.</p>
            <form className="auth-invite-form" onSubmit={event => { void submit(event); }}>
                <label htmlFor={inputId}>Codice invito</label>
                <input id={inputId} type="text" value={code} maxLength={40} autoComplete="off"
                    autoCapitalize="characters" autoCorrect="off" spellCheck={false}
                    aria-describedby={message ? messageId : undefined}
                    onChange={event => setCode(event.target.value)} />
                {message && <p id={messageId} role="alert">{message}</p>}
                <button type="submit" className="btn btn-primary" disabled={busy || !code.trim()}>
                    {busy ? 'Verifica in corso…' : 'Continua'}
                </button>
            </form>
        </>
    );
}
