interface RequiredUpdateGateProps {
  compatibilityError: string | null;
  requiredUpdateReloadError: string | null;
  requiredUpdateReloading: boolean;
  onReload: () => void;
}

export function RequiredUpdateGate({ compatibilityError, requiredUpdateReloadError, requiredUpdateReloading, onReload }: RequiredUpdateGateProps) {
    return (
      <div id="auth-overlay" role="alert" aria-live="assertive">
        <div className="auth-panel">
          <h1 className="text-primary mb-10">Aggiornamento richiesto</h1>
          <p style={{ lineHeight: 1.5 }}>
            Questa copia di TheLogBook non può modificare in sicurezza i dati trovati. I dati locali e cloud sono stati lasciati intatti.
          </p>
          <p className="text-muted">
            {compatibilityError ?? 'Aggiorna TheLogBook alla versione più recente prima di continuare.'}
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
