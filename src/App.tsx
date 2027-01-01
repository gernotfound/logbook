import { useState, useEffect, useRef, useCallback, useSyncExternalStore, Suspense, lazy } from 'react';
import { useAuth } from './hooks/useAuth';
import { useSharedKindeAccountSession } from './contexts/auth/kindeAccountSessionContext';
import { useAppStore } from './store/useAppStore';
import { requiredUpdateHardReload } from './lib/sync/safeReload';
import { scheduleSequentialIdlePreload } from './lib/backgroundPreload';
import { useAppNavigation } from './hooks/useAppNavigation';
import { useWakeLock } from './hooks/useWakeLock';
import { GuestBanner, GuestKindeTransitionGate } from './components/UI/AppGuestAccess';
import { RequiredUpdateGate } from './components/UI/AppOperationalGates';

import ErrorBoundary from './components/UI/ErrorBoundary';
import BrandLoadingScreen from './components/UI/BrandLoadingScreen';
import BottomNav from './components/UI/BottomNav';
import { GlobalDialog } from './components/UI/GlobalDialog';
import { ConsentOverlay } from './components/UI/ConsentOverlay';
import { getGuestHealthConsentStatus, refreshHealthConsentFromStorage, subscribeHealthConsent } from './lib/healthConsent';
import { needsLegalUpdate } from './lib/legalVersions';
import type { SettingsSection } from './components/Settings/SettingsNavigation';
import { userMessage, UPDATE_FAILED } from './lib/userMessage';
import { AlertTriangle, X } from 'lucide-react';

const loadHomeView = () => import('./components/Home/HomeView');
const loadTrainingView = () => import('./components/Training/TrainingView');
const loadNutritionView = () => import('./components/Nutrition/NutritionView');
const loadDataView = () => import('./components/Data/DataView');
const loadSettingsView = () => import('./components/SettingsView');

const HomeView = lazy(loadHomeView);
const TrainingView = lazy(loadTrainingView);
const NutritionView = lazy(loadNutritionView);
const DataView = lazy(loadDataView);
const SettingsView = lazy(loadSettingsView);
const GuestHealthConsentSuspended = lazy(() => import('./components/UI/GuestHealthConsentSuspended').then(module => ({ default: module.GuestHealthConsentSuspended })));
// Guest startup never mounts the account entry; keep that module off the index graph.
const KindeAccountEntry = lazy(() => import('./components/UI/KindeAccountEntry').then(module => ({ default: module.KindeAccountEntry })));

const BACKGROUND_VIEW_PRELOAD_ORDER = [
  ['home', loadHomeView],
  ['training', loadTrainingView],
  ['nutrition', loadNutritionView],
  ['data', loadDataView],
  ['settings', loadSettingsView],
] as const;

const GUEST_LOGIN_OVERLAY_SESSION_KEY = 'logbook_guest_login_overlay';

function readStartupTabShortcut(): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get('tab');
}

function readGuestLoginOverlayState(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.sessionStorage.getItem(GUEST_LOGIN_OVERLAY_SESSION_KEY) === 'true';
  } catch {
    return false;
  }
}

function persistGuestLoginOverlayState(visible: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (visible) {
      window.sessionStorage.setItem(GUEST_LOGIN_OVERLAY_SESSION_KEY, 'true');
    } else {
      window.sessionStorage.removeItem(GUEST_LOGIN_OVERLAY_SESSION_KEY);
    }
  } catch {
    // sessionStorage may be unavailable in restricted browser contexts; React state remains authoritative.
  }
}


// Reset every ephemeral view/hook on an identity boundary, not only persisted tabs.
function App() {
  const { isGuest } = useAuth();
  // Capture the PWA shortcut once, before the URL is consumed by the child.
  const [startupTab, setStartupTab] = useState(readStartupTabShortcut);
  const consumeStartupTab = useCallback(() => setStartupTab(null), []);
  const owner = isGuest ? 'guest' : 'unbound';
  useEffect(() => {
    // The owner-keyed navigation has initialized from the shortcut. Its
    // later remounts must not inherit that launch intent from App.
    if (owner === 'unbound' || startupTab === null) return;
    let active = true;
    queueMicrotask(() => { if (active) consumeStartupTab(); });
    return () => { active = false; };
  }, [owner, startupTab, consumeStartupTab]);
  return <OwnerBoundApp key={owner} startupTab={startupTab} onStartupTabConsumed={consumeStartupTab} />;
}

function OwnerBoundApp({ startupTab, onStartupTabConsumed }: { startupTab: string | null; onStartupTabConsumed: () => void }) {
  const { isGuest, loginAsGuest } = useAuth();
  const kindeSession = useSharedKindeAccountSession();
  const kindeFitnessCandidate = kindeSession?.mode === 'fitness';
  const healthConsentStatus = useSyncExternalStore(subscribeHealthConsent, () => isGuest ? getGuestHealthConsentStatus() : 'active');
  useEffect(() => {
    if (!isGuest) return;
    const reconcileGuest = (event: StorageEvent) => {
      if (event.key === 'logbook:v2:guest:health-consent-withdrawal') {
        refreshHealthConsentFromStorage();
      }
    };
    const onFocus = () => refreshHealthConsentFromStorage();
    window.addEventListener('storage', reconcileGuest);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('storage', reconcileGuest);
      window.removeEventListener('focus', onFocus);
    };
  }, [isGuest]);
  const syncing = useAppStore(state => state.syncing);
  const hasStoredUserData = useAppStore(state => state.userData !== null);
  const needsLocalLegalUpdate = useAppStore(state => needsLegalUpdate(state.userData?.legalConsent));
  const dataOwner = useAppStore(state => state.dataOwner);
  const hasLocalWorkout = useAppStore(state => state.localWorkout !== null);
  // Held here, not in the workout page: the screen stays on while the guest looks at other pages.
  const workoutRunning = useAppStore(state => {
    // The history editor takes the place of the session, which goes on underneath.
    const workout = state.localWorkout?.isEditingHistory ? state.userData?.activeWorkout : state.localWorkout;
    return state.dataOwner === 'guest' && Boolean(workout?.globalStartTime);
  });
  useWakeLock(isGuest && healthConsentStatus === 'active' && workoutRunning);
  const saveError = useAppStore(state => state.saveError);
  const syncHealth = useAppStore(state => state.syncHealth);
  const syncPresentation = useAppStore(state => state.syncPresentation);
  const localPersistenceBlocked = useAppStore(state => state.localPersistenceBlocked);
  const setSaveError = useAppStore(state => state.setSaveError);
  const compatibilityStatus = useAppStore(state => state.compatibilityStatus);
  // Navigation preferences cannot cross an owner/session boundary.
  const navigationOwner = isGuest ? 'guest' : 'unbound';
  const {
    activeTab, trainingSubTab, setTrainingSubTab, nutritionSubTab, setNutritionSubTab,
    dataSubTab, setDataSubTab, settingsOpen, settingsPage, setSettingsPage, visitedTabs,
    handleOpenSettings, handleCloseSettings, handleTabChange, handleHomeNavigate,
  } = useAppNavigation(navigationOwner, startupTab);
  const rememberSettingsSection = useCallback((section: SettingsSection | null) => setSettingsPage(section ?? 'menu'), [setSettingsPage]);
  const [requiredUpdateReloading, setRequiredUpdateReloading] = useState(false);
  // React may disable the button after a second update handler has entered.
  const requiredUpdateReloadInFlight = useRef(false);
  const [requiredUpdateReloadError, setRequiredUpdateReloadError] = useState<string | null>(null);

  const [showGuestLogin, setShowGuestLogin] = useState(readGuestLoginOverlayState);

  const hasUserData = hasStoredUserData && dataOwner === navigationOwner;
  const showConsentOverlay = hasUserData && needsLocalLegalUpdate;
  const guestLoginOverlayVisible = showGuestLogin && isGuest;
  const hideBottomNav = guestLoginOverlayVisible;
  const quietWorkoutSync = syncPresentation === 'quiet-workout';
  const showSyncIndicator = syncing && !quietWorkoutSync;
  const showSaveError = Boolean(saveError) && !(quietWorkoutSync && syncHealth === 'local-pending');

  const openGuestLogin = () => {
    persistGuestLoginOverlayState(true);
    setShowGuestLogin(true);
  };

  const closeGuestLogin = () => {
    persistGuestLoginOverlayState(false);
    setShowGuestLogin(false);
  };


  // Transient errors auto-dismiss. A failed sync must remain visible until
  // a subsequent verified recovery; a toast timeout is not evidence of a save.
  useEffect(() => {
    if (!saveError || syncHealth === 'failed' || localPersistenceBlocked) return;
    const timer = setTimeout(() => {
      setSaveError(null);
    }, 5000);
    return () => clearTimeout(timer);
  }, [saveError, syncHealth, localPersistenceBlocked, setSaveError]);

  // Warm the remaining primary view modules only after startup/auth/sync settles.
  // Importing code here does not mount hidden views or start their hooks.
  useEffect(() => {
    const appBlocked = syncing
      || compatibilityStatus === 'update-required'
      || !hasUserData
      || !isGuest
      || Boolean(showConsentOverlay)
      || (healthConsentStatus !== 'active')
      || guestLoginOverlayVisible
      || settingsOpen;

    if (appBlocked) return;

    const preloadTasks = BACKGROUND_VIEW_PRELOAD_ORDER
      .filter(([view]) => view !== activeTab)
      .map(([, preload]) => preload);

    return scheduleSequentialIdlePreload(preloadTasks);
  }, [
    activeTab,
    compatibilityStatus,
    guestLoginOverlayVisible,
    hasUserData,
    healthConsentStatus,
    isGuest,
    settingsOpen,
    showConsentOverlay,
    syncing,
  ]);


  // Ask before closing or leaving the page while a save is in progress
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (useAppStore.getState().syncing) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, []);

  const handleRequiredUpdateReload = async () => {
    if (requiredUpdateReloadInFlight.current) return;
    requiredUpdateReloadInFlight.current = true;
    setRequiredUpdateReloading(true);
    setRequiredUpdateReloadError(null);
    try {
      await requiredUpdateHardReload();
    } catch (error) {
      setRequiredUpdateReloadError(userMessage(error, UPDATE_FAILED));
      requiredUpdateReloadInFlight.current = false;
      setRequiredUpdateReloading(false);
    }
  };

  if (compatibilityStatus === 'update-required') {
    return <RequiredUpdateGate requiredUpdateReloadError={requiredUpdateReloadError}
      requiredUpdateReloading={requiredUpdateReloading} onReload={() => { void handleRequiredUpdateReload(); }} />;
  }

  if (!isGuest) {
    return (
      <div id="auth-overlay" className="auth-entry-overlay">
        <GlobalDialog />
        <div className="auth-entry">
          <h1 className="auth-entry-title">TheLogBook</h1>
          <Suspense fallback={<BrandLoadingScreen label="Caricamento accesso in corso" />}>
            {kindeFitnessCandidate
              ? <KindeAccountEntry candidateMode="fitness" candidateLifecycleEnabled candidateActivityEnabled autoOpenDiary startupTab={startupTab} onStartupTabConsumed={onStartupTabConsumed} onLocalGuest={loginAsGuest} />
              : <KindeAccountEntry identityOnly onLocalGuest={loginAsGuest} />}
          </Suspense>
        </div>
      </div>
    );
  }

  if (healthConsentStatus !== 'active') {
    return <><GlobalDialog /><Suspense fallback={<BrandLoadingScreen label="Caricamento gestione consenso" />}><GuestHealthConsentSuspended key="guest" status={healthConsentStatus} /></Suspense></>;
  }

  // Never render an unowned/foreign snapshot in a newly activated view.
  if ((hasStoredUserData || hasLocalWorkout) && dataOwner !== navigationOwner) {
    return <BrandLoadingScreen label="Preparazione account in corso" />;
  }

  return (
    <>
      <GlobalDialog />
      {showConsentOverlay && <ConsentOverlay />}
      {guestLoginOverlayVisible && (
        <div id="auth-overlay" style={{ zIndex: 10001 }}>
          <GuestKindeTransitionGate onClose={closeGuestLogin}
            candidateIssuerOrigin={kindeFitnessCandidate ? kindeSession.guestTransferIssuerOrigin : undefined} />
        </div>
      )}
      <GuestBanner onLogin={openGuestLogin} />
      {showSyncIndicator && (
        <div
          className="sync-indicator"
          role="status"
          aria-live="polite"
          aria-label="Salvataggio in corso"
        >
          <div className="sync-indicator-spinner" />
          <span>Salvataggio in corso...</span>
        </div>
      )}

      {showSaveError && saveError && (
        <div
          className="sync-error-toast"
          role="alert"
          aria-live="assertive"
        >
          <AlertTriangle className="sync-error-icon" size={20} aria-hidden="true" />
          <span className="sync-error-text">{saveError}</span>
          {syncHealth !== 'failed' && !localPersistenceBlocked && (
            <button
              type="button"
              className="sync-error-close"
              aria-label="Chiudi avviso"
              onClick={() => setSaveError(null)}
            >
              <X size={20} aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      <main id="app-container">
        <ErrorBoundary key="guest">
          <Suspense fallback={
            <BrandLoadingScreen variant="content" label="Caricamento sezione in corso" />
          }>
            <div style={{ display: activeTab === 'home' ? 'block' : 'none' }}>
              {(visitedTabs.has('home') || activeTab === 'home') && (
                settingsOpen
                  ? <SettingsView onClose={handleCloseSettings}
                    initialSection={settingsPage === 'menu' ? null : settingsPage} onSectionChange={rememberSettingsSection}
                    onGuestAccount={kindeFitnessCandidate && kindeSession.guestTransferIssuerOrigin
                      ? openGuestLogin : undefined} />
                  : <HomeView onNavigate={handleHomeNavigate} onOpenSettings={handleOpenSettings} isActive={activeTab === 'home'} />
              )}
            </div>
            <div style={{ display: activeTab === 'training' ? 'block' : 'none' }}>
              {(visitedTabs.has('training') || activeTab === 'training') && <TrainingView subTab={trainingSubTab} setSubTab={setTrainingSubTab} isActive={activeTab === 'training'} />}
            </div>
            <div style={{ display: activeTab === 'nutrition' ? 'block' : 'none' }}>
              {(visitedTabs.has('nutrition') || activeTab === 'nutrition') && <NutritionView subTab={nutritionSubTab} setSubTab={setNutritionSubTab} />}
            </div>
            <div style={{ display: activeTab === 'data' ? 'block' : 'none' }}>
              {(visitedTabs.has('data') || activeTab === 'data') && <DataView subTab={dataSubTab} setSubTab={setDataSubTab} isActive={activeTab === 'data'} />}
            </div>
          </Suspense>
        </ErrorBoundary>
      </main>

      {!hideBottomNav && <BottomNav activeTab={activeTab} setActiveTab={handleTabChange} />}
    </>
  );
}

export default App;
