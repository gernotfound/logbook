import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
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
import { BottomNavContent } from './BottomNavContent';
import { KindeCandidateSettings, type KindeAccountManagementSections } from './KindeCandidateSettings';
import { KindeCandidateCsvPanel } from './KindeCandidateCsvPanel';
import SubNav from './SubNav';
import { NUTRITION_TABS } from '../Nutrition/nutritionTabs';
import type { NutritionSubTab } from '../../types';

type Session = ReturnType<typeof useKindeAccountSession>;
type Section = 'home' | 'training' | 'nutrition' | 'data';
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

/** Account diary is opened only after consent and archive verification. */
export function KindeCandidateFitnessPanel({ session, management, autoOpenDiary = false, onPauseAutoOpen, onResumeAutoOpen }: {
    session: Session;
    management: KindeAccountManagementSections;
    autoOpenDiary?: boolean;
    onPauseAutoOpen?: () => void;
    onResumeAutoOpen?: () => void;
}) {
    const realm = useKindeCandidateFitnessLifecycle({ session, enabled: !session.busy });
    const [failed, setFailed] = useState(false);
    const attempted = useRef(false);
    const [openingAttempted, setOpeningAttempted] = useState(false);
    const [section, setSection] = useState<Section>('home');
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [settingsFromDiary, setSettingsFromDiary] = useState(false);
    const [trainingTab, setTrainingTab] = useState<typeof TRAINING_TABS[number]['id']>('session');
    const [nutritionTab, setNutritionTab] = useState<NutritionSubTab>('meals');
    const [lastDiaryTab, setLastDiaryTab] = useState<Exclude<NutritionSubTab, 'planning'>>('meals');
    const [dataTab, setDataTab] = useState<typeof DATA_TABS[number]['id']>('measurements');
    const trainingId = useId();
    const nutritionId = useId();
    const dataId = useId();
    const { phase } = realm.state;
    const showSettings = settingsOpen && (phase === 'ready' || phase === 'closed');
    const changeNutritionTab = (tab: NutritionSubTab) => {
        setNutritionTab(tab);
        if (tab !== 'planning') setLastDiaryTab(tab);
    };
    const navigateFromHome = (target: 'training' | 'training-history' | 'nutrition') => {
        if (target === 'nutrition') {
            changeNutritionTab('meals');
            setSection('nutrition');
        } else {
            setTrainingTab(target === 'training-history' ? 'history' : 'session');
            setSection('training');
        }
    };
    const run = useCallback((action: () => Promise<void>) => {
        setFailed(false);
        void action().catch(() => setFailed(true));
    }, []);

    // This panel is mounted only behind the verified consent and guest-transfer
    // gates. An automatic opening requests exactly the same fenced readiness as
    // the manual button; it is not permission to expose the previous snapshot.
    useEffect(() => {
        if (!autoOpenDiary || attempted.current || phase !== 'closed' || session.busy || settingsOpen) return;
        let cancelled = false;
        queueMicrotask(() => {
            if (cancelled || attempted.current || document.visibilityState === 'hidden' || !navigator.onLine) return;
            attempted.current = true;
            setOpeningAttempted(true);
            run(realm.open);
        });
        return () => { cancelled = true; };
    }, [autoOpenDiary, phase, session.busy, settingsOpen, realm.open, run]);

    useEffect(() => {
        if (phase === 'unavailable') onPauseAutoOpen?.();
    }, [phase, onPauseAutoOpen]);

    const openDiary = () => {
        attempted.current = true;
        setOpeningAttempted(true);
        onResumeAutoOpen?.();
        setSection('home');
        setSettingsOpen(false);
        setTrainingTab('session');
        changeNutritionTab('meals');
        setDataTab('measurements');
        run(realm.open);
    };
    const closeDiary = () => {
        attempted.current = true;
        setOpeningAttempted(true);
        onPauseAutoOpen?.();
        setSettingsOpen(false);
        realm.suspend();
    };
    const retryDiary = () => {
        attempted.current = true;
        setOpeningAttempted(true);
        onResumeAutoOpen?.();
        // A confirmed save may have lost its refreshed view. Reopen through
        // readiness, not a second invocation of the original DomainOperation.
        realm.suspend();
        run(realm.open);
    };
    const startingAutomatically = autoOpenDiary && !openingAttempted && !session.busy
        && navigator.onLine && document.visibilityState !== 'hidden';

    const appVisible = phase === 'ready' || showSettings;
    return (
        <section id={appVisible ? 'app-container' : undefined}
            className={appVisible ? 'kinde-candidate-app' : undefined} aria-label="Archivio account cifrato">
            {phase === 'closed' ? (
                !showSettings && <div className="account-diary-entry">
                    {startingAutomatically ? <p role="status">Apertura del diario in corso…</p> : <>
                        <p>Apri il diario per consultare i tuoi dati e registrare i progressi.</p>
                        <button type="button" className="btn btn-primary" disabled={session.busy}
                            onClick={openDiary}>Apri archivio account</button>
                        <button type="button" className="btn" disabled={session.busy}
                            onClick={() => { setSettingsFromDiary(false); setSettingsOpen(true); }}>Apri impostazioni</button>
                    </>}
                </div>
            ) : (
                <>
                    {phase === 'opening' && <p role="status">Verifica dell’archivio in corso…</p>}
                    {phase === 'recheck-required' && (
                        <button type="button" className="btn btn-primary" onClick={() => run(realm.recheck)}>
                            Verifica salvataggio
                        </button>
                    )}
                    {(phase === 'refresh-required' || phase === 'unavailable') && <button type="button" className="btn btn-primary"
                        disabled={session.busy} onClick={retryDiary}>Riapri il diario</button>}
                    {phase !== 'opening' && phase !== 'ready' && (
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
                                    <KindeCandidateHome realm={realm} isActive={!settingsOpen && section === 'home'}
                                        onNavigate={navigateFromHome} onOpenSettings={() => { setSettingsFromDiary(true); setSettingsOpen(true); }} />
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
                                <KindeCandidateWorkout realm={realm} onNavigateToPlanning={() => setTrainingTab('planning')} />
                            </div>
                            {phase === 'ready' && <>
                                <div id={`${trainingId}-panel-planning`} role="tabpanel" aria-labelledby={`${trainingId}-tab-planning`}
                                    style={{ display: trainingTab === 'planning' ? 'block' : 'none' }}><KindeCandidateTrainingCycles realm={realm} onOpenSession={() => setTrainingTab('session')} /></div>
                                <div id={`${trainingId}-panel-routines`} role="tabpanel" aria-labelledby={`${trainingId}-tab-routines`}
                                    style={{ display: trainingTab === 'routines' ? 'block' : 'none' }}><KindeCandidateRoutines realm={realm} /></div>
                                <div id={`${trainingId}-panel-exercises`} role="tabpanel" aria-labelledby={`${trainingId}-tab-exercises`}
                                    style={{ display: trainingTab === 'exercises' ? 'block' : 'none' }}><KindeCandidateExercises realm={realm} /></div>
                                <div id={`${trainingId}-panel-history`} role="tabpanel" aria-labelledby={`${trainingId}-tab-history`}
                                    style={{ display: trainingTab === 'history' ? 'block' : 'none' }}><KindeCandidateTrainingHistory realm={realm} /></div>
                            </>}
                        </div>
                        <div id="view-nutrition" className="kinde-candidate-app-content view-section active tracking-view" role="group" aria-label="Sezione nutrizione account"
                            style={{ display: phase === 'ready' && !settingsOpen && section === 'nutrition' ? 'block' : 'none' }}>
                            {phase === 'ready' && <SubNav id={nutritionId} label="Sotto-menu Nutrizione account"
                                items={NUTRITION_TABS} value={nutritionTab} onChange={changeNutritionTab} />}
                            <div id={`${nutritionId}-panel-${lastDiaryTab}`} role="tabpanel" aria-labelledby={`${nutritionId}-tab-${lastDiaryTab}`}
                                style={{ display: phase === 'ready' && nutritionTab !== 'planning' ? 'block' : 'none' }}>
                                <KindeCandidateNutritionMeals realm={realm} tab={lastDiaryTab} diaryId={nutritionId}
                                    onSelectMeals={() => changeNutritionTab('meals')} />
                            </div>
                            {phase === 'ready' && <div id={`${nutritionId}-panel-planning`} role="tabpanel"
                                aria-labelledby={`${nutritionId}-tab-planning`} className="nutrition-sub-view active"
                                style={{ display: nutritionTab === 'planning' ? 'block' : 'none' }}>
                                <KindeCandidateNutritionPlanning realm={realm} />
                            </div>}
                        </div>
                        <div id="view-data" className="kinde-candidate-app-content view-section active" role="group" aria-label="Sezione dati account"
                            style={{ display: phase === 'ready' && !settingsOpen && section === 'data' ? 'block' : 'none' }}>
                            {phase === 'ready' && <SubNav id={dataId} label="Sotto-menu Dati account"
                                items={DATA_TABS} value={dataTab} onChange={setDataTab} />}
                            {phase === 'ready' && <>
                                <KindeCandidateMeasurementTabs realm={realm} dataId={dataId} activeTab={dataTab}
                                    onSelectMeasurements={() => setDataTab('measurements')} onOpenBiometry={() => setDataTab('biometry')} />
                                <div id={`${dataId}-panel-sleep`} role="tabpanel" className="data-sub-view active" aria-labelledby={`${dataId}-tab-sleep`}
                                    style={{ display: dataTab === 'sleep' ? 'block' : 'none' }}><KindeCandidateSleep realm={realm} /></div>
                            </>}
                            <div id={`${dataId}-panel-activity`} role="tabpanel" className="data-sub-view active" aria-labelledby={`${dataId}-tab-activity`}
                                style={{ display: phase === 'ready' && dataTab === 'activity' ? 'block' : 'none' }}><KindeCandidateActivity realm={realm} /></div>
                            <div id={`${dataId}-panel-biometry`} role="tabpanel" className="data-sub-view active" aria-labelledby={`${dataId}-tab-biometry`}
                                style={{ display: phase === 'ready' && dataTab === 'biometry' ? 'block' : 'none' }}><KindeCandidateBiometry realm={realm} /></div>
                        </div>
                    </>}
                    {phase === 'ready' && <BottomNavContent
                        activeTab={settingsOpen ? 'home' : section}
                        setActiveTab={tab => {
                            if (session.busy) return;
                            setSettingsOpen(false);
                            if (tab === section) {
                                if (tab === 'training') setTrainingTab('session');
                                if (tab === 'nutrition') changeNutritionTab('meals');
                                if (tab === 'data') setDataTab('measurements');
                            }
                            setSection(tab as Section);
                        }}
                        hasNutritionConflict={!!realm.state.snapshot.data.pendingConflicts?.nutritionPlanning} />}
                </>
            )}
            {/* Account operations close the fitness realm while they work.
                Keep the settings subtree mounted so the operation can present its result. */}
            {showSettings && (
                <div>
                    <div className="kinde-candidate-app-content">
                        <KindeCandidateSettings management={management} busy={session.busy}
                            dataExports={phase === 'ready' && <KindeCandidateCsvPanel realm={realm} busy={session.busy} />}
                            onBack={() => {
                                if (phase === 'closed' && autoOpenDiary && settingsFromDiary && !session.busy) openDiary();
                                else setSettingsOpen(false);
                            }}
                            returnToDiary={autoOpenDiary && settingsFromDiary}
                            onCloseArchive={phase === 'ready' ? closeDiary : undefined}
                            onLogout={session.logout} />
                    </div>
                </div>
            )}
            {(failed || phase === 'unavailable') && (
                <p role="alert">Impossibile verificare l’archivio. Riprova dopo aver verificato la sessione.</p>
            )}
        </section>
    );
}
