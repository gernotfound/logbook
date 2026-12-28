import { Component, ErrorInfo, ReactNode } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import { useDialogStore } from '../../store/useDialogStore';
import { GlobalDialog } from './GlobalDialog';
import { purgeGuestLocalData } from '../../lib/db/guestLocalPurge';
import { safeHardReload } from '../../lib/sync/safeReload';
import { captureSession, captureSessionForOwner, isActiveGuestSession, isCurrentSession, revokeGuestSession } from '../../lib/sync/session';
import { withGuestLifecycleLock } from '../../lib/sync/guestLifecycleLock';

interface Props {
  children?: ReactNode;
}

interface State {
  hasError: boolean;
  error?: Error;
}

// Chromium, Firefox and Safari word a failed section download differently.
const FAILED_IMPORT = /dynamically imported module|Importing a module script failed|Unable to preload CSS/i;

class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught error:', error, errorInfo);
  }

  private recoveryInProgress = false;

  private handleSafeReload = async () => {
    if (this.recoveryInProgress) return;
    this.recoveryInProgress = true;
    try {
      await safeHardReload();
    } catch (error) {
      console.error('Ricaricamento sicuro non completato:', error);
      await useDialogStore.getState().showAlert(
        'La pagina non è stata ricaricata: le ultime modifiche potrebbero non essere ancora salvate. Riprova tra qualche secondo.'
      );
    } finally {
      this.recoveryInProgress = false;
    }
  };

  private handleLocalReset = async () => {
    // A second confirmation or reload must not race an ongoing destructive
    // purge, nor may a reset start while the reload durability barrier runs.
    if (this.recoveryInProgress) return;
    this.recoveryInProgress = true;
    try {
      await this.performLocalReset();
    } finally {
      this.recoveryInProgress = false;
    }
  };

  private performLocalReset = async () => {
    const dialogs = useDialogStore.getState();
    // Bind user consent to the owner/session that displayed the confirmation.
    // A concurrent session switch must not redirect a destructive reset.
    let session: ReturnType<typeof captureSession>;
    try { session = captureSession(); }
    catch {
      await dialogs.showAlert('TheLogBook non riesce a leggere i dati salvati su questo dispositivo, quindi non ha eliminato nulla. Ricarica la pagina e riprova.');
      return;
    }
    const confirmed = await dialogs.showConfirm(
      'Vuoi eliminare tutto il diario da questo dispositivo? Senza account non esiste una copia online: non potrai recuperarlo.',
      'Azzera dati locali'
    );
    if (!confirmed) return;

    let revokedGuestEpoch: number | null = null;
    try {
      if (!isCurrentSession(session)) throw new Error('Sessione cambiata prima della pulizia.');
      if (!isActiveGuestSession()) throw new Error('Sessione guest non più attiva.');
      await withGuestLifecycleLock(async () => {
        if (!isCurrentSession(session)) throw new Error('Sessione guest cambiata durante la conferma.');
        // Error recovery is also a destructive guest reset: fence every
        // other tab before removing IndexedDB and never race a new login.
        revokeGuestSession();
        revokedGuestEpoch = captureSessionForOwner('guest').epoch;
        await purgeGuestLocalData();
      });
      window.location.reload();
    } catch (error) {
      console.error('Pulizia locale di recovery non completata:', error);
      // A superseded owner must not receive an alert from this attempt.
      // Revoking this very guest session intentionally changes its epoch.
      if (revokedGuestEpoch === null) {
        if (!isCurrentSession(session)) return;
      } else {
        try {
          if (captureSessionForOwner('guest').epoch !== revokedGuestEpoch) return;
        } catch {
          return;
        }
      }
      await useDialogStore.getState().showAlert(
        'L’eliminazione non è completa: una parte dei dati può essere ancora su questo dispositivo. Ricarica la pagina e riprova.'
      );
    }
  };

  public render() {
    if (this.state.hasError) {
      const isNetworkError = FAILED_IMPORT.test(this.state.error?.message ?? '');

      return (
        <div className="ui-error-boundary-1" style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "100vh", padding: "1.25rem", textAlign: "center" }}>
          <GlobalDialog />
          <h1 className="ui-error-boundary-2" style={{ marginBottom: "0.625rem" }}>
            {isNetworkError ? 'Questa sezione non si è caricata' : 'Qualcosa non ha funzionato'}
          </h1>
          <p className="ui-error-boundary-3" style={{ marginBottom: "1.25rem", maxWidth: "18.75rem" }}>
            {isNetworkError
              ? 'Controlla la connessione, poi ricarica la pagina.'
              : 'Ricarica la pagina. L’ultima modifica potrebbe non essere stata salvata: controllala.'}
          </p>

          <div style={{ display: "flex", flexDirection: "column", gap: "0.9375rem", alignItems: "center" }}>
            <button
              className="btn btn-primary"
              onClick={this.handleSafeReload}
            >
              <RefreshCw size={16} aria-hidden="true" /> Ricarica pagina
            </button>
            {/* The reset erases the guest diary alone: with an account it could only fail. */}
            {isActiveGuestSession() && (
              <button className="btn ui-error-boundary-4" onClick={this.handleLocalReset}>
                <Trash2 size={16} aria-hidden="true" /> Azzera dati locali
              </button>
            )}
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
