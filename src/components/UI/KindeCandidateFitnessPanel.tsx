import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ACCOUNT_FITNESS_PROTOCOL } from '../../lib/auth/accountFitnessProtocol';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { KindeCandidateFitnessInterruptedError, useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { KindeCandidateBoundaryError } from '../../lib/auth/kindeCandidateClient';
import { CloudReplicaCapacityError, CloudReplicaTransportError } from '../../lib/sync/cloudReplicaTransport';
import { KindeCandidateReplicaRegistryPanel } from './KindeCandidateReplicaRegistryPanel';
import BrandLoadingScreen from './BrandLoadingScreen';
import KindeDiaryLoading from './KindeDiaryLoading';
import { KindeCandidateHome } from '../Home/KindeCandidateHome';
import { KindeCandidateBiometry } from '../Data/KindeCandidateBiometry';
import { KindeCandidateMeasurementTabs } from '../Data/KindeCandidateMeasurements';
import { KindeCandidateSleep } from '../Data/KindeCandidateSleep';
import { KindeCandidateActivity } from '../Data/KindeCandidateActivity';
import { KindeCandidateNutritionMeals } from '../Nutrition/KindeCandidateNutritionMeals';
import { KindeCandidateNutritionPlanning } from '../Nutrition/KindeCandidateNutritionPlanning';
import { KindeCandidateJournalStatus } from './KindeCandidateJournalStatus';
import { KindeCandidateTrainingHistory } from '../Training/KindeCandidateTrainingHistory';
import { KindeCandidateTrainingCycles } from '../Training/KindeCandidateTrainingCycles';
import { KindeCandidateRoutines } from '../Training/KindeCandidateRoutines';
import { KindeCandidateExercises } from '../Training/KindeCandidateExercises';
import { KindeCandidateWorkout } from '../Training/KindeCandidateWorkout';
import type { KindeWorkoutResumeHint } from '../../lib/auth/kindeWorkoutResumeHint';
import { BottomNavContent } from './BottomNavContent';
import type { SettingsSection } from '../Settings/SettingsNavigation';
import { KindeCandidateSettings, type KindeAccountManagementSections } from './KindeCandidateSettings';
import { KindeCandidateCsvPanel } from './KindeCandidateCsvPanel';
import { KindeCandidateSharePanel } from './KindeCandidateSharePanel';
import SubNav from './SubNav';
import { NUTRITION_TABS } from '../Nutrition/nutritionTabs';
import type { NutritionSubTab } from '../../types';
import type { KindeArchiveContinuity } from '../../lib/sync/kindeArchiveContinuity';

type Session = ReturnType<typeof useKindeAccountSession>;
type KindeDiarySection = 'home' | 'training' | 'nutrition' | 'data';
type Section = KindeDiarySection;
const isSection = (value: unknown): value is Section =>
    value === 'home' || value === 'training' || value === 'nutrition' || value === 'data';
const TRAINING_TABS = [
    { id: 'session', label: 'Sessione' },
    { id: 'planning', label: 'Pianificazione' },
    { id: 'routines', label: 'Schede' },
    { id: 'exercises', label: 'Esercizi' },
    { id: 'history', label: 'Storico' },
] as const;
const DATA_TABS = [
    { id: 'measurements', label: 'Misurazioni' },
    { id: 'sleep', label: 'Sonno' },
    { id: 'activity', label: 'Attività' },
    { id: 'biometry', label: 'Biometria' },
    { id: 'history', label: 'Storico' },
] as const;

export type KindeDiaryEntryFailure = 'capacity' | 'rate-limited' | 'archive';
/** Static destinations only: no record IDs, dates, editors or authority. */
export type KindeDiaryNavigation = {
    section: Section;
    trainingTab: typeof TRAINING_TABS[number]['id'];
    nutritionTab: NutritionSubTab;
    lastDiaryTab: Exclude<NutritionSubTab, 'planning'>;
    dataTab: typeof DATA_TABS[number]['id'];
};

/** Account diary is opened only after consent and archive verification. */
export function KindeCandidateFitnessPanel({ session, management, autoOpenDiary = false, startupTab, initialNavigation, initialEntryFailure, onNavigationChange, onPauseAutoOpen, onResumeAutoOpen, continuity, workoutResume }: {
    session: Session;
    management: KindeAccountManagementSections;
    autoOpenDiary?: boolean;
    startupTab?: string | null;
    initialEntryFailure?: KindeDiaryEntryFailure;
    initialNavigation?: KindeDiaryNavigation;
    onNavigationChange?: (navigation: KindeDiaryNavigation) => void;
    onPauseAutoOpen?: (failure?: KindeDiaryEntryFailure) => void;
    onResumeAutoOpen?: () => void;
    continuity?: KindeArchiveContinuity;
    workoutResume?: KindeWorkoutResumeHint;
}) {
    const realm = useKindeCandidateFitnessLifecycle({ session, enabled: !session.busy, continuity });
    const [failed, setFailed] = useState<false | KindeDiaryEntryFailure>(initialEntryFailure ?? false);
    const onlineAccount = ACCOUNT_FITNESS_PROTOCOL === 4;
    const [showReplicaRecovery, setShowReplicaRecovery] = useState(!onlineAccount && initialEntryFailure === 'capacity');
    const mounted = useRef(false);
    const openingInFlight = useRef(false);
    useLayoutEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    const [resumeAfterRetirement, setResumeAfterRetirement] = useState(false);
    const attempted = useRef(false);
    const [openingAttempted, setOpeningAttempted] = useState(false);
    const [section, setSection] = useState<Section>(() => initialNavigation?.section ?? (isSection(startupTab) ? startupTab : 'home'));
    const scrollPositions = useRef(new Map<Section, number>());
    const pendingScroll = useRef<number | null>(null);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [settingsFromDiary, setSettingsFromDiary] = useState(false);
    const [settingsStartSection, setSettingsStartSection] = useState<SettingsSection | null>(null);
    const [trainingTab, setTrainingTab] = useState<typeof TRAINING_TABS[number]['id']>(initialNavigation?.trainingTab ?? 'session');
    const [nutritionTab, setNutritionTab] = useState<NutritionSubTab>(initialNavigation?.nutritionTab ?? 'meals');
    const [lastDiaryTab, setLastDiaryTab] = useState<Exclude<NutritionSubTab, 'planning'>>(initialNavigation?.lastDiaryTab ?? 'meals');
    const [dataTab, setDataTab] = useState<typeof DATA_TABS[number]['id']>(initialNavigation?.dataTab ?? 'measurements');
    const [sleepDate, setSleepDate] = useState<string | null>(null);
    const trainingId = useId();
    const nutritionId = useId();
    const dataId = useId();
    const { phase } = realm.state;
    useEffect(() => {
        if (phase === 'ready') onNavigationChange?.({ section, trainingTab, nutritionTab, lastDiaryTab, dataTab });
    }, [phase, section, trainingTab, nutritionTab, lastDiaryTab, dataTab, onNavigationChange]);
    const showSettings = settingsOpen && (phase === 'ready' || phase === 'closed');
    const changeNutritionTab = (tab: NutritionSubTab) => {
        setNutritionTab(tab);
        if (tab !== 'planning') setLastDiaryTab(tab);
    };
    // Restore only after the new section is committed. A delayed frame from a
    // previous account or suspended realm must not scroll the next surface.
    useLayoutEffect(() => {
        const top = pendingScroll.current;
        pendingScroll.current = null;
        if (top !== null && phase === 'ready') window.scrollTo({ top, behavior: 'instant' });
    }, [phase, section, settingsOpen]);

    const navigateToSection = (tab: Section) => {
        if (!settingsOpen) scrollPositions.current.set(section, window.scrollY);
        pendingScroll.current = scrollPositions.current.get(tab) ?? 0;
        setSettingsOpen(false);
        setSection(tab);
    };
    const navigateFromHome = (target: 'training' | 'training-history' | 'nutrition') => {
        if (target === 'nutrition') {
            changeNutritionTab('meals');
            navigateToSection('nutrition');
        } else {
            setTrainingTab(target === 'training-history' ? 'history' : 'session');
            navigateToSection('training');
        }
    };
    const openSettingsFromDiary = (start: SettingsSection | null = null) => {
        setSettingsStartSection(start);
        scrollPositions.current.set(section, window.scrollY);
        pendingScroll.current = 0;
        setSettingsFromDiary(true);
        setSettingsOpen(true);
    };
    const selectMainSection = (tab: string) => {
        if (session.busy || !isSection(tab)) return;
        if (tab !== section) {
            navigateToSection(tab);
            return;
        }
        if (tab === 'training') setTrainingTab('session');
        if (tab === 'nutrition') changeNutritionTab('meals');
        if (tab === 'data') setDataTab('measurements');
        scrollPositions.current.set(tab, 0);
        if (settingsOpen) {
            pendingScroll.current = 0;
            setSettingsOpen(false);
        } else {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }
    };
    const run = useCallback((action: () => Promise<void>) => {
        if (openingInFlight.current) return;
        openingInFlight.current = true;
        setFailed(false);
        setShowReplicaRecovery(false);
        void action().then(() => {
            openingInFlight.current = false;
        }, error => {
            openingInFlight.current = false;
            if (!mounted.current || error instanceof KindeCandidateFitnessInterruptedError) return;
            const failure: KindeDiaryEntryFailure = !onlineAccount && error instanceof CloudReplicaCapacityError ? 'capacity'
                : (error instanceof KindeCandidateBoundaryError || error instanceof CloudReplicaTransportError)
                    && error.status === 429 ? 'rate-limited' : 'archive';
            setFailed(failure);
            if (failure === 'capacity') setShowReplicaRecovery(true);
            // A real failure must survive a remount even if the realm
            // closes before the next render. An invalidated observation
            // cannot pause the next trusted session.
            onPauseAutoOpen?.(failure);
        });
    }, [onPauseAutoOpen, onlineAccount]);

    // This panel is mounted only behind the verified consent and guest-transfer
    // gates. An automatic opening requests exactly the same fenced readiness as
    // the manual button; it is not permission to expose the previous snapshot.
    useEffect(() => {
        if (!autoOpenDiary || attempted.current || failed || showReplicaRecovery
            || phase !== 'closed' || session.busy || settingsOpen) return;
        let cancelled = false;
        const requestOpen = () => {
            queueMicrotask(() => {
                if (cancelled || attempted.current || document.visibilityState === 'hidden' || !navigator.onLine) return;
                attempted.current = true;
                setOpeningAttempted(true);
                run(realm.open);
            });
        };
        requestOpen();
        window.addEventListener('online', requestOpen);
        document.addEventListener('visibilitychange', requestOpen);
        return () => {
            cancelled = true;
            window.removeEventListener('online', requestOpen);
            document.removeEventListener('visibilitychange', requestOpen);
        };
    }, [autoOpenDiary, failed, showReplicaRecovery, phase, session.busy, settingsOpen, realm.open, run]);

    useEffect(() => {
        if (phase === 'unavailable' && !failed) {
            onPauseAutoOpen?.('archive');
        }
    }, [phase, failed, onPauseAutoOpen]);

    const openDiary = () => {
        if (openingInFlight.current) return;
        if (attempted.current) {
            setSection('home');
            scrollPositions.current.clear();
        }
        attempted.current = true;
        setOpeningAttempted(true);
        onResumeAutoOpen?.();
        setSettingsOpen(false);
        setTrainingTab('session');
        changeNutritionTab('meals');
        setDataTab('measurements');
        setSleepDate(null);
        run(realm.open);
    };
    const closeDiary = () => {
        setFailed(false);
        setShowReplicaRecovery(false);
        attempted.current = true;
        setOpeningAttempted(true);
        onPauseAutoOpen?.();
        setSettingsOpen(false);
        realm.suspend();
    };
    const { suspend: suspendRealm, open: openRealm } = realm;
    const retryDiary = useCallback(() => {
        // A second click must not suspend an already running readiness.
        if (openingInFlight.current) return;
        setResumeAfterRetirement(false);
        attempted.current = true;
        setOpeningAttempted(true);
        onResumeAutoOpen?.();
        // A confirmed save may have lost its refreshed view. Reopen through
        // readiness, not a second invocation of the original DomainOperation.
        suspendRealm();
        run(openRealm);
    }, [onResumeAutoOpen, suspendRealm, openRealm, run]);

    const retirementVerified = () => {
        // Only a verified retirement (or its verified supersession) reaches
        // here. Re-enable the ordinary entry even if a foreground session
        // recheck remounts this panel before it can request readiness.
        setResumeAfterRetirement(true);
        onResumeAutoOpen?.();
    };
    useEffect(() => {
        if (!resumeAfterRetirement || !showReplicaRecovery || session.busy) return;
        let cancelled = false;
        let launched = false;
        const eligible = () => !cancelled && !launched && navigator.onLine
            && document.visibilityState !== 'hidden';
        const resume = () => {
            if (!eligible()) return;
            queueMicrotask(() => {
                if (!eligible()) return;
                launched = true;
                retryDiary();
            });
        };
        resume();
        window.addEventListener('online', resume);
        document.addEventListener('visibilitychange', resume);
        return () => {
            cancelled = true;
            window.removeEventListener('online', resume);
            document.removeEventListener('visibilitychange', resume);
        };
    }, [resumeAfterRetirement, showReplicaRecovery, session.busy, retryDiary]);

    const startingAutomatically = autoOpenDiary && !openingAttempted && !failed;

    // Keep recovery mounted across session.busy: registry actions suspend the
    // realm, but their verified result must survive until the user can retry.
    if (showReplicaRecovery && resumeAfterRetirement) return (
        <section aria-label="Accesso al diario">
            {autoOpenDiary ? <KindeDiaryLoading /> : navigator.onLine
                ? <BrandLoadingScreen variant="content" label="Apertura del diario in corso" />
                : <p role="status">Registrazione ritirata. Il diario si aprirà quando tornerà la connessione.</p>}
        </section>
    );
    if (showReplicaRecovery) return (
        <section aria-label="Accesso al diario">
            {failed === 'capacity' ? <p role="alert">Nell’ultimo tentativo hai raggiunto il limite di cinque registrazioni. Rimuovi quella che non utilizzi più. Se hai già liberato un posto, riapri il diario.</p>
                : <p>Controlla le registrazioni del tuo account. Un archivio non verificato non dimostra che il limite sia stato raggiunto.</p>}
            <KindeCandidateReplicaRegistryPanel session={session} entryRecovery onRetirementVerified={retirementVerified} />
            <button type="button" className="btn btn-primary" disabled={session.busy} onClick={retryDiary}>Riapri il diario</button>
            <button type="button" className="btn" disabled={session.busy} onClick={() => {
                setShowReplicaRecovery(false);
                setFailed(false);
                closeDiary();
                setSettingsOpen(true);
            }}>Torna alla gestione account</button>
        </section>
    );
    const appVisible = phase === 'ready' || showSettings;
    return (
        <section id={appVisible ? 'app-container' : undefined}
            className={appVisible ? 'kinde-candidate-app' : undefined} aria-label="Archivio account cifrato">
            {phase === 'closed' ? (
                !showSettings && (startingAutomatically ? <KindeDiaryLoading /> : <div className="account-diary-entry">
                        {!failed && <p>Apri il diario per consultare i tuoi dati e registrare i progressi.</p>}
                        <button type="button" className="btn btn-primary" disabled={session.busy}
                            onClick={failed ? retryDiary : openDiary}>{failed ? 'Riapri il diario' : 'Apri archivio account'}</button>
                        <button type="button" className="btn" disabled={session.busy}
                            onClick={() => { setSettingsStartSection(null); setSettingsFromDiary(false); setSettingsOpen(true); }}>Apri impostazioni</button>
                </div>)
            ) : (
                <>
                    {phase === 'opening' && (autoOpenDiary ? <KindeDiaryLoading /> : <BrandLoadingScreen variant="content" label="Verifica dell’archivio in corso" />)}
                    {phase === 'suspended' && (autoOpenDiary ? <KindeDiaryLoading /> : <button type="button" className="btn btn-primary"
                        disabled={session.busy} onClick={retryDiary}>Riapri il diario</button>)}
                    {phase === 'recheck-required' && (
                        <button type="button" className="btn btn-primary" onClick={() => run(realm.recheck)}>
                            Verifica salvataggio
                        </button>
                    )}
                    {(phase === 'refresh-required' || phase === 'unavailable') && <button type="button" className="btn btn-primary"
                        disabled={session.busy} onClick={retryDiary}>Riapri il diario</button>}
                    {phase !== 'opening' && phase !== 'ready' && phase !== 'suspended' && (
                        <button type="button" className="btn" disabled={session.busy} onClick={() => {
                            setFailed(false);
                            closeDiary();
                        }}>Torna alla gestione account</button>
                    )}
                    <KindeCandidateJournalStatus state={realm.state} />
                    {phase === 'ready' && (
                        <div>
                            <div className="kinde-candidate-app-content" style={{ display: settingsOpen ? 'none' : 'block' }}>
                                <div style={{ display: section === 'home' ? 'block' : 'none' }}>
                                    {onlineAccount && !!realm.state.snapshot.recoveryCount && <div role="status">
                                        <p>Ci sono modifiche precedenti da verificare. I dati attuali sono al sicuro.</p>
                                        <button type="button" className="btn" onClick={() => openSettingsFromDiary('data')}>Recupera modifiche</button>
                                    </div>}
                                    <KindeCandidateHome realm={realm} isActive={!settingsOpen && section === 'home'}
                                        onNavigate={navigateFromHome} onOpenSettings={() => openSettingsFromDiary()} />
                                </div>
                            </div>
                        </div>
                    )}
                    {(phase === 'ready' || phase === 'opening' || phase === 'recheck-required') && <>
                        {/* Preserve device drafts and nested tabs during receipt recheck,
                            but unmount editors on explicit archive closure. */}
                        <div id="view-training" className="kinde-candidate-app-content view-section active" role="group" aria-label="Sezione allenamento account"
                            style={{ display: phase === 'ready' && !settingsOpen && section === 'training' ? 'block' : 'none' }}>
                            {phase === 'ready' && <SubNav id={trainingId} label="Sotto-menu Allenamento account"
                                items={TRAINING_TABS} value={trainingTab} onChange={setTrainingTab} />}
                            <div id={`${trainingId}-panel-session`} role="tabpanel" aria-labelledby={`${trainingId}-tab-session`}
                                style={{ display: phase === 'ready' && trainingTab === 'session' ? 'block' : 'none' }}>
                                <KindeCandidateWorkout realm={realm} resumeHint={workoutResume} onNavigateToPlanning={() => setTrainingTab('planning')}
                                    isActive={phase === 'ready' && !settingsOpen && section === 'training' && trainingTab === 'session'}
                                    onNavigateHome={() => navigateToSection('home')} />
                            </div>
                            {phase === 'ready' && <>
                                <div id={`${trainingId}-panel-planning`} role="tabpanel" aria-labelledby={`${trainingId}-tab-planning`}
                                    style={{ display: trainingTab === 'planning' ? 'block' : 'none' }}><KindeCandidateTrainingCycles realm={realm} onOpenSession={() => setTrainingTab('session')} /></div>
                                <div id={`${trainingId}-panel-routines`} role="tabpanel" aria-labelledby={`${trainingId}-tab-routines`}
                                    style={{ display: trainingTab === 'routines' ? 'block' : 'none' }}><KindeCandidateRoutines realm={realm} /></div>
                                <div id={`${trainingId}-panel-exercises`} role="tabpanel" aria-labelledby={`${trainingId}-tab-exercises`}
                                    style={{ display: trainingTab === 'exercises' ? 'block' : 'none' }}><KindeCandidateExercises realm={realm} /></div>
                                <div id={`${trainingId}-panel-history`} role="tabpanel" aria-labelledby={`${trainingId}-tab-history`}
                                    style={{ display: trainingTab === 'history' ? 'block' : 'none' }}><KindeCandidateTrainingHistory realm={realm} isActive={!settingsOpen && section === 'training' && trainingTab === 'history'} /></div>
                            </>}
                        </div>
                        <div id="view-nutrition" className="kinde-candidate-app-content view-section active tracking-view" role="group" aria-label="Sezione nutrizione account"
                            style={{ display: phase === 'ready' && !settingsOpen && section === 'nutrition' ? 'block' : 'none' }}>
                            {phase === 'ready' && <SubNav id={nutritionId} label="Sotto-menu Nutrizione account"
                                items={NUTRITION_TABS} value={nutritionTab} onChange={changeNutritionTab} />}
                            <div id={`${nutritionId}-panel-${lastDiaryTab}`} role="tabpanel" aria-labelledby={`${nutritionId}-tab-${lastDiaryTab}`}
                                style={{ display: phase === 'ready' && nutritionTab !== 'planning' ? 'block' : 'none' }}>
                                <KindeCandidateNutritionMeals realm={realm} tab={lastDiaryTab} diaryId={nutritionId}
                                    isActive={!settingsOpen && section === 'nutrition' && nutritionTab !== 'planning'}
                                    onSelectMeals={() => changeNutritionTab('meals')}
                                    onSelectArchive={() => changeNutritionTab('archive')} />
                            </div>
                            {(phase === 'ready' || (onlineAccount && (phase === 'opening' || phase === 'recheck-required'))) && <div id={`${nutritionId}-panel-planning`} role="tabpanel"
                                aria-labelledby={`${nutritionId}-tab-planning`} className="nutrition-sub-view active"
                                style={{ display: phase === 'ready' && nutritionTab === 'planning' ? 'block' : 'none' }}>
                                <KindeCandidateNutritionPlanning realm={realm} isActive={!settingsOpen && section === 'nutrition' && nutritionTab === 'planning'} />
                            </div>}
                        </div>
                        <div id="view-data" className="kinde-candidate-app-content view-section active" role="group" aria-label="Sezione dati account"
                            style={{ display: phase === 'ready' && !settingsOpen && section === 'data' ? 'block' : 'none' }}>
                            {phase === 'ready' && <SubNav id={dataId} label="Sotto-menu Dati account"
                                items={DATA_TABS} value={dataTab} onChange={setDataTab} />}
                            {phase === 'ready' && <>
                                <KindeCandidateMeasurementTabs realm={realm} dataId={dataId} activeTab={dataTab}
                                    isActive={!settingsOpen && section === 'data'}
                                    onSelectMeasurements={() => setDataTab('measurements')} onSelectHistory={() => setDataTab('history')}
                                    onSelectSleepDate={setSleepDate} onOpenBiometry={() => setDataTab('biometry')} />
                                <div id={`${dataId}-panel-sleep`} role="tabpanel" className="data-sub-view active" aria-labelledby={`${dataId}-tab-sleep`}
                                    style={{ display: dataTab === 'sleep' ? 'block' : 'none' }}><KindeCandidateSleep realm={realm} chosenDate={sleepDate} onChooseDate={setSleepDate} /></div>
                            </>}
                            <div id={`${dataId}-panel-activity`} role="tabpanel" className="data-sub-view active" aria-labelledby={`${dataId}-tab-activity`}
                                style={{ display: phase === 'ready' && dataTab === 'activity' ? 'block' : 'none' }}><KindeCandidateActivity realm={realm} /></div>
                            <div id={`${dataId}-panel-biometry`} role="tabpanel" className="data-sub-view active" aria-labelledby={`${dataId}-tab-biometry`}
                                style={{ display: phase === 'ready' && dataTab === 'biometry' ? 'block' : 'none' }}><KindeCandidateBiometry realm={realm} isActive={!settingsOpen && section === 'data' && dataTab === 'biometry'} /></div>
                        </div>
                    </>}
                    {phase === 'ready' && <BottomNavContent
                        activeTab={settingsOpen ? 'home' : section}
                        setActiveTab={selectMainSection}
                        hasNutritionConflict={!!realm.state.snapshot.data.pendingConflicts?.nutritionPlanning} />}
                </>
            )}
            {/* Account operations close the fitness realm while they work.
                Keep the settings subtree mounted so the operation can present its result. */}
            {showSettings && (
                <div>
                    <div className="kinde-candidate-app-content">
                        <KindeCandidateSettings management={management} busy={session.busy} initialSection={settingsStartSection}
                            shareExport={phase === 'ready' && <KindeCandidateSharePanel realm={realm} busy={session.busy} />}
                            dataExports={phase === 'ready' && <KindeCandidateCsvPanel realm={realm} busy={session.busy} />}
                            onBack={() => {
                                if (phase === 'closed' && autoOpenDiary && settingsFromDiary && !session.busy) openDiary();
                                else {
                                    if (phase === 'ready') pendingScroll.current = scrollPositions.current.get(section) ?? 0;
                                    setSettingsOpen(false);
                                }
                            }}
                            returnToDiary={autoOpenDiary && settingsFromDiary}
                            onCloseArchive={phase === 'ready' ? closeDiary : undefined}
                            onLogout={session.logout} />
                    </div>
                </div>
            )}
            {(failed || phase === 'unavailable') && (
                <>
                    <p role="alert">{failed === 'rate-limited'
                        ? 'Troppe richieste di verifica. Attendi prima di riprovare ad aprire il diario.'
                        : 'Impossibile verificare l’archivio. Riprova dopo aver verificato la sessione.'}</p>
                    {onlineAccount ? <button type="button" className="btn" disabled={session.busy} onClick={() => {
                        closeDiary();
                        setSettingsStartSection('data');
                        setSettingsFromDiary(false);
                        setSettingsOpen(true);
                    }}>Apri impostazioni e recupero</button> : <button type="button" className="btn" disabled={session.busy} onClick={() => setShowReplicaRecovery(true)}>Gestisci registrazioni di sincronizzazione</button>}
                </>
            )}
        </section>
    );
}
