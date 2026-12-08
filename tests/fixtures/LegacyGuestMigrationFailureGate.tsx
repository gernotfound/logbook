import type { AuthContextType } from '../../src/contexts/AuthContextDef';

// This UI belongs to the Firebase AuthProvider test/retirement boundary only.
// Public Kinde/guest providers never issue the capability that loads it.
interface GuestMigrationFailureGateProps {
  isGuest: boolean;
  retryGuestMigration: AuthContextType['retryGuestMigration'];
}

export function LegacyGuestMigrationFailureGate({ isGuest, retryGuestMigration }: GuestMigrationFailureGateProps) {
    return (
      <div id="auth-overlay" style={{ zIndex: 10001 }} role="alert" aria-live="assertive">
        <div className="auth-panel">
          <h1 className="text-primary mb-10">Accesso non completato</h1>
          <p style={{ lineHeight: 1.5 }}>
            I dati salvati su questo dispositivo sono stati conservati.
          </p>
          <p className="text-muted">
            {isGuest
              ? 'Scegli esplicitamente come gestire i dati locali prima di continuare.'
              : 'Riprova per completare in sicurezza la preparazione dell’account.'}
          </p>
          {isGuest ? (
            <div style={{ display: 'grid', gap: '10px' }}>
              <button
                type="button"
                onClick={() => void retryGuestMigration('merge')}
                className="btn btn-primary"
              >
                Trasferisci i progressi nell’account
              </button>
              <button
                type="button"
                onClick={() => void retryGuestMigration('skip')}
                className="btn"
              >
                Non trasferire i progressi
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void retryGuestMigration()}
              className="btn btn-primary"
            >
              Riprova
            </button>
          )}
        </div>
      </div>
    );
}
