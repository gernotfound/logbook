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
import { useOnline } from '../../hooks/useOnline';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { KindeInitialConsentForm } from './KindeInitialConsentForm';
import { readBrowserValueStrict } from '../../lib/sync/browserStorage';
import type { KindeDiaryEntryFailure } from './KindeCandidateFitnessPanel';
import { readDiaryRoute, writeDiaryRoute, type DiaryRoute, type KindeDiaryNavigation } from '../../lib/reloadNavigation';
import KindeDiaryLoading from './KindeDiaryLoading';
import { KindeInviteGate } from './KindeInviteGate';
import { consumeInviteRefusal, hasEnteredInvite, readInviteRefusal } from '../../lib/auth/inviteAccess';
import type { KindeWorkoutHost, KindeWorkoutStatus } from '../Training/KindeWorkoutSession';
const KindeCandidateWithdrawalPanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateWithdrawalPanel')).KindeCandidateWithdrawalPanel }));
const KindeCandidateAccountDeletionPanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateAccountDeletionPanel')).KindeCandidateAccountDeletionPanel }));
const KindeCandidateShareImportPanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateShareImportPanel')).KindeCandidateShareImportPanel }));
const KindeCandidateRightsPanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateRightsPanel')).KindeCandidateRightsPanel }));
const KindeWorkoutSession = lazy(async () =>
    ({ default: (await import('../Training/KindeWorkoutSession')).KindeWorkoutSession }));
const KindeCandidateFitnessPanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateFitnessPanel')).KindeCandidateFitnessPanel }));
const KindeCandidateGuestImportProgressGate = lazy(async () =>
    ({ default: (await import('./KindeCandidateGuestImportProgressGate')).KindeCandidateGuestImportProgressGate }));
const KindeCandidateGuestModeRecoveryPanel = lazy(async () =>
    ({ default: (await import('./KindeCandidateGuestModeRecoveryPanel')).KindeCandidateGuestModeRecoveryPanel }));

type Phase = ReturnType<typeof useKindeAccountSession>['view']['phase'];

/** A workout that kept the screen while the diary was verified stays on it. */
const WORKOUT_NAVIGATION: KindeDiaryNavigation = {
    section: 'training', trainingTab: 'session', nutritionTab: 'meals', lastDiaryTab: 'meals', dataTab: 'measurements', settings: null,
};

const copy: Record<Exclude<Phase, 'checking' | 'signed-out' | 'consent-required' | 'guest-blocked'>, string> = {
    'email-unverified': 'Verifica il tuo indirizzo email tramite Kinde prima di accedere ai dati.',
    'identity-verified': 'Sessione Kinde verificata. L’accesso ai dati, il consenso e la sincronizzazione restano disabilitati fino al collaudo completo.',
    'consent-confirmed': 'Identità e consenso verificati. Il diario non è disponibile in questa modalità.',
    'legal-update-required': 'Il diario si riapre dopo la conferma dei nuovi testi.',
    'consent-suspended': 'Il consenso è revocato o la cancellazione è in corso. Le funzioni fitness sono sospese.',
    'withdrawal-pending': 'La revoca è salvata sul dispositivo, ma lo stato cloud non è ancora verificabile. Le funzioni fitness restano sospese.',
    unavailable: 'Impossibile verificare la sessione in modo sicuro. Nessun dato è stato sbloccato.',
};


/**
 * Identity-only mode does not contact consent or fitness APIs.
 * The public fitness entry verifies access before opening a vault.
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

/** Identity-only and fitness modes share the same presentation. */
function KindeAccountEntryView({
    identityOnly = false, candidateMode, candidateActivityEnabled = false,
    candidateLifecycleEnabled = false, autoOpenDiary = false, startupTab, onStartupTabConsumed, onLocalGuest, session,
}: Pick<EntryProps, 'identityOnly' | 'candidateMode' | 'candidateActivityEnabled' | 'candidateLifecycleEnabled' | 'autoOpenDiary' | 'startupTab' | 'onStartupTabConsumed' | 'onLocalGuest'> & { session: Session }) {
    const { view, busy, retry, signIn, enterGuest, acceptConsent, logout } = session;
    const { phase } = view;
    const online = useOnline();
    const [inviteRefusal] = useState(readInviteRefusal);
    const [invited, setInvited] = useState(() => inviteRefusal === null && hasEnteredInvite());
    useEffect(() => { if (inviteRefusal !== null) consumeInviteRefusal(); }, [inviteRefusal]);
    const [workoutHost, setWorkoutHost] = useState<KindeWorkoutHost | null>(null);
    const [workout, setWorkout] = useState<KindeWorkoutStatus>({ running: null, standalone: false });
    const updateWorkout = useCallback((next: KindeWorkoutStatus) => setWorkout(previous =>
        previous.running === next.running && previous.standalone === next.standalone ? previous : next), []);
    const [authMode, setAuthMode] = useState<'login' | 'register'>(inviteRefusal === null ? 'login' : 'register');
    const title = useRef<HTMLHeadingElement>(null);
    const stepChanged = useRef(false);
    const openStep = (step: 'login' | 'register') => {
        stepChanged.current = true;
        setAuthMode(step);
        setConfirmedAdultForRegistration(false);
    };
    // The pressed button leaves the page with its step: focus moves to the new title.
    useEffect(() => {
        if (!stepChanged.current) return;
        stepChanged.current = false;
        title.current?.focus();
    }, [authMode]);
    // Only a new account needs a code: login and guest entry never ask for one.
    const inviteRequired = phase === 'signed-out' && authMode === 'register' && !invited;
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
    // Only fixed navigation IDs survive a discarded realm or a reload. Never
    // retain a selected health record, editor, confirmation, draft or permission
    // here. An explicit shortcut wins over the page left before the reload.
    const [diaryRoute, setDiaryRoute] = useState<DiaryRoute | null>(() => startupTab ? null : readDiaryRoute());
    useEffect(() => writeDiaryRoute(diaryRoute), [diaryRoute]);
    // A running workout takes the screen first unless another page was reloaded.
    const [reloadedElsewhere] = useState(() => diaryRoute !== null && (diaryRoute.navigation.settings !== null
        || diaryRoute.navigation.section !== 'training' || diaryRoute.navigation.trainingTab !== 'session'));
    const rememberNavigation = useCallback((navigation: KindeDiaryNavigation) => {
        if (!diaryScope) return;
        consumeStartupDestination();
        setDiaryRoute(previous => previous?.scope === diaryScope
            && previous.navigation.section === navigation.section
            && previous.navigation.trainingTab === navigation.trainingTab
            && previous.navigation.nutritionTab === navigation.nutritionTab
            && previous.navigation.lastDiaryTab === navigation.lastDiaryTab
            && previous.navigation.dataTab === navigation.dataTab
            && previous.navigation.settings === navigation.settings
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
        if (!diaryScope) return;
        const reason = failure ?? 'paused';
        setDiaryBlock(previous => previous?.scope === diaryScope && previous.reason === reason
            ? previous : { scope: diaryScope, reason });
    }, [diaryScope]);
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
    const shareImportPanel = <Suspense fallback={<p role="status">Caricamento importazione…</p>}>
        <KindeCandidateShareImportPanel session={session} />
    </Suspense>;
    const management = {
        account: null,
        accountDeletion,
        privacy: candidateLifecycleEnabled
            ? <Suspense fallback={<p role="status">Caricamento dei diritti account…</p>}>
                <KindeCandidateWithdrawalPanel session={session} />
            </Suspense>
            : <KindeCandidateBackupPanel session={session} />,
        data: <>
            <div className="settings-detail-card"><KindeCandidateBackupPanel session={session} purpose="personal" /></div>
            <div className="settings-detail-card">{shareImportPanel}</div>
        </>,
    };
    const managementPanels = <>{accountDeletion}{management.privacy}{shareImportPanel}</>;

    const guestEntry = onLocalGuest && (
        <>
            <div className="auth-entry-divider" aria-hidden="true">oppure</div>
            <button type="button" className="btn auth-guest-action" disabled={busy}
                onClick={() => { void enterGuest(onLocalGuest); }}>
                <span>Continua senza account</span>
                <span className="auth-guest-action__detail">I dati saranno salvati solo sul dispositivo.</span>
            </button>
        </>
    );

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
            className={`auth-login-card ui-login-box-1${phase === 'signed-out' ? ' auth-login-card--signed-out' : ''}${workout.standalone ? ' auth-login-card--workout' : ''}`}
            data-fitness-ready={showFitnessEntry ? 'true' : undefined}
            aria-labelledby={titleId}>
            {candidateEnabled && candidateMode === 'fitness' && !fitnessLifecycleMissing && <Suspense fallback={null}>
                <KindeWorkoutSession phase={phase} host={workoutHost} busy={busy} onStatus={updateWorkout}
                    startOnWorkout={autoOpenDiary && startupTab !== 'nutrition' && !reloadedElsewhere} onRetry={() => { resumeDiary(); void retry(); }} />
            </Suspense>}
            <h2 id={titleId} ref={title} tabIndex={-1}>{phase !== 'signed-out' ? 'Il tuo account'
                : authMode === 'login' ? 'Il tuo diario fitness' : 'Crea un account'}</h2>
            {phase === 'checking' && (ordinaryDiaryEntry
                ? <KindeDiaryLoading />
                : <p role="status">Verifica della sessione…</p>)}
            {phase === 'guest-blocked' && (
                <p role="alert">È presente un archivio ospite. Il trasferimento verso Kinde non è ancora abilitato: i tuoi dati locali sono conservati. Resta nella modalità locale.</p>
            )}
            {phase === 'signed-out' && (
                <>
                    {view.phase === 'signed-out' && (view.accountCopy === 'removed'
                        ? <p role="status">Sei uscito. I dati dell’account sono stati eliminati da questo dispositivo.</p>
                        : view.accountCopy === 'still-here'
                            ? <p role="alert">Sei uscito, ma i dati dell’account sono ancora su questo dispositivo. Ricarica l’app per completare l’eliminazione.</p>
                            : view.sessionEnded && <p role="status">La sessione è terminata. Accedi nuovamente per continuare.</p>)}
                    {authMode === 'login' && <p className="auth-entry-intro">Allenamenti, alimentazione e progressi, in un unico posto.</p>}
                    {/* The refused credentials already exist: signing in with them completes the account. */}
                    {authMode === 'login' && inviteRefusal === 'non-associato' && invited
                        && <p role="status">Codice accettato. Per completare la creazione premi «Accedi al tuo account» e usa le stesse credenziali.</p>}
                    {inviteRequired ? (
                        <KindeInviteGate refusal={inviteRefusal} onAccepted={() => {
                            setInvited(true);
                            // Kinde already knows this person: a login completes the account.
                            if (inviteRefusal === 'non-associato') openStep('login');
                        }} />
                    ) : <>
                        <p className="auth-method-description">{authMode === 'login'
                            ? 'Accedi o crea un account con email e password oppure con Google.'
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
                                // Kinde still remembers the refused identity: without a code
                                // for it, the only useful login is with another one.
                                const otherAccount = authMode === 'login' && inviteRefusal === 'non-associato' && !invited;
                                void signIn(otherAccount ? 'other-account' : authMode, shortcut);
                            }}>
                            {authMode === 'login' ? 'Accedi al tuo account' : 'Crea account'}
                        </button>
                        {authMode === 'login' && <button type="button" className="btn" disabled={busy}
                            onClick={() => openStep('register')}>Crea un account</button>}
                        <p className="auth-provider-note">Le credenziali vengono gestite dal fornitore di autenticazione, non da TheLogBook.</p>
                    </>}
                    {authMode === 'register' && <button type="button" className="btn" disabled={busy}
                        onClick={() => openStep('login')}>Torna indietro</button>}
                    {guestEntry}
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
                        : phase === 'unavailable' && !online
                            ? 'Manca la connessione: l’account non è raggiungibile. Riprova quando torna la rete.'
                            : showFitnessEntry ? 'Identità e consenso verificati.' : copy[phase]}</p>
                )}
            {candidateEnabled && phase === 'consent-confirmed' && 'principal' in view && (
                <div key={String(view.generation) + ':' + view.principal.uid + ':'
                    + String(view.principal.fenceEpoch) + ':' + String(view.principal.healthConsentRevision)}>
                    {showFitnessEntry ? (
                        <Suspense fallback={ordinaryDiaryEntry ? <KindeDiaryLoading /> : <p role="status">Controllo trasferimento ospite…</p>}>
                            <KindeCandidateGuestImportProgressGate session={session} management={managementPanels} ordinaryEntry={ordinaryDiaryEntry}>
                                <KindeCandidateFitnessPanel session={session} management={management}
                                    onWorkoutHost={setWorkoutHost} runningWorkout={workout.running}
                                    startupTab={startupDestination}
                                    initialNavigation={workout.running && workout.standalone ? WORKOUT_NAVIGATION
                                        : diaryRoute?.scope === diaryScope ? diaryRoute?.navigation : undefined}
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
                    ) : managementPanels}
                </div>
            )}
            {candidateEnabled && candidateLifecycleEnabled
                && (phase === 'email-unverified' || phase === 'legal-update-required') && 'principal' in view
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
                && 'principal' in view
                && (isActiveConsentRevision(view.principal.healthConsentRevision)
                    || isTerminalConsentRevision(view.principal.healthConsentRevision)) && (
                    <KindeRenewedConsentOffer key={view.generation} busy={busy}
                        terminal={isTerminalConsentRevision(view.principal.healthConsentRevision)}
                        generation={view.generation} onAccept={acceptConsent} />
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
                    {view.signOutUnconfirmed && <p role="alert">L’uscita non è confermata: i dati dell’account sono ancora su questo dispositivo. Riprova con la connessione attiva; se il diario si riapre, premi di nuovo «Esci».</p>}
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
                            <p>Funziona anche senza rete e non apre nessun account.</p>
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

/** Re-grant stays behind a button and never bypasses unfinished health erasure. */
function KindeRenewedConsentOffer({ busy, terminal, generation, onAccept }: {
    busy: boolean;
    terminal: boolean;
    generation: number;
    onAccept: Session['acceptConsent'];
}) {
    const [requested, setRequested] = useState(false);
    return (
        <section aria-label="Ridai il consenso sanitario">
            {(!requested || !terminal) && (
                <button type="button" className="btn" disabled={busy}
                    onClick={() => setRequested(true)}>
                    Ridai il consenso sanitario
                </button>
            )}
            {requested && !terminal && (
                <p role="status">Puoi ridare il consenso quando la cancellazione dei dati sanitari è completata. I dati precedenti non saranno ripristinati.</p>
            )}
            {requested && terminal && (
                <section aria-label="Nuovo consenso sanitario">
                    <h2>Riattiva le funzioni fitness</h2>
                    <p>I dati della precedente generazione sono stati cancellati. Un nuovo consenso richiede un nuovo accesso e la preparazione dell’archivio. I dati precedenti non saranno reimportati.</p>
                    <KindeInitialConsentForm key={generation} busy={busy} onAccept={onAccept} />
                </section>
            )}
        </section>
    );
}

/** This guest recovery route is only useful while Kinde is unavailable or
 * its account fitness consent is not active. A consent-confirmed account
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
