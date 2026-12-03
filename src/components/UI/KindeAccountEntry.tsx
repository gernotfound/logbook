import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { useSharedKindeAccountSession } from '../../contexts/auth/kindeAccountSessionContext';
import { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { PrivacyPolicy } from '../../pages/PrivacyPolicy';
import { TermsAndConditions } from '../../pages/TermsAndConditions';
import { KindeCandidateBackupPanel } from './KindeCandidateBackupPanel';
import { usePWAInstall } from '../../hooks/usePWAInstall';
const KindeCandidateWithdrawalPanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateWithdrawalPanel')).KindeCandidateWithdrawalPanel }));
const KindeCandidateAccountDeletionPanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateAccountDeletionPanel')).KindeCandidateAccountDeletionPanel }));
const KindeCandidateRestorePanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateRestorePanel')).KindeCandidateRestorePanel }));
const KindeCandidateRightsPanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateRightsPanel')).KindeCandidateRightsPanel }));
const KindeCandidateFitnessPanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateFitnessPanel')).KindeCandidateFitnessPanel }));
const KindeCandidateGuestImportProgressGate = lazy(async () =>
    ({ default: (await import('./KindeCandidateGuestImportProgressGate')).KindeCandidateGuestImportProgressGate }));
const KindeCandidateReplicaRegistryPanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateReplicaRegistryPanel')).KindeCandidateReplicaRegistryPanel }));

type Phase = ReturnType<typeof useKindeAccountSession>['view']['phase'];
type AcceptConsent = ReturnType<typeof useKindeAccountSession>['acceptConsent'];

const copy: Record<Exclude<Phase, 'checking' | 'signed-out' | 'consent-required' | 'guest-blocked'>, string> = {
    'email-unverified': 'Verifica il tuo indirizzo email tramite Kinde prima di accedere ai dati.',
    'identity-verified': 'Sessione Kinde verificata. L’accesso ai dati, il consenso e la sincronizzazione restano disabilitati fino al collaudo completo.',
    'consent-confirmed': 'Identità e consenso verificati. I dati rimangono bloccati finché archivio e sincronizzazione Kinde non saranno attivati e collaudati.',
    'legal-update-required': 'Le versioni dei documenti legali non sono più attuali. Le funzioni fitness restano bloccate.',
    'consent-suspended': 'Il consenso è revocato o la cancellazione è in corso. Le funzioni fitness sono sospese.',
    unavailable: 'Impossibile verificare la sessione in modo sicuro. Nessun dato è stato sbloccato.',
};

function KindeInitialConsentForm({ busy, onAccept }: { busy: boolean; onAccept: AcceptConsent }) {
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
                onChange={event => setHealth(event.target.checked)} /> Acconsento esplicitamente al trattamento dei dati sanitari per il servizio.</label>
            <details ref={privacyDetails}><summary className="disclosure-summary">Leggi l'informativa sulla privacy</summary><PrivacyPolicy onClose={() => { if (privacyDetails.current) privacyDetails.current.open = false; }} /></details>
            <details ref={termsDetails}><summary className="disclosure-summary">Leggi i Termini e Condizioni</summary><TermsAndConditions onClose={() => { if (termsDetails.current) termsDetails.current.open = false; }} /></details>
            <button type="button" className="btn btn-primary" disabled={busy || !over18 || !terms || !health}
                onClick={() => { void onAccept({
                    confirmsOver18: over18, acceptedTerms: terms, acceptedHealthData: health,
                }); }}>Conferma consenso</button>
        </section>
    );
}

/**
 * The public, identity-only entry doesn't contact consent or fitness APIs.
 * The full candidate entry can collect consent without opening a data vault.
 */
type EntryProps = {
    guestArchivePresent?: boolean;
    identityOnly?: boolean;
    // Only isolated candidate entry points may enable this; the public provider
    // continues observing Kinde identity without enabling fitness or D1.
    candidateMode?: 'preparation' | 'fitness';
    candidateActivityEnabled?: boolean;
    // Destructive withdrawal and post-revocation rights require a second explicit opt-in.
    candidateLifecycleEnabled?: boolean;
    onLocalGuest?: (stillCurrent: () => boolean) => Promise<void>;
};
type Session = ReturnType<typeof useKindeAccountSession>;

function KindeCandidatePreparation({ session }: { session: Session }) {
    const [state, setState] = useState<'idle' | 'working' | 'observed' | 'pending' | 'error'>('idle');
    const mounted = useRef(true);
    const running = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    const continueSetup = () => {
        if (running.current || session.busy || state === 'observed') return;
        running.current = true;
        setState('working');
        void session.prepareCandidateArchive({ drainPendingJournal: true }).then(result => {
            if (!mounted.current) return;
            // A checkpoint and replica alone do not acknowledge pending edits.
            // The candidate needs either the exact journal receipt or proof
            // that no pending delivery remains before reporting completion.
            const complete = result.kind === 'candidate-observed'
                && result.checkpointRevision !== null
                && (result.replicaOutcome === 'adopted'
                    || result.replicaOutcome === 'already-active')
                && result.journalDrained === true
                && (result.journalOutcome === 'idle'
                    || result.journalOutcome === 'acknowledged');
            setState(complete ? 'observed' : 'pending');
        }).catch(() => {
            if (mounted.current) setState('error');
        }).finally(() => { running.current = false; });
    };

    return (
        <section aria-label="Preparazione account cifrato">
            <p>Il consenso è stato verificato. Continua per controllare l’archivio cifrato dell’account.</p>
            <button type="button" className="btn btn-primary"
                disabled={session.busy || state === 'working' || state === 'observed'}
                onClick={continueSetup}>
                {state === 'working' ? 'Preparazione in corso…' : 'Continua'}
            </button>
            {state === 'observed' && (
                <p role="status">Archivio cifrato verificato nel percorso candidato. Le funzioni fitness restano disabilitate.</p>
            )}
            {state === 'pending' && (
                <p role="status">Preparazione non ancora confermata. I dati cifrati e le operazioni in attesa sono conservati: puoi riprovare.</p>
            )}
            {state === 'error' && (
                <p role="alert">Impossibile completare la preparazione. I dati esistenti restano protetti; riprova dopo la verifica della sessione.</p>
            )}
        </section>
    );
}


/** The signed-out view must not swallow the browser's install offer. */
function KindeInstallEntry() {
    const { isInstallable, isIOSInstallable, isStandalone, promptInstall } = usePWAInstall();
    if (isStandalone || (!isInstallable && !isIOSInstallable)) return null;
    return (
        <section aria-label="Installazione TheLogBook">
            {isInstallable && (
                <button type="button" className="btn"
                    onClick={() => { void promptInstall(); }}>
                    Installa TheLogBook
                </button>
            )}
            {isIOSInstallable && (
                <p>Per installare su iPhone o iPad: in Safari tocca Condividi,
                    poi “Aggiungi alla schermata Home”.</p>
            )}
        </section>
    );
}

/** Identity-only runtime and the isolated candidate share the same presentation. */
function KindeAccountEntryView({
    identityOnly = false, candidateMode, candidateActivityEnabled = false,
    candidateLifecycleEnabled = false, onLocalGuest, session,
}: Pick<EntryProps, 'identityOnly' | 'candidateMode' | 'candidateActivityEnabled' | 'candidateLifecycleEnabled' | 'onLocalGuest'> & { session: Session }) {
    const { view, busy, retry, signIn, enterGuest, acceptConsent, logout } = session;
    const { phase } = view;
    const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
    const candidateEnabled = !identityOnly && candidateMode !== undefined;
    // Never mount fitness without the separately authorized consent lifecycle.
    const fitnessLifecycleMissing = candidateEnabled && candidateMode === 'fitness' && !candidateLifecycleEnabled;
    const showFitnessEntry = candidateEnabled && !fitnessLifecycleMissing
        && candidateMode === 'fitness' && phase === 'consent-confirmed';
    const titleId = useId();
    const accountDeletion = candidateEnabled && candidateMode === 'fitness' && candidateLifecycleEnabled && (
        <Suspense fallback={null}>
            <KindeCandidateAccountDeletionPanel key={view.generation} sessionBusy={busy}
                onStart={'principal' in view ? session.startCandidateAccountDeletion : undefined} />
        </Suspense>
    );
    const management = (
        <>
            <Suspense fallback={<p role="status">Caricamento gestione repliche…</p>}>
                <KindeCandidateReplicaRegistryPanel session={session} />
            </Suspense>
            {candidateLifecycleEnabled
                ? <Suspense fallback={<p role="status">Caricamento dei diritti account…</p>}>
                    <KindeCandidateWithdrawalPanel session={session} />
                </Suspense>
                : <KindeCandidateBackupPanel session={session} />}
            <Suspense fallback={<p role="status">Caricamento ripristino backup…</p>}>
                <KindeCandidateRestorePanel session={session} />
            </Suspense>
            {accountDeletion}
        </>
    );

    return (
        <main id="auth-kinde-entry"
            onClickCapture={candidateEnabled && candidateActivityEnabled ? event => {
                // Keyboard activation also produces a click. Never inspect the
                // clicked content or treat focus/network availability as use.
                if (event.isTrusted) void session.reportInteraction();
            } : undefined}
            className="auth-login-card ui-login-box-1"
            data-fitness-ready={showFitnessEntry ? 'true' : undefined}
            aria-labelledby={titleId}>
            <h2 id={titleId}>Accesso con Kinde</h2>
            {phase === 'checking' && <p role="status">Verifica della sessione…</p>}
            {phase === 'guest-blocked' && (
                <p role="alert">È presente un archivio ospite. Il trasferimento verso Kinde non è ancora abilitato: i tuoi dati locali sono conservati. Resta nella modalità locale.</p>
            )}
            {phase === 'signed-out' && (
                <>
                    <div className="auth-mode-switch" role="group" aria-label="Tipo di accesso">
                        <button type="button" aria-pressed={authMode === 'login'} disabled={busy}
                            onClick={() => setAuthMode('login')}>Accedi</button>
                        <button type="button" aria-pressed={authMode === 'register'} disabled={busy}
                            onClick={() => setAuthMode('register')}>Registrati</button>
                    </div>
                    <p>{authMode === 'login'
                        ? 'Accedi con email e password oppure con Google.'
                        : 'Crea un account con email e password oppure con Google.'}
                        {' '}Le credenziali vengono gestite da Kinde, non da TheLogBook.</p>
                    <button type="button" className="btn btn-primary" disabled={busy}
                        onClick={() => signIn(authMode)}>
                        {authMode === 'login' ? 'Accedi con Kinde' : 'Registrati con Kinde'}
                    </button>
                    {onLocalGuest && <button type="button" className="btn auth-guest-action" disabled={busy}
                        onClick={() => { void enterGuest(onLocalGuest); }}>
                        <span>Continua senza account</span>
                        <span className="auth-guest-action__detail">I dati saranno salvati solo sul dispositivo.</span>
                    </button>}
                    <KindeInstallEntry />
                    <nav aria-label="Documenti legali" className="auth-legal-links">
                        <a href="/privacy">Informativa sulla privacy</a>
                        <a href="/terms">Termini e condizioni</a>
                    </nav>
                </>
            )}
            {phase === 'consent-required' && !fitnessLifecycleMissing && (
                <KindeInitialConsentForm key={view.generation} busy={busy} onAccept={acceptConsent} />
            )}
            {phase === 'consent-required' && fitnessLifecycleMissing && (
                <p role="alert">Consenso fitness candidato bloccato: revoca e diritti non abilitati.</p>
            )}
            {phase !== 'checking' && phase !== 'signed-out' && phase !== 'consent-required'
                && phase !== 'guest-blocked' && (
                    <p role="status">{phase === 'unavailable' && view.rateLimited
                        ? 'Troppe verifiche della sessione in poco tempo. Attendi circa un minuto, poi riprova.'
                        : showFitnessEntry ? 'Identità e consenso verificati.' : copy[phase]}</p>
                )}
            {candidateEnabled && phase === 'consent-confirmed' && 'principal' in view && (
                <div key={String(view.generation) + ':' + view.principal.uid + ':'
                    + String(view.principal.fenceEpoch) + ':' + String(view.principal.healthConsentRevision)}>
                    {showFitnessEntry ? (
                        <Suspense fallback={<p role="status">Controllo trasferimento ospite…</p>}>
                            <KindeCandidateGuestImportProgressGate session={session} management={management}>
                                <KindeCandidateFitnessPanel session={session} management={management} />
                            </KindeCandidateGuestImportProgressGate>
                        </Suspense>
                    ) : fitnessLifecycleMissing ? (
                        <p role="alert">Archivio fitness candidato bloccato: gestione della revoca e dei diritti non abilitata.</p>
                    ) : <><KindeCandidatePreparation session={session} />{management}</>}
                </div>
            )}
            {candidateEnabled && candidateLifecycleEnabled
                && phase === 'email-unverified' && 'principal' in view
                && (view.principal.healthConsentRevision === 1 || view.principal.healthConsentRevision === 2) && (
                    <Suspense fallback={<p role="status">Caricamento gestione del consenso…</p>}>
                        <KindeCandidateWithdrawalPanel key={String(view.generation) + ':' + view.principal.uid
                            + ':' + String(view.principal.fenceEpoch)} session={session} allowBackup={false}
                            allowWithdrawal={view.principal.healthConsentRevision === 1} />
                    </Suspense>
                )}
            {candidateEnabled && candidateLifecycleEnabled
                && phase === 'consent-suspended' && 'principal' in view
                && (view.principal.healthConsentRevision === 1 || view.principal.healthConsentRevision === 2) && (
                    <Suspense fallback={<p role="status">Caricamento stato della revoca…</p>}>
                        <KindeCandidateWithdrawalPanel key={String(view.generation) + ':' + view.principal.uid
                            + ':' + String(view.principal.fenceEpoch)} session={session}
                            allowBackup={false} allowWithdrawal={false} />
                    </Suspense>
                )}
            {candidateEnabled && candidateLifecycleEnabled
                && 'principal' in view && view.principal.healthConsentRevision === 1
                && (phase === 'consent-suspended' || phase === 'email-unverified') && (
                    <Suspense fallback={<p role="status">Caricamento accesso ai dati…</p>}>
                        <KindeCandidateRightsPanel key={String(view.generation) + ':' + view.principal.uid
                            + ':' + String(view.principal.fenceEpoch)} session={session} />
                    </Suspense>
                )}
            {phase === 'unavailable' && (
                <>
                    <button type="button" className="btn" disabled={busy}
                        onClick={() => { void retry(); }}>Riprova la verifica</button>
                    {identityOnly && <button type="button" className="btn btn-primary" disabled={busy}
                        onClick={() => signIn('login')}>Avvia un nuovo accesso con Kinde</button>}
                    {onLocalGuest && view.allowLocalGuest && (
                        <>
                            <button type="button" className="btn auth-guest-action" disabled={busy}
                                onClick={() => { void enterGuest(onLocalGuest); }}>
                                <span>Continua senza account</span>
                                <span className="auth-guest-action__detail">I dati saranno salvati solo sul dispositivo.</span>
                            </button>
                            <p>Modalità locale anche offline: nessun account Kinde o accesso cloud è stato verificato.</p>
                        </>
                    )}
                </>
            )}
            {phase !== 'consent-confirmed' && phase !== 'checking' && phase !== 'guest-blocked' && accountDeletion}
            {'principal' in view && (
                <button type="button" className="btn auth-logout-action" disabled={busy}
                    onClick={() => { void logout(); }}>Termina sessione TheLogBook</button>
            )}
        </main>
    );
}

function StandaloneKindeAccountEntry({
    guestArchivePresent = false, identityOnly = false, candidateMode, candidateActivityEnabled,
    candidateLifecycleEnabled = false, onLocalGuest,
}: EntryProps) {
    const session = useKindeAccountSession({
        guestArchivePresent, identityOnly, candidatePreparationEnabled: !identityOnly && candidateMode !== undefined,
        candidateLifecycleEnabled, candidateActivityEnabled,
    });
    return <KindeAccountEntryView session={session} identityOnly={identityOnly}
        candidateMode={candidateMode} candidateActivityEnabled={candidateActivityEnabled}
        candidateLifecycleEnabled={candidateLifecycleEnabled} onLocalGuest={onLocalGuest} />;
}

/**
 * The application shares one session observer with its React runtime.
 * Standalone instances remain available for isolated boundary tests; a second
 * live observer must not compete with the first for the session rate budget.
 */
export function KindeAccountEntry(props: EntryProps) {
    const shared = useSharedKindeAccountSession();
    if (shared && !props.guestArchivePresent) {
        return <KindeAccountEntryView session={shared} identityOnly={props.identityOnly}
            candidateMode={props.candidateMode} candidateActivityEnabled={props.candidateActivityEnabled}
            candidateLifecycleEnabled={props.candidateLifecycleEnabled} onLocalGuest={props.onLocalGuest} />;
    }
    return <StandaloneKindeAccountEntry {...props} />;
}
