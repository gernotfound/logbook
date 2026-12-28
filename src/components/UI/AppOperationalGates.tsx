import { UPDATE_REQUIRED } from '../../lib/userMessage';

interface RequiredUpdateGateProps {
  requiredUpdateReloadError: string | null;
  requiredUpdateReloading: boolean;
  onReload: () => void;
}

export function RequiredUpdateGate({ requiredUpdateReloadError, requiredUpdateReloading, onReload }: RequiredUpdateGateProps) {
    return (
      <div id="auth-overlay" role="alert" aria-live="assertive">
        <div className="auth-panel">
          <h1 className="text-primary mb-10">Aggiornamento richiesto</h1>
          <p style={{ lineHeight: 1.5 }}>
            {UPDATE_REQUIRED}
          </p>
          {requiredUpdateReloadError && (
            <p role="alert" className="text-muted">
              {requiredUpdateReloadError}
            </p>
          )}
          <button
            type="button"
            onClick={onReload}
            className="btn btn-primary"
            disabled={requiredUpdateReloading}
          >
            {requiredUpdateReloading ? 'Aggiornamento…' : 'Ricarica TheLogBook'}
          </button>
        </div>
      </div>
    );
}
