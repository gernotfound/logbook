import { isActiveConsentRevision, isTerminalConsentRevision } from '../../lib/auth/kindeConsentRevision';
import { isKindeAccountLocalFitnessClear } from '../../lib/sync/kindeOwnerLocalFitnessFence';
import { KindeCandidateRenewedDevicePanel } from './KindeCandidateRenewedDevicePanel';
import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState, type ReactNode, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { PrivacyPolicy } from '../../pages/PrivacyPolicy';
import { TermsAndConditions } from '../../pages/TermsAndConditions';
import { useSharedKindeAccountSession } from '../../contexts/auth/kindeAccountSessionContext';
import { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { KindeCandidateBackupPanel } from './KindeCandidateBackupPanel';
import { KindeCandidateJsonPanel } from './KindeCandidateJsonPanel';
import { ACCOUNT_FITNESS_PROTOCOL } from '../../lib/auth/accountFitnessProtocol';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { KindeInitialConsentForm } from './KindeInitialConsentForm';
import { readBrowserValueStrict } from '../../lib/sync/browserStorage';
import type { KindeDiaryEntryFailure, KindeDiaryNavigation } from './KindeCandidateFitnessPanel';
import KindeDiaryLoading from './KindeDiaryLoading';
import { createKindeArchiveContinuity } from '../../lib/sync/kindeArchiveContinuity';
import { createKindeWorkoutResumeHint } from '../../lib/auth/kindeWorkoutResumeHint';
const KindeCandidateWithdrawalPanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateWithdrawalPanel')).KindeCandidateWithdrawalPanel }));
const KindeCandidateAccountDeletionPanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateAccountDeletionPanel')).KindeCandidateAccountDeletionPanel }));
const KindeOnlineRecoveryPanel = lazy(async () =>
    ({ default: (await import('./KindeOnlineRecoveryPanel')).KindeOnlineRecoveryPanel }));
const KindeCandidateRestorePanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateRestorePanel')).KindeCandidateRestorePanel }));
const KindeCandidateRightsPanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateRightsPanel')).KindeCandidateRightsPanel }));
const KindeCandidateFitnessPanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateFitnessPanel')).KindeCandidateFitnessPanel }));
const KindeCandidateGuestImportProgressGate = lazy(async () =>
    ({ default: (await import('./KindeCandidateGuestImportProgressGate')).KindeCandidateGuestImportProgressGate }));
const KindeCandidateGuestModeRecoveryPanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateGuestModeRecoveryPanel')).KindeCandidateGuestModeRecoveryPanel }));
const KindeCandidateReplicaRegistryPanel = ACCOUNT_FITNESS_PROTOCOL === 3
    ? lazy(async () => ({ default: (await import('./KindeCandidateReplicaRegistryPanel')).KindeCandidateReplicaRegistryPanel }))
    : null;

type Phase = ReturnType<typeof useKindeAccountSession>['view']['phase'];

const copy: Record<Exclude<Phase, 'checking' | 'signed-out' | 'consent-required' | 'guest-blocked'>, string> = {
    'email-unverified': 'Verifica il tuo indirizzo email tramite Kinde prima di accedere ai dati.',
    'identity-verified': 'Sessione Kinde verificata. L’accesso ai dati, il consenso e la sincronizzazione restano disabilitati fino al collaudo completo.',
    'consent-confirmed': 'Identità e consenso verificati. I dati rimangono bloccati finché archivio e sincronizzazione Kinde non saranno attivati e collaudati.',
    'legal-update-required': 'Le versioni dei documenti legali non sono più attuali. Le funzioni fitness restano bloccate.',
    'consent-suspended': 'Il consenso è revocato o la cancellazione è in corso. Le funzioni fitness sono sospese.',
    'withdrawal-pending': 'La revoca è salvata sul dispositivo, ma lo stato cloud non è ancora verificabile. Le funzioni fitness restano sospese.',
    unavailable: 'Impossibile verificare la sessione in modo sicuro. Nessun dato è stato sbloccato.',
};


/**
 * The public, identity-only entry doesn't contact consent or fitness APIs.
 * The full candidate entry can collect consent without opening a data vault.
 */
type EntryProps = {
    guestArchivePresent?: boolean;
    identityOnly?: boolean;
    // The public selector enables fitness; preparation remains an isolated entry.
    candidateMode?: 'preparation' | 'fitness';
    autoOpenDiary?: boolean;
    startupTab?: string | null;
    onStartupTabConsumed?: () => void;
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
        <section className="auth-install-entry" aria-label="Installazione TheLogBook">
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

function KindeEntryLegalLinks() {
    const [legalDocument, setLegalDocument] = useState<'privacy' | 'terms' | null>(null);
    const open = (event: MouseEvent<HTMLAnchorElement>, target: 'privacy' | 'terms') => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        setLegalDocument(target);
    };
    return (
        <nav aria-label="Documenti legali" className="auth-legal-links">
            <a href="/privacy" aria-haspopup="dialog" onClick={event => open(event, 'privacy')}>Informativa sulla privacy</a>
            <a href="/terms" aria-haspopup="dialog" onClick={event => open(event, 'terms')}>Termini e condizioni</a>
            {legalDocument && createPortal(
                legalDocument === 'privacy'
                    ? <PrivacyPolicy onClose={() => setLegalDocument(null)} />
                    : <TermsAndConditions onClose={() => setLegalDocument(null)} />,
                document.body,
            )}
        </nav>
    );
}

/** Identity-only runtime and the isolated candidate share the same presentation. */
function KindeAccountEntryView({
    identityOnly = false, candidateMode, candidateActivityEnabled = false,
    candidateLifecycleEnabled = false, autoOpenDiary = false, startupTab, onStartupTabConsumed, onLocalGuest, session,
}: Pick<EntryProps, 'identityOnly' | 'candidateMode' | 'candidateActivityEnabled' | 'candidateLifecycleEnabled' | 'autoOpenDiary' | 'startupTab' | 'onStartupTabConsumed' | 'onLocalGuest'> & { session: Session }) {
    const { view, busy, retry, signIn, enterGuest, acceptConsent, logout } = session;
    const { phase } = view;
    const [continuity] = useState(createKindeArchiveContinuity);
    const [workoutResume] = useState(createKindeWorkoutResumeHint);
    useEffect(() => {
        if (phase !== 'checking') workoutResume.keepScope(view.phase === 'consent-confirmed' ? view.principal : null);
    }, [phase, view, workoutResume]);
    useEffect(() => () => workoutResume.clear(), [workoutResume]);
    useEffect(() => {
        const proof = continuity.peek();
        if (!proof || phase === 'checking') return;
        if (view.phase !== 'consent-confirmed' || view.principal.uid !== proof.principal.uid
            || view.principal.fenceEpoch !== proof.principal.fenceEpoch
            || view.principal.healthConsentRevision !== proof.principal.healthConsentRevision) continuity.clear();
    }, [view, phase, continuity]);
    useEffect(() => () => continuity.clear(), [continuity]);
    const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
    const [startupDestination, setStartupDestination] = useState(startupTab ?? null);
    const consumeStartupDestination = useCallback(() => {
        setStartupDestination(null);
        onStartupTabConsumed?.();
    }, [onStartupTabConsumed]);
    const startupOwner = useRef<string | null>(null);
    const startupPrincipal = 'principal' in view
        ? JSON.stringify([view.principal.uid, view.principal.fenceEpoch]) : null;
    useEffect(() => {
        if (startupDestination === null || phase === 'checking' || phase === 'unavailable') return;
        if (startupOwner.current === null && startupPrincipal !== null) {
            startupOwner.current = startupPrincipal;
        } else if (startupOwner.current !== null && startupOwner.current !== startupPrincipal) {
            let active = true;
            queueMicrotask(() => { if (active) consumeStartupDestination(); });
            return () => { active = false; };
        }
    }, [startupDestination, startupPrincipal, phase, consumeStartupDestination]);
    const [confirmedAdultForRegistration, setConfirmedAdultForRegistration] = useState(false);
    // Keep only the reason for the recovery route across trusted rechecks.
    // The generation-keyed subtree still drops every registry observation,
    // confirmation, account action and plaintext capability on invalidation.
    const [diaryBlock, setDiaryBlock] = useState<{
        scope: string; reason: KindeDiaryEntryFailure | 'paused';
    } | null>(null);
    const diaryScope = view.phase === 'consent-confirmed'
        ? JSON.stringify([view.principal.uid, view.principal.fenceEpoch, view.principal.healthConsentRevision]) : null;
    const entryBlock = diaryBlock?.scope === diaryScope ? diaryBlock?.reason : undefined;
    // Only fixed navigation IDs survive a discarded realm. Never retain a
    // selected health record, editor, confirmation, draft or permission here.
    const [diaryRoute, setDiaryRoute] = useState<{ scope: string; navigation: KindeDiaryNavigation } | null>(null);
    const rememberNavigation = useCallback((navigation: KindeDiaryNavigation) => {
        if (!diaryScope) return;
        consumeStartupDestination();
        setDiaryRoute(previous => previous?.scope === diaryScope
            && previous.navigation.section === navigation.section
            && previous.navigation.trainingTab === navigation.trainingTab
            && previous.navigation.nutritionTab === navigation.nutritionTab
            && previous.navigation.lastDiaryTab === navigation.lastDiaryTab
            && previous.navigation.dataTab === navigation.dataTab
            ? previous : { scope: diaryScope, navigation });
    }, [diaryScope, consumeStartupDestination]);
    useEffect(() => {
        if (phase === 'checking' || phase === 'unavailable') return;
        let active = true;
        queueMicrotask(() => {
            if (active) {
                setDiaryBlock(previous => previous?.scope === diaryScope ? previous : null);
                setDiaryRoute(previous => previous?.scope === diaryScope ? previous : null);
            }
        });
        return () => { active = false; };
    }, [phase, diaryScope]);
    const pauseDiary = useCallback((failure?: KindeDiaryEntryFailure) => {
        workoutResume.clear();
        if (!diaryScope) return;
        const reason = failure ?? 'paused';
        setDiaryBlock(previous => previous?.scope === diaryScope && previous.reason === reason
            ? previous : { scope: diaryScope, reason });
    }, [diaryScope, workoutResume]);
    const resumeDiary = useCallback(() => setDiaryBlock(null), []);
    const candidateEnabled = !identityOnly && candidateMode !== undefined;
    // Never mount fitness without the separately authorized consent lifecycle.
    const fitnessLifecycleMissing = candidateEnabled && candidateMode === 'fitness' && !candidateLifecycleEnabled;
    const requiresRenewedDevice = candidateEnabled && phase === 'consent-confirmed'
        && view.principal.healthConsentRevision > 1
        && !isKindeAccountLocalFitnessClear('user:' + view.principal.uid, view.principal.healthConsentRevision);
    const showFitnessEntry = candidateEnabled && !fitnessLifecycleMissing && !requiresRenewedDevice
        && candidateMode === 'fitness' && phase === 'consent-confirmed';
    const ordinaryDiaryEntry = candidateEnabled && candidateMode === 'fitness' && candidateLifecycleEnabled && autoOpenDiary;
    const titleId = useId();
    const accountDeletion = candidateEnabled && candidateMode === 'fitness' && candidateLifecycleEnabled && (
        <Suspense fallback={null}>
            <KindeCandidateAccountDeletionPanel key={view.generation} sessionBusy={busy}
                onStart={'principal' in view ? session.startCandidateAccountDeletion : undefined}
                onVerify={session.verifyCandidateAccountDeletion} />
        </Suspense>
    );
    const restorePanel = <Suspense fallback={<p role="status">Caricamento ripristino backup…</p>}>
        <KindeCandidateRestorePanel session={session} />
    </Suspense>;
    const onlineAccount = ACCOUNT_FITNESS_PROTOCOL === 4;
    const replicaRegistry = (settingsMode = false) => !KindeCandidateReplicaRegistryPanel || onlineAccount ? null : (
        <Suspense fallback={<p role="status">Caricamento gestione sincronizzazione…</p>}>
            <KindeCandidateReplicaRegistryPanel session={session} settingsMode={settingsMode} />
        </Suspense>
    );
    const onlineRecoveryPanels = onlineAccount ? <>
        <div className="settings-detail-card"><Suspense fallback={<p role="status">Caricamento recupero modifiche…</p>}>
            <KindeOnlineRecoveryPanel key={view.generation} session={session} />
        </Suspense></div>
        <div className="settings-detail-card">
            <KindeCandidateJsonPanel label="Copia di recupero" sessionBusy={busy}
                    prepareFile={session.prepareOnlineRecoveryEvidence} prepareLabel="Prepara copia di recupero"
                    downloadLabel="Scarica copia di recupero" errorMessage="Non è stato possibile verificare tutte le fonti della copia.">
                    <h2>Copia di recupero</h2><p>Conserva separatamente i dati del server e le copie locali, comprese le modifiche non confermate. Non è un backup ripristinabile.</p>
                </KindeCandidateJsonPanel>
                <KindeCandidateJsonPanel label="Copia locale di recupero" sessionBusy={busy}
                    prepareFile={session.prepareOnlineDeviceEvidence} prepareLabel="Prepara copia dal dispositivo"
                    downloadLabel="Scarica copia dal dispositivo" errorMessage="Nessuna copia locale verificabile o verifica non riuscita.">
                    <p>Se non puoi leggere l’archivio cloud, puoi salvare le sole copie locali verificabili. Il file è parziale e contiene dati sanitari in chiaro.</p>
                </KindeCandidateJsonPanel>
            </div>
    </> : null;
    const management = {
        account: replicaRegistry(true),
        accountDeletion,
        privacy: candidateLifecycleEnabled
            ? <Suspense fallback={<p role="status">Caricamento dei diritti account…</p>}>
                <KindeCandidateWithdrawalPanel session={session} />
            </Suspense>
            : <KindeCandidateBackupPanel session={session} />,
        data: <>
            <div className="settings-detail-card"><KindeCandidateBackupPanel session={session} purpose="personal" /></div>
            <div className="settings-detail-card">{restorePanel}</div>
            {onlineRecoveryPanels}
        </>,
    };
    const managementPanels = <>{replicaRegistry()}{accountDeletion}{management.privacy}{restorePanel}{onlineRecoveryPanels}</>;

    // Only direct trusted input, never a scroll/focus event that the
    // application itself can cause. No key, position or content is sent;
    // the existing per-session reporter coalesces frequent input.
    return (
        <main id="auth-kinde-entry"
            onClickCapture={candidateEnabled && candidateActivityEnabled ? event => {
                if (event.isTrusted) void session.reportInteraction();
            } : undefined}
            onKeyDownCapture={candidateEnabled && candidateActivityEnabled ? event => {
                if (event.isTrusted && !event.repeat && !['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) {
                    void session.reportInteraction();
                }
            } : undefined}
            onWheelCapture={candidateEnabled && candidateActivityEnabled ? event => {
                if (event.isTrusted && (event.deltaX !== 0 || event.deltaY !== 0 || event.deltaZ !== 0)) {
                    void session.reportInteraction();
                }
            } : undefined}
            onTouchMoveCapture={candidateEnabled && candidateActivityEnabled ? event => {
                if (event.isTrusted && event.touches.length > 0) void session.reportInteraction();
            } : undefined}
            className={`auth-login-card ui-login-box-1${phase === 'signed-out' ? ' auth-login-card--signed-out' : ''}`}
            data-fitness-ready={showFitnessEntry ? 'true' : undefined}
            aria-labelledby={titleId}>
            <h2 id={titleId}>{phase === 'signed-out' ? 'Il tuo diario fitness' : 'Il tuo account'}</h2>
            {phase === 'checking' && (ordinaryDiaryEntry
                ? <KindeDiaryLoading />
                : <p role="status">Verifica della sessione…</p>)}
            {phase === 'guest-blocked' && (
                <p role="alert">È presente un archivio ospite. Il trasferimento verso Kinde non è ancora abilitato: i tuoi dati locali sono conservati. Resta nella modalità locale.</p>
            )}
            {phase === 'signed-out' && (
                <>
                    {view.phase === 'signed-out' && view.sessionEnded && (
                        <p role="status">La sessione è terminata. Accedi nuovamente per continuare.</p>
                    )}
                    <p className="auth-entry-intro">Allenamenti, alimentazione e progressi, in un unico posto.</p>
                    <div className="auth-mode-switch" role="group" aria-label="Tipo di accesso">
                        <button type="button" aria-pressed={authMode === 'login'} disabled={busy}
                            onClick={() => { setAuthMode('login'); setConfirmedAdultForRegistration(false); }}>Accedi</button>
                        <button type="button" aria-pressed={authMode === 'register'} disabled={busy}
                            onClick={() => { setAuthMode('register'); setConfirmedAdultForRegistration(false); }}>Registrati</button>
                    </div>
                    <p className="auth-method-description">{authMode === 'login'
                        ? 'Accedi con email e password oppure con Google.'
                        : 'Crea un account con email e password oppure con Google.'}</p>
                    {authMode === 'register' && (
                        <label className="auth-registration-adult">
                            <input type="checkbox" checked={confirmedAdultForRegistration}
                                onChange={event => setConfirmedAdultForRegistration(event.target.checked)} />
                            <span>Dichiaro di avere almeno 18 anni.</span>
                        </label>
                    )}
                    <button type="button" className="btn btn-primary"
                        disabled={busy || (authMode === 'register' && !confirmedAdultForRegistration)}
                        onClick={() => {
                            if (authMode !== 'login' && !confirmedAdultForRegistration) return;
                            const shortcut = startupDestination === 'training' || startupDestination === 'nutrition'
                                ? startupDestination : undefined;
                            void signIn(authMode, shortcut);
                        }}>
                        {authMode === 'login' ? 'Accedi al tuo account' : 'Crea account'}
                    </button>
                    <p className="auth-provider-note">Le credenziali vengono gestite dal fornitore di autenticazione, non da TheLogBook.</p>
                    {onLocalGuest && (
                        <>
                            <div className="auth-entry-divider" aria-hidden="true">oppure</div>
                            <button type="button" className="btn auth-guest-action" disabled={busy}
                                onClick={() => { void enterGuest(onLocalGuest); }}>
                                <span>Continua senza account</span>
                                <span className="auth-guest-action__detail">I dati saranno salvati solo sul dispositivo.</span>
                            </button>
                        </>
                    )}
                    <KindeInstallEntry />
                    <KindeEntryLegalLinks />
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
                        <Suspense fallback={ordinaryDiaryEntry ? <KindeDiaryLoading /> : <p role="status">Controllo trasferimento ospite…</p>}>
                            <KindeCandidateGuestImportProgressGate session={session} management={managementPanels} ordinaryEntry={ordinaryDiaryEntry}>
                                <KindeCandidateFitnessPanel session={session} management={management} continuity={continuity}
                                    workoutResume={ordinaryDiaryEntry ? workoutResume : undefined}
                                    startupTab={startupDestination}
                                    initialNavigation={diaryRoute?.scope === diaryScope ? diaryRoute?.navigation : undefined}
                                    autoOpenDiary={autoOpenDiary && diaryScope !== null && !entryBlock}
                                    initialEntryFailure={entryBlock === 'paused' ? undefined : entryBlock}
                                    onNavigationChange={rememberNavigation}
                                    onPauseAutoOpen={pauseDiary}
                                    onResumeAutoOpen={resumeDiary} />
                            </KindeCandidateGuestImportProgressGate>
                        </Suspense>
                    ) : requiresRenewedDevice && !fitnessLifecycleMissing && candidateLifecycleEnabled ? (
                        <><KindeCandidateRenewedDevicePanel session={session} />
                            <Suspense fallback={null}><KindeCandidateWithdrawalPanel session={session} allowBackup={false} /></Suspense>
                            {accountDeletion}</>
                    ) : fitnessLifecycleMissing ? (
                        <p role="alert">Archivio fitness candidato bloccato: gestione della revoca e dei diritti non abilitata.</p>
                    ) : <><KindeCandidatePreparation session={session} />{managementPanels}</>}
                </div>
            )}
            {candidateEnabled && candidateLifecycleEnabled
                && phase === 'email-unverified' && 'principal' in view
                && (isActiveConsentRevision(view.principal.healthConsentRevision) || isTerminalConsentRevision(view.principal.healthConsentRevision)) && (
                    <Suspense fallback={<p role="status">Caricamento gestione del consenso…</p>}>
                        <KindeCandidateWithdrawalPanel key={String(view.generation) + ':' + view.principal.uid
                            + ':' + String(view.principal.fenceEpoch)} session={session} allowBackup={false}
                            allowWithdrawal={isActiveConsentRevision(view.principal.healthConsentRevision)} />
                    </Suspense>
                )}
            {candidateEnabled && candidateLifecycleEnabled
                && (phase === 'consent-suspended' || phase === 'withdrawal-pending') && 'principal' in view
                && (isActiveConsentRevision(view.principal.healthConsentRevision) || isTerminalConsentRevision(view.principal.healthConsentRevision)) && (
                    <Suspense fallback={<p role="status">Caricamento stato della revoca…</p>}>
                        <KindeCandidateWithdrawalPanel key={String(view.generation) + ':' + view.principal.uid
                            + ':' + String(view.principal.fenceEpoch)} session={session}
                            allowBackup={false} allowWithdrawal={false} />
                    </Suspense>
                )}
            {candidateEnabled && candidateLifecycleEnabled && phase === 'consent-suspended'
                && isTerminalConsentRevision(view.principal.healthConsentRevision) && (
                    <section aria-label="Nuovo consenso sanitario">
                        <h2>Riattiva le funzioni fitness</h2>
                        <p>I dati della precedente generazione sono stati cancellati dal cloud. Un nuovo consenso richiede un nuovo accesso e la preparazione dell’archivio sul dispositivo. I dati precedenti non saranno reimportati.</p>
                        <KindeInitialConsentForm key={view.generation} busy={busy} onAccept={acceptConsent} />
                    </section>
                )}
            {candidateEnabled && candidateLifecycleEnabled
                && 'principal' in view && isActiveConsentRevision(view.principal.healthConsentRevision)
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
                    onClick={() => { consumeStartupDestination(); void logout(); }}>Termina sessione TheLogBook</button>
            )}
        </main>
    );
}

/** This guest recovery route is only useful while Kinde is unavailable or
 * its account fitness consent is not active. The consent-confirmed candidate
 * uses the D1 import gate instead; never allow a parallel guest recovery
 * request to race an in-flight batch sender. */
function CandidateGuestModeRecoveryBoundary({
    session, candidateMode, children,
}: {
    session: Session;
    candidateMode?: EntryProps['candidateMode'];
    children: ReactNode;
}) {
    const phase = session.view.phase;
    if (candidateMode !== 'fitness'
        || phase === 'consent-confirmed' || phase === 'consent-suspended'
        || phase === 'legal-update-required' || phase === 'withdrawal-pending' || phase === 'guest-blocked') {
        return <>{children}</>;
    }
    let pending = false;
    try {
        pending = readBrowserValueStrict('logbook_is_guest') === 'false'
            && readBrowserValueStrict('logbook:v2:guest:kinde-transfer-intent') !== null;
    } catch { pending = true; }
    if (!pending) return <>{children}</>;
    return <Suspense fallback={<p role="status">Controllo recupero copia ospite…</p>}>
        <KindeCandidateGuestModeRecoveryPanel>{children}</KindeCandidateGuestModeRecoveryPanel>
    </Suspense>;
}

function StandaloneKindeAccountEntry({
    guestArchivePresent = false, identityOnly = false, candidateMode, candidateActivityEnabled,
    candidateLifecycleEnabled = false, autoOpenDiary = false, startupTab, onStartupTabConsumed, onLocalGuest,
}: EntryProps) {
    const session = useKindeAccountSession({
        guestArchivePresent, identityOnly, candidatePreparationEnabled: !identityOnly && candidateMode !== undefined,
        candidateLifecycleEnabled, candidateActivityEnabled,
    });
    return <CandidateGuestModeRecoveryBoundary session={session} candidateMode={candidateMode}>
        <KindeAccountEntryView session={session} identityOnly={identityOnly}
            candidateMode={candidateMode} candidateActivityEnabled={candidateActivityEnabled}
            candidateLifecycleEnabled={candidateLifecycleEnabled} autoOpenDiary={autoOpenDiary} startupTab={startupTab} onStartupTabConsumed={onStartupTabConsumed} onLocalGuest={onLocalGuest} />
    </CandidateGuestModeRecoveryBoundary>;
}

/**
 * The application shares one session observer with its React runtime.
 * Standalone instances remain available for isolated boundary tests; a second
 * live observer must not compete with the first for the session rate budget.
 */
export function KindeAccountEntry(props: EntryProps) {
    const shared = useSharedKindeAccountSession();
    if (shared && !props.guestArchivePresent) {
        return <CandidateGuestModeRecoveryBoundary session={shared} candidateMode={props.candidateMode}>
            <KindeAccountEntryView session={shared} identityOnly={props.identityOnly}
                candidateMode={props.candidateMode} candidateActivityEnabled={props.candidateActivityEnabled}
                candidateLifecycleEnabled={props.candidateLifecycleEnabled} autoOpenDiary={props.autoOpenDiary} startupTab={props.startupTab} onStartupTabConsumed={props.onStartupTabConsumed} onLocalGuest={props.onLocalGuest} />
        </CandidateGuestModeRecoveryBoundary>;
    }
    return <StandaloneKindeAccountEntry {...props} />;
}
