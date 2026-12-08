import App from './App'
import { initializeApp, renderStorageUnavailable } from './appBootstrap'
import { GuestOnlyAuthProvider } from './contexts/GuestOnlyAuthProvider'
import { KindeAccountSessionProvider } from './contexts/auth/KindeAccountSessionProvider'
import ErrorBoundary from './components/UI/ErrorBoundary'
import ReloadPrompt from './components/UI/ReloadPrompt'
import { initializePWAInstallLifecycle } from './lib/pwaInstallLifecycle'
import './styles/global.css'

initializePWAInstallLifecycle();

export const initApp = () => initializeApp(
  <ErrorBoundary>
    <GuestOnlyAuthProvider>
      <KindeAccountSessionProvider>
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
