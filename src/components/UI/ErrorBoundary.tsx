import { Component, ErrorInfo, ReactNode } from 'react';
import { useDialogStore } from '../../store/useDialogStore';
import { GlobalDialog } from './GlobalDialog';
import { purgeGuestLocalData } from '../../lib/db/guestLocalPurge';
import { safeHardReload } from '../../lib/sync/safeReload';
import { captureSession, captureSessionForOwner, isActiveGuestSession, isCurrentSession, revokeGuestSession } from '../../lib/sync/session';
import { withGuestLifecycleLock } from '../../lib/sync/guestLifecycleLock';
import { isAccountDeletionPending } from '../../lib/sync/accountGate';

interface Props {
  children?: ReactNode;
  // Only a mounted legacy account context can supply this destructive adapter.
  // The Kinde-first public boundary never inherits Account account access.
  purgeAuthenticatedLocalData?: (owner: string) => Promise<void>;
}

interface State {
  hasError: boolean;
  error?: Error;
}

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
        'Impossibile ricaricare in sicurezza: alcune modifiche locali potrebbero non essere ancora state salvate. Riprova tra qualche secondo.'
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
    // A concurrent account/guest switch must not redirect a destructive reset.
    let session: ReturnType<typeof captureSession>;
    try { session = captureSession(); }
    catch {
      await dialogs.showAlert('Archivio del dispositivo non leggibile: impossibile azzerare i dati in sicurezza.');
      return;
    }
    const confirmed = await dialogs.showConfirm(
      'Questa operazione elimina i dati locali della sessione corrente, inclusi quelli non ancora sincronizzati. I dati già presenti nel cloud non vengono cancellati. Procedere?',
      'Azzera dati locali'
    );
    if (!confirmed) return;

    let revokedGuestEpoch: number | null = null;
    try {
      if (!isCurrentSession(session)) throw new Error('Sessione cambiata prima della pulizia.');
      const owner = session.owner;
      if (isAccountDeletionPending(owner)) {
        await dialogs.showAlert('Cancellazione account ancora in corso: i dati locali sono necessari per il recupero e non possono essere azzerati.');
        return;
      }
      if (owner === 'guest') {
        if (!isActiveGuestSession()) throw new Error('Sessione guest non più attiva.');
        await withGuestLifecycleLock(async () => {
          if (!isCurrentSession(session)) throw new Error('Sessione guest cambiata durante la conferma.');
          // Error recovery is also a destructive guest reset: fence every
          // other tab before removing IndexedDB and never race a new login.
          revokeGuestSession();
          revokedGuestEpoch = captureSessionForOwner('guest').epoch;
          await purgeGuestLocalData();
        });
      } else {
        if (!owner.startsWith('user:') || !this.props.purgeAuthenticatedLocalData) {
          throw new Error('Pulizia account non disponibile in questa sessione. I dati sono stati conservati.');
        }
        await this.props.purgeAuthenticatedLocalData(owner);
      }
      // Guest reset intentionally revokes its session; for account recovery,
      // do not reload a newer session after the awaited owner-scoped purge.
      if (owner !== 'guest' && !isCurrentSession(session)) return;
      window.location.reload();
    } catch (error) {
      console.error('Pulizia locale di recovery non completata:', error);
      // A superseded owner must not receive an alert from this attempt.
      // Revoking this very guest session intentionally changes its epoch.
      if (revokedGuestEpoch === null) {
        if (!isCurrentSession(session)) return;
      } else {
        try {
          if (captureSessionForOwner('guest').epoch !== revokedGuestEpoch
              || captureSession().owner !== 'guest') return;
        } catch {
          return;
        }
      }
      await useDialogStore.getState().showAlert(
        'Pulizia locale non completata. I dati rimasti sul dispositivo non sono stati dichiarati eliminati. Riprova o ricarica la pagina.'
      );
    }
  };

  public render() {
    if (this.state.hasError) {
      const isNetworkError = this.state.error?.message?.includes('Failed to fetch dynamically imported module');

      return (
        <div className="ui-error-boundary-page" style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "100vh", padding: "1.25rem", textAlign: "center" }}>
          <GlobalDialog />
          <h1 className="ui-error-boundary-title" style={{ marginBottom: "0.625rem" }}>
            {isNetworkError ? 'Sei offline' : 'Ops, qualcosa è andato storto!'}
          </h1>
          <p className="ui-error-boundary-description" style={{ marginBottom: "1.25rem", maxWidth: "18.75rem" }}>
            {isNetworkError
              ? 'Connettiti a internet per accedere a questa sezione. Se sei già connesso, la versione dell\'app potrebbe essere stata aggiornata.'
              : 'Si è verificato un errore imprevisto. Prova a ricaricare la pagina.'}
          </p>

          <div style={{ display: "flex", flexDirection: "column", gap: "0.9375rem", alignItems: "center" }}>
            <button
              className="btn btn-primary"
              onClick={this.handleSafeReload}
            >
              <span aria-hidden="true">🔄</span> Ricarica pagina
            </button>
            <button
              className="btn ui-error-boundary-reset"

              onClick={this.handleLocalReset}
            >
              <span aria-hidden="true">⚠️</span> Azzera dati locali
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
