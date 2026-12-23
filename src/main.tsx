import App from './App'
import publicFitnessCutover from '../config/public-fitness-cutover.json'
import { initializeApp, renderStorageUnavailable } from './appBootstrap'
import { GuestOnlyAuthProvider } from './contexts/GuestOnlyAuthProvider'
import { KindeAccountSessionProvider } from './contexts/auth/KindeAccountSessionProvider'
import ErrorBoundary from './components/UI/ErrorBoundary'
import ReloadPrompt from './components/UI/ReloadPrompt'
import { installBotChallenge } from './lib/botChallenge'
import { initializePWAInstallLifecycle } from './lib/pwaInstallLifecycle'
import './styles/global.css'

initializePWAInstallLifecycle();
installBotChallenge();

// The exact same reviewed release mode selects the Worker ingress. The
// browser cannot change it through URLs, local storage or an account session.
const fitnessEnabled = publicFitnessCutover.mode === 'fitness';

export const initApp = () => initializeApp(
  <ErrorBoundary>
    <GuestOnlyAuthProvider>
      <KindeAccountSessionProvider mode={fitnessEnabled ? 'fitness' : 'identity'}
        guestTransferIssuerOrigin={fitnessEnabled ? 'https://thelogbook.kinde.com' : undefined}>
        <ReloadPrompt />
        <App />
      </KindeAccountSessionProvider>
    </GuestOnlyAuthProvider>
  </ErrorBoundary>,
);

if (typeof document !== 'undefined') {
  void initApp().catch(error => {
    console.error('Avvio TheLogBook non completato:', error);
    renderStorageUnavailable(document.getElementById('root'));
  });
}
