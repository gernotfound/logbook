import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { KindeCandidateFitnessInterruptedError, useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { KindeCandidateBoundaryError } from '../../lib/auth/kindeCandidateClient';
import BrandLoadingScreen from './BrandLoadingScreen';
import KindeDiaryLoading from './KindeDiaryLoading';
import { KindeCandidateJournalStatus } from './KindeCandidateJournalStatus';
import type { KindeWorkoutHost, KindeWorkoutStatus } from '../Training/KindeWorkoutSession';
import BottomNav from './BottomNav';
import type { SettingsSection } from '../Settings/SettingsNavigation';
import { KindeCandidateSettings, type KindeAccountManagementSections } from './KindeCandidateSettings';
import { KindeCandidateCsvPanel } from './KindeCandidateCsvPanel';
import { KindeCandidateSharePanel } from './KindeCandidateSharePanel';
import SubNav from './SubNav';
import { NUTRITION_TABS } from '../Nutrition/nutritionTabs';
import type { NutritionSubTab } from '../../types';
import type { KindeDiaryNavigation } from '../../lib/reloadNavigation';

// Diary sections stay in separate chunks, like the guest views. First-visit
// mounting is unchanged. Chunks warm while the archive is already showing its
// existing wait screen. A late module must not paint BrandLoadingScreen: that
// overlay is position:fixed and html:has(.brand-loading-screen) locks scrolling
// even from a hidden section.
const loadKindeCandidateHome = () => import('../Home/KindeCandidateHome');
const loadKindeCandidateBiometry = () => import('../Data/KindeCandidateBiometry');
const loadKindeCandidateMeasurements = () => import('../Data/KindeCandidateMeasurements');
const loadKindeCandidateSleep = () => import('../Data/KindeCandidateSleep');
const loadKindeCandidateActivity = () => import('../Data/KindeCandidateActivity');
const loadKindeCandidateNutritionMeals = () => import('../Nutrition/KindeCandidateNutritionMeals');
const loadKindeCandidateNutritionPlanning = () => import('../Nutrition/KindeCandidateNutritionPlanning');
const loadKindeCandidateTrainingHistory = () => import('../Training/KindeCandidateTrainingHistory');
const loadKindeCandidateTrainingCycles = () => import('../Training/KindeCandidateTrainingCycles');
const loadKindeCandidateRoutines = () => import('../Training/KindeCandidateRoutines');
const loadKindeCandidateExercises = () => import('../Training/KindeCandidateExercises');

const KindeCandidateHome = lazy(async () => ({ default: (await loadKindeCandidateHome()).KindeCandidateHome }));
const KindeCandidateBiometry = lazy(async () => ({ default: (await loadKindeCandidateBiometry()).KindeCandidateBiometry }));
const KindeCandidateMeasurementTabs = lazy(async () => ({ default: (await loadKindeCandidateMeasurements()).KindeCandidateMeasurementTabs }));
const KindeCandidateSleep = lazy(async () => ({ default: (await loadKindeCandidateSleep()).KindeCandidateSleep }));
const KindeCandidateActivity = lazy(async () => ({ default: (await loadKindeCandidateActivity()).KindeCandidateActivity }));
const KindeCandidateNutritionMeals = lazy(async () => ({ default: (await loadKindeCandidateNutritionMeals()).KindeCandidateNutritionMeals }));
const KindeCandidateNutritionPlanning = lazy(async () => ({ default: (await loadKindeCandidateNutritionPlanning()).KindeCandidateNutritionPlanning }));
const KindeCandidateTrainingHistory = lazy(async () => ({ default: (await loadKindeCandidateTrainingHistory()).KindeCandidateTrainingHistory }));
const KindeCandidateTrainingCycles = lazy(async () => ({ default: (await loadKindeCandidateTrainingCycles()).KindeCandidateTrainingCycles }));
const KindeCandidateRoutines = lazy(async () => ({ default: (await loadKindeCandidateRoutines()).KindeCandidateRoutines }));
const KindeCandidateExercises = lazy(async () => ({ default: (await loadKindeCandidateExercises()).KindeCandidateExercises }));

const ACCOUNT_SECTION_LOADERS = {
    home: loadKindeCandidateHome,
    'training-planning': loadKindeCandidateTrainingCycles,
    'training-routines': loadKindeCandidateRoutines,
    'training-exercises': loadKindeCandidateExercises,
    'training-history': loadKindeCandidateTrainingHistory,
    'nutrition-meals': loadKindeCandidateNutritionMeals,
    'nutrition-planning': loadKindeCandidateNutritionPlanning,
    'data-measurements': loadKindeCandidateMeasurements,
    'data-sleep': loadKindeCandidateSleep,
    'data-activity': loadKindeCandidateActivity,
    'data-biometry': loadKindeCandidateBiometry,
} as const;
type AccountSectionChunk = keyof typeof ACCOUNT_SECTION_LOADERS;

/** Re-applies a pending section scroll after the visible lazy chunk commits. */
function DiarySectionScrollRestore({ pendingScrollRef, phase, active }: {
    pendingScrollRef: RefObject<number | null>;
    phase: string;
    active: boolean;
}) {
    useLayoutEffect(() => {
        // Hidden sections stay mounted after the first visit, so a late hidden
        // chunk must not consume the restore that belongs to the visible section.
        if (!active) return;
        const top = pendingScrollRef.current;
        if (top === null || phase !== 'ready') return;
        pendingScrollRef.current = null;
        window.scrollTo({ top, behavior: 'instant' });
    }, [active, pendingScrollRef, phase]);
    return null;
}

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

function visibleAccountSectionChunk(
    section: Section,
    trainingTab: typeof TRAINING_TABS[number]['id'],
    nutritionTab: NutritionSubTab,
    dataTab: typeof DATA_TABS[number]['id'],
): AccountSectionChunk | null {
    if (section === 'home') return 'home';
    if (section === 'training') {
        if (trainingTab === 'planning') return 'training-planning';
        if (trainingTab === 'routines') return 'training-routines';
        if (trainingTab === 'exercises') return 'training-exercises';
        if (trainingTab === 'history') return 'training-history';
        return null;
    }
    if (section === 'nutrition') return nutritionTab === 'planning' ? 'nutrition-planning' : 'nutrition-meals';
    if (dataTab === 'sleep') return 'data-sleep';
    if (dataTab === 'activity') return 'data-activity';
    if (dataTab === 'biometry') return 'data-biometry';
    return 'data-measurements';
}

export type KindeDiaryEntryFailure = 'rate-limited' | 'archive';

/** Account diary is opened only after consent and archive verification. */
export function KindeCandidateFitnessPanel({ session, management, autoOpenDiary = false, startupTab, initialNavigation, initialEntryFailure, onNavigationChange, onPauseAutoOpen, onResumeAutoOpen, onWorkoutHost, runningWorkout }: {
    session: Session;
    management: KindeAccountManagementSections;
    autoOpenDiary?: boolean;
    startupTab?: string | null;
    initialEntryFailure?: KindeDiaryEntryFailure;
    initialNavigation?: KindeDiaryNavigation;
    onNavigationChange?: (navigation: KindeDiaryNavigation) => void;
    onPauseAutoOpen?: (failure?: KindeDiaryEntryFailure) => void;
    onResumeAutoOpen?: () => void;
    /** The session outlives this panel: here it only finds its place and the verified diary. */
    onWorkoutHost?: (host: KindeWorkoutHost | null) => void;
    runningWorkout?: KindeWorkoutStatus['running'];
}) {
    const realm = useKindeCandidateFitnessLifecycle({ session, enabled: !session.busy });
    const [failed, setFailed] = useState<false | KindeDiaryEntryFailure>(initialEntryFailure ?? false);
    const mounted = useRef(false);
    const openingInFlight = useRef(false);
    useLayoutEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    const attempted = useRef(false);
    const [openingAttempted, setOpeningAttempted] = useState(false);
    const [section, setSection] = useState<Section>(() => initialNavigation?.section ?? (isSection(startupTab) ? startupTab : 'home'));
    // Keep-alive like the guest diary: mount a main section on first visit, then
    // leave it mounted so encrypted drafts and nested editors survive tab changes.
    const [visitedSections, setVisitedSections] = useState<ReadonlySet<Section>>(() => new Set([section]));
    const scrollPositions = useRef(new Map<Section, number>());
    const pendingScrollRef = useRef<number | null>(null);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [settingsFromDiary, setSettingsFromDiary] = useState(false);
    const [settingsStartSection, setSettingsStartSection] = useState<SettingsSection | null>(null);
    // Reopened with the diary, never before it is verified.
    const [settingsToRestore, setSettingsToRestore] = useState(initialNavigation?.settings ?? null);
    const [trainingTab, setTrainingTab] = useState<typeof TRAINING_TABS[number]['id']>(initialNavigation?.trainingTab ?? 'session');
    const [nutritionTab, setNutritionTab] = useState<NutritionSubTab>(initialNavigation?.nutritionTab ?? 'meals');
    const [lastDiaryTab, setLastDiaryTab] = useState<Exclude<NutritionSubTab, 'planning'>>(initialNavigation?.lastDiaryTab ?? 'meals');
    const [dataTab, setDataTab] = useState<typeof DATA_TABS[number]['id']>(initialNavigation?.dataTab ?? 'measurements');
    const [loadedSectionChunks, setLoadedSectionChunks] = useState<ReadonlySet<AccountSectionChunk>>(() => new Set());
    const [measurementDate, setMeasurementDate] = useState<string | null>(null);
    const [sleepDate, setSleepDate] = useState<string | null>(null);
    const trainingId = useId();
    const nutritionId = useId();
    const dataId = useId();
    const { phase } = realm.state;
    // The page stays in place during a save, but nothing on it can be edited or sent twice.
    const saving = realm.state.phase === 'ready' && !!realm.state.saving;
    const diaryKeepAlive = phase === 'ready' || phase === 'opening' || phase === 'recheck-required';
    if (!diaryKeepAlive) {
        // Explicit closure and other realm exits unmount editors. The next opening
        // remounts only the section that will actually be shown.
        if (visitedSections.size !== 1 || !visitedSections.has(section)) {
            setVisitedSections(new Set([section]));
        }
    } else if (!visitedSections.has(section)) {
        setVisitedSections(new Set([...visitedSections, section]));
    }
    const sectionMounted = (id: Section) => visitedSections.has(id);
    if (phase === 'ready' && settingsToRestore) {
        setSettingsToRestore(null);
        setSettingsStartSection(settingsToRestore === 'menu' ? null : settingsToRestore);
        setSettingsFromDiary(true);
        setSettingsOpen(true);
    }
    const settings = settingsOpen ? settingsStartSection ?? 'menu' : null;
    useEffect(() => {
        if (phase === 'ready') onNavigationChange?.({ section, trainingTab, nutritionTab, lastDiaryTab, dataTab, settings });
    }, [phase, section, trainingTab, nutritionTab, lastDiaryTab, dataTab, settings, onNavigationChange]);
    const showSettings = settingsOpen && (phase === 'ready' || phase === 'closed');
    const changeNutritionTab = (tab: NutritionSubTab) => {
        setNutritionTab(tab);
        if (tab !== 'planning') setLastDiaryTab(tab);
    };
    // Restore only after the new section is committed. A delayed frame from a
    // previous account or suspended realm must not scroll the next surface.
    // The pending value stays until the lazy section commits, so a late chunk
    // can still apply the same restore.
    useLayoutEffect(() => {
        if (phase !== 'ready') {
            pendingScrollRef.current = null;
            return;
        }
        const top = pendingScrollRef.current;
        if (top !== null) window.scrollTo({ top, behavior: 'instant' });
        // Session and Settings have no lazy section restore. Other surfaces keep
        // the pending value until the visible chunk commits.
        if (settingsOpen || visibleAccountSectionChunk(section, trainingTab, nutritionTab, dataTab) === null) {
            pendingScrollRef.current = null;
        }
    }, [phase, section, settingsOpen, trainingTab, nutritionTab, dataTab]);

    const navigateToSection = (tab: Section) => {
        if (!settingsOpen) scrollPositions.current.set(section, window.scrollY);
        pendingScrollRef.current = scrollPositions.current.get(tab) ?? 0;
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
    const openSettingsFromDiary = () => {
        setSettingsStartSection(null);
        scrollPositions.current.set(section, window.scrollY);
        pendingScrollRef.current = 0;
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
            pendingScrollRef.current = 0;
            setSettingsOpen(false);
        } else {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }
    };
    const startingAutomatically = autoOpenDiary && !openingAttempted && !failed;
    useEffect(() => {
        // Warm the split section modules during the existing diary wait. First-visit
        // mounting stays unchanged; this only fetches code.
        let cancelled = false;
        const markLoaded = (chunk: AccountSectionChunk) => {
            if (cancelled) return;
            setLoadedSectionChunks(previous => {
                if (previous.has(chunk)) return previous;
                const next = new Set(previous);
                next.add(chunk);
                return next;
            });
        };
        for (const [chunk, load] of Object.entries(ACCOUNT_SECTION_LOADERS) as [AccountSectionChunk, () => Promise<unknown>][]) {
            // A failed preload still marks the chunk settled so the mounted lazy
            // boundary can surface the error instead of waiting forever.
            void load().then(() => markLoaded(chunk), () => markLoaded(chunk));
        }
        return () => { cancelled = true; };
    }, []);
    const workoutBlocked = (phase === 'closed' && !startingAutomatically) || phase === 'unavailable' || phase === 'refresh-required';
    const workoutFailure = !settingsOpen && (failed || ((phase === 'unavailable' || phase === 'refresh-required') && 'archive'));
    const latestRealm = useRef(realm);
    useLayoutEffect(() => { latestRealm.current = realm; });
    const [workoutSlot, setWorkoutSlot] = useState<HTMLElement | null>(null);
    const { state: realmState } = realm;
    const workoutVisible = phase === 'ready' && !settingsOpen && section === 'training' && trainingTab === 'session';
    useLayoutEffect(() => {
        onWorkoutHost?.({
            slot: workoutSlot, visible: workoutVisible, blocked: workoutBlocked, failure: workoutFailure, state: realmState, realm: () => latestRealm.current,
            toPlanning: () => setTrainingTab('planning'),
            toHome: () => { setSettingsOpen(false); setSection('home'); },
        });
    }, [onWorkoutHost, workoutSlot, workoutVisible, workoutBlocked, workoutFailure, realmState]);
    useLayoutEffect(() => () => onWorkoutHost?.(null), [onWorkoutHost]);
    const run = useCallback((action: () => Promise<void>) => {
        if (openingInFlight.current) return;
        openingInFlight.current = true;
        setFailed(false);
        void action().then(() => {
            openingInFlight.current = false;
        }, error => {
            openingInFlight.current = false;
            if (!mounted.current || error instanceof KindeCandidateFitnessInterruptedError) return;
            const failure: KindeDiaryEntryFailure = error instanceof KindeCandidateBoundaryError
                    && error.status === 429 ? 'rate-limited' : 'archive';
            setFailed(failure);
            // A real failure must survive a remount even if the realm
            // closes before the next render. An invalidated observation
            // cannot pause the next trusted session.
            onPauseAutoOpen?.(failure);
        });
    }, [onPauseAutoOpen]);

    // This panel is mounted only behind the verified consent and guest-transfer
    // gates. An automatic opening requests exactly the same fenced readiness as
    // the manual button; it is not permission to expose the previous snapshot.
    useEffect(() => {
        if (!autoOpenDiary || attempted.current || failed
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
    }, [autoOpenDiary, failed, phase, session.busy, settingsOpen, realm.open, run]);

    useEffect(() => {
        if (phase === 'unavailable' && !failed) {
            onPauseAutoOpen?.('archive');
        }
    }, [phase, failed, onPauseAutoOpen]);

    const openDiary = () => {
        if (openingInFlight.current) return;
        if (attempted.current) {
            setSection('home');
            setVisitedSections(new Set(['home']));
            scrollPositions.current.clear();
        }
        attempted.current = true;
        setOpeningAttempted(true);
        onResumeAutoOpen?.();
        setSettingsToRestore(null);
        setSettingsOpen(false);
        setTrainingTab('session');
        changeNutritionTab('meals');
        setDataTab('measurements');
        setMeasurementDate(null);
        setSleepDate(null);
        run(realm.open);
    };
    const closeDiary = () => {
        setFailed(false);
        attempted.current = true;
        setOpeningAttempted(true);
        onPauseAutoOpen?.();
        setSettingsToRestore(null);
        setSettingsOpen(false);
        realm.suspend();
    };
    const { suspend: suspendRealm, open: openRealm } = realm;
    const retryDiary = useCallback(() => {
        // A second click must not suspend an already running readiness.
        if (openingInFlight.current) return;
        attempted.current = true;
        setOpeningAttempted(true);
        onResumeAutoOpen?.();
        // A confirmed save may have lost its refreshed view. Reopen through
        // readiness, not a second invocation of the original DomainOperation.
        suspendRealm();
        run(openRealm);
    }, [onResumeAutoOpen, suspendRealm, openRealm, run]);

    const visibleChunk = visibleAccountSectionChunk(section, trainingTab, nutritionTab, dataTab);
    // Keep the existing archive wait on screen until the visible section chunk
    // arrives. First-visit mounting stays unchanged; this only avoids a blank ready diary.
    const visibleChunkPending = phase === 'ready' && !settingsOpen && visibleChunk !== null
        && !loadedSectionChunks.has(visibleChunk);
    const diaryChromeVisible = phase === 'ready' && !visibleChunkPending;
    const appVisible = phase === 'ready' || showSettings;
    return (
        <section id={appVisible ? 'app-container' : undefined}
            className={appVisible ? 'kinde-candidate-app' : undefined} aria-label="Diario dell’account">
            {phase === 'closed' ? (
                !showSettings && (startingAutomatically ? <KindeDiaryLoading /> : <div className="account-diary-entry">
                        {!failed && <p>Apri il diario per consultare i tuoi dati e registrare i progressi.</p>}
                        <button type="button" className="btn btn-primary" disabled={session.busy}
                            onClick={failed ? retryDiary : openDiary}>{failed ? 'Riapri il diario' : 'Apri il diario'}</button>
                        <button type="button" className="btn" disabled={session.busy}
                            onClick={() => { setSettingsStartSection(null); setSettingsFromDiary(false); setSettingsOpen(true); }}>Apri impostazioni</button>
                </div>)
            ) : (
                <>
                    {(phase === 'opening' && !realm.state.saving) || visibleChunkPending
                        ? (autoOpenDiary ? <KindeDiaryLoading /> : <BrandLoadingScreen variant="content" label="Apertura del diario" />)
                        : null}
                    {phase === 'suspended' && (autoOpenDiary ? <KindeDiaryLoading /> : <button type="button" className="btn btn-primary"
                        disabled={session.busy} onClick={retryDiary}>Riapri il diario</button>)}
                    <KindeCandidateJournalStatus state={realm.state} onRetry={() => run(realm.recheck)} />
                    {(phase === 'refresh-required' || phase === 'unavailable') && <button type="button" className="btn btn-primary"
                        disabled={session.busy} onClick={retryDiary}>Riapri il diario</button>}
                    {phase !== 'opening' && phase !== 'ready' && phase !== 'suspended' && (
                        <button type="button" className="btn" disabled={session.busy} onClick={() => {
                            setFailed(false);
                            closeDiary();
                        }}>Torna all’account</button>
                    )}
                    {phase === 'ready' && sectionMounted('home') && (
                        <div style={{ display: diaryChromeVisible ? undefined : 'none' }}>
                            <div className="kinde-candidate-app-content" inert={saving} style={{ display: settingsOpen ? 'none' : 'block' }}>
                                <div style={{ display: section === 'home' ? 'block' : 'none' }}>
                                    <Suspense fallback={null}>
                                        <KindeCandidateHome realm={realm} runningWorkout={runningWorkout} isActive={!settingsOpen && section === 'home'}
                                            onNavigate={navigateFromHome} onOpenSettings={openSettingsFromDiary} />
                                        <DiarySectionScrollRestore pendingScrollRef={pendingScrollRef} phase={phase}
                                            active={diaryChromeVisible && !settingsOpen && section === 'home'} />
                                    </Suspense>
                                </div>
                            </div>
                        </div>
                    )}
                    {diaryKeepAlive && <>
                        {/* Preserve device drafts and nested tabs during receipt recheck,
                            but unmount editors when the archive closes. Unvisited
                            sections stay unmounted until the first visit. */}
                        {sectionMounted('training') && <div id="view-training" className="kinde-candidate-app-content view-section active" role="group" aria-label="Sezione allenamento account"
                            inert={saving && trainingTab !== 'session'}
                            style={{ display: diaryChromeVisible && !settingsOpen && section === 'training' ? 'block' : 'none' }}>
                            {phase === 'ready' && <SubNav id={trainingId} label="Sotto-menu Allenamento account"
                                items={TRAINING_TABS} value={trainingTab} onChange={setTrainingTab} />}
                            <div id={`${trainingId}-panel-session`} role="tabpanel" aria-labelledby={`${trainingId}-tab-session`}
                                style={{ display: phase === 'ready' && trainingTab === 'session' ? 'block' : 'none' }}>
                                <div ref={setWorkoutSlot} />
                            </div>
                            {phase === 'ready' && <>
                                <div id={`${trainingId}-panel-planning`} role="tabpanel" aria-labelledby={`${trainingId}-tab-planning`}
                                    style={{ display: trainingTab === 'planning' ? 'block' : 'none' }}><Suspense fallback={null}><KindeCandidateTrainingCycles realm={realm} onOpenSession={() => setTrainingTab('session')} /><DiarySectionScrollRestore pendingScrollRef={pendingScrollRef} phase={phase} active={diaryChromeVisible && !settingsOpen && section === 'training' && trainingTab === 'planning'} /></Suspense></div>
                                <div id={`${trainingId}-panel-routines`} role="tabpanel" aria-labelledby={`${trainingId}-tab-routines`}
                                    style={{ display: trainingTab === 'routines' ? 'block' : 'none' }}><Suspense fallback={null}><KindeCandidateRoutines realm={realm} /><DiarySectionScrollRestore pendingScrollRef={pendingScrollRef} phase={phase} active={diaryChromeVisible && !settingsOpen && section === 'training' && trainingTab === 'routines'} /></Suspense></div>
                                <div id={`${trainingId}-panel-exercises`} role="tabpanel" aria-labelledby={`${trainingId}-tab-exercises`}
                                    style={{ display: trainingTab === 'exercises' ? 'block' : 'none' }}><Suspense fallback={null}><KindeCandidateExercises realm={realm} /><DiarySectionScrollRestore pendingScrollRef={pendingScrollRef} phase={phase} active={diaryChromeVisible && !settingsOpen && section === 'training' && trainingTab === 'exercises'} /></Suspense></div>
                                <div id={`${trainingId}-panel-history`} role="tabpanel" aria-labelledby={`${trainingId}-tab-history`}
                                    style={{ display: trainingTab === 'history' ? 'block' : 'none' }}><Suspense fallback={null}><KindeCandidateTrainingHistory realm={realm} isActive={!settingsOpen && section === 'training' && trainingTab === 'history'} /><DiarySectionScrollRestore pendingScrollRef={pendingScrollRef} phase={phase} active={diaryChromeVisible && !settingsOpen && section === 'training' && trainingTab === 'history'} /></Suspense></div>
                            </>}
                        </div>}
                        {sectionMounted('nutrition') && <div id="view-nutrition" className="kinde-candidate-app-content view-section active tracking-view" role="group" aria-label="Sezione nutrizione account" inert={saving}
                            style={{ display: diaryChromeVisible && !settingsOpen && section === 'nutrition' ? 'block' : 'none' }}>
                            {phase === 'ready' && <SubNav id={nutritionId} label="Sotto-menu Nutrizione account"
                                items={NUTRITION_TABS} value={nutritionTab} onChange={changeNutritionTab} />}
                            <div id={`${nutritionId}-panel-${lastDiaryTab}`} role="tabpanel" aria-labelledby={`${nutritionId}-tab-${lastDiaryTab}`}
                                style={{ display: phase === 'ready' && nutritionTab !== 'planning' ? 'block' : 'none' }}>
                                <Suspense fallback={null}>
                                    <KindeCandidateNutritionMeals realm={realm} tab={lastDiaryTab} diaryId={nutritionId}
                                        isActive={!settingsOpen && section === 'nutrition' && nutritionTab !== 'planning'}
                                        onSelectMeals={() => changeNutritionTab('meals')}
                                        onSelectArchive={() => changeNutritionTab('archive')} />
                                    <DiarySectionScrollRestore pendingScrollRef={pendingScrollRef} phase={phase}
                                        active={diaryChromeVisible && !settingsOpen && section === 'nutrition' && nutritionTab !== 'planning'} />
                                </Suspense>
                            </div>
                            {diaryKeepAlive && <div id={`${nutritionId}-panel-planning`} role="tabpanel"
                                aria-labelledby={`${nutritionId}-tab-planning`} className="nutrition-sub-view active"
                                style={{ display: phase === 'ready' && nutritionTab === 'planning' ? 'block' : 'none' }}>
                                <Suspense fallback={null}>
                                    <KindeCandidateNutritionPlanning realm={realm} isActive={!settingsOpen && section === 'nutrition' && nutritionTab === 'planning'} />
                                    <DiarySectionScrollRestore pendingScrollRef={pendingScrollRef} phase={phase}
                                        active={diaryChromeVisible && !settingsOpen && section === 'nutrition' && nutritionTab === 'planning'} />
                                </Suspense>
                            </div>}
                        </div>}
                        {sectionMounted('data') && <div id="view-data" className="kinde-candidate-app-content view-section active" role="group" aria-label="Sezione dati account" inert={saving}
                            style={{ display: diaryChromeVisible && !settingsOpen && section === 'data' ? 'block' : 'none' }}>
                            {phase === 'ready' && <SubNav id={dataId} label="Sotto-menu Dati account"
                                items={DATA_TABS} value={dataTab} onChange={setDataTab} />}
                            {phase === 'ready' && <>
                                <Suspense fallback={null}>
                                    <KindeCandidateMeasurementTabs realm={realm} dataId={dataId} activeTab={dataTab}
                                        isActive={!settingsOpen && section === 'data'}
                                        chosenDate={measurementDate} onChooseDate={setMeasurementDate}
                                        onSelectMeasurements={() => setDataTab('measurements')} onSelectHistory={() => setDataTab('history')}
                                        onSelectSleepDate={setSleepDate} onOpenBiometry={() => setDataTab('biometry')} />
                                    <DiarySectionScrollRestore pendingScrollRef={pendingScrollRef} phase={phase}
                                        active={diaryChromeVisible && !settingsOpen && section === 'data' && (dataTab === 'measurements' || dataTab === 'history')} />
                                </Suspense>
                                <div id={`${dataId}-panel-sleep`} role="tabpanel" className="data-sub-view active" aria-labelledby={`${dataId}-tab-sleep`}
                                    style={{ display: dataTab === 'sleep' ? 'block' : 'none' }}><Suspense fallback={null}><KindeCandidateSleep realm={realm} chosenDate={sleepDate} onChooseDate={setSleepDate} /><DiarySectionScrollRestore pendingScrollRef={pendingScrollRef} phase={phase} active={diaryChromeVisible && !settingsOpen && section === 'data' && dataTab === 'sleep'} /></Suspense></div>
                            </>}
                            <div id={`${dataId}-panel-activity`} role="tabpanel" className="data-sub-view active" aria-labelledby={`${dataId}-tab-activity`}
                                style={{ display: phase === 'ready' && dataTab === 'activity' ? 'block' : 'none' }}><Suspense fallback={null}><KindeCandidateActivity realm={realm} /><DiarySectionScrollRestore pendingScrollRef={pendingScrollRef} phase={phase} active={diaryChromeVisible && !settingsOpen && section === 'data' && dataTab === 'activity'} /></Suspense></div>
                            <div id={`${dataId}-panel-biometry`} role="tabpanel" className="data-sub-view active" aria-labelledby={`${dataId}-tab-biometry`}
                                style={{ display: phase === 'ready' && dataTab === 'biometry' ? 'block' : 'none' }}><Suspense fallback={null}><KindeCandidateBiometry realm={realm} isActive={!settingsOpen && section === 'data' && dataTab === 'biometry'} /><DiarySectionScrollRestore pendingScrollRef={pendingScrollRef} phase={phase} active={diaryChromeVisible && !settingsOpen && section === 'data' && dataTab === 'biometry'} /></Suspense></div>
                        </div>}
                    </>}
                    {diaryChromeVisible && <div inert={saving}><BottomNav
                        activeTab={settingsOpen ? 'home' : section}
                        setActiveTab={selectMainSection} /></div>}
                </>
            )}
            {/* Account operations close the fitness realm while they work.
                Keep the settings subtree mounted so the operation can present its result. */}
            {showSettings && (
                <div>
                    <div className="kinde-candidate-app-content" inert={saving}>
                        <KindeCandidateSettings management={management} busy={session.busy} initialSection={settingsStartSection} onSectionChange={setSettingsStartSection}
                            shareExport={phase === 'ready' && <KindeCandidateSharePanel realm={realm} busy={session.busy} />}
                            dataExports={phase === 'ready' && <KindeCandidateCsvPanel realm={realm} busy={session.busy} />}
                            onBack={() => {
                                if (phase === 'closed' && autoOpenDiary && settingsFromDiary && !session.busy) openDiary();
                                else {
                                    if (phase === 'ready') pendingScrollRef.current = scrollPositions.current.get(section) ?? 0;
                                    setSettingsOpen(false);
                                }
                            }}
                            diaryOpen={phase === 'ready' || (autoOpenDiary && settingsFromDiary)}
                            onLogout={session.logout} />
                    </div>
                </div>
            )}
            {(failed || phase === 'unavailable') && (
                <>
                    <p role="alert">{failed === 'rate-limited'
                        ? 'Troppi tentativi ravvicinati. Attendi circa un minuto, poi premi «Riapri il diario».'
                        : 'Non è stato possibile aprire il diario. Controlla la connessione e premi «Riapri il diario».'}</p>
                    <button type="button" className="btn" disabled={session.busy} onClick={() => {
                        closeDiary();
                        setSettingsStartSection('data');
                        setSettingsFromDiary(false);
                        setSettingsOpen(true);
                    }}>Apri impostazioni</button>
                </>
            )}
        </section>
    );
}
